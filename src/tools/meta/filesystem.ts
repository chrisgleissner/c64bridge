// Filesystem discovery meta tool
import { clearViceSymbols } from "../translation/symbolRegistry.js";
import { cancelledResult, type ToolDefinition } from "../types.js";
import { objectSchema, stringSchema, arraySchema, numberSchema, optionalSchema, booleanSchema } from "../schema.js";
import { jsonResult } from "../responses.js";
import { ToolError, ToolExecutionError, ToolValidationError, toolErrorResult, unknownErrorResult } from "../errors.js";
import { sleep, sleepUnlessAborted } from "./util.js";

// Reusable collators to avoid repeated instantiation overhead
const CASE_INSENSITIVE_COLLATOR = new Intl.Collator(undefined, { sensitivity: "base" });
const CASE_SENSITIVE_COLLATOR = new Intl.Collator(undefined, { sensitivity: "variant" });

/** Each extension is one device request, so the list is bounded. */
export const MAX_EXTENSIONS = 16;

const findPathsByNameArgsSchema = objectSchema({
  description: "Find device paths in one directory whose names contain a substring; the firmware returns one match per extension.",
  properties: {
    root: optionalSchema(stringSchema({ description: "Device directory to search" }), "/"),
    nameContains: stringSchema({ description: "Substring to match", minLength: 1 }),
    extensions: optionalSchema(arraySchema(stringSchema({ description: "Extension filter without dot", minLength: 1 }), { maxItems: MAX_EXTENSIONS })),
    maxResults: optionalSchema(numberSchema({ description: "Maximum results", integer: true, minimum: 1, maximum: 1000, default: 100 }), 100),
    caseInsensitive: optionalSchema(booleanSchema({ description: "Case-insensitive name match", default: true }), true),
  },
  required: ["nameContains"],
  additionalProperties: false,
});

const findAndRunProgramArgsSchema = objectSchema({
  description: "Search for a program by substring and run the first match (PRG/CRT).",
  properties: {
    root: optionalSchema(stringSchema({ description: "Root path to search", minLength: 1 }), "/"),
    nameContains: stringSchema({ description: "Substring to match", minLength: 1 }),
    extensions: optionalSchema(arraySchema(stringSchema({ description: "File extensions to include (without dot)", minLength: 1 }), { maxItems: MAX_EXTENSIONS })),
    caseInsensitive: optionalSchema(booleanSchema({ description: "Case-insensitive name match", default: true }), true),
    sort: optionalSchema(stringSchema({ description: "Sort order for matches", enum: ["discovered", "alphabetical"] }), "discovered"),
    waitMs: optionalSchema(numberSchema({ description: "Delay after firmware run before returning", integer: true, minimum: 0, maximum: 600000, default: 0 }), 0),
    captureCandidates: optionalSchema(numberSchema({ description: "Include up to this many candidates in result", integer: true, minimum: 1, maximum: 100 }), 10),
  },
  required: ["nameContains"],
  additionalProperties: false,
});

const filesystemStatsArgsSchema = objectSchema({
  description: "Per-extension stats for one directory (no recursion); the firmware returns one match per extension pattern.",
  properties: {
    root: optionalSchema(stringSchema({ description: "Root path to scan", minLength: 1 }), "/"),
    extensions: optionalSchema(arraySchema(stringSchema({ description: "Limit to these extensions (without dot)", minLength: 1 }), { maxItems: MAX_EXTENSIONS })),
    includeContainers: optionalSchema(booleanSchema({ description: "Include container images in extension stats", default: true }), true),
    maxSamplesPerExtension: optionalSchema(numberSchema({ description: "Number of sample paths to keep per extension", integer: true, minimum: 1, maximum: 10, default: 3 }), 3),
  },
  required: [],
  additionalProperties: false,
});

/**
 * Find a drive in drivesList() output. Ultimate firmware lists drives as a/b
 * with a configurable bus_id, so "drive8" or "8" is matched by bus number.
 */
function findListedDrive(drives: any[], drive: string): any {
  const wanted = drive.trim().toLowerCase();
  const exact = drives.find((d) => String(d?.id ?? "").toLowerCase() === wanted);
  if (exact) return exact;
  // GET /v1/drives lists the soft IEC drive as "IEC Drive"; the drive routes call it softiec.
  if (wanted === "softiec") return drives.find((d) => String(d?.id ?? "").toLowerCase() === "iec drive");
  // VICE lists drives as driveN; the Ultimate letters a and b default to buses 8 and 9 there.
  const letterBus = wanted === "a" ? 8 : wanted === "b" ? 9 : undefined;
  const bus = /^(?:drive)?\s*(\d+)$/.exec(wanted);
  if (!bus && letterBus === undefined) return undefined;
  const busId = letterBus ?? Number(bus![1]);
  if (letterBus !== undefined) {
    return drives.find((d) => String(d?.id ?? "").toLowerCase() === `drive${busId}`);
  }
  const onBus = drives.filter((d) => Number(d?.raw?.bus_id) === busId || String(d?.id ?? "").toLowerCase() === `drive${busId}`);
  // Prefer the enabled drive; a disabled drive can keep the same bus_id setting.
  return onBus.find((d) => d?.raw?.enabled !== false) ?? onBus[0];
}

function extractExtension(candidate: string): string {
  const withoutContainer = candidate.includes("#") ? candidate.slice(candidate.indexOf("#") + 1) : candidate;
  const lastSegment = withoutContainer.split(/[\\/]/).pop() ?? withoutContainer;
  const dot = lastSegment.lastIndexOf(".");
  if (dot === -1) return "";
  return lastSegment.slice(dot + 1).toLowerCase();
}

function normalisePath(path: string, caseInsensitive: boolean): string {
  return caseInsensitive ? path.toLowerCase() : path;
}

interface FileInfoEntry {
  path: string;
  size: number | null;
  isContainer: boolean;
}

interface StatsAccumulator {
  count: number;
  withSize: number;
  totalBytes: number;
  minBytes: number | null;
  maxBytes: number | null;
}

interface ExtensionAccumulator extends StatsAccumulator {
  samples: string[];
}

const CONTAINER_EXTENSIONS = new Set([
  "d64",
  "d71",
  "d81",
  "dnp",
  "t64",
  "g64",
  "g71",
  "d41",
]);

function parseSize(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const num = Number(trimmed);
    if (Number.isFinite(num)) return num;
    const parsed = parseInt(trimmed, 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function detectContainerFlag(record: Record<string, unknown>, path: string): boolean {
  if (record.isContainer === true || record.is_container === true) return true;
  const typeValue = typeof record.type === "string" ? record.type.toLowerCase() : undefined;
  if (typeValue && CONTAINER_EXTENSIONS.has(typeValue)) return true;
  const formatValue = typeof record.format === "string" ? record.format.toLowerCase() : undefined;
  if (formatValue && CONTAINER_EXTENSIONS.has(formatValue)) return true;
  const ext = extractExtension(path);
  return CONTAINER_EXTENSIONS.has(ext);
}

function isDirectoryRecord(record: Record<string, unknown>, path: string): boolean {
  if (record.isDirectory === true || record.directory === true) return true;
  const typeValue = typeof record.type === "string" ? record.type.toLowerCase() : undefined;
  if (typeValue === "directory" || typeValue === "dir" || typeValue === "folder") return true;
  if (typeof record.kind === "string") {
    const kindValue = (record.kind as string).toLowerCase();
    if (kindValue === "directory" || kindValue === "folder") return true;
  }
  if (path.endsWith("/")) return true;
  return false;
}

function createStatsAccumulator(): StatsAccumulator {
  return { count: 0, withSize: 0, totalBytes: 0, minBytes: null, maxBytes: null };
}

function createExtensionAccumulator(): ExtensionAccumulator {
  return { ...createStatsAccumulator(), samples: [] };
}

function recordSize(acc: StatsAccumulator, size: number | null): void {
  acc.count += 1;
  if (size === null) return;
  acc.withSize += 1;
  acc.totalBytes += size;
  acc.minBytes = acc.minBytes === null ? size : Math.min(acc.minBytes, size);
  acc.maxBytes = acc.maxBytes === null ? size : Math.max(acc.maxBytes, size);
}

function recordExtension(acc: ExtensionAccumulator, size: number | null, path: string, sampleLimit: number): void {
  recordSize(acc, size);
  if (acc.samples.length < sampleLimit) acc.samples.push(path);
}

function deriveMean(acc: StatsAccumulator): number | null {
  if (acc.withSize === 0) return null;
  return acc.totalBytes / acc.withSize;
}

function toSummaryArray<T extends StatsAccumulator>(
  map: Map<string, T>,
  keyName: "extension" | "folder" | "container",
  options: { includeSamples?: boolean; sampleLimit: number },
): Array<Record<string, unknown>> {
  const { includeSamples = false, sampleLimit } = options;
  const entries: Array<Record<string, unknown>> = [];
  for (const [key, acc] of map.entries()) {
    const base: Record<string, unknown> = {
      [keyName]: key,
      count: acc.count,
      knownSizes: acc.withSize,
      unknownSizes: acc.count - acc.withSize,
      totalBytes: acc.totalBytes,
      minBytes: acc.minBytes,
      maxBytes: acc.maxBytes,
      meanBytes: deriveMean(acc),
    };
    if (includeSamples && "samples" in acc && Array.isArray((acc as ExtensionAccumulator).samples)) {
      base.samples = (acc as ExtensionAccumulator).samples.slice(0, sampleLimit);
    }
    entries.push(base);
  }
  return entries;
}

function resolveHostFolder(path: string): string {
  const hashIndex = path.indexOf("#");
  const hostPart = hashIndex === -1 ? path : path.slice(0, hashIndex);
  const lastSlash = hostPart.lastIndexOf("/");
  if (lastSlash <= 0) return hostPart.startsWith("/") ? "/" : hostPart || ".";
  return hostPart.slice(0, lastSlash);
}

function resolveContainerPath(path: string): string | null {
  const hashIndex = path.indexOf("#");
  if (hashIndex === -1) return null;
  return path.slice(0, hashIndex);
}

function extensionKey(path: string): { raw: string; normalised: string } {
  const raw = extractExtension(path);
  return { raw, normalised: raw.length > 0 ? raw : "(none)" };
}

const GLOB_UNSAFE = /[*?[\]/\\]/;

/** nameContains and extension are spliced into a device glob, so a glob metacharacter or path separator would change what is searched. */
function assertGlobSafe(field: string, value: string): void {
  if (GLOB_UNSAFE.test(value)) {
    throw new ToolValidationError(`${field} must not contain any of * ? [ ] / or a backslash`, { path: field, details: { field, value } });
  }
}

/** The file name of a returned path; for a file inside a container image ("disk.d64#GAME.PRG") only the part after the last "#". */
function baseName(candidate: string): string {
  return candidate.split(/[\\/#]/).pop() ?? candidate;
}

/** Added to a back-off period, so that a timer that fires early does not send the next request into it. */
const BACKOFF_MARGIN_MS = 50;

/**
 * How long to wait before the next attempt. After a dropped connection the HTTP client refuses
 * requests for a back-off period (`retryInMs`); an attempt within it would not reach the device.
 */
function retryDelayAfter(failure: unknown, retryDelayMs: number): number {
  const retryInMs = (failure as { retryInMs?: unknown } | null | undefined)?.retryInMs;
  return typeof retryInMs === "number" && retryInMs > 0 ? Math.max(retryDelayMs, retryInMs + BACKOFF_MARGIN_MS) : retryDelayMs;
}

/** The device understood the request and refused it, for example 404 for a missing file: the same request fails again. */
function isDefiniteRefusal(failure: unknown): boolean {
  const status = (failure as { status?: unknown } | null | undefined)?.status;
  return status === 400 || status === 403 || status === 404;
}

/** The error for a search in which device requests failed, so that its empty result does not show what is on the device. */
function searchFailedError(failures: ReadonlyArray<{ pattern: string; error: string }>): ToolExecutionError {
  return new ToolExecutionError(`The search failed: ${failures[0]!.error}`, { details: { failedPatterns: failures } });
}

/** One directory only: the firmware does not recurse with `**`, it returns the first match of the pattern. */
function buildSearchPattern(root: string, extension?: string, nameContains?: string): string {
  const trimmed = root.replace(/\/+$/, "");
  const name = nameContains ? `*${nameContains}*` : "*";
  return extension ? `${trimmed}/${name}.${extension}` : `${trimmed}/${name}`;
}

function isNoMatch(error: unknown): boolean {
  return (error as { response?: { status?: unknown } } | null)?.response?.status === 404;
}

/**
 * GET /v1/files/<pattern>:info answers with the first file the pattern matches:
 * {files: {path, filename, size, extension}, errors: []}, or 404 when nothing matches.
 * `path` echoes the requested pattern; `filename` is the resolved file name.
 * Returns undefined for no match; any other answer shape is an error, not an empty search.
 */
async function firstFirmwareMatch(client: any, pattern: string): Promise<{ path: string; record: Record<string, unknown> } | undefined> {
  let info: unknown;
  try {
    info = await client.filesInfo(pattern);
  } catch (error) {
    if (isNoMatch(error)) return undefined;
    throw error;
  }
  const files = (info as { files?: unknown } | null | undefined)?.files;
  if (!files || typeof files !== "object" || Array.isArray(files) || typeof (files as { filename?: unknown }).filename !== "string") {
    throw new ToolExecutionError("Unexpected file info response from the device", { details: { pattern } });
  }
  const record = files as Record<string, unknown>;
  const filename = record.filename as string;
  const dir = pattern.slice(0, pattern.lastIndexOf("/"));
  const path = `${dir}/${filename}`;
  return { path, record };
}

export const tools: ToolDefinition[] = [
  {
    name: "find_paths_by_name",
    description: "Return device paths whose names contain a substring; supports simple extension filters and wildcard-aware firmware search.",
    summary: "One-directory discovery using firmware file wildcard search (one match per extension).",
    inputSchema: findPathsByNameArgsSchema.jsonSchema,
    tags: ["files", "discover"],
    async execute(args, ctx) {
      try {
        const parsed = findPathsByNameArgsSchema.parse(args ?? {});
        const root = parsed.root ?? "/";
        assertGlobSafe("nameContains", parsed.nameContains as string);
        for (const e of (parsed.extensions ?? []) as string[]) assertGlobSafe("extensions", e);
        const needle = parsed.caseInsensitive ? (parsed.nameContains as string).toLowerCase() : (parsed.nameContains as string);

        const exts = (parsed.extensions ?? []) as string[];
        const patterns: string[] = exts.length > 0
          ? Array.from(new Set(exts.map((e) => buildSearchPattern(root, e.replace(/^\./, "").toLowerCase(), parsed.nameContains as string))))
          : [buildSearchPattern(root, undefined, parsed.nameContains as string)];
        const limit = parsed.maxResults ?? 100;

        const seen = new Set<string>();
        const results: string[] = [];
        for (const pattern of patterns) {
          if (ctx.signal?.aborted) return cancelledResult("find_paths_by_name was cancelled before it finished.");
          const match = await firstFirmwareMatch(ctx.client, pattern);
          if (match) {
            const p = match.path;
            const name = parsed.caseInsensitive ? baseName(p).toLowerCase() : baseName(p);
            if (name.includes(needle) && !seen.has(p)) {
              seen.add(p);
              results.push(p);
            }
          }
          if (results.length >= (limit + 1)) break;
        }
        const truncated = results.length > limit;
        if (truncated) results.length = limit;
        return jsonResult({ root, pattern: parsed.nameContains, results, truncated }, { success: true, count: results.length, truncated });
      } catch (error) {
        if (error instanceof ToolError) return toolErrorResult(error);
        return unknownErrorResult(error);
      }
    },
  },
  {
    name: "filesystem_stats_by_extension",
    description: "Count files and sizes per extension in one directory (no recursion; one firmware match per extension pattern).",
    summary: "Aggregates file counts/bytes per extension with folder and container rollups.",
    inputSchema: filesystemStatsArgsSchema.jsonSchema,
    tags: ["files", "discover", "stats"],
    async execute(args, ctx) {
      try {
        const parsed = filesystemStatsArgsSchema.parse(args ?? {});
        const root = parsed.root ?? "/";
        const extensionList = ((parsed.extensions ?? []) as string[]).map((ext) => ext.replace(/^\./, "").toLowerCase());
        const filterSet = new Set(extensionList);
        const filterApplied = filterSet.size > 0;
        const includeContainers = parsed.includeContainers !== false;
        const sampleLimit = parsed.maxSamplesPerExtension ?? 3;

        const patterns = (filterApplied ? Array.from(filterSet, (ext) => buildSearchPattern(root, ext)) : [buildSearchPattern(root)]);
        const uniquePatterns = Array.from(new Set(patterns));

        const collected = new Map<string, FileInfoEntry>();
        const failures: Array<{ pattern: string; error: string }> = [];

        for (const pattern of uniquePatterns) {
          if (ctx.signal?.aborted) return cancelledResult("filesystem_stats_by_extension was cancelled before it finished.");
          try {
            // One firmware match per pattern: the entry is the first file of this extension in the directory.
            const match = await firstFirmwareMatch(ctx.client, pattern);
            if (!match) continue;
            const entry: FileInfoEntry = {
              path: match.path,
              size: parseSize(match.record.size) ?? null,
              isContainer: detectContainerFlag(match.record, match.path),
            };
            const existing = collected.get(entry.path);
            if (!existing) {
              collected.set(entry.path, { ...entry });
            } else {
              if (existing.size === null && entry.size !== null) existing.size = entry.size;
              existing.isContainer = existing.isContainer || entry.isContainer;
            }
          } catch (err) {
            if (err instanceof ToolError) throw err;
            const error = err instanceof Error ? err.message : String(err);
            failures.push({ pattern, error });
            ctx.logger.warn?.("filesInfo pattern failed", { pattern, error });
          }
        }
        if (collected.size === 0 && failures.length > 0) throw searchFailedError(failures);

        const allEntries = Array.from(collected.values());
        const extensionMap = new Map<string, ExtensionAccumulator>();
        const folderMap = new Map<string, StatsAccumulator>();
        const containerMap = new Map<string, StatsAccumulator>();
        const overall = createStatsAccumulator();

        let insideContainerCount = 0;

        for (const entry of allEntries) {
          const { path, size, isContainer } = entry;
          const { raw: rawExtension, normalised: extensionName } = extensionKey(path);

          if (filterApplied && !filterSet.has(rawExtension)) continue;

          const isContainerHost = isContainer && !path.includes("#");
          if (isContainerHost && !includeContainers) continue;

          recordSize(overall, size);

          let extAcc = extensionMap.get(extensionName);
          if (!extAcc) {
            extAcc = createExtensionAccumulator();
            extensionMap.set(extensionName, extAcc);
          }
          recordExtension(extAcc, size, path, sampleLimit);

          const folderKey = resolveHostFolder(path);
          let folderAcc = folderMap.get(folderKey);
          if (!folderAcc) {
            folderAcc = createStatsAccumulator();
            folderMap.set(folderKey, folderAcc);
          }
          recordSize(folderAcc, size);

          const containerPath = resolveContainerPath(path);
          if (containerPath) {
            insideContainerCount += 1;
            let containerAcc = containerMap.get(containerPath);
            if (!containerAcc) {
              containerAcc = createStatsAccumulator();
              containerMap.set(containerPath, containerAcc);
            }
            recordSize(containerAcc, size);
          }
        }

        const extensionStats = toSummaryArray(extensionMap, "extension", { includeSamples: true, sampleLimit });
        extensionStats.sort((a, b) => {
          const bytesA = (a.totalBytes as number) ?? 0;
          const bytesB = (b.totalBytes as number) ?? 0;
          if (bytesA !== bytesB) return bytesB - bytesA;
          return (b.count as number) - (a.count as number);
        });

        const folderSummaries = toSummaryArray(folderMap, "folder", { includeSamples: false, sampleLimit });
        folderSummaries.sort((a, b) => String(a.folder).localeCompare(String(b.folder)));

        const containerSummaries = toSummaryArray(containerMap, "container", { includeSamples: false, sampleLimit });
        containerSummaries.sort((a, b) => String(a.container).localeCompare(String(b.container)));

        const resultData = {
          root,
          patterns: uniquePatterns,
          ...(failures.length > 0 ? { failedPatterns: failures } : {}),
          totals: {
            files: overall.count,
            knownSizes: overall.withSize,
            unknownSizes: overall.count - overall.withSize,
            totalBytes: overall.totalBytes,
            minBytes: overall.minBytes,
            maxBytes: overall.maxBytes,
            meanBytes: deriveMean(overall),
          },
          extensions: extensionStats,
          folders: folderSummaries,
          containers: containerSummaries,
          insideContainerEntries: insideContainerCount,
        };

        return jsonResult(resultData, {
          success: true,
          files: overall.count,
          extensions: extensionStats.length,
          containers: containerSummaries.length,
          filterApplied,
        });
      } catch (error) {
        if (error instanceof ToolError) return toolErrorResult(error);
        return unknownErrorResult(error);
      }
    },
  },
    {
      name: "find_and_run_program_by_name",
      description: "Search under a root for the first PRG/CRT whose name contains a substring and run it.",
      summary: "Finds and executes programs by name.",
      inputSchema: findAndRunProgramArgsSchema.jsonSchema,
      tags: ["files", "discover", "programs"],
      examples: [
        {
          name: "Run game",
          description: "Find the first GALAGA program under /USB0 and run it",
          arguments: { root: "/USB0", nameContains: "galaga", sort: "alphabetical" },
        },
      ],
      async execute(args, ctx) {
        try {
          const parsed = findAndRunProgramArgsSchema.parse(args ?? {});
          if (ctx.signal?.aborted) return cancelledResult("Program search cancelled before launch.");
          const root = parsed.root ?? "/";
          const caseInsensitive = parsed.caseInsensitive !== false;
          assertGlobSafe("nameContains", parsed.nameContains as string);
          for (const e of (parsed.extensions ?? []) as string[]) assertGlobSafe("extensions", e);
          const requested = ((parsed.extensions && parsed.extensions.length > 0) ? parsed.extensions : ["prg", "crt"]) as string[];
          const extensions = Array.from(new Set(requested.map((e) => e.replace(/^\./, "").toLowerCase())));
          const needle = caseInsensitive ? (parsed.nameContains as string).toLowerCase() : parsed.nameContains as string;
          const seen = new Set<string>();
          const candidates: string[] = [];
          const failures: Array<{ pattern: string; error: string }> = [];

          for (const ext of extensions) {
            if (ctx.signal?.aborted) return cancelledResult("Program search cancelled before launch.");
            const pattern = buildSearchPattern(root, ext, parsed.nameContains as string);
            try {
              const match = await firstFirmwareMatch(ctx.client, pattern);
              for (const raw of match ? [match.path] : []) {
                if (typeof raw !== "string" || raw.length === 0) continue;
                const normalised = normalisePath(baseName(raw), caseInsensitive);
                if (!normalised.includes(needle)) continue;
                if (seen.has(raw)) continue;
                const extCandidate = extractExtension(raw);
                if (!extensions.includes(extCandidate)) continue;
                seen.add(raw);
                candidates.push(raw);
              }
            } catch (err) {
              if (err instanceof ToolError) throw err;
              const error = err instanceof Error ? err.message : String(err);
              failures.push({ pattern, error });
              ctx.logger.warn?.("filesInfo pattern failed", { pattern, error });
            }
          }

          if (candidates.length === 0) {
            if (failures.length > 0) throw searchFailedError(failures);
            throw new ToolExecutionError(`No program with "${parsed.nameContains}" in its name found below ${root}`, { details: { root, pattern: parsed.nameContains, extensions } });
          }

          if ((parsed.sort ?? "discovered") === "alphabetical") {
            const collator = caseInsensitive ? CASE_INSENSITIVE_COLLATOR : CASE_SENSITIVE_COLLATOR;
            candidates.sort((a, b) => collator.compare(a, b));
          }

          if (ctx.signal?.aborted) return cancelledResult("Program search cancelled before launch.");
          const matchedPath = candidates[0];
          const extension = extractExtension(matchedPath);
          let result: { success: boolean; details?: unknown };
          if (extension === "crt") {
            result = await (ctx.client as any).runCrtFile(matchedPath);
          } else if (extension === "prg") {
            result = await (ctx.client as any).runPrgFile(matchedPath);
          } else {
            throw new ToolExecutionError("Unsupported program extension", { details: { matchedPath, extension } });
          }

          if (!result?.success) {
            throw new ToolExecutionError("Firmware failed to run program", { details: { matchedPath, extension, response: result?.details } });
          }
          clearViceSymbols(); // labels belong to one program

          const limit = Math.min(parsed.captureCandidates ?? 10, candidates.length);
          const topCandidates = candidates.slice(0, limit);

          if ((parsed.waitMs ?? 0) > 0) {
            await sleepUnlessAborted(parsed.waitMs ?? 0, ctx.signal);
          }

          if (ctx.signal?.aborted) return cancelledResult("Program launched; post-launch wait cancelled.");
          return jsonResult({
            root,
            pattern: parsed.nameContains,
            matchedPath,
            extension,
            candidates: topCandidates,
          }, { success: true });
        } catch (error) {
          if (error instanceof ToolError) return toolErrorResult(error);
          return unknownErrorResult(error);
        }
      },
    },
    {
      name: "drive_mount_and_verify",
      description: "Mount a disk image with retries and verification. Powers on drive if needed, mounts image, resets drive, and verifies state.",
      summary: "Reliably mount and verify disk images with retry logic.",
      inputSchema: objectSchema({
        description: "Mount image with optional retries and verification.",
        properties: {
          drive: stringSchema({ description: "Drive identifier (e.g., drive8)", minLength: 1 }),
          imagePath: stringSchema({ description: "Path to disk image on host filesystem", minLength: 1 }),
          mode: optionalSchema(stringSchema({ description: "Drive mode (1541/1571/1581)", enum: ["1541", "1571", "1581"] })),
          powerOnIfNeeded: optionalSchema(booleanSchema({ description: "Power on drive if off", default: true }), true),
          resetAfterMount: optionalSchema(booleanSchema({ description: "Reset drive after mounting", default: true }), true),
          maxRetries: optionalSchema(numberSchema({ description: "Maximum mount retry attempts", integer: true, minimum: 0, maximum: 5, default: 2 }), 2),
          retryDelayMs: optionalSchema(numberSchema({ description: "Delay between retries in milliseconds", integer: true, minimum: 0, maximum: 5000, default: 500 }), 500),
          verifyMount: optionalSchema(booleanSchema({ description: "Verify mount by checking drive list", default: true }), true),
        },
        required: ["drive", "imagePath"],
        additionalProperties: false,
      }).jsonSchema,
      tags: ["storage", "drives", "mount"],
      examples: [
        {
          name: "Mount with defaults",
          description: "Mount image with power-on and verification",
          arguments: { drive: "drive8", imagePath: "/media/games/test.d64" },
        },
        {
          name: "Mount with mode",
          description: "Mount 1581 image with specified mode",
          arguments: { drive: "drive8", imagePath: "/media/work.d81", mode: "1581" },
        },
      ],
      async execute(args, ctx) {
        try {
          const parsed = objectSchema({
            description: "Mount image with optional retries and verification.",
            properties: {
              drive: stringSchema({ description: "Drive identifier", minLength: 1 }),
              imagePath: stringSchema({ description: "Image path", minLength: 1 }),
              mode: optionalSchema(stringSchema({ description: "Drive mode", enum: ["1541", "1571", "1581"] })),
              powerOnIfNeeded: optionalSchema(booleanSchema({ description: "Power on if needed", default: true }), true),
              resetAfterMount: optionalSchema(booleanSchema({ description: "Reset after mount", default: true }), true),
              maxRetries: optionalSchema(numberSchema({ description: "Max retries", integer: true, minimum: 0, maximum: 5, default: 2 }), 2),
              retryDelayMs: optionalSchema(numberSchema({ description: "Retry delay ms", integer: true, minimum: 0, maximum: 5000, default: 500 }), 500),
              verifyMount: optionalSchema(booleanSchema({ description: "Verify mount", default: true }), true),
            },
            required: ["drive", "imagePath"],
            additionalProperties: false,
          }).parse(args ?? {});

          const drive = String(parsed.drive);
          const imagePath = String(parsed.imagePath);
          const mode = parsed.mode as string | undefined;
          const powerOnIfNeeded = parsed.powerOnIfNeeded !== false;
          const resetAfterMount = parsed.resetAfterMount !== false;
          const maxRetries = Math.max(0, parsed.maxRetries ?? 2);
          const retryDelayMs = Math.max(0, parsed.retryDelayMs ?? 500);
          const verifyMount = parsed.verifyMount !== false;

          const log: Array<{ step: string; success: boolean; details?: unknown; error?: string }> = [];

          // Step 1: Check if drive exists and power it on if needed
          if (powerOnIfNeeded) {
            try {
              const drives = await (ctx.client as any).drivesList();
              const targetDrive = Array.isArray(drives) ? findListedDrive(drives, drive) : null;
              
              if (!targetDrive) {
                log.push({ step: "check_drive_exists", success: false, error: `Drive ${drive} not found` });
                throw new ToolExecutionError(`Drive ${drive} not found in firmware drive list`, { details: { drive } });
              }

              if (targetDrive.power === "off" || targetDrive.power === "OFF") {
                const powerOn = await (ctx.client as any).driveOn(drive);
                log.push({ step: "power_on", success: powerOn.success === true, details: powerOn.details });
                if (!powerOn.success) {
                  throw new ToolExecutionError(`Failed to power on drive ${drive}`, { details: powerOn.details });
                }
                // Small delay after power on
                await new Promise((resolve) => setTimeout(resolve, 200));
              } else {
                log.push({ step: "check_power", success: true, details: { power: targetDrive.power } });
              }
            } catch (error) {
              if (error instanceof ToolError) throw error;
              log.push({ step: "power_check", success: false, error: error instanceof Error ? error.message : String(error) });
              throw new ToolExecutionError("Failed to check or power on drive", { details: { error: error instanceof Error ? error.message : String(error) } });
            }
          }

          // Step 2: Switch the drive emulation mode. The mount's own "mode"
          // option is the read/write attachment mode, not the drive type.
          if (mode) {
            const setMode = await (ctx.client as any).driveSetMode(drive, mode);
            log.push({ step: "set_mode", success: setMode.success === true, details: setMode.details });
            if (!setMode.success) {
              throw new ToolExecutionError(`Failed to set drive ${drive} to ${mode} mode`, { details: setMode.details });
            }
          }

          // Step 3: Mount with retries
          let mountSuccess = false;
          let mountedImage: unknown; // the path the backend attached: VICE resolves ~, relative parts and links
          let lastMountError: unknown = null;
          let attempts = 0;

          for (let attempt = 0; attempt <= maxRetries && !mountSuccess; attempt += 1) {
            attempts = attempt + 1;
            try {
              const mount = await (ctx.client as any).driveMount(drive, imagePath);
              if (mount.success) {
                mountSuccess = true;
                mountedImage = (mount.details as { image?: unknown } | undefined)?.image;
                if (ctx.platform?.id === "vice") clearViceSymbols(); // the mount resets the machine, so the labelled program is gone
                log.push({ step: `mount_attempt_${attempts}`, success: true, details: mount.details });
              } else {
                lastMountError = mount.details;
                log.push({ step: `mount_attempt_${attempts}`, success: false, details: mount.details });
                if (isDefiniteRefusal(mount.details)) break;
                if (attempt < maxRetries) await sleep(retryDelayAfter(mount.details, retryDelayMs));
              }
            } catch (error) {
              lastMountError = error;
              log.push({ 
                step: `mount_attempt_${attempts}`, 
                success: false, 
                error: error instanceof Error ? error.message : String(error) 
              });
              if (attempt < maxRetries) await sleep(retryDelayAfter(error, retryDelayMs));
            }
          }

          if (!mountSuccess) {
            const cause = (lastMountError as { message?: unknown } | null | undefined)?.message;
            throw new ToolExecutionError(`Failed to mount ${imagePath} after ${attempts} attempt${attempts === 1 ? "" : "s"}${typeof cause === "string" && cause !== "" ? `: ${cause}` : ""}`, { 
              details: { lastError: lastMountError } 
            });
          }

          // Step 4: Reset drive if requested
          if (resetAfterMount) {
            try {
              const reset = await (ctx.client as any).driveReset(drive);
              log.push({ step: "reset", success: reset.success === true, details: reset.details });
              if (!reset.success) {
                ctx.logger.warn?.("Drive reset failed after mount", { details: reset.details });
              }
            } catch (error) {
              log.push({ 
                step: "reset", 
                success: false, 
                error: error instanceof Error ? error.message : String(error) 
              });
              ctx.logger.warn?.("Drive reset threw error", { error });
            }
          }

          // Step 5: Verify mount
          let verificationResult: any = null;
          if (verifyMount) {
            try {
              const drives = await (ctx.client as any).drivesList();
              const targetDrive = Array.isArray(drives) ? findListedDrive(drives, drive) : null;
              
              if (!targetDrive) {
                log.push({ step: "verify", success: false, error: "Drive not found in list" });
                throw new ToolExecutionError("Drive disappeared after mount", { details: { drive } });
              }

              const imageMatches = targetDrive.image === imagePath ||
                                  (typeof mountedImage === "string" && targetDrive.image === mountedImage) ||
                                  (typeof targetDrive.image === "string" && targetDrive.image.endsWith(imagePath));
              
              verificationResult = {
                drive: targetDrive.id,
                power: targetDrive.power,
                image: targetDrive.image,
                imageMatches,
              };
              
              log.push({ step: "verify", success: imageMatches, details: verificationResult });

              if (!imageMatches) {
                ctx.logger.warn?.("Mount verification: image path mismatch", {
                  expected: imagePath,
                  actual: targetDrive.image
                });
                throw new ToolExecutionError(`Mount verification failed: drive ${targetDrive.id} shows ${JSON.stringify(targetDrive.image ?? null)}, expected ${JSON.stringify(imagePath)}`, {
                  details: { drive, expectedImage: imagePath, actualImage: targetDrive.image ?? null, log },
                });
              }
            } catch (error) {
              if (error instanceof ToolError) throw error;
              log.push({ 
                step: "verify", 
                success: false, 
                error: error instanceof Error ? error.message : String(error) 
              });
              throw new ToolExecutionError("Failed to verify mount", { 
                details: { error: error instanceof Error ? error.message : String(error) } 
              });
            }
          }

          return jsonResult({
            mounted: true,
            drive,
            imagePath,
            mode,
            attempts,
            verification: verificationResult,
            log,
          }, { success: true });

        } catch (error) {
          if (error instanceof ToolError) return toolErrorResult(error);
          return unknownErrorResult(error);
        }
      },
    },
  ];
