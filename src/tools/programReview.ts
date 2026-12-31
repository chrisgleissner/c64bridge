/** c64_program run_and_check: builds a program, runs it on VICE with an input script and reports what became of it and what was measured. */
import fs from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import { encodeIndexedPng } from "../assets/framePng.js";
import { createDefaultRunDirectory } from "../runArtifacts.js";
import { readHostFile, resolveHostPath } from "../hostPaths.js";
import { buildProject, loadManifest, manifestSegments, projectOfPrg, resolveProjectDir } from "../project/build.js";
import { MANIFEST_FILE } from "../project/manifest.js";
import { codePlace } from "../debugger/flow.js";
import type { ExclusiveMonitorTools } from "../device.js";
import type { ViceClient } from "../vice/viceClient.js";
import { lacksLine, loadsOver, noLineText, noStartText } from "../testing/review/start.js";
import { addLines, reportRun, reportText, sameText, screenLines, shorten, type RunReport } from "../testing/review/report.js";
import { KEYS_AT_ONCE, MOST_SHOTS as MOST_SHOTS_OF_RUN, runForReview, type ReviewRun } from "../testing/review/runVice.js";
import { fromLabelFile } from "../testing/review/labels.js";
import { parseExpression } from "../testing/review/expression.js";
import { parsePilot, Pilot, Watch, type PilotRule } from "../testing/review/pilot.js";
import { bootWithDisk, CaseDisk, type DriveControl } from "../testing/review/caseDisk.js";
import { problemOf, runCases, type CasePlan } from "../testing/review/cases.js";
import { withRunFolder } from "../testing/review/runFolder.js";
import { formatWord, nearestSymbol } from "../testing/crashDiagnosis.js";
import { parseScript, ScriptPlayer, type DiskAction } from "../testing/review/script.js";
import { casesReport, DID_NOT_WAIT, planCases, readDisk, readSteps, type CaseSpec, type DiskSpec, type StepSpec } from "./programCases.js";
import { count } from "../testing/review/measurement.js";
import { different, enlarge, sheet } from "../testing/review/sheet.js";
import { ToolExecutionError, ToolValidationError } from "./errors.js";
import { assembleWithTass } from "../testing/lint/tass.js";
import { assembleSource, doubts } from "./sourceAssembly.js";
import { assemblerHostResolvers, assemblyFailure, readProgramSource } from "./programRunners.js";
import { textResult } from "./responses.js";
import { assembleWithDiagnostics, type ListingEntry } from "./translation/assembler.js";
import { basicToPrgDetailed } from "./translation/basicTokenizer.js";
import { namesByAddress, parseSymbolFile, setProgramImage, setProgramSegments, setViceSymbols, type ProgramSegment } from "./translation/symbolRegistry.js";
import type { ToolExecutionContext, ToolRunResult } from "./types.js";

export interface CheckArgs {
  readonly program?: string;
  readonly path?: string;
  readonly symbolsFile?: string;
  readonly frames?: number;
  readonly script?: readonly StepSpec[];
  readonly disk?: DiskSpec;
  readonly cases?: readonly CaseSpec[];
  readonly pilot?: readonly PilotRule[];
  readonly watch?: readonly string[];
  readonly bothStandards?: boolean;
  /** Left, top, width and height of the part of the pictures that the answer shows enlarged. */
  readonly zoom?: readonly number[];
}

export const CHECK_FRAMES = 500;
export const MOST_CHECK_FRAMES = 20_000;
/** A call answers after this time with what it has checked. */
const MOST_MS = 300_000;
/** Frames that a waitFor may take. */
const PATIENCE = 500;
/** In a case, where a disk may have to be read first: about half a minute on the screen. */
const CASE_PATIENCE = 1500;
/** Pictures of all cases that the answer shows. */
const MOST_SHOTS = 12;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MOST_PRG_BYTES = 0x10002;

interface Built {
  readonly prg: Uint8Array;
  readonly symbols: ReadonlyMap<string, number>;
  readonly segments: readonly ProgramSegment[];
  readonly lines: ReadonlyMap<number, string>;
  /** Which assembler was used, when it was not the built-in one. */
  readonly note?: string;
}

/** Source line by address. The file is named only when the program has more than one. */
export function sourceLines(listing: readonly ListingEntry[], root?: string): Map<number, string> {
  const files = new Set(listing.map(({ file }) => file));
  const lines = new Map<number, string>();
  for (const { file, line, address, byteCount } of listing) {
    const name = path.isAbsolute(file) && root ? path.relative(root, file) : file;
    for (let offset = 0; offset < byteCount; offset += 1) lines.set(address + offset, files.size > 1 ? `${name}:${line}` : `${line}`);
  }
  return lines;
}

/** Warnings of the assembler in the report; lint has all of them. */
const MOST_WARNINGS = 3;

/** Warnings that can mean another program than the author wants, in the report. */
function noteOf(note: string | undefined, warnings: ReadonlyArray<{ readonly place: string; readonly message: string }>): { note?: string } {
  const notes = [
    ...(note ? [note] : []), ...warnings.slice(0, MOST_WARNINGS).map(({ place, message }) => `${place}: ${message.replace(/\.$/, "")}.`),
    ...(warnings.length > MOST_WARNINGS ? [`${warnings.length - MOST_WARNINGS} more warnings: see lint.`] : []),
  ];
  return notes.length > 0 ? { note: notes.join(" ") } : {};
}

async function assemble(text: string, fileName: string | undefined, signal: AbortSignal | undefined): Promise<Built> {
  const result = await assembleSource(text, { ...(fileName ? { fileName } : {}), ...(signal ? { signal } : {}) });
  if (!result.ok || !result.prg) throw assemblyFailure(result);
  return {
    prg: result.prg, symbols: result.symbols ?? new Map(), segments: [], lines: sourceLines(result.listing, fileName && path.dirname(fileName)),
    ...noteOf(result.note, doubts(result).map(({ line, message }) => ({ place: `Line ${line}`, message }))),
  };
}

const basic = (text: string): Built => ({ prg: Uint8Array.from(basicToPrgDetailed(text).prg), symbols: new Map(), segments: [], lines: new Map() });
/** A BASIC listing begins with a line number and a keyword or a variable. */
export const looksLikeBasic = (text: string) => /^\s*\d+\s*[A-Za-z?]/.test(text) && !/^\s*\d+\s*[$%]/.test(text);

async function buildFromProject(directory: string, signal: AbortSignal | undefined): Promise<Built> {
  const root = resolveProjectDir(directory);
  const result = await buildProject(root, signal ? { signal } : {});
  if (!result.ok || !result.prgPath) {
    const errors = [
      ...result.diagnostics.filter(({ severity }) => severity === "error").map(({ file, line, message }) => `${file}:${line} ${message}`),
      ...result.memoryMap.findings.filter(({ severity }) => severity === "error").map(({ message }) => message),
      ...result.memoryMap.overlaps.map((overlap) => `Segments overlap: ${JSON.stringify(overlap)}`),
    ];
    throw new ToolValidationError(`The build failed:\n${errors.slice(0, 10).join("\n") || "see c64_project build"}`, { path: "$.path" });
  }
  const manifest = await loadManifest(root);
  const symbols = result.labelsPath ? parseSymbolFile(await readFile(result.labelsPath, "utf8")) : new Map<string, number>();
  const warnings = doubts({ diagnostics: result.diagnostics.map((diagnostic) => ({ ...diagnostic, text: "" })), assembler: result.diagnostics.some(({ tool }) => tool === "64tass") ? "64tass" : "builtin" });
  return {
    prg: await readFile(result.prgPath), symbols, segments: manifestSegments(manifest), lines: await projectLines(root, manifest, signal),
    ...noteOf(undefined, warnings.map(({ file, line, message }) => ({ place: line > 0 ? `${file}:${line}` : file, message }))),
  };
}

/** The built-in assembler and 64tass give the address of each source line; without it the report has labels. */
async function projectLines(root: string, manifest: Awaited<ReturnType<typeof loadManifest>>, signal: AbortSignal | undefined): Promise<Map<number, string>> {
  const file = path.join(root, manifest.entry);
  if (manifest.toolchain.kind === "64tass") {
    const result = await assembleWithTass({ file, project: { dir: root, manifest } }, tmpdir(), signal);
    return result?.ok ? sourceLines(result.listing, root) : new Map();
  }
  if (manifest.toolchain.kind !== "builtin") return new Map();
  const loadAddress = manifest.toolchain.options?.loadAddress;
  const text = await readFile(file, "utf8");
  const result = assembleWithDiagnostics(text, {
    ...assemblerHostResolvers, fileName: file, ...(typeof loadAddress === "number" ? { loadAddress } : {}),
    ...(manifest.segments.length > 0 ? { segments: Object.fromEntries(manifest.segments.map(({ name, start, end }) => [name, { start, end }])) } : {}),
  });
  // The project was built, so another assembler took over a source that the built-in one rejects.
  return sourceLines((result.ok ? result : await assembleSource(text, { fileName: file, ...(signal ? { signal } : {}) })).listing, root);
}

/** Builds what `program` or `path` holds: a project directory, a PRG, a BASIC listing or assembly source. */
export async function buildForCheck(args: CheckArgs, signal?: AbortSignal): Promise<Built> {
  if (args.path !== undefined && args.program === undefined) {
    // As for c64_project: only a path with this purpose may be a directory.
    const file = resolveHostPath(args.path, { purpose: "write" });
    const isDirectory = fs.existsSync(file) && fs.statSync(file).isDirectory();
    if (isDirectory || path.basename(file) === MANIFEST_FILE) return await buildFromProject(isDirectory ? file : path.dirname(file), signal);
    if (/\.prg$/i.test(file)) {
      const prg = await readHostFile(resolveHostPath(args.path, { purpose: "read" }), { maxBytes: MOST_PRG_BYTES });
      if (prg.length < 3) throw new ToolValidationError(`${args.path} is shorter than 3 bytes.`, { path: "$.path" });
      const project = args.symbolsFile === undefined ? await projectOfPrg(file) : undefined;
      const symbols = args.symbolsFile === undefined ? project?.labels : parseSymbolFile((await readHostFile(resolveHostPath(args.symbolsFile, { purpose: "read" }), { maxBytes: MAX_FILE_BYTES })).toString("utf8"));
      if (args.symbolsFile !== undefined) fromLabelFile.add(symbols!);
      return { prg, symbols: symbols ?? new Map(), segments: project?.segments ?? [], lines: new Map() };
    }
  }
  const { text, fileName } = await readProgramSource({ ...(args.program === undefined ? {} : { program: args.program }), ...(args.path === undefined ? {} : { path: args.path }) });
  return /\.bas$/i.test(fileName ?? "") || looksLikeBasic(text) ? basic(text) : await assemble(text, fileName, signal);
}

/** So much more often, per frame, a loop or an interrupt must come round on one standard before it is named. */
const DIFFERENT = 1.1;
const ENOUGH = 20;
const MOST_ONLY = 2;

/** What became of the program on the other video standard, and what was measured differently there. */
export function otherStandard(first: RunReport, second: RunReport, name: string): string[] {
  const other = name === "PAL" ? "NTSC" : "PAL";
  const known = new Set([...first.faults, ...first.seen].map(sameText));
  const only = (texts: readonly string[]) => texts.filter((text) => !known.has(sameText(text)));
  const [faults, seen] = [only(second.faults), only(second.seen)];
  const more = faults.length + seen.length - Math.min(MOST_ONLY, faults.length) - Math.min(MOST_ONLY, seen.length);
  return [
    second.summary, ...faults.slice(0, MOST_ONLY).map((text) => `Fault on ${name}: ${shorten(text, 240)}`), ...rates(first, second, name, other),
    ...seen.slice(0, MOST_ONLY).map((text) => `Only on ${name}, may be wanted: ${shorten(text, 240)}`), ...(more > 0 ? [`And ${more} more only on ${name}.`] : []),
    ...(second.screen === first.screen ? [] : screenLines(second, ` on ${name}`)),
  ];
}

/** Loops and interrupts that come round more often on one of the standards. */
function rates({ activity: first }: RunReport, { activity: second }: RunReport, name: string, other: string): string[] {
  if (!first || !second || first.frames === 0 || second.frames === 0) return [];
  for (const [kind, what] of [["loop", "Main loop"], ["handler", "Interrupt"]] as const) {
    const [here, there] = [second[kind]?.passes ?? 0, first[kind]?.passes ?? 0];
    const [rate, rateThere] = [here / second.frames, there / first.frames];
    const place = (first[kind] ?? second[kind])?.place;
    if (Math.max(here, there) < ENOUGH || Math.max(rate, rateThere) < Math.min(rate, rateThere) * DIFFERENT) continue;
    const often = (value: number, passes: number) => (value > 0 && value < 0.1 ? `${passes} times in all` : `${value.toFixed(1)}`);
    // Little work is not the reason: then a timer gives the rhythm.
    const work = first.loop && second.loop && kind === "loop" && Math.max(first.loop.work, second.loop.work) > Math.min(first.frameCycles, second.frameCycles) / 2 ? ` Its usual pass takes ${count(second.loop.work)} cycles; a frame has ${count(first.frameCycles)} and ${count(second.frameCycles)}.` : "";
    return [`${what} ${place}, passes per frame: ${often(rateThere, there)} on ${other}, ${often(rate, here)} on ${name}.${work}`];
  }
  return [];
}

/** What the rules and the watched values show differently on the other standard. */
export function otherPlay(first: Pick<Checked, "pilot" | "watch">, second: Pick<Checked, "pilot" | "watch">, name: string): string[] {
  const watched = second.watch?.summary();
  const unused = second.pilot?.unused;
  return [
    ...(watched !== undefined && watched !== first.watch?.summary() ? [`Watched on ${name}: ${watched}.`] : []),
    ...(second.pilot && unused !== first.pilot?.unused ? [`Pilot rules never used on ${name}: ${unused ?? "none"}.`] : []),
  ];
}

async function snapshotOf(client: ViceClient): Promise<Uint8Array> {
  const directory = await mkdtemp(path.join(tmpdir(), "c64bridge-check-"));
  try {
    const file = path.join(directory, "state.vsf");
    await client.dumpSnapshot(file);
    return await readFile(file);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const STANDARD = "MachineVideoStandard";
/** With fewer processors two emulators at once take longer than one after the other. */
const CORES_FOR_TWO = 4;

interface Checked { readonly result: ReviewRun; readonly report: RunReport; readonly pilot?: Pilot; readonly watch?: Watch; readonly changes?: string; readonly early: readonly number[] }

export async function checkProgram(args: CheckArgs, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  const built = await buildForCheck(args, ctx.signal);
  const names = namesByAddress(built.symbols);
  if (args.cases) return await checkCases(args, args.cases, built, ctx);
  const drive = await readDisk(args.disk, "$.disk");
  if (drive.from !== undefined) throw new ToolValidationError("from names a case: use it in cases", { path: "$.disk.from" });
  const steps = parseScript(await readSteps(args.script ?? [], "$.script", drive), built.symbols);
  const withDisk = args.disk !== undefined || steps.some(({ disk }) => disk !== undefined);
  const rules = parsePilot(args.pilot ?? [], built.symbols);
  const watched = (args.watch ?? []).map((source, index) => parseExpression(source, built.symbols, `$.watch[${index}]`));
  const frames = args.frames ?? CHECK_FRAMES;
  const here = await ctx.client.viceRunsHere();
  const progress = [0, 0];
  const runs = args.bothStandards ? 2 : 1;
  // After a short boot VICE does not type yet, and the keys must fit into the buffer of the KERNAL.
  const shortBoot = [...args.script ?? [], ...args.pilot ?? []].every(({ key = "" }) => key.length <= KEYS_AT_ONCE);
  const run = async (client: ViceClient, tools: ExclusiveMonitorTools, { index = 0 } = {}): Promise<Checked> => {
    if (withDisk) return await onDisk(client, tools, async (disk) => {
      await disk.start(drive.disk, drive.state);
      return await play(client, tools, { index, changeDisk: (action) => disk.change(action) });
    });
    return await play(client, tools, { index });
  };
  const play = async (client: ViceClient, tools: ExclusiveMonitorTools, { index, changeDisk }: { readonly index: number; readonly changeDisk?: (action: DiskAction) => Promise<void> }): Promise<Checked> => {
    const boot = () => tools.bootToBasic({ shortBoot });
    const bootToBasic = withDisk ? bootWithDisk(boot, client) : boot;
    const player = new ScriptPlayer(steps, PATIENCE);
    const pilot = rules.length > 0 ? new Pilot(rules) : undefined;
    const watch = watched.length > 0 ? new Watch(watched) : undefined;
    const result = await runForReview(client, {
      prg: built.prg, frames, mostMs: MOST_MS, player, bootToBasic, symbols: names, segments: built.segments, ...(ctx.signal ? { signal: ctx.signal } : {}), ...(here ? { snapshot: () => snapshotOf(client) } : {}),
      ...(changeDisk ? { changeDisk } : {}), ...(pilot ? { pilot } : {}), ...(watch ? { onFrame: (frame: number, byte: (address: number) => number) => watch.frame({ frame, byte }) } : {}),
      onProgress: (frame) => { progress[index] = Math.min(frame, frames); ctx.reportProgress?.(progress[0]! + progress[1]!, runs * frames, `frame ${frame}`); },
    }).catch((error: unknown) => {
      const text = problemOf(error, "run");
      throw error instanceof Error && error.message === text ? error : new ToolExecutionError(text, { cause: error });
    });
    progress[index] = frames;
    return { result, early: player.early, report: judge(result, player, names, built.lines, frames), ...(pilot ? { pilot } : {}), ...(watch ? { watch } : {}) };
  };
  const parallel = here && availableParallelism() >= CORES_FOR_TWO;
  // The disk of the caller's own machine stays where it is.
  const open = <T>(fn: (client: ViceClient, tools: ExclusiveMonitorTools) => Promise<T>) => withDisk ? ctx.client.viceSecondEmulator({ changesDisks: true }, fn) : ctx.client.viceExclusiveMonitor(fn);
  const reason = (error: unknown) => `not checked: ${error instanceof Error ? error.message : String(error)}`;
  type Both = { readonly first: Checked; readonly second?: Checked & { readonly name: string }; readonly missing?: string; readonly other?: number };
  /** The other standard in an emulator of its own. */
  const beside = (other: number) => ctx.client.viceSecondEmulator({ ...(withDisk ? { changesDisks: true } : {}), args: [other === 2 ? "-ntsc" : "-pal"] }, (copy, its) => run(copy, its, { index: 1 }));
  const both = await open(async (client, tools): Promise<Both> => {
    if (!withDisk) {
      setViceSymbols(built.symbols.entries());
      setProgramSegments(built.segments);
    }
    if (!args.bothStandards) return { first: await run(client, tools) };
    const standard = Number((await client.resourceGet(STANDARD)).value);
    const other = standard === 2 ? 1 : 2;
    const name = other === 2 ? "NTSC" : "PAL";
    if (parallel) {
      const [first, second] = await Promise.allSettled([run(client, tools), beside(other)]);
      if (first.status === "rejected") throw first.reason;
      ctx.signal?.throwIfAborted();
      if (second.status === "rejected") return { first: first.value, missing: `${name}: ${reason(second.reason)}` };
      return { first: first.value, second: { ...second.value, name } };
    }
    // An emulator for one disk run is stopped after it; the other standard gets the next one.
    if (withDisk) return { first: await run(client, tools), other };
    // The other standard comes first, so that the program goes on in the machine that was set up.
    let second: Checked | undefined;
    let missing: string | undefined;
    try {
      await client.resourceSet(STANDARD, other);
      second = await run(client, tools, { index: 1 });
    } catch (error) {
      ctx.signal?.throwIfAborted();
      missing = `${name}: ${reason(error)}`;
    } finally {
      await client.resourceSet(STANDARD, standard);
    }
    return { first: await run(client, tools), ...(second ? { second: { ...second, name } } : {}), ...(missing === undefined ? {} : { missing }) };
  });
  const { first } = both;
  let { second, missing } = both;
  if (both.other !== undefined) {
    const name = both.other === 2 ? "NTSC" : "PAL";
    try { second = { ...await beside(both.other), name }; } catch (error) {
      ctx.signal?.throwIfAborted();
      missing = `${name}: ${reason(error)}`;
    }
  }
  if (!withDisk) setProgramImage(first.result.image);
  const pictures = different(first.result.pictures);
  const same = first.result.pictures.filter((picture) => picture.asked && !pictures.includes(picture)).map(({ label }) => label);
  const extra = [
    ...(built.note === undefined ? [] : [built.note]),
    ...(first.pilot ? [first.pilot.summary()] : []),
    ...([...rules.map(({ when }) => when), ...watched].some((expression) => expression?.besideLabel) ? ["frame is the number of the frame here; the label of the program is @frame."] : []),
    ...(first.watch ? [`Watched: ${first.watch.summary()}.`] : []),
    ...(first.early.length > 0 ? [`${DID_NOT_WAIT}: script step ${first.early.join(", ")}.`] : []),
    ...(first.changes === undefined ? [] : [`Disk: ${first.changes}.`]),
    ...(missing === undefined ? [] : [missing]),
    ...(second ? [...otherStandard(first.report, second.report, second.name), ...otherPlay(first, second, second.name)] : []),
    ...(first.result.missed.length > 0 ? [`Pictures not taken, because a run takes at most ${MOST_SHOTS_OF_RUN}: ${first.result.missed.join(", ")}.`] : []),
    ...(same.length > 0 ? [`Not shown, because the next picture is the same: ${same.join(", ")}.`] : []),
    ...(pictures.length > 0 ? [await savePictures(pictures)] : []),
  ];
  const text = reportText(first.report, extra, args.path === undefined ? new Set() : knownTexts(args.path));
  const result = textResult(text);
  if (pictures.length === 0) return result;
  return { ...result, content: [...result.content, await image(pictures.map(({ picture }) => args.zoom ? enlarge(picture, args.zoom) : picture))] };
}

/** Runs `fn` with a drive of its own and reads afterwards what the program has written. */
const onDisk = (client: ViceClient, tools: ExclusiveMonitorTools, fn: (disk: CaseDisk) => Promise<Checked>): Promise<Checked> => withRunFolder(async (directory) => {
  const drive: DriveControl = { resourceGet: (name) => client.resourceGet(name), resourceSet: (name, value) => client.resourceSet(name, value), attachDisk: tools.attachDisk! };
  const disk = new CaseDisk(drive, directory);
  let checked: Checked;
  try {
    checked = await fn(disk);
  } catch (error) {
    // The connection may be gone; what ended the run is the message.
    await disk.finish().catch(() => {});
    throw error;
  }
  // A 1541 turns its motor until about a second after the last access.
  const works = disk.has1541 && ((await client.memGetBank(0x1c00, 0x1c00, 0, 1))[0]! & 4) !== 0;
  await disk.finish();
  const changes = disk.changes();
  return { ...checked, ...(changes === undefined ? {} : { changes: `${changes}${works ? "; the drive was still at work when the run ended" : ""}` }) };
});

/** How the answers name an address of the program. What the CPU executes is no variable, so a constant such as `lives = $02` names no place in the code. */
export function namesOf({ symbols, lines }: Built) {
  const names = namesByAddress(symbols);
  const lineOf = (address: number) => lines.get(address);
  const place = (address: number) => addLines(codePlace(address, names), lineOf);
  return { names, lineOf, place };
}

/** More emulators at once do not make a call faster on a busy computer. */
const MOST_EMULATORS = 8;

async function checkCases(args: CheckArgs, cases: readonly CaseSpec[], built: Built, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  for (const name of ["script", "pilot", "watch", "frames"] as const) {
    if (args[name] !== undefined) throw new ToolValidationError(`${name} belongs into a call without cases${name === "script" ? ", or into each case" : ""}`, { path: `$.${name}` });
  }
  const plans: CasePlan[] = await planCases(cases, { disk: args.disk, symbols: built.symbols, standards: args.bothStandards ? [1, 2] : [1] });
  const emulators = Math.min(plans.length, availableParallelism(), MOST_EMULATORS);
  const began = Date.now();
  const { names, ...shown } = namesOf(built);
  const results = await runCases(plans, (fn) => ctx.client.viceSecondEmulator({ changesDisks: true }, (client, tools) => fn(client, {
    ...(tools.attachDisk ? { attachDisk: tools.attachDisk } : {}), bootToBasic: () => tools.bootToBasic({ shortBoot: true }),
  })), {
    prg: built.prg, patience: CASE_PATIENCE, symbols: names, ...shown, size: emulators, mostMs: MOST_MS, ...(ctx.signal ? { signal: ctx.signal } : {}),
    onDone: (done) => ctx.reportProgress?.(done, plans.length, `${done} of ${plans.length} cases`),
  });
  const shots = results.flatMap((result) => result.shots);
  const text = [casesReport(results, { emulators, seconds: Math.round((Date.now() - began) / 1000) }), ...(built.note === undefined ? [] : [built.note]), ...(shots.length > 0 ? [await savePictures(shots)] : [])].join("\n");
  const result = textResult(text);
  return shots.length === 0 ? result : { ...result, content: [...result.content, await image(shots.slice(0, MOST_SHOTS).map(({ picture }) => args.zoom ? enlarge(picture, args.zoom) : picture))] };
}

/** What earlier calls have explained, by the path of the program. Two sources given as text may be two programs. */
const explained = new Map<string, Set<string>>();
function knownTexts(program: string): Set<string> {
  const known = explained.get(program) ?? new Set<string>();
  explained.delete(program);
  explained.set(program, known);
  if (explained.size > 50) explained.delete(explained.keys().next().value!);
  return known;
}

/** Writes each picture at full size; the names of the files have the frame and what is shown. */
export async function savePictures(pictures: ReviewRun["pictures"]): Promise<string> {
  const directory = await createDefaultRunDirectory("check");
  const taken = new Set<string>();
  const names = await Promise.all(pictures.map(async ({ frame, label, picture: { width, height, pixels } }) => {
    const base = `${frame}-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "picture"}`;
    let name = `${base}.png`;
    for (let number = 2; taken.has(name); number += 1) name = `${base}-${number}.png`;
    taken.add(name);
    await writeFile(path.join(directory, name), await encodeIndexedPng(width, height, pixels));
    return name;
  }));
  return `Pictures (${names.length > MOST_SHOTS ? `the first ${MOST_SHOTS} are ` : ""}shown in this order; files in ${directory}): ${names.join(", ")}.`;
}

/** Why the program did not start, if so. RUN takes machine code at $0801 for a BASIC line and executes none of it. */
function startFault({ replay, image, noStart }: ReviewRun, symbols: ReadonlyMap<number, string>): string | undefined {
  if (noStart) return noStartText(noStart, image, symbols);
  const { address, bytes } = image;
  const unstarted = replay.completed > 0 && lacksLine(image) && !replay.ran(address, address + bytes.length);
  return unstarted ? noLineText(image, symbols) : undefined;
}

export function judge(run: ReviewRun, player: ScriptPlayer, symbols: ReadonlyMap<number, string>, lines: ReadonlyMap<number, string>, frames: number): RunReport {
  const { replay, diagnoses, pictures, late, image, faults, played } = run;
  const [noStart, loads] = [startFault(run, symbols), loadsOver(image)];
  return reportRun({
    ...(noStart === undefined ? {} : { noStart }), ...(loads === undefined ? {} : { loads }),
    ...(played === undefined ? {} : { played }), replay, diagnoses, pictures, symbols, failures: [...faults, ...player.failures], expectations: player.expectations + faults.length, remaining: player.remaining,
    ...(late ? { cut: `not ${frames.toLocaleString("en-US")}, because the call took ${MOST_MS / 1000} s` } : {}),
    ...(lines.size > 0 ? { lineOf: (address: number) => lines.get(address) } : {}),
  });
}

export async function image(pictures: ReadonlyArray<ReviewRun["pictures"][number]["picture"]>) {
  const { width, height, data } = sheet(pictures);
  const { Jimp } = await import("jimp");
  const png = await new Jimp({ width, height, data: Buffer.from(data.buffer, data.byteOffset, data.length) }).getBuffer("image/png");
  if (png.length === 0) throw new ToolExecutionError("The pictures could not be written as PNG.");
  return { type: "image" as const, data: Buffer.from(png).toString("base64"), mimeType: "image/png" };
}
