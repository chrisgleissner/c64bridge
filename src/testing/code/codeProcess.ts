/** The server's side of sandbox.ts: starts the process, passes messages and collects what the code logs. */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

/** The machine at a stop, as the code sees it. */
export interface CodeState {
  readonly frame: number; readonly pc: number; readonly a: number; readonly x: number; readonly y: number;
  readonly sp: number; readonly flags: number; readonly line: number; readonly cycle: number;
}

/** What the code did since its last message. */
export type CodeAction = { readonly joy: 1 | 2; readonly mask: number } | { readonly poke: number; readonly bytes: readonly number[] } | { readonly at: number; readonly on: boolean };

/**
 * A part of a page of the memory: the number of the page, the first and the last byte in it. The pages 0 to 255 are the
 * RAM, the 16 from CHIPS on the chips at $D000, and the 256 from VIEW on what the CPU sees.
 */
export type Part = readonly [page: number, first: number, last: number];
export const CHIPS = 0x100;
export const VIEW = 0x110;
export const PAGES = 0x210;

/** `pages`: what the code has read since then. `looked`: it has used these. */
export type CodeRequest = { readonly actions?: readonly CodeAction[]; readonly pages?: readonly Part[]; readonly looked?: { readonly text?: boolean; readonly picture?: boolean } } & (
  | { readonly op: "ready" | "memory" | "screen" | "picture" | "reset" }
  | { readonly op: "run"; readonly count: number }
  /** Calls the routine at `address` with these registers; `name` is what the code calls it. */
  | { readonly op: "call"; readonly address: number; readonly name: string; readonly count: number; readonly registers: Readonly<Partial<Record<"a" | "x" | "y", number>>> }
  /** The function of an address is done; `stop` ends the run that led there. */
  | { readonly op: "go"; readonly stop: boolean }
  | { readonly op: "label"; readonly name: string }
  | { readonly op: "disassemble"; readonly address: number; readonly count: number; readonly bytes: readonly number[] }
  | { readonly op: "type"; readonly text: string }
  | { readonly op: "shot"; readonly name: string }
  | { readonly op: "disk"; readonly action: string }
  | { readonly op: "done"; readonly text?: string }
  | CodeFailure);

export interface CodeFailure { readonly op: "failed"; readonly message: string; readonly line?: number }

export interface CodeAnswer {
  readonly state?: CodeState;
  readonly error?: string;
  readonly address?: number;
  /** Instructions as text, one per line. */
  readonly listing?: string;
  readonly text?: string;
  /** The text is the one that the code has had last. */
  readonly sameText?: boolean;
  /** An address with a function was reached. */
  readonly hit?: number;
  readonly stopped?: boolean;
  readonly result?: { readonly cycles: number; readonly a: number; readonly x: number; readonly y: number; readonly flags: number };
  /** What of the memory comes with the answer, as bytes behind it. */
  readonly pages?: readonly Part[];
  /** Where the first pixel of the picture is, and a number that is new for each picture. */
  readonly image?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly id: number };
}

export interface LogLine { readonly frame: number; readonly text: string }

/** Time for the code between two calls that let frames pass. */
export const LONGEST_THOUGHT_MS = 10_000;
const GRACE_MS = 3_000;
/** Until the process has started and read the code, on a busy computer. */
const LONGEST_START_MS = 60_000;
const HEAP_MB = 256;
/** Arrays of bytes are not in the heap. */
const MOST_BYTES = 1024 * 1024 * 1024;
const MOST_LOG = 4 * 1024 * 1024;
/** A message of the code process; the log is cut only after it has come. */
const MOST_MESSAGE = 64 * 1024 * 1024;
const LONGEST_LINE = 4_000;

/** Under Bun the code runs on the Node.js of the computer, because Bun has no permission model. */
let node: { readonly binary: string; readonly inspector: boolean } | undefined;
function findNode(): NonNullable<typeof node> {
  if (node) return node;
  if (!process.versions.bun) return node = { binary: process.execPath, inspector: process.allowedNodeEnvironmentFlags.has("--allow-inspector") };
  let found: { version: string; binary: string; inspector: boolean } | undefined;
  try {
    const probe = "JSON.stringify({ version: process.versions.node, binary: process.execPath, inspector: process.allowedNodeEnvironmentFlags.has('--allow-inspector') })";
    found = JSON.parse(execFileSync("node", ["-p", probe], { encoding: "utf8" })) as NonNullable<typeof found>;
  } catch { /* below */ }
  if (!found || Number.parseInt(found.version, 10) < 24) throw new Error("Test code needs Node.js 24 or later on the PATH, which isolates it.");
  return node = found;
}

/** Node starts the process without any right; the inspector finds the line of an endless loop. */
export const isolation = (inspector: boolean): string[] => ["--permission", ...(inspector ? ["--allow-inspector"] : []), "--disallow-code-generation-from-strings", "--disable-sigusr1", "--no-warnings", `--max-old-space-size=${HEAP_MB}`];

const TYPESCRIPT = import.meta.url.endsWith(".ts");
let source: string | undefined;

export class CodeProcess {
  readonly log: LogLine[] = [];
  /** Lines that were not kept. */
  dropped = 0;
  private logged = 0;
  private readonly child: ChildProcess;
  private pending: Buffer = Buffer.alloc(0);
  private unreadable = false;
  private readonly messages: CodeRequest[] = [];
  private wake: (() => void) | undefined;
  private ended: string | undefined;
  private errors = "";
  private tooMuch = false;
  /** Since when the server waits for a message, and whether it has asked the code to stop. */
  private waiting: number | undefined;
  private interrupted = false;
  private readonly watch: NodeJS.Timeout;
  /** The code has begun: from now on it has to come back in time. */
  private started = false;

  constructor(code: string, private readonly longestThoughtMs = LONGEST_THOUGHT_MS) {
    const { binary, inspector } = findNode();
    source ??= readFileSync(new URL(`./sandbox.${TYPESCRIPT ? "ts" : "js"}`, import.meta.url), "utf8");
    this.child = spawn(binary, [
      ...isolation(inspector), `--input-type=module${TYPESCRIPT ? "-typescript" : ""}`, "--eval", source,
    ], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, cwd: path.parse(binary).root, env: process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {} });
    this.watch = setInterval(() => this.check(), 200);
    this.child.stdout!.on("data", (chunk: Buffer) => this.receive(chunk));
    this.child.stderr!.on("data", (chunk: Buffer) => { this.errors = (this.errors + chunk.toString("utf8")).slice(-4_000); });
    // The end of the process is what counts; a message to one that is gone must not end the server.
    this.child.stdin!.on("error", () => {});
    this.child.on("error", (error) => this.finish(`The process for the test code did not start: ${error.message}`));
    this.child.on("close", () => this.finish(this.tooMuch || /heap out of memory|allocation failed/i.test(this.errors) ? "the code needed too much memory" : `the process of the test code ended${this.errors === "" ? "" : `: ${this.errors.trim().split("\n")[0]}`}`));
    this.answer({ code } as CodeAnswer);
  }

  /** The next request of the code. A loop that lets no frame pass, too much memory and the end of the process come as a failure. */
  async next(signal?: AbortSignal): Promise<CodeRequest> {
    if (this.messages.length === 0 && this.ended === undefined) await this.wait(signal);
    signal?.throwIfAborted();
    return this.messages.shift() ?? { op: "failed", message: this.ended! };
  }

  answer(answer: CodeAnswer, ...bytes: readonly Uint8Array[]): void {
    const json = Buffer.from(JSON.stringify(answer), "utf8");
    const head = Buffer.alloc(8);
    head.writeUInt32LE(json.length, 0);
    head.writeUInt32LE(bytes.reduce((sum, part) => sum + part.length, 0), 4);
    this.child.stdin!.write(Buffer.concat([head, json, ...bytes]));
  }

  async close(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null || this.child.pid === undefined) return;
    const gone = new Promise<void>((resolve) => { this.child.once("close", () => resolve()); });
    this.child.kill("SIGKILL");
    await gone;
  }

  private async wait(signal: AbortSignal | undefined): Promise<void> {
    this.waiting = Date.now();
    this.interrupted = false;
    await new Promise<void>((resolve) => {
      this.wake = () => { signal?.removeEventListener("abort", this.wake!); resolve(); };
      signal?.addEventListener("abort", this.wake);
      if (signal?.aborted) this.wake();
    });
    this.wake = undefined;
    this.waiting = undefined;
  }

  /** Looks at the process from time to time while the server waits for it. */
  private check(): void {
    if (this.waiting === undefined) return;
    const waited = Date.now() - this.waiting;
    if (process.platform === "linux") this.weigh();
    if (!this.started) {
      if (waited > LONGEST_START_MS) { this.finish("the process for the test code did not start in time"); this.child.kill("SIGKILL"); }
    } else if (waited > this.longestThoughtMs + GRACE_MS) {
      this.finish(this.endless());
      this.child.kill("SIGKILL");
    } else if (waited > this.longestThoughtMs && !this.interrupted) {
      this.interrupted = true;
      this.child.kill("SIGINT");
    }
  }

  /** The limit of the heap does not count arrays of bytes. */
  private weigh(): void {
    try {
      const kilobytes = Number(/^VmRSS:\s*(\d+)/m.exec(readFileSync(`/proc/${this.child.pid}/status`, "utf8"))?.[1]);
      if (!(kilobytes * 1024 > MOST_BYTES)) return;
      this.tooMuch = true;
      this.child.kill("SIGKILL");
    } catch { /* the process is gone */ }
  }

  private finish(reason: string): void {
    this.ended ??= reason;
    clearInterval(this.watch);
    this.wake?.();
  }

  /** What comes from the process is the word of the code, should it ever get out of its context: it may end the run, not the server. */
  private receive(chunk: Buffer): void {
    if (this.unreadable) return;
    this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
    try {
      while (this.pending.length >= 8) {
        const length = this.pending.readUInt32LE(0);
        if (length > MOST_MESSAGE) throw new RangeError("the message is too long");
        if (this.pending.length < 8 + length) return;
        const message = JSON.parse(this.pending.toString("utf8", 8, 8 + length)) as { op: string; frame?: number; text?: string; message?: string; stack?: string; line?: number };
        this.pending = this.pending.subarray(8 + length);
        if (message.op === "log") this.keep({ frame: message.frame ?? 0, text: message.text ?? "" });
        else {
          this.messages.push(message.op === "stopped" ? this.stopped(message.line) : message.op === "failed" ? failed(message as { message: string; stack: string }) : message as CodeRequest);
          this.started = true;
          this.wake?.();
        }
      }
    } catch {
      this.unreadable = true;
      this.pending = Buffer.alloc(0);
      this.finish("the process of the code sent a message that cannot be read");
      this.child.kill("SIGKILL");
    }
  }

  private endless(): string { return `the code ran for ${this.longestThoughtMs / 1000} s without a call that lets frames pass`; }

  private stopped(line: number | undefined): CodeFailure {
    return { op: "failed", message: this.endless(), ...(line === undefined ? {} : { line }) };
  }

  private keep({ frame, text: whole }: LogLine): void {
    // The text of a screen without its empty places.
    const text = whole.replace(/ +$/gm, "").replace(/\n+$/, "");
    this.logged += text.length + 8;
    if (this.logged > MOST_LOG) { this.dropped += 1; return; }
    this.log.push({ frame, text: text.split("\n").map((line) => line.length > LONGEST_LINE ? `${line.slice(0, LONGEST_LINE)}...` : line).join("\n") });
  }
}

/** The first line of the caller's code in the stack is where the mistake is, also when one of our functions has found it. */
function failed({ message, stack }: { readonly message: string; readonly stack: string }): CodeFailure {
  const line = /(?:^|[(\s])code:(\d+)/m.exec(stack)?.[1];
  return { op: "failed", message, ...(line === undefined ? {} : { line: Number(line) }) };
}
