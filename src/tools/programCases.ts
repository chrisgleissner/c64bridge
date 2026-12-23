/** The cases of c64_program run_and_check: what a call describes, and the report. */
import path from "node:path";
import { buildD64, fillDirectory, imageProblem, leaveBlocks } from "../disk/cbmDisk.js";
import { DISK_IMAGE_MAX_READ_BYTES, resolveHostPath } from "../hostPaths.js";
import { writeSessionArtifact } from "../runArtifacts.js";
import { expects, type CasePlan, type CaseResult, type FileTest } from "../testing/review/cases.js";
import { readsToo, type DiskState } from "../testing/review/caseDisk.js";
import { DISK_ACTIONS, parseScript, type DiskAction, type DiskImage, type ScriptStep } from "../testing/review/script.js";
import { readInput, readSourceFiles, valid } from "./diskFiles.js";
import { ToolValidationError } from "./errors.js";
import { expandPetsciiTokens } from "./keyText.js";

export const DISK_STATES = ["write protected", "full", "directory full", "no disk", "drive off"] as const;

/** A file for a disk: a path on this host, or its content as text or hex digits. */
export type DiskFileSpec = string | { readonly path?: string; readonly name?: string; readonly type?: string; readonly text?: string; readonly hex?: string };
export type DiskSpec = string | {
  readonly image?: string;
  readonly files?: readonly DiskFileSpec[];
  /** The name of an earlier case, whose disk this one goes on with. */
  readonly from?: string;
  readonly state?: string;
  /** Blocks that are free, for a disk that becomes full while the program writes. */
  readonly free?: number;
};
/** A step as the caller writes it: its disk may be another one. */
export type StepSpec = Omit<ScriptStep, "disk"> & { readonly disk?: DiskSpec };
export interface CaseSpec {
  readonly name?: string;
  readonly script?: readonly StepSpec[];
  readonly disk?: DiskSpec;
  /** The files of the disk at the end: true (present), false (absent) or a text that the file has. */
  readonly expectFiles?: Readonly<Record<string, unknown>>;
  readonly standard?: string;
}

export interface RunDisk { readonly disk?: DiskImage; readonly from?: string; readonly state: DiskState; readonly prepare?: (disk: DiskImage) => DiskImage }

const IMAGE = /\.(d64|g64|d71|g71|d81)$/i;
const bad = (path: string, message: string): never => { throw new ToolValidationError(message, { path }); };

let disks = 0;
/** Two disks with one identifier look like the same disk to the drive. */
const nextId = () => { disks += 1; return `${"ABCDEFGHIJKLMNOPQRSTUVWXYZ"[Math.floor(disks / 36) % 26]}${(disks % 36).toString(36).toUpperCase()}`; };

async function fileOf(spec: DiskFileSpec, argument: string) {
  const { path: source, name, type = "seq", text, hex } = typeof spec === "string" ? { path: spec } as Exclude<DiskFileSpec, string> : spec;
  if (source !== undefined) {
    if (text !== undefined || hex !== undefined) bad(argument, "use one of path, text and hex");
    const type = typeof spec === "string" ? undefined : spec.type;
    const file = resolveHostPath(source, { purpose: "read" });
    return (await readSourceFiles([{ path: file, ...(name === undefined ? {} : { name }), ...(type === undefined ? {} : { type }) }], argument)).files[0]!;
  }
  if (name === undefined || (text === undefined) === (hex === undefined)) return bad(argument, "a file needs a path, or a name and its content as text or hex");
  const digits = hex?.replace(/[\s,$]/g, "") ?? "";
  if (hex !== undefined && (digits.length % 2 === 1 || !/^[0-9a-f]+$/i.test(digits))) bad(`${argument}.hex`, "hex needs two digits for each byte");
  return { name, type: type.toUpperCase() as "SEQ", bytes: hex === undefined ? Buffer.from(expandPetsciiTokens(text!, `${argument}.text`), "latin1") : Buffer.from(digits, "hex") };
}

/** Reads what `disk` names, so that a mistake is reported before VICE starts. */
export async function readDisk(spec: DiskSpec | undefined, argument: string): Promise<RunDisk> {
  // A formatted disk without files, so that a program can save.
  if (spec === undefined) return await readDisk({ files: [] }, argument);
  if (typeof spec === "string" && (DISK_STATES as readonly string[]).includes(spec)) return await readDisk({ state: spec }, argument);
  const { image, files, from, state, free } = typeof spec === "string" ? { image: spec } as Exclude<DiskSpec, string> : spec;
  if ([image, files, from].filter((value) => value !== undefined).length > 1) bad(argument, "use one of image, files and from");
  let disk: DiskImage | undefined;
  if (image !== undefined) {
    if (!IMAGE.test(image)) bad(argument, `"${image}" is no disk image (.d64, .g64, .d71, .g71 or .d81)`);
    const file = resolveHostPath(image, { purpose: "read", maxBytes: DISK_IMAGE_MAX_READ_BYTES });
    const bytes = await readInput(file, DISK_IMAGE_MAX_READ_BYTES, argument);
    const problem = imageProblem(bytes, image);
    if (problem !== undefined) bad(argument, `"${path.basename(image)}" is damaged: ${problem}`);
    disk = { name: path.basename(image), bytes, extension: path.extname(image).toLowerCase() };
  } else if (from === undefined && (state !== "no disk" || files !== undefined)) {
    const list = await Promise.all((files ?? []).map((file, index) => fileOf(file, `${argument}.files[${index}]`)));
    disk = { name: "disk", bytes: valid(`${argument}.files`, () => buildD64({ title: "DISK", id: nextId(), files: list })), extension: ".d64" };
  }
  const changes = [...(state === "directory full" ? [fillDirectory] : []), ...(state === "full" || free !== undefined ? [(bytes: Buffer) => leaveBlocks(bytes, free ?? 0)] : [])];
  const prepare = (before: DiskImage): DiskImage => {
    const bytes = Buffer.from(before.bytes);
    valid(argument, () => { for (const change of changes) change(bytes); });
    return { ...before, bytes };
  };
  if (disk && changes.length > 0) disk = prepare(disk);
  return {
    ...(disk ? { disk } : {}), ...(from === undefined ? {} : { from, ...(changes.length > 0 ? { prepare } : {}) }),
    state: { protected: state === "write protected", removed: state === "no disk", off: state === "drive off" },
  };
}

/** The steps with their disks read. `drive` is what the run starts with. */
export async function readSteps(steps: readonly StepSpec[], argument: string, drive: Pick<RunDisk, "disk" | "from">): Promise<ScriptStep[]> {
  const known = new Map<string, DiskImage>();
  return await Promise.all(steps.map(async ({ disk, ...step }, index): Promise<ScriptStep> => {
    if (disk === undefined) return step;
    if (disk === "insert" && !drive.disk && drive.from === undefined) bad(`${argument}[${index}].disk`, 'there is no disk to insert: start with disk: {state: "no disk", files: []}, or name another disk here');
    if (typeof disk === "string" && (DISK_ACTIONS as readonly string[]).includes(disk)) return { ...step, disk: disk as DiskAction };
    const place = `${argument}[${index}].disk`;
    if (typeof disk === "string" && !IMAGE.test(disk)) bad(place, `"${disk}" is not ${DISK_ACTIONS.join(", ")} or a disk image`);
    const read = await readDisk(disk, place);
    if (!read.disk) return bad(place, "another disk needs image or files");
    if (read.state.removed || read.state.off) return bad(`${place}.state`, `a step takes the disk out with disk: "remove", and switches the drive off with disk: "off"`);
    if (drive.from === undefined && !readsToo(drive.disk, read.disk)) return bad(place, "the drive cannot read this kind of image, because a step does not change the drive: start with a disk of this kind");
    // The same disk again is the one with what the program has written since.
    const same = known.get(JSON.stringify(disk)) ?? { ...read.disk, ...(read.state.protected ? { protected: true } : {}), name: typeof disk === "string" ? path.basename(disk) : "the other disk" };
    known.set(JSON.stringify(disk), same);
    return { ...step, disk: same };
  }));
}

function fileTests(files: Readonly<Record<string, unknown>>, argument: string): FileTest[] {
  return Object.entries(files).map(([name, wanted]) => typeof wanted === "boolean" || typeof wanted === "string" ? [name, wanted] : bad(`${argument}.${name}`, "must be true (present), false (absent) or a text that the file has"));
}

export async function planCases(cases: readonly CaseSpec[], { disk, symbols, standards }: { readonly disk?: DiskSpec | undefined; readonly symbols: ReadonlyMap<string, number>; readonly standards: readonly number[] }): Promise<CasePlan[]> {
  const names = cases.map(({ name }, index) => name ?? `case ${index + 1}`);
  const plans: CasePlan[] = [];
  for (const [index, spec] of cases.entries()) {
    const argument = `$.cases[${index}]`;
    const name = names[index]!;
    if (names.indexOf(name) !== index) bad(`${argument}.name`, `two cases have the name "${name}"`);
    const { from, ...own } = await readDisk(spec.disk ?? disk, spec.disk === undefined ? "$.disk" : `${argument}.disk`);
    if (from !== undefined && !names.slice(0, index).includes(from)) bad(`${argument}.disk.from`, `"${from}" is not the name of an earlier case`);
    const steps = parseScript(await readSteps(spec.script ?? [], `${argument}.script`, { ...own, ...(from === undefined ? {} : { from }) }), symbols, { keysWait: true, at: `${argument}.script` });
    const files = fileTests(spec.expectFiles ?? {}, `${argument}.expectFiles`);
    const wanted = spec.standard === undefined ? standards : [spec.standard === "ntsc" ? 2 : 1];
    for (const standard of wanted) plans.push({ name, steps, ...own, ...(from === undefined ? {} : { from }), files, standard });
  }
  for (const [index, { name, from, standard }] of plans.entries()) {
    if (from !== undefined && !plans.slice(0, index).some((plan) => plan.name === from && plan.standard === standard)) bad("$.cases", `case "${name}" goes on with the disk of "${from}", which runs on another standard only`);
  }
  return plans;
}

/** A text of an earlier output lets the script go on too soon. */
export const DID_NOT_WAIT = "Did not wait, because the text of waitFor was on the screen before the input (with `after` it counts only later)";
const LONGEST_REPORT = 2400;
const clip = (text: string, length: number) => text.length > length ? `${text.slice(0, length - 3)}...` : text;
const standardName = (standard: number | undefined) => standard === 2 ? "NTSC" : "PAL";

/** The rows of the screen that have something, with their number. */
function rows(screen: string): string[] {
  return screen.split("\n").flatMap((row, index) => row.trim() === "" ? [] : [`${String(index).padStart(2)}|${row.trimEnd()}`]);
}

/**
 * One line for a case that passed, the step, the reason and the screen for one that failed, in about 2,400 characters. What
 * does not fit goes to a file.
 */
export function casesReport(results: readonly CaseResult[], { emulators, seconds }: { readonly emulators: number; readonly seconds: number }): string {
  const standards = new Set(results.map(({ plan }) => plan.standard));
  const failed = results.filter(({ failures }) => failures.length > 0);
  // A program that never runs fails in each case for the same reason, which stands once.
  const unstarted = failed.filter(({ noStart }) => noStart);
  const told = failed.filter((result) => !result.noStart || result === unstarted[0]);
  // A case without an expectation only shows that the program does not crash.
  const idle = results.filter(({ plan, failures }) => failures.length === 0 && !expects(plan)).length;
  const passes = results.length - failed.length - idle;
  const outcome = passes === results.length ? "all passed" : [...(passes > 0 ? [`${passes} passed`] : []), ...(failed.length > 0 ? [`${failed.length} failed`] : []), ...(idle > 0 ? [`${idle} only ran, without an expectation`] : [])].join(", ");
  const label = ({ plan }: CaseResult) => standards.size > 1 ? `${plan.name} (${standardName(plan.standard)})` : plan.name;
  const head = `${results.length} case${results.length === 1 ? "" : "s"} (${[...standards].map(standardName).join(" and ")}, ${emulators} VICE, ${seconds} s): ${outcome}.`;
  // A case that passed on both standards with the same result takes one line.
  const passed = new Map<string, string>();
  const width = Math.max(30, Math.min(160, Math.floor(LONGEST_REPORT / 2 / results.length)));
  let whole = true;
  for (const result of results) {
    if (result.failures.length > 0) continue;
    const done = expects(result.plan) ? `ok ${result.plan.name}` : `ran ${result.plan.name}, ${result.frames} frames without a crash`;
    const text = `${done}${result.returned === undefined ? "" : `, back in BASIC ${result.returned}`}${result.changes === undefined || result.changes === "disk unchanged" ? "" : `: ${clip(result.changes, width)}`}`;
    if ((result.changes?.length ?? 0) > width) whole = false;
    const twin = results.some((other) => other !== result && other.plan.name === result.plan.name);
    passed.set(text, twin ? [passed.get(text), standardName(result.plan.standard)].filter((name) => name !== undefined).join(", ") : "");
  }
  const lines = [...passed].map(([text, names]) => `${text}${names === "" || names.includes(",") ? "" : ` (${names})`}`);
  const reasons = told.map((result) => `FAILED ${result.noStart ? clip(unstarted.map(label).join(", "), 200) : label(result)}, ${result.failures.join("; ").replace(/[^.]$/, "$&.")}${result.early?.length ? ` Step ${result.early.join(", ")} did not wait: its text was on the screen before the input.` : ""}${result.changes === undefined ? "" : ` Disk: ${result.changes}.`}`);
  let room = LONGEST_REPORT - head.length - lines.join("\n").length - reasons.reduce((sum, reason) => sum + Math.min(reason.length, 420) + 2, 0);
  const details = told.map((result, index) => {
    const screen = rows(result.screen ?? "");
    const share = Math.floor(room / (told.length - index));
    const shown: string[] = [];
    let used = 0;
    for (const row of screen) { if (used + row.length + 1 > share) break; shown.push(row); used += row.length + 1; }
    room -= used;
    if (shown.length < screen.length || reasons[index]!.length > 420) whole = false;
    return [clip(reasons[index]!, 420), ...(result.screen !== undefined && screen.length === 0 ? ["The screen shows no text."] : shown)].join("\n");
  });
  const file = whole ? undefined : writeSessionArtifact("cases.txt", results.map((result) => {
    const index = told.indexOf(result.noStart ? unstarted[0]! : result);
    return index < 0 ? `ok ${label(result)}${result.changes === undefined ? "" : `: ${result.changes}`}` : [reasons[index], ...rows(result.screen ?? "")].join("\n");
  }).join("\n\n"));
  const early = results.flatMap((result) => result.early?.length && result.failures.length === 0 ? [`${label(result)}, step ${result.early.join(", ")}`] : []);
  return [head, ...lines, ...details, ...(early.length > 0 ? [`${DID_NOT_WAIT}: ${clip(early.join("; "), 300)}.`] : []), ...(file === undefined ? [] : [`The complete report: ${file}`])].join("\n");
}
