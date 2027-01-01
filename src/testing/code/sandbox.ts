/**
 * The process that runs the caller's test code (c64_program run_js). codeProcess.ts passes the text of this file to a
 * `node --permission` without any right, so it imports nothing but built-in modules, and Node itself removes the types.
 * It talks to the server over its standard input and output and is blocked while the emulator runs: the code of the caller
 * needs no `await`.
 *
 * The code runs in a context of its own, whose functions come from PRELUDE. The only function of this file that they can
 * reach is `ask`, which takes and gives strings. No object of this file, not even an error, may come into the hands of the
 * code: it would lead to the functions of Node.
 *
 * A message is the length of its JSON, the length of its bytes (32 bits each), the JSON and the bytes: the parts of the
 * memory that `pages` names (see codeProcess.ts), and the picture.
 */
import fs from "node:fs";
import inspector from "node:inspector";
import vm from "node:vm";

/** The end of a loop without an end when nobody is left who sends the signal. */
const LONGEST_MS = 330_000;

const read = (target: Uint8Array): void => {
  for (let at = 0; at < target.length;) {
    let count = 0;
    try { count = fs.readSync(0, target, at, target.length - at, null); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EAGAIN") continue;
      throw error;
    }
    // The server is gone.
    if (count === 0) process.exit(0);
    at += count;
  }
};

const NO_IMPORT = "import does not exist here: the code has JavaScript itself and the functions of the help";

/** frame is a number; models also write frame(20) for run(20). */
const runFrameCalls = (code: string): string => (/\b(?:let|const|var|function)\s+frame\b/.test(code) ? code : code.replace(/(?<![\w$.'"`])frame\((?=\s*[\w(])/g, "run("));

/** The caller's code as the body of an async function. */
const compile = (code: string) => new vm.Script(`(async () => {\n${code}\n})`, { filename: "code", lineOffset: -1 });
const problem = (code: string): string | undefined => { try { compile(code); return undefined; } catch (error) { return String(error); } };

/**
 * Where the code, which has no other mistake, calls import(). The parser of the engine tells it from the word in a text, in a
 * comment or as the name of a function: `import.meta` in its place is an error of its own kind only where a call is.
 */
function findImport(code: string): number | undefined {
  const word = /(?<![\w$])import(?![\w$])/g;
  if (!word.test(code) || problem(code.replace(word, "import.meta")) === undefined) return undefined;
  for (const { index } of code.matchAll(word)) if (problem(`${code.slice(0, index)}import.meta${code.slice(index + 6)}`)?.includes("import.meta")) return index;
  return undefined;
}

/** Lines of the log go out with the next message, because each write wakes the server up. */
let waiting: Buffer[] = [];
let waitingBytes = 0;
const MOST_WAITING = 65_536;

const send = (json: string, now = true): void => {
  const text = Buffer.from(json, "utf8");
  const head = Buffer.alloc(8);
  head.writeUInt32LE(text.length, 0);
  waiting.push(head, text);
  waitingBytes += head.length + text.length;
  if (!now && waitingBytes < MOST_WAITING) return;
  const message = Buffer.concat(waiting);
  waiting = [];
  waitingBytes = 0;
  for (let at = 0; at < message.length;) {
    try { at += fs.writeSync(1, message, at); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EAGAIN") process.exit(0);
    }
  }
};

/** The functions of the caller. Everything here belongs to the context of the code. */
const PRELUDE = `(outerAsk, slot) => {
"use strict";
// An error of the process around this context, for example when the stack is full, must not come into the hands of the code.
const ask = (text) => { try { return outerAsk(text); } catch { throw new Error("the message could not be sent"); } };
const { parse, stringify } = JSON;
// The code can replace the names of its context.
const Bytes = Uint8Array;
const DIRECTIONS = { up: 1, down: 2, left: 4, right: 8, fire: 16 };
const ERRORS = { TypeError, RangeError, Error };
const memory = new Bytes(0x21000);
slot(memory);
const labels = Object.create(null);
let state = { frame: 0 };
let actions = [];
let hooks = Object.create(null);
let inHook = false;
let image, text, lastText;
/** The first and the last byte of each page that came with this stop, and of those that the code has read: they come with the next one. */
const first = new Int16Array(0x210), last = new Int16Array(0x210).fill(-1);
let used = new Map();
/** The code has looked at the text or at the picture of this stop. */
let looked = {};
const fail = (message, kind = "TypeError") => { throw new ERRORS[kind](message); };
const show = (value) => {
  if (typeof value === "string") return value;
  if (ArrayBuffer.isView(value)) value = Array.from(value);
  if (value instanceof Error) return String(value);
  if (value instanceof Map || value instanceof Set) value = [...value];
  if (typeof value !== "object" || value === null) return String(value);
  try { return stringify(value, (_key, part) => typeof part === "bigint" ? String(part) : ArrayBuffer.isView(part) ? Array.from(part) : part); } catch { return String(value); }
};
/** Sends what the code has done since the last message, and gives the answer. The code called at() for is served on the way. */
const request = (message) => {
  const talk = (words) => {
    const answer = parse(ask(stringify({ ...words, actions, pages: [...used.values()], looked })));
    actions = [];
    looked = {};
    used.clear();
    if (answer.state) { state = answer.state; image = answer.image; text = answer.sameText ? lastText : answer.text; last.fill(-1); }
    if (answer.text !== undefined) lastText = answer.text;
    for (const [page, from, to] of answer.pages ?? []) { first[page] = from; last[page] = to; }
    return answer;
  };
  let answer = talk(message);
  for (;;) {
    if (answer.error !== undefined) fail(answer.error, "Error");
    if (answer.hit === undefined) return answer;
    const hook = hooks[answer.hit];
    let stop = false;
    if (hook) {
      inHook = true;
      try { stop = call(hook, cpu(), "at"); } finally { inHook = false; }
    }
    answer = talk({ op: "go", stop });
  }
};
const outside = (name) => { if (inHook) fail(name + "() lets frames pass, which a function of at() cannot: the CPU stands in the middle of a frame. Set a variable there and act after run()", "Error"); };
const address = (place, name) => {
  if (typeof place === "number") {
    if (Number.isInteger(place) && place >= 0 && place <= 0xffff) return place;
    fail(name + ": " + place + " is no address from 0 to 65535");
  }
  if (typeof place !== "string") fail(name + ": the first argument must be a label or an address, but it is " + show(place));
  const [seen, rest = place] = /^\\s*cpu\\s+(?![\\s+-])(.*)$/i.exec(place) ?? [];
  return labels[place] ??= request({ op: "label", name: rest }).address + (seen === undefined ? 0 : VIEW);
};
/** Added to an address for what the CPU sees there. */
const VIEW = 0x20000;
const written = (place, name) => { const at = address(place, name); return at < VIEW ? at : fail(name + ': "cpu ..." is only for peek, word and bytes'); };
const plus = (at, by) => (at & VIEW) + ((at + by) & 0xffff);
const placeOf = (at) => at >= VIEW ? at - VIEW + 0x11000 : at >= 0xd000 && at < 0xe000 ? at + 0x3000 : at;
/** Marks bytes of one page as read; true when they are not here. */
const mark = (page, from, to) => {
  const known = used.get(page);
  if (!known) used.set(page, [page, from, to]);
  else { if (from < known[1]) known[1] = from; if (to > known[2]) known[2] = to; }
  return from < first[page] || to > last[page];
};
const load = (at, count) => {
  let missing = false;
  for (let done = 0; done < count;) {
    const place = placeOf(plus(at, done)), from = place & 255, to = Math.min(255, from + count - done - 1);
    if (mark(place >> 8, from, to)) missing = true;
    done += to - from + 1;
  }
  if (missing) request({ op: "memory" });
};
const byteAt = (at) => {
  const place = placeOf(at);
  if (mark(place >> 8, place & 255, place & 255)) request({ op: "memory" });
  return memory[place];
};
const cpu = () => ({ pc: state.pc, a: state.a, x: state.x, y: state.y, sp: state.sp, flags: state.flags, line: state.line, cycle: state.cycle });
// cpu.pc is what cpu().pc is.
for (const name of ["pc", "a", "x", "y", "sp", "flags", "line", "cycle"]) Object.defineProperty(cpu, name, { get: () => state[name] });
/** Calls a function of the code; true ends the run. An async function would go on after its first await when the run is over. */
const call = (own, value, name) => {
  const answer = own(value);
  if (typeof answer?.then === "function") fail(name + ": the function must not be async; nothing here needs await");
  return answer === true;
};
const joystick = (port) => (directions = "") => {
  let mask = 0xff;
  for (const word of (Array.isArray(directions) ? directions : String(directions ?? "").split(/[\\s,+]+/))) {
    const name = String(word).toLowerCase();
    if (name === "" || name === "none") continue;
    if (!DIRECTIONS[name]) fail("joy" + port + ': "' + word + '" is not up, down, left, right or fire');
    mask &= ~DIRECTIONS[name];
  }
  actions.push({ joy: port, mask });
};
const whole = (value, least, name) => Number.isInteger(value) && value >= least ? value : fail(name + " must be a whole number from " + least + " on, but it is " + show(value));
const picture = () => {
  if (!image) { const answer = request({ op: "picture" }); image = answer.image; }
  return image;
};
let pixels, pixelsOf;
/** The bytes of the picture come after those of the memory, so they are taken once for each picture. */
const drawn = () => {
  const { x, y, width, height, id } = picture();
  looked.picture = true;
  if (pixelsOf !== id) { pixels = new Bytes(width * height); slot(pixels); pixelsOf = id; }
  return { x, y, width, height, pixels };
};
const inside = (value, from, size, name) => Number.isInteger(value) && value >= from && value < from + size ? value - from : fail(name + " " + show(value) + " is outside of the picture, which has " + name + " " + from + " to " + (from + size - 1), "RangeError");
const runs = (from, count, colour) => {
  const list = [];
  for (let index = 0; index < count; index += 1) if (index === 0 || colour(index) !== list[list.length - 1][1]) list.push([from + index, colour(index)]);
  return list;
};
const log = (...values) => { ask(stringify({ op: "log", frame: state.frame, text: values.map(show).join(" ") })); };
let seed = 0x2545f491;
const api = {
  run(count = 1, each = undefined) {
    outside("run");
    if (typeof count === "function") [count, each] = [each ?? Infinity, count];
    if (count !== Infinity) whole(count, 0, "run: the number of frames");
    if (each !== undefined && typeof each !== "function") fail("run: the second argument must be a function, but it is " + show(each));
    if (each === undefined) return count > 0 && request({ op: "run", count: count === Infinity ? 1e9 : count }).stopped === true;
    for (let index = 0; index < count; index += 1) if (request({ op: "run", count: 1 }).stopped || call(each, state.frame, "run")) return true;
    return false;
  },
  call(place, registers = {}, most = 3000) {
    outside("call");
    const at = written(place, "call");
    if (typeof registers !== "object" || registers === null) fail("call: the second argument must be the registers, for example {a: 1}, but it is " + show(registers));
    for (const [name, value] of Object.entries(registers)) {
      if (!["a", "x", "y"].includes(name)) fail("call: the registers are a, x and y, not " + name);
      if (!Number.isInteger(value) || value < 0 || value > 255) fail("call: " + name + " must be a byte from 0 to 255, but it is " + show(value));
    }
    return request({ op: "call", address: at, name: typeof place === "string" ? place : "$" + at.toString(16).toUpperCase().padStart(4, "0"), count: whole(most, 1, "call: the number of frames"), registers }).result;
  },
  peek: (place) => byteAt(address(place, "peek")),
  word: (place) => { const at = address(place, "word"); load(at, 2); return byteAt(at) + 256 * byteAt(plus(at, 1)); },
  bytes: (place, count) => { const at = address(place, "bytes"); load(at, whole(count, 0, "bytes: the count")); const list = []; for (let index = 0; index < count; index += 1) list.push(memory[placeOf(plus(at, index))]); return list; },
  disassemble(place, count) {
    const at = address(place, "disassemble");
    if (whole(count, 1, "disassemble: the count") > 4096) fail("disassemble: at most 4096 instructions", "RangeError");
    // An instruction has at most 3 bytes.
    const list = api.bytes(place, Math.min(3 * count, 0x10000 - (at & 0xffff)));
    return request({ op: "disassemble", address: at & 0xffff, count, bytes: list }).listing;
  },
  poke(place, value) {
    const at = written(place, "poke");
    const list = Array.isArray(value) || ArrayBuffer.isView(value) ? Array.from(value) : [value];
    if (list.length === 0) return;
    if (at + list.length > 0x10000) fail("poke: the bytes run past $FFFF", "RangeError");
    for (const byte of list) if (!Number.isInteger(byte) || byte < 0 || byte > 255) fail("poke: " + show(byte) + " is no byte from 0 to 255; a word is written as [low, high]", "RangeError");
    actions.push({ poke: at, bytes: list });
    // What a chip, or the port of the CPU, makes of a byte is read again.
    list.forEach((byte, index) => { const place = placeOf(at + index); memory[place] = byte; if (place > 0xffff || place < 2) last[place >> 8] = -1; });
    last.fill(-1, 0x110);
    text = undefined;
  },
  screen() { if (text === undefined) { const answer = request({ op: "screen" }); text = answer.sameText ? lastText : answer.text; } looked.text = true; return text; },
  cpu,
  joy1: joystick(1), joy2: joystick(2),
  type(keys) { outside("type"); request({ op: "type", text: typeof keys === "string" ? keys : fail("type: the text must be a string, but it is " + show(keys)) }); },
  at(place, hook) {
    const at = written(place, "at");
    if (hook !== undefined && hook !== null && typeof hook !== "function") fail("at: the second argument must be a function, but it is " + show(hook));
    if (hook) hooks[at] = hook; else delete hooks[at];
    actions.push({ at, on: Boolean(hook) });
  },
  pixel(x, y) { const all = drawn(); return all.pixels[inside(y, all.y, all.height, "y") * all.width + inside(x, all.x, all.width, "x")]; },
  row(y) { const all = drawn(); const start = inside(y, all.y, all.height, "y") * all.width; return runs(all.x, all.width, (index) => all.pixels[start + index]); },
  column(x) { const all = drawn(); const start = inside(x, all.x, all.width, "x"); return runs(all.y, all.height, (index) => all.pixels[start + index * all.width]); },
  picture: () => { const all = drawn(); return { ...all, pixels: all.pixels.slice() }; },
  shot(name = "picture") { request({ op: "shot", name: String(name) }); },
  disk(action) { request({ op: "disk", action: String(action) }); },
  reset() { outside("reset"); hooks = Object.create(null); request({ op: "reset" }); },
  log,
  console: Object.freeze({ log, info: log, warn: log, error: log, debug: log }),
};
for (const [name, value] of Object.entries(api)) Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
Object.defineProperty(globalThis, "frame", { get: () => state.frame, set: (value) => { Object.defineProperty(globalThis, "frame", { value, writable: true }); }, configurable: true });
// Two runs of the same code give the same.
Math.random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
for (const name of ["WebAssembly", "SharedArrayBuffer", "Atomics", "eval"]) delete globalThis[name];
const end = (message) => { ask(stringify(message)); };
return (main) => {
  request({ op: "ready" });
  main().then(
    (value) => { end({ op: "done", actions, ...(value === undefined ? {} : { text: show(value) }) }); },
    (error) => { end({ op: "failed", message: error instanceof Error ? String(error) : "the code threw " + show(error), stack: error instanceof Error ? String(error.stack) : "", frame: state.frame }); },
  );
};
}`;

function main(): void {
  const lengths = Buffer.alloc(8);
  const receive = (): { json: string; bytes: Buffer } => {
    read(lengths);
    const json = Buffer.alloc(lengths.readUInt32LE(0));
    read(json);
    const bytes = Buffer.allocUnsafe(lengths.readUInt32LE(4));
    read(bytes);
    return { json: json.toString("utf8"), bytes };
  };
  /** Where the bytes of the next message go: the memory, then the picture. */
  let memory: Uint8Array | undefined;
  let picture: Buffer | undefined;
  // The arrays belong to the context: their own `set` could be a function of the code.
  const { set } = Uint8Array.prototype;
  // An error of this realm would be a way out of the context.
  const slot = (target: Uint8Array): void => {
    try { if (!memory) memory = target; else if (picture) set.call(target, picture); } catch { /* the code gets no picture */ }
  };
  let over = false;
  const ask = (json: string): string => {
    const { op } = JSON.parse(json) as { op: string };
    send(json, op !== "log");
    if (op === "done" || op === "failed") over = true;
    if (op === "log" || over) return "";
    const answer = receive();
    if (answer.bytes.length > 0) {
      const { pages = [] } = JSON.parse(answer.json) as { pages?: Array<[number, number, number]> };
      let at = 0;
      for (const [page, from, to] of pages) set.call(memory!, answer.bytes.subarray(at, at += to - from + 1), page * 256 + from);
      if (answer.bytes.length > at) picture = answer.bytes.subarray(at);
    }
    return answer.json;
  };
  for (const callable of [ask, slot]) Object.setPrototypeOf(callable, null);

  const { code } = JSON.parse(receive().json) as { code: string };
  // The profile tells in which line a loop without an end is.
  let session: inspector.Session | undefined;
  try {
    session = new inspector.Session();
    session.connect();
    session.post("Profiler.enable");
    session.post("Profiler.setSamplingInterval", { interval: 50_000 });
    session.post("Profiler.start");
  } catch { session = undefined; }
  // Nothing of Node is left that opens a connection, should the code ever get out of its context.
  const { exit } = process;
  for (const name of ["getBuiltinModule", "binding", "_linkedBinding", "dlopen"]) Object.defineProperty(process, name, { value: undefined });
  for (const name of ["fetch", "WebSocket", "EventSource"]) delete (globalThis as Record<string, unknown>)[name];

  const context = vm.createContext(Object.create(null) as object, { microtaskMode: "afterEvaluate", codeGeneration: { strings: false, wasm: false } });
  const start = (vm.runInContext(PRELUDE, context, { filename: "c64" }) as (ask: unknown, slot: unknown) => (main: unknown) => void)(ask, slot);
  const refuse = (message: string, stack: string) => { send(JSON.stringify({ op: "failed", message, stack, frame: 0 })); exit(0); };
  let script: vm.Script;
  try { script = compile(runFrameCalls(code)); } catch (error) {
    refuse(/import (?:statement|call)|import\.meta/.test(String(error)) ? NO_IMPORT : String(error), String((error as Error).stack));
    return;
  }
  // It cannot run and fail there: the error would be an object of this realm.
  const loads = findImport(code);
  if (loads !== undefined) {
    refuse(NO_IMPORT, `code:${code.slice(0, loads).split("\n").length}`);
    return;
  }
  (context as { start?: unknown; main?: unknown }).start = start;
  try {
    (context as { main?: unknown }).main = script.runInContext(context);
    vm.runInContext("{ const [begin, code] = [start, main]; delete globalThis.start; delete globalThis.main; begin(code); }", context, { filename: "c64", breakOnSigint: true, timeout: LONGEST_MS });
  } catch (error) {
    // The server ends a loop without an end with SIGINT.
    const ticks = new Map<number, number>();
    session?.post("Profiler.stop", (_problem, result) => {
      for (const { callFrame, positionTicks } of result?.profile.nodes ?? []) if (callFrame.url === "code") for (const { line, ticks: count } of positionTicks ?? []) ticks.set(line, (ticks.get(line) ?? 0) + count);
    });
    const [line] = [...ticks].sort((left, right) => right[1] - left[1])[0] ?? [];
    send(JSON.stringify({ op: "stopped", message: String(error), ...(line === undefined ? {} : { line }) }));
    exit(0);
  }
  if (!over) send(JSON.stringify({ op: "failed", message: "the code waits for a promise that nothing settles; no function here needs await", stack: "", frame: 0 }));
  exit(0);
}

main();
