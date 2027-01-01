// Configuration snapshot and restore meta tool
import type { ToolDefinition } from "../types.js";
import { objectSchema, stringSchema, optionalSchema, booleanSchema } from "../schema.js";
import { jsonResult } from "../responses.js";
import { ToolError, ToolUnsupportedPlatformError, ToolExecutionError, ToolValidationError, toolErrorResult, unknownErrorResult } from "../errors.js";
import { getPlatformStatus } from "../../platform.js";
import { promises as fs } from "node:fs";
import { dirname } from "node:path";
import { readHostFile, resolveHostPath } from "../../hostPaths.js";
import { assertSafeConfigKeys, captureConfigSnapshot, countSnapshotItems, stripRedactedSecrets, validateSnapshotCategories } from "./configInventory.js";
import { REDACTED_PLACEHOLDER } from "../../redact.js";
import { normalizeErrorDetails } from "./util.js";
import { machineResetInfo } from "../../vice/resourcePolicy.js";

const configSnapshotAndRestoreArgsSchema = objectSchema({
  description: "Snapshot or restore full device configuration. Snapshot writes versioned JSON.",
  properties: {
    action: stringSchema({ description: "One of: snapshot|restore|diff", enum: ["snapshot", "restore", "diff"] }),
    path: stringSchema({ description: "Snapshot file path", minLength: 1 }),
    includeSecretValues: optionalSchema(booleanSchema({ description: "Snapshot and diff only: store credential values (network password, FTP/Telnet passwords, Wi-Fi keys) in plain text in the snapshot file. Default false: they are written as ***, and restore skips them.", default: false }), false),
    applyToFlash: optionalSchema(booleanSchema({ description: "Save configuration to flash after restore (C64U/U64 and U2 only)", default: false }), false),
    overwrite: optionalSchema(booleanSchema({ description: "Snapshot only: replace an existing file", default: false }), false),
  },
  required: ["action", "path"],
  additionalProperties: false,
});

// JSON.parse errors can quote the start of the file, so only the path is reported.
async function readSnapshotFile(path: string): Promise<any> {
  const text = (await readHostFile(path)).toString("utf8");
  try {
    return JSON.parse(text);
  } catch {
    throw new ToolValidationError(`Snapshot file is not valid JSON: ${path}`, { path: "$.path" });
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The firmware answers a category read as { "<category>": { "<item>": value } } and an item read as
 * { "<category>": { "<item>": value | { current, values, default } } }. The write endpoint expects the
 * flat form { "<category>": { "<item>": value } }, so the wrapper is removed on both sides.
 */
function flattenCategory(category: string, value: unknown): Record<string, unknown> {
  let items: Record<string, unknown> = isPlainObject(value) ? value : {};
  // Firmware responses carry an "errors" array next to the category.
  if (isPlainObject(items[category]) && Object.keys(items).every((key) => key === category || key === "errors")) {
    items = items[category] as Record<string, unknown>;
  }
  const flat: Record<string, unknown> = Object.create(null);
  for (const [item, entry] of Object.entries(items)) {
    let inner: unknown = entry;
    if (isPlainObject(inner) && isPlainObject(inner[category]) && Object.keys(inner).every((key) => key === category || key === "errors")) {
      inner = (inner[category] as Record<string, unknown>)[item];
    }
    if (isPlainObject(inner) && "current" in inner && !("_error" in inner)) inner = inner.current;
    flat[item] = inner;
  }
  return flat;
}

const ERROR_ITEM = "_error";

/** True for the `{ _error }` entry that stands for a failed read of one item. */
function isFailedRead(value: unknown): boolean {
  return isPlainObject(value) && ERROR_ITEM in value;
}

interface UnrestorableEntry { readonly category: string; readonly item?: string; readonly reason: string }

/** Categories and items that the snapshot holds only as a failed read, so that no restore can write them. */
function failedSnapshotReads(categories: Record<string, unknown>): UnrestorableEntry[] {
  const entries: UnrestorableEntry[] = [];
  for (const [category, value] of Object.entries(categories)) {
    for (const [item, entry] of Object.entries(flattenCategory(category, value))) {
      if (item === ERROR_ITEM) entries.push({ category, reason: String(entry) });
      else if (isFailedRead(entry)) entries.push({ category, item, reason: String((entry as Record<string, unknown>)[ERROR_ITEM]) });
    }
  }
  return entries;
}

/** Credentials that the snapshot holds only as `***`; a restore leaves them as they are on the device. */
function redactedSnapshotItems(categories: Record<string, unknown>): string[] {
  return Object.entries(categories).flatMap(([category, value]) =>
    Object.entries(flattenCategory(category, value))
      .filter(([, entry]) => entry === REDACTED_PLACEHOLDER)
      .map(([item]) => `${category}/${item}`));
}

/** The items of `settings` whose value the snapshot does not hold, as `category/item: reason`. */
export function itemsMissingFromSnapshot(
  settings: Record<string, Record<string, unknown>>,
  categories: Record<string, unknown>,
): string[] {
  const missing: string[] = [];
  for (const [category, items] of Object.entries(settings)) {
    const saved = flattenCategory(category, categories[category]);
    if (ERROR_ITEM in saved) {
      missing.push(`${category}: ${String(saved[ERROR_ITEM])}`);
      continue;
    }
    for (const item of Object.keys(items)) {
      const value = saved[item];
      if (isFailedRead(value)) missing.push(`${category}/${item}: ${String((value as Record<string, unknown>)[ERROR_ITEM])}`);
      else if (value === undefined || value === REDACTED_PLACEHOLDER) missing.push(`${category}/${item}: the backend reported no value`);
    }
  }
  return missing;
}

function valuesEqual(wanted: unknown, actual: unknown): boolean {
  if (wanted !== null && typeof wanted === "object") return JSON.stringify(wanted) === JSON.stringify(actual);
  if (actual !== null && typeof actual === "object") return false;
  return String(wanted) === String(actual);
}

/** Items of the snapshot payload ({ category: { item: value } }) whose value differs from the device. */
function changedConfigItems(
  payload: Record<string, object>,
  current: Record<string, unknown>,
  original: Record<string, unknown>,
): Record<string, Record<string, unknown>> {
  const changes: Record<string, Record<string, unknown>> = Object.create(null);
  for (const [category, items] of Object.entries(payload)) {
    const wanted = flattenCategory(category, items);
    const live = flattenCategory(category, current[category]);
    const originalItems = flattenCategory(category, original[category]);
    for (const [item, value] of Object.entries(wanted)) {
      // A failed read was stored as { _error }; it is not a device item and is never written.
      if (item === ERROR_ITEM || isFailedRead(value)) continue;
      // A redacted credential was removed from the payload; it is never compared or written.
      if (JSON.stringify(originalItems[item]) !== JSON.stringify(value)) continue;
      if (value === undefined || value === REDACTED_PLACEHOLDER) continue;
      if (!Object.prototype.hasOwnProperty.call(live, item) || !valuesEqual(value, live[item])) {
        (changes[category] ??= Object.create(null) as Record<string, unknown>)[item] = value;
      }
    }
  }
  // Plain objects for callers and the device client; names were validated before any lookup.
  return Object.fromEntries(Object.entries(changes).map(([category, items]) => [category, { ...items }]));
}

function countItems(changes: Record<string, Record<string, unknown>>): number {
  return Object.values(changes).reduce((sum, items) => sum + Object.keys(items).length, 0);
}

function describeWriteFailure(details: unknown): { status?: number; message: string } {
  const d = (details && typeof details === "object" ? details : {}) as Record<string, any>;
  const status = typeof d.status === "number" ? d.status : undefined;
  if (status === 403) {
    return { status, message: "the device refused the write with 403 Forbidden: the network password is missing or wrong" };
  }
  const failedItems = Array.isArray(d.results)
    ? d.results.filter((r: any) => r && r.success === false).map((r: any) => `${r.item}: ${r.error ?? "failed"}`)
    : [];
  const message = failedItems.length > 0
    ? failedItems.join("; ")
    : typeof d.message === "string" ? d.message
    : Array.isArray(d.errors) && d.errors.length > 0 ? d.errors.map(String).join("; ")
    : "write failed";
  return status === undefined ? { message } : { status, message };
}

/** Settings that an earlier machine profile wrote and that were not restored, with the snapshot from before that profile. */
export interface KeptProfile { readonly path: string; readonly applied: Record<string, Record<string, unknown>> }

/**
 * Puts the values from before `kept` into the snapshot for every item that still has the value of that profile, so that a
 * restore of this snapshot does not bring the earlier profile back. An item that was changed or restored since keeps its value.
 */
async function carryOriginals(categories: Record<string, unknown>, kept: KeptProfile): Promise<void> {
  const earlier = await readSnapshotFile(kept.path).catch(() => undefined);
  if (!isPlainObject(earlier?.categories)) return;
  for (const [category, items] of Object.entries(kept.applied)) {
    const saved = { ...flattenCategory(category, categories[category]) };
    const originals = flattenCategory(category, earlier.categories[category]);
    for (const [item, value] of Object.entries(items)) {
      if (originals[item] !== undefined && valuesEqual(value, saved[item])) saved[item] = originals[item];
    }
    categories[category] = saved;
  }
}

/**
 * Writes a versioned snapshot file (mode 0600; a new directory is private to the user, an existing
 * one keeps its mode). `categories` limits the snapshot to those categories. `c64_config restore`
 * and `diff` read the file. An existing file is refused unless `overwrite` is set: it can be the
 * only copy of the original settings.
 */
export async function writeConfigSnapshot(
  client: unknown,
  path: string,
  options: { includeSecretValues?: boolean; categories?: readonly string[]; overwrite?: boolean; kept?: KeptProfile } = {},
) {
  const refuseExisting = () => {
    throw new ToolValidationError(`${path} exists; pass overwrite: true to replace it, or use another path.`, { path: "$.overwrite" });
  };
  // Checked before the device is read; the exclusive write below decides.
  if (!options.overwrite && await fs.lstat(path).then(() => true, () => false)) refuseExisting();
  await fs.mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const c = client as any;
  const [version, info, snapshotData] = await Promise.all([
    c.version(),
    c.info(),
    captureConfigSnapshot(c, {
      includeSecretValues: options.includeSecretValues === true,
      ...(options.categories ? { categories: options.categories } : {}),
    }),
  ]);
  if (!options.categories && Object.keys(snapshotData.categories).length === 0) {
    throw new ToolExecutionError("The device listed no configuration category, so no snapshot was written.");
  }
  if (options.kept) await carryOriginals(snapshotData.categories, options.kept);
  const snapshot = {
    createdAt: new Date().toISOString(),
    version,
    info,
    inventory: snapshotData.inventory,
    categories: snapshotData.categories,
  };
  // The mode applies only when the file is created, so an existing file is tightened as well.
  try {
    await fs.writeFile(path, JSON.stringify(snapshot, null, 2), { encoding: "utf8", mode: 0o600, flag: options.overwrite ? "w" : "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") refuseExisting();
    throw error;
  }
  await fs.chmod(path, 0o600);
  return snapshotData;
}

export const tools: ToolDefinition[] = [
  {
    name: "config_snapshot_and_restore",
    description: "Read all configuration categories and write a versioned snapshot, or restore from a snapshot; supports diff mode.",
    summary: "Snapshot/restore configuration with simple diff reporting.",
    inputSchema: configSnapshotAndRestoreArgsSchema.jsonSchema,
    tags: ["config", "snapshot"],
    async execute(args, ctx) {
      try {
        const parsed = configSnapshotAndRestoreArgsSchema.parse(args ?? {});
        const action = parsed.action as string;
        const platform = ctx.platform?.id ?? getPlatformStatus().id;
        if (action === "restore" && parsed.applyToFlash && platform === "vice") {
          throw new ToolUnsupportedPlatformError("config_save_to_flash", platform, ["c64u", "u2"]);
        }
        const path = resolveHostPath(String(parsed.path), { purpose: action === "snapshot" ? "write" : "read" });

        if (action === "snapshot") {
          const snapshotData = await writeConfigSnapshot(ctx.client, path, {
            includeSecretValues: parsed.includeSecretValues === true,
            overwrite: parsed.overwrite === true,
          });
          const failed = snapshotData.failed;
          return jsonResult({
            path,
            categoryCount: Object.keys(snapshotData.categories).length,
            itemCount: countSnapshotItems(snapshotData),
            ...(failed.length > 0
              ? {
                  partial: true,
                  failedReads: failed,
                  warning: `${failed.length} configuration read(s) failed and are stored as _error; restore and diff cannot use them. Run the snapshot again once the device answers.`,
                }
              : {}),
          }, { success: true, ...(failed.length > 0 ? { partial: true } : {}) });
        }

        if (action === "restore") {
          const snapshot = await readSnapshotFile(path);
          if (!snapshot || typeof snapshot !== "object") {
            throw new ToolValidationError("Invalid snapshot file", { path: "$.path" });
          }
          assertSafeConfigKeys(snapshot.categories);
          let payload: Record<string, object>;
          try {
            payload = stripRedactedSecrets(validateSnapshotCategories(snapshot.categories) as Record<string, object>);
          } catch {
            throw new ToolValidationError("Invalid snapshot file", { path: "$.path" });
          }
          const client = ctx.client as any;
          const current = (await captureConfigSnapshot(client, { includeSecretValues: true, categories: Object.keys(payload) })).categories;
          const changes = changedConfigItems(payload, current, validateSnapshotCategories(snapshot.categories));
          const changedItems = countItems(changes);
          const categories = Object.keys(changes);
          const notRestored = failedSnapshotReads(snapshot.categories);
          const credentialsNotRestored = redactedSnapshotItems(snapshot.categories);
          const outcome = {
            restored: notRestored.length === 0,
            ...(notRestored.length > 0
              ? {
                  partial: true,
                  notRestored,
                  warning: `The snapshot holds no values for ${notRestored.map(({ category, item }) => item === undefined ? category : `${category}/${item}`).join(", ")}, because reading them failed when it was taken. They were not restored.`,
                }
              : {}),
            ...(credentialsNotRestored.length > 0 ? { credentialsNotRestored } : {}),
          };
          const outcomeMetadata = { success: true, ...(notRestored.length > 0 ? { partial: true } : {}) };
          if (categories.length === 0) {
            // Device RAM already matches the snapshot, but flash can still hold older settings.
            if (parsed.applyToFlash) {
              const saved = await client.configSaveToFlash();
              if (!saved.success) {
                throw new ToolExecutionError("Configuration already matched the snapshot, but saving to flash failed", { details: normalizeErrorDetails(saved.details) });
              }
              return jsonResult({ ...outcome, changedItems: 0, categories: 0, savedToFlash: true }, outcomeMetadata);
            }
            return jsonResult({ ...outcome, changedItems: 0, categories: 0 }, outcomeMetadata);
          }
          const failedCategories: Array<{ category: string; status?: number; message: string }> = [];
          let restoredCategories: string[] = categories;
          const batch = await client.configBatchUpdate(changes);
          const writes: unknown[] = [batch.details];
          if (!batch.success) {
            restoredCategories = [];
            for (const category of categories) {
              const single = await client.configBatchUpdate({ [category]: changes[category] });
              writes.push(single.details);
              if (single.success) {
                restoredCategories.push(category);
              } else {
                failedCategories.push({ category, ...describeWriteFailure(single.details) });
              }
            }
          }
          if (failedCategories.length > 0) {
            throw new ToolExecutionError(
              `Configuration restore failed for ${failedCategories.length} of ${categories.length} categories`,
              { details: { restoredCategories, failedCategories, changedItems, ...machineResetInfo(...writes), ...(notRestored.length > 0 ? { notRestored } : {}) } },
            );
          }
          if (parsed.applyToFlash) {
            const saved = await client.configSaveToFlash();
            if (!saved.success) {
              throw new ToolExecutionError("Configuration restored, but saving to flash failed", { details: normalizeErrorDetails(saved.details) });
            }
          }
          return jsonResult({ ...outcome, changedItems, categories: categories.length, restoredCategories, ...machineResetInfo(...writes), ...(parsed.applyToFlash ? { savedToFlash: true } : {}) }, outcomeMetadata);
        }

        const snapshot = await readSnapshotFile(path);
        assertSafeConfigKeys(snapshot.categories ?? {});
        const snapCats = validateSnapshotCategories(snapshot.categories ?? {});
        const current = (await captureConfigSnapshot(ctx.client as any, { includeSecretValues: parsed.includeSecretValues === true, categories: Object.keys(snapCats) })).categories;
        // Item-level diff: only the items that differ, not both whole categories.
        const diff: Record<string, Record<string, { expected: unknown; actual: unknown }>> = Object.create(null);
        const unreadable: string[] = [];
        for (const [cat, snapVal] of Object.entries(snapCats)) {
          const wanted = flattenCategory(cat, snapVal);
          if (ERROR_ITEM in wanted && Object.keys(wanted).length === 1) { unreadable.push(cat); continue; }
          const curVal = current[cat];
          if (curVal === undefined) { diff[cat] = { _category: { expected: "present", actual: "missing on the device" } }; continue; }
          const live = flattenCategory(cat, curVal);
          if (ERROR_ITEM in live && Object.keys(live).length === 1) { unreadable.push(cat); continue; }
          const changed: Record<string, { expected: unknown; actual: unknown }> = {};
          for (const item of new Set([...Object.keys(wanted), ...Object.keys(live)])) {
            if (item === ERROR_ITEM) continue;
            if (isFailedRead(wanted[item]) || isFailedRead(live[item])) { unreadable.push(`${cat}/${item}`); continue; }
            const present = Object.prototype.hasOwnProperty.call(live, item);
            if (!Object.prototype.hasOwnProperty.call(wanted, item) || !present || !valuesEqual(wanted[item], live[item])) {
              changed[item] = { expected: wanted[item], actual: live[item] };
            }
          }
          if (Object.keys(changed).length > 0) diff[cat] = changed;
        }
        return jsonResult({ diff: { ...diff }, ...(unreadable.length > 0 ? { unreadableCategories: unreadable } : {}) }, { success: true, changed: Object.keys(diff).length });
      } catch (error) {
        if (error instanceof ToolError) return toolErrorResult(error);
        return unknownErrorResult(error);
      }
    },
  },
];
