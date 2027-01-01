/** c64_program run_js: runs a program on VICE with the caller's JavaScript, which looks at it and controls it in every frame. */
import path from "node:path";
import { availableParallelism } from "node:os";
import { readHostFile, resolveHostPath } from "../hostPaths.js";
import { writeSessionArtifact } from "../runArtifacts.js";
import { CodeProcess, type LogLine } from "../testing/code/codeProcess.js";
import { readCode, runCode, type CodeRunResult } from "../testing/code/codeRun.js";
import { differences, size, type Difference } from "../testing/code/logDiff.js";
import type { CaseTools } from "../testing/review/cases.js";
import type { ViceClient } from "../vice/viceClient.js";
import { ToolValidationError } from "./errors.js";
import { readDisk, type DiskSpec } from "./programCases.js";
import { buildForCheck, image, namesOf, savePictures } from "./programReview.js";
import { textResult } from "./responses.js";
import type { ToolExecutionContext, ToolRunResult } from "./types.js";

export interface CodeArgs {
  readonly program?: string;
  readonly path?: string;
  readonly symbolsFile?: string;
  readonly code: string;
  readonly compare?: string;
  readonly disk?: DiskSpec;
  readonly bothStandards?: boolean;
}

const MOST_MS = 300_000;
const MOST_CODE_BYTES = 256 * 1024;
/** Characters of the log in the answer; the file has all of it. */
const LONGEST_LOG = 3_000;
/** Lines of the logs that a comparison shows. */
const MOST_DIFFERENT = 24;
const LONGEST_RESULT = 1_500;

type Built = Awaited<ReturnType<typeof buildForCheck>>;
interface Side { readonly name: string; readonly built: Built; readonly standard?: "PAL" | "NTSC" }
interface Outcome { readonly side: Side; readonly run: CodeRunResult; readonly log: readonly LogLine[]; readonly dropped: number }

const clip = (text: string, length: number) => text.length > length ? `${text.slice(0, length - 3)}...` : text;
const lineText = ({ frame, text }: LogLine) => `${frame}: ${text}`;

export async function runWithCode(args: CodeArgs, ctx: ToolExecutionContext): Promise<ToolRunResult> {
  if (args.compare !== undefined && args.bothStandards) throw new ToolValidationError("use one of compare and bothStandards", { path: "$.bothStandards" });
  const code = await codeOf(args.code);
  const built = await buildForCheck(args, ctx.signal);
  const sides: Side[] = [{ name: args.bothStandards ? "PAL" : "first", built, ...(args.bothStandards ? { standard: "PAL" } : {}) }];
  if (args.bothStandards) sides.push({ name: "NTSC", built, standard: "NTSC" });
  if (args.compare !== undefined) {
    const other = await buildForCheck(/[\r\n]/.test(args.compare) ? { program: args.compare } : { path: args.compare }, ctx.signal);
    const [first, second] = [args.path, args.compare].map((file) => file === undefined || /[\r\n]/.test(file) ? "" : path.basename(file));
    const named = first !== "" && second !== "" && first !== second;
    sides.splice(0, 1, { name: named ? first! : "first", built }, { name: named ? second! : "second", built: other });
  }
  // The drive costs time: without a use of the disk it has none.
  const disk = args.disk !== undefined || /\bdisk\s*\(/.test(code) ? await readDisk(args.disk, "$.disk") : undefined;
  if (disk?.from !== undefined) throw new ToolValidationError("from names a case of run_and_check", { path: "$.disk.from" });
  const own = await ctx.client.viceRunsHere();
  if (!own && (sides.length > 1 || disk)) throw new ToolValidationError("a comparison and a disk need a VICE that this server starts itself", { path: sides.length > 1 ? "$.compare" : "$.disk" });

  const frames = sides.map(() => 0);
  const began = Date.now();
  const play = async (side: Side, index: number): Promise<Outcome> => {
    const child = new CodeProcess(code);
    const run = (client: ViceClient, tools: { readonly bootToBasic: (options?: { shortBoot?: boolean; cleanMemory?: boolean }) => ReturnType<CaseTools["bootToBasic"]>; readonly attachDisk?: CaseTools["attachDisk"] }) => {
      // With the same memory and at the same cycle at the start of every run, equal programs give equal logs.
      const bootToBasic = () => tools.bootToBasic({ shortBoot: true, cleanMemory: true });
      return runCode(client, { bootToBasic, ...(tools.attachDisk ? { attachDisk: tools.attachDisk } : {}) }, child, {
        prg: side.built.prg, symbols: side.built.symbols, ...namesOf(side.built), mostMs: MOST_MS, ...(disk ? { disk } : {}), ...(ctx.signal ? { signal: ctx.signal } : {}),
        onFrame: (frame) => { frames[index] = frame; ctx.reportProgress?.(frames.reduce((sum, count) => sum + count, 0), undefined, `frame ${frame}`); },
      });
    };
    try {
      const mistake = await readCode(child, ctx.signal);
      if (mistake) return { side, run: mistake, log: [], dropped: 0 };
      const result = own
        ? await ctx.client.viceSecondEmulator({ ...(disk ? { changesDisks: true } : {}), ...(side.standard ? { args: [side.standard === "NTSC" ? "-ntsc" : "-pal"] } : {}) }, run)
        : await ctx.client.viceExclusiveMonitor(run);
      return { side, run: result, log: child.log, dropped: child.dropped };
    } finally {
      await child.close();
    }
  };
  // With fewer processors two emulators at once take longer than one after the other.
  const outcomes: Outcome[] = [];
  if (availableParallelism() >= 4) outcomes.push(...await all(sides.map(play)));
  else for (const [index, side] of sides.entries()) outcomes.push(await play(side, index));
  return await report(outcomes, code, (Date.now() - began) / 1000);
}

/** Every run is over, and its emulator is gone, before a failure of one is told. */
async function all<T>(runs: ReadonlyArray<Promise<T>>): Promise<T[]> {
  const settled = await Promise.allSettled(runs);
  return settled.map((result) => { if (result.status === "rejected") throw result.reason; return result.value; });
}

async function codeOf(code: string): Promise<string> {
  if (/[\r\n;(]/.test(code.trim()) || !/\.[cm]?js$/i.test(code.trim())) return code;
  return (await readHostFile(resolveHostPath(code.trim(), { purpose: "read" }), { maxBytes: MOST_CODE_BYTES })).toString("utf8");
}

const HELP = "All functions: c64://help/c64_program#run_js.";
/** For a name that does not exist: with the ones that do, the next attempt needs no look at the help. */
const FUNCTIONS = "Functions: run(count, each), call(place, {a, x, y}), at(place, each), peek, word, bytes, poke, screen, cpu, joy1, joy2, type, pixel, row, column, picture, shot, disassemble, disk, reset, frame, log. Their arguments: c64://help/c64_program#run_js.";

function failureText({ failure }: CodeRunResult, code: string, { symbols }: Built): string {
  const { message, line, frame } = failure!;
  const unknown = /^ReferenceError: ([\w$]+) is not defined$/.exec(message)?.[1];
  const hint = /^TypeError: frame is not a function/.test(message) ? "frame is the number of the current frame; run(120) lets 120 frames pass."
    : unknown === undefined ? /^(Syntax|Type)Error: /.test(message) ? HELP : "" : symbols.has(unknown) ? `A label is written in quotes: peek("${unknown}").` : FUNCTIONS;
  const text = line === undefined ? undefined : code.split(/\r?\n/)[line - 1]?.trim();
  return `Stopped in frame ${frame}${line === undefined ? "" : `, line ${line} of the code`}: ${message.replace(/\.$/, "")}.${hint && ` ${hint}`}${text ? `\n  ${clip(text, 160)}` : ""}`;
}

/** The first and the last lines when the log is long. */
function shorten(lines: readonly string[], most: number): { readonly text: string; readonly whole: boolean } {
  // An entry of the log may have several lines, such as a disassembly.
  const all = lines.join("\n").split("\n");
  const cut = all.map((line) => clip(line, 1_100));
  if (cut.join("\n").length <= most) return { text: cut.join("\n"), whole: cut.every((line, index) => line === all[index]) };
  const take = (list: readonly string[], room: number) => {
    let used = 0;
    return list.findIndex((line) => (used += line.length + 1) > room);
  };
  const first = Math.max(1, take(cut, most * 0.6));
  const last = Math.max(1, take([...cut].reverse(), most * 0.4));
  return { text: [...cut.slice(0, first), `... ${all.length - first - last} lines ...`, ...cut.slice(-last)].join("\n"), whole: false };
}

async function report(outcomes: readonly Outcome[], code: string, seconds: number): Promise<ToolRunResult> {
  const [first, second] = outcomes as [Outcome, Outcome | undefined];
  const parts: string[] = [];
  const time = `${seconds.toFixed(1)} s`;
  const same = second !== undefined && first.run.frames === second.run.frames;
  parts.push(second === undefined ? `Ran ${first.run.frames} frames (${first.run.standard}) in ${time}.` : `Ran ${first.side.name} and ${second.side.name}: ${same ? `${first.run.frames} frames each` : `${first.run.frames} and ${second.run.frames} frames`}, ${time}.`);
  const each = (text: (outcome: Outcome) => string | undefined) => {
    const texts = outcomes.map(text);
    if (texts.length === 1 || texts[0] === texts[1]) { if (texts[0] !== undefined) parts.push(texts[0]); return; }
    outcomes.forEach(({ side }, index) => { parts.push(`${side.name}: ${texts[index] ?? "none"}`); });
  };
  each(({ run, side }) => run.failure ? failureText(run, code, side.built) : undefined);
  each(({ run }) => run.result === undefined ? undefined : `Result: ${clip(run.result, LONGEST_RESULT)}`);
  const lines = outcomes.map(({ log, dropped }) => [...log.map(lineText), ...(dropped > 0 ? [`(${dropped} more lines were not kept)`] : [])]);
  const save = (name: string, content: readonly string[]) => writeSessionArtifact(name, `${content.join("\n")}\n`);
  if (second) {
    parts.push(...compared(first, second));
    if (first.log.length + second.log.length > 0) parts.push(`The logs: ${outcomes.map(({ side }, index) => save(`log-${side.name.replace(/[^\w.-]+/g, "_")}.txt`, lines[index]!)).join(", ")}`);
  } else if (first.log.length > 0) {
    const { text, whole } = shorten(lines[0]!, LONGEST_LOG);
    parts.push(`Log (frame: text)${whole ? "" : `, all ${lines[0]!.join("\n").split("\n").length} lines in ${save("log.txt", lines[0]!)}`}:`, text);
  } else if (!first.run.failure && first.run.result === undefined) parts.push("The code logged nothing and returned nothing.");
  each(({ run }) => run.changes === undefined ? undefined : `Disk: ${run.changes}.`);
  if (first.side.built.note) parts.push(first.side.built.note);
  const shots = outcomes.flatMap(({ side, run }) => run.shots.map((shot) => ({ ...shot, label: second ? `${side.name} ${shot.label}` : shot.label })));
  if (first.run.missed.length > 0) parts.push(`Pictures not taken, because a run keeps at most ${first.run.shots.length}: ${clip(first.run.missed.join(", "), 200)}.`);
  if (shots.length > 0) parts.push(await savePictures(shots));
  const result: ToolRunResult = textResult(parts.join("\n"));
  if (shots.length === 0) return outcomes.some(({ run }) => run.failure) ? { ...result, isError: true } : result;
  // Not marked as an error, because a client may show only the text of one; the second line says why the run stopped.
  return { ...result, content: [...result.content, await image(shots.map(({ picture }) => picture))] };
}

function compared(first: Outcome, second: Outcome): string[] {
  const found = differences(first.log, second.log);
  if (found.length === 0) {
    if (first.log.length === 0) return ["Both logs are empty."];
    const moved = first.log.findIndex(({ frame }, index) => frame !== second.log[index]!.frame);
    const text = `The logs have the same ${first.log.length === 1 ? "line" : `${first.log.length} lines`}`;
    return [moved < 0 ? `${text}, in the same frames.` : `${text}, but in other frames${moved > 0 ? ` from line ${moved + 1} on` : ""}: "${clip(first.log[moved]!.text, 80)}" in frame ${first.log[moved]!.frame} and ${second.log[moved]!.frame}.`];
  }
  const lines = [`The logs differ in ${size(found)} of ${Math.max(first.log.length, second.log.length)} lines (- ${first.side.name}, + ${second.side.name}; frame: text):`];
  const all = found.flatMap((one) => sideBySide(one, first.log, second.log));
  lines.push(...all.slice(0, MOST_DIFFERENT));
  if (all.length > MOST_DIFFERENT) lines.push(`... ${all.length - MOST_DIFFERENT} more`);
  return lines;
}

/** Lines that belong together stand together. */
function sideBySide({ left, right }: Difference, first: readonly LogLine[], second: readonly LogLine[]): string[] {
  const minus = left.map((index) => `- ${clip(lineText(first[index]!), 200)}`), plus = right.map((index) => `+ ${clip(lineText(second[index]!), 200)}`);
  return minus.length === plus.length ? minus.flatMap((line, index) => [line, plus[index]!]) : [...minus, ...plus];
}
