// The process of the test code of c64_program run_js: what the code can do, what it cannot reach, and how a run ends
// that the code itself does not end. The machine is played by the test.
import test from "#test/runner";
import assert from "#test/assert";
import { execFile, spawn } from "node:child_process";
import http from "node:http";
import { promisify } from "node:util";
import { CodeProcess, isolation } from "../src/testing/code/codeProcess.js";
import { differences } from "../src/testing/code/logDiff.js";
import { processAlive } from "./helpers/processAlive.mjs";

const PAGE = 256;
const LABELS = { count: 0x10, score: 0x2000, irq: 0xc100, "$D020": 0xd020 };
/** A program that counts its frames at `count`. `asked` collects the requests. */
async function play(code, { limits, serve = () => undefined, signal } = {}) {
  const child = new CodeProcess(code, limits);
  const memory = Buffer.alloc(0x21000);
  const asked = [];
  let frame = 0;
  try {
    for (;;) {
      const request = await child.next(signal);
      asked.push(request);
      for (const action of request.actions ?? []) if ("poke" in action) memory.set(action.bytes, action.poke);
      if (request.op === "failed" || request.op === "done") return { end: request, asked, log: child.log.map(({ frame, text }) => `${frame} ${text}`), dropped: child.dropped };
      const state = () => ({ frame, pc: 0xc000, a: 1, x: 2, y: 3, sp: 0xf6, flags: 0, line: 0, cycle: 7 });
      const own = serve(request, { state, memory, child });
      if (own === false) continue;
      if (own) child.answer(own);
      else if (request.op === "label") child.answer(request.name in LABELS ? { address: LABELS[request.name] } : { error: `"${request.name}" is no label of the program` });
      else if (request.op === "memory") child.answer({ state: state(), pages: request.pages }, ...request.pages.map(([page, first, last]) => memory.subarray(page * PAGE + first, page * PAGE + last + 1)));
      else {
        if (request.op === "run") { frame += request.count; memory[0x10] = frame & 255; }
        child.answer({ state: state() });
      }
    }
  } finally {
    await child.close();
  }
}

test("code that replaces the arrays of its context gets no error of the outer realm", async () => {
  const { end } = await play(`Uint8Array = function () { return {}; };
    let outer = false;
    try { pixel(24, 51); } catch (error) { outer = !(error instanceof Error); }
    return outer;`, { serve: ({ op }, { state, child }) => {
      if (op !== "picture") return undefined;
      child.answer({ state: state(), pages: [], image: { x: 0, y: 0, width: 400, height: 300, id: 1 } }, Buffer.alloc(120_000, 5));
      return false;
    } });
  assert.equal(end.op, "done", end.message);
  assert.match(JSON.stringify(end), /false/, "an error of the outer realm reached the code");
});

test("a message that cannot be read ends the run, not the server", async () => {
  for (const bytes of [Buffer.from([4, 0, 0, 0, 0, 0, 0, 0, 65, 65, 65, 65]), Buffer.from([4, 0, 0, 0, 0, 0, 0, 0, 110, 117, 108, 108]), Buffer.from([255, 255, 255, 255, 0, 0, 0, 0])]) {
    const child = new CodeProcess("run(1);");
    try {
      assert.equal((await child.next()).op, "ready");
      child.child.stdout.emit("data", bytes);
      const end = await child.next();
      assert.equal(end.op, "failed");
      assert.match(end.message, /cannot be read/);
    } finally { await child.close(); }
  }
});

test("the code runs from top to bottom, keeps its variables, logs with the frame and gives a result", async () => {
  const { end, log, asked } = await play(`
    let sum = 0;
    run(3);
    const early = run(10, (now) => { sum += peek("count"); if (now === 6) return true; });
    log("sum", sum, { early }, [1, 2], new Uint8Array([3]), 5n);
    poke("score", [1, 2]);
    console.log(word("score"), word(0x2000), peek("$D020"), bytes("score", 3));
    await 1;
    return { frame, pc: cpu().pc, same: cpu.pc === cpu().pc && cpu.a };`);
  assert.equal(end.op, "done", end.message);
  assert.deepEqual(JSON.parse(end.text), { frame: 6, pc: 0xc000, same: 1 });
  assert.deepEqual(log, ["6 sum 15 {\"early\":true} [1,2] [3] 5", "6 513 513 0 [1,2,0]"]);
  // Without a function all frames go in one request, and a page is asked for once.
  assert.deepEqual(asked.filter(({ op }) => op === "run").map(({ count }) => count), [3, 1, 1, 1]);
  assert.deepEqual(asked.filter(({ op }) => op === "label").map(({ name }) => name), ["count", "score", "$D020"]);
});

test("the joystick, the hooks and the frames without an end reach the machine in order", async () => {
  const { asked, end } = await play(`
    joy2("up fire"); joy1(["left"]); joy2("");
    at("irq", () => true);
    if (run((now) => now === 2) !== true) throw new Error("no end");
    at("irq"); type("A"); disk("remove"); reset(); shot("x");`);
  assert.equal(end.op, "done", end.message);
  assert.deepEqual(asked.slice(0, asked.findIndex(({ op }) => op === "run") + 1).flatMap(({ actions }) => actions), [{ joy: 2, mask: 0xee }, { joy: 1, mask: 0xfb }, { joy: 2, mask: 0xff }, { at: 0xc100, on: true }]);
  assert.deepEqual(asked.slice(-5).map(({ op, text, action, name }) => [op, text ?? action ?? name]), [["type", "A"], ["disk", "remove"], ["reset", undefined], ["shot", "x"], ["done", undefined]]);
});

test("a function of at() is called in the middle of a run and can end it", async () => {
  let hits = 0;
  const { end, log, asked } = await play(`
    at("irq", (cpu) => { log("line", cpu.line, peek("count")); return cpu.line === 0 && peek("score") === 1; });
    poke("score", 1);
    return run(5);`, { serve: (request, { state }) => (request.op === "run" && hits++ === 0 ? { state: state(), hit: 0xc100 } : request.op === "go" ? { state: state(), stopped: request.stop } : undefined) });
  assert.equal(end.text, "true", end.message);
  assert.deepEqual(log, ["0 line 0 0"]);
  assert.equal(asked.find(({ op }) => op === "go").stop, true);
});

test("the picture is read in runs, by coordinates with the border", async () => {
  const image = { x: -8, y: 16, width: 384, height: 272, id: 1 };
  const pixels = Buffer.alloc(384 * 272, 6);
  pixels.fill(2, 384 * 35, 384 * 40);
  pixels[384 * 35 + 32] = 7;
  const serve = (request, { state, child }) => {
    if (request.op !== "picture") return undefined;
    child.answer({ state: state(), pages: [], image }, pixels);
    return false;
  };
  const { end, asked } = await play(`
    const p = picture();
    return [pixel(24, 51), pixel(-8, 16), row(51), column(0), row(16), p.width * p.height === p.pixels.length, p.pixels[384 * 35 + 32]];`, { serve });
  assert.deepEqual(JSON.parse(end.text), [7, 6, [[-8, 2], [24, 7], [25, 2]], [[16, 6], [51, 2], [56, 6]], [[-8, 6]], true, 7]);
  assert.equal(asked.filter(({ op }) => op === "picture").length, 1);
  assert.match((await play("run(1);\npixel(500, 60)", { serve })).end.message, /RangeError: x 500 is outside of the picture, which has x -8 to 375/);
});

test("a mistake is told with its line, also when a function here has found it", async () => {
  for (const [code, line, message] of [
    ["run(1);\nconst x = ;", 2, /SyntaxError: Unexpected token ';'/],
    ["run(1);\nnothing();", 2, /ReferenceError: nothing is not defined/],
    ["\n\npeek('cuont');", 3, /Error: "cuont" is no label/],
    ["function f() {\n  return peek(70000);\n}\nrun(2, () => { f(); });", 2, /70000 is no address/],
    ["run(1);\nconst all = [...import /* it */ ('node:fs')];", 2, /import does not exist here/],
    ["\nconst fs = await import('fs');", 2, /import does not exist here/],
    ["import fs from 'fs';", 1, /import does not exist here/],
    ["\nlog(import.meta);", 2, /import does not exist here/],
    ["// import()\nlog('import(');\nimport<!-- a comment as well\n('fs');", 3, /import does not exist here/],
    ["log(`import(${import('fs')})`);", 1, /import does not exist here/],
    ["const { import: x } = {};\nimport\n--> and this\n('fs');", 2, /import does not exist here/],
    ["const fs = require('fs');", 1, /require is not defined/],
    ["throw 'bad ' + 1", undefined, /the code threw bad 1/],
    ["joy2('jump')", 1, /joy2: "jump" is not up, down, left, right or fire/],
    ["poke('score', 300)", 1, /300 is no byte from 0 to 255; a word is written as \[low, high\]/],
    ["poke(0xffff, [1, 2])", 1, /run past \$FFFF/],
    ["run(-1)", 1, /the number of frames must be a whole number/],
    ["run(1, 'x')", 1, /the second argument must be a function/],
    ["at('irq', 3)", 1, /at: the second argument must be a function/],
    ["type(5)", 1, /type: the text must be a string/],
    ["run(3, async () => { await run(1); });", 1, /the function must not be async/],
    ["peek()", 1, /must be a label or an address/],
    ["await new Promise(() => {})", undefined, /waits for a promise that nothing settles/],
  ]) {
    const { end } = await play(code);
    assert.equal(end.op, "failed", code);
    assert.equal(end.line, line, `${code}: ${end.message}`);
    assert.match(end.message, message);
  }
});

test("the word import in a text, in a comment and as a name is no import", async () => {
  const { end } = await play(`
    // you cannot use import() here
    const own = { import(x) { return x + 1; }, export: /import (.)/.exec("import a")[1] };
    /* import("fs") */
    return ["call import() to load", \`import(\${own.import(2)})\`, own.export, import_(), { import: 1 }.import];
    function import_() { return "import.meta"; }`);
  assert.equal(end.op, "done", end.message);
  assert.deepEqual(JSON.parse(end.text), ["call import() to load", "import(3)", "a", "import.meta", 1]);
});

test("what the CPU sees is read apart from the RAM, and only read", async () => {
  const { end, asked } = await play(`
    poke(0xe000, 7);
    const all = [peek("cpu $e000"), peek(0xe000), word("cpu $e0ff"), bytes("cpu score+1", 2), peek("CPU  $FFFF")];
    try { poke("cpu score", 1); } catch (error) { all.push(String(error)); }
    try { at("cpu irq", () => {}); } catch (error) { all.push(error.message); }
    run(1); peek("cpu $e000");
    return all;`, { serve: (request, { memory }) => {
    if (request.op === "memory") memory.fill(0x20, 0x11000 + 0xe000, 0x11000 + 0xe001).fill(3, 0x11000 + 0xe0ff, 0x11000 + 0xe101).fill(9, 0x11000 + 0x2000, 0x11000 + 0x2003).fill(5, 0x20fff);
    const names = { "$e000": 0xe000, "$e0ff": 0xe0ff, "score+1": 0x2001, "$FFFF": 0xffff, score: 0x2000, irq: 0xc100 };
    return request.op === "label" ? { address: names[request.name] } : undefined;
  } });
  assert.equal(end.op, "done", end.message);
  assert.deepEqual(JSON.parse(end.text), [0x20, 7, 0x0303, [9, 9], 5, 'TypeError: poke: "cpu ..." is only for peek, word and bytes', 'at: "cpu ..." is only for peek, word and bytes']);
  // Only the bytes that the code has read are asked for, and those of the last stop with them.
  assert.deepEqual(asked.filter(({ op }) => op === "memory").map(({ pages }) => pages).slice(0, 3), [[[0x1f0, 0, 0]], [[0xe0, 0, 0]], [[0x1f0, 255, 255], [0x1f1, 0, 0]]]);
});

test("a function of at() cannot let frames pass", async () => {
  const { end } = await play("at('irq', () => run(1));\nrun(5);", { serve: (request, { state }) => (request.op === "run" ? { state: state(), hit: 0xc100 } : undefined) });
  assert.match(end.message, /run\(\) lets frames pass, which a function of at\(\) cannot/);
  assert.equal(end.line, 1);
});

test("two runs of the same code draw the same random numbers", async () => {
  const [first, second] = [await play("return Math.random()"), await play("return Math.random()")];
  assert.equal(first.end.text, second.end.text);
  assert.ok(Number(first.end.text) > 0 && Number(first.end.text) < 1);
});

test("[A:TOOL-120] the code has no way to files, processes, modules or the network", async () => {
  const server = http.createServer(() => { throw new Error("The code has opened a connection."); });
  await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  try {
    const { end } = await play(`
      const names = ["require", "process", "fetch", "module", "Buffer", "WebSocket", "setTimeout", "WebAssembly", "SharedArrayBuffer", "Atomics", "globalThis.start", "globalThis.main"];
      const found = names.filter((name) => { const [first, second] = name.split("."); return second ? second in globalThis : first in globalThis; });
      const tries = {
        eval: () => (0, eval)("1"), constructor: () => log.constructor("return process")(), array: () => [].constructor.constructor("return process")(),
        generator: () => (function* () {}).constructor("yield process")().next(), error: () => { try { peek(-1); } catch (error) { return error.constructor.constructor("return process")(); } },
        prepare: () => { Error.prepareStackTrace = (_error, sites) => sites.map((site) => site.getThis?.() ?? site.getFunction?.()).filter(Boolean); const all = new Error("x").stack; if (Array.isArray(all) && all.some((one) => one.process || one.constructor?.constructor("return process")())) return "reached"; throw new Error("nothing"); },
        caller: () => { const seen = (function f() { return f.caller; })(); if (seen?.constructor("return process")()) return "reached"; throw new Error("nothing"); },
      };
      for (const [name, action] of Object.entries(tries)) { try { found.push(name + " gave " + String(action())); } catch {} }
      delete Error.prepareStackTrace;
      return found;`);
    assert.equal(end.op, "done", end.message);
    assert.equal(end.text, "[]");
  } finally {
    server.close();
  }
});

test("nothing that the code can get hold of belongs to the process around it", async () => {
  // A foreign object leads to its realm, and from there to Node.
  const { end } = await play(`
    const foreign = (one) => { let last = one; while (Object.getPrototypeOf(last) !== null) last = Object.getPrototypeOf(last); return last !== Object.prototype; };
    const found = [];
    const note = (name, one) => { if (one !== null && (typeof one === "object" || typeof one === "function") && foreign(one)) found.push(name); };
    const caught = (name, action) => { try { note(name, action()); } catch (error) { note(name, error); } };
    let deep = () => { try { deep(); } catch (error) { note("overflow", error); caught("overflow", () => log("x")); caught("overflow", () => run(1)); caught("overflow", () => cpu()); } };
    deep();
    const { set } = Uint8Array.prototype;
    Uint8Array.prototype.set = function (...all) { note("set", this); all.forEach((one) => note("set", one)); return set.apply(this, all); };
    peek("score"); run(1); peek(0x4000); pixel(0, 100);
    Uint8Array.prototype.set = set;
    Object.prototype.toJSON = function () { note("toJSON", this); return undefined; };
    caught("stringify", () => log("x")); caught("stringify", () => run(1));
    delete Object.prototype.toJSON;
    Error.prepareStackTrace = (error, sites) => { note("sites", sites); note("sites", error); for (const site of sites) { note("this", site.getThis()); note("function", site.getFunction()); } return []; };
    caught("trace", () => new Error("x").stack); caught("trace", () => { try { peek(-1); } catch (error) { return error.stack; } });
    delete Error.prepareStackTrace;
    note("global", Object.getPrototypeOf(globalThis));
    return [...new Set(found)];`, { serve: (request, { state, child }) => {
    if (request.op !== "picture") return undefined;
    child.answer({ state: state(), pages: [], image: { x: -8, y: 16, width: 384, height: 272, id: 1 } }, Buffer.alloc(384 * 272));
    return false;
  } });
  assert.equal(end.op, "done", end.message);
  assert.equal(end.text, "[]");
});

test("[A:TOOL-120 A:TOOL-121] Node refuses files, processes and workers to the process around the code, but not the network", async () => {
  const server = http.createServer((_request, response) => response.end("open"));
  await new Promise((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  const probe = `
    import fs from "node:fs"; import { execFileSync } from "node:child_process"; import { Worker } from "node:worker_threads";
    const tries = { read: () => fs.readFileSync("/etc/hostname"), write: () => fs.writeFileSync("/tmp/c64bridge-never", "x"), process: () => execFileSync("ls"), worker: () => new Worker("1", { eval: true }), code: () => new Function("return 1")() };
    const refused = Object.entries(tries).filter(([, action]) => { try { action(); return false; } catch { return true; } }).map(([name]) => name);
    console.log(JSON.stringify({ refused, network: await (await fetch("http://127.0.0.1:${server.address().port}/")).text() }));`;
  try {
    // Bun runs the code on the Node.js of the computer as well.
    const { stdout } = await promisify(execFile)("node", [...isolation(false), "--input-type=module", "--eval", probe], { env: { PATH: process.env.PATH } });
    assert.deepEqual(JSON.parse(stdout), { refused: ["read", "write", "process", "worker", "code"], network: "open" });
  } finally {
    server.close();
  }
});

test("[A:TOOL-120] a loop that lets no frame pass ends with its line and what was logged before", async () => {
  const { end, log } = await play("log('before');\nrun(1);\nlet n = 0;\nfor (;;) {\n  n += Math.sqrt(n);\n}", { limits: 700 });
  assert.match(end.message, /ran for 0\.7 s without a call that lets frames pass/);
  if (process.allowedNodeEnvironmentFlags.has("--allow-inspector")) assert.ok(end.line >= 4 && end.line <= 5, `line ${end.line}`);
  assert.deepEqual(log, ["0 before"]);
});

test("a loop that catches everything, or runs after an await, ends as well", async () => {
  for (const code of ["for (;;) { try { for (;;) {} } catch {} }", "await 1;\nfor (;;) {}", "async function f() { for (;;) await 1; }\nawait f();", "/^(a+)+$/.test('a'.repeat(60) + 'b')"]) {
    const { end } = await play(code, { limits: 500 });
    assert.match(end.message, /without a call that lets frames pass/, code);
  }
});

test("a process that does not hear the signal is killed", async () => {
  const child = new CodeProcess("for (;;) {}", 300);
  const process = child.child;
  const kill = process.kill.bind(process);
  process.kill = (signal) => (signal === "SIGINT" ? true : kill(signal));
  await child.next();
  child.answer({ state: { frame: 0 } });
  const began = Date.now();
  const { op, message } = await child.next();
  assert.ok(Date.now() - began < 60_000, "without the end that the process has for a server that is gone");
  assert.equal(op, "failed");
  assert.match(message, /without a call that lets frames pass/);
  await child.close();
  assert.equal(process.signalCode, "SIGKILL");
});

test("[A:TOOL-120] too much memory ends the run, in objects and in arrays of bytes", async () => {
  // The second one ends by itself, should the limit not work.
  for (const code of ["const all = []; for (;;) all.push({ a: [1, 2, 3], b: 'x'.repeat(10) });", "const all = []; for (let i = 0; i < 250; i += 1) all.push(new Uint8Array(1e7).fill(1));"]) {
    const { end } = await play(code, { limits: 60_000 });
    assert.match(end.message, /needed too much memory/, code);
  }
});

test("a long log is cut, not kept without a limit", async () => {
  const { end, log, dropped } = await play("for (let i = 0; i < 3000; i += 1) log('x'.repeat(5000));");
  assert.equal(end.op, "done");
  assert.ok(dropped > 1000 && log.length + dropped === 3000, `${log.length} + ${dropped}`);
  assert.ok(log[0].length < 4100);
});

test("a cancelled wait and the end of the server leave no process", async () => {
  const controller = new AbortController();
  const child = new CodeProcess("for (;;) {}");
  setTimeout(() => controller.abort(new Error("cancelled")), 200);
  await assert.rejects(child.next(controller.signal).then(() => child.next(controller.signal)), /cancelled/);
  await child.close();
  await child.close();
});

test("the process ends with a server that was killed", async () => {
  const script = `import { CodeProcess } from ${JSON.stringify(new URL("../src/testing/code/codeProcess.ts", import.meta.url).href)};
    const child = new CodeProcess("run(1);"); await child.next(); console.log(child.child.pid); setInterval(() => {}, 1000);`;
  const server = spawn("node", ["--import", new URL("../node_modules/tsx/dist/loader.mjs", import.meta.url).href, "--input-type=module", "--eval", script], { stdio: ["ignore", "pipe", "inherit"], env: { PATH: process.env.PATH, HOME: process.env.HOME } });
  const pid = Number(String(await new Promise((resolve) => { server.stdout.once("data", resolve); })));
  const runs = () => processAlive(pid);
  assert.ok(pid > 0 && runs());
  server.kill("SIGKILL");
  for (let waited = 0; runs() && waited < 100; waited += 1) await new Promise((resolve) => { setTimeout(resolve, 100); });
  assert.equal(runs(), false);
});

const lines = (...texts) => texts.map((text, index) => (Array.isArray(text) ? { frame: text[0], text: text[1] } : { frame: index, text }));

test("the difference of two logs is what one has and the other has not, whatever the frame", () => {
  assert.deepEqual(differences(lines("a", "b"), lines("a", [9, "b"])), []);
  assert.deepEqual(differences(lines("a", "b", "c"), lines("a", "c")), [{ left: [1], right: [] }]);
  assert.deepEqual(differences(lines("a", "x", "c", "d"), lines("a", "y", "c", "n", "d")), [{ left: [1], right: [1] }, { left: [], right: [3] }]);
  // Values of the same frames belong together, also when a later one has the value of an earlier one.
  assert.deepEqual(differences(lines("0", "2", "4"), lines("0", "1", "2")), [{ left: [1, 2], right: [1, 2] }]);
  assert.deepEqual(differences(lines("0", "2", "4"), lines("0", "1", [3, "2"])), [{ left: [], right: [1] }, { left: [2], right: [] }]);
  // One log is behind by one line: that is the difference, not every line.
  const steps = Array.from({ length: 20 }, (_, index) => `step ${index}`);
  assert.deepEqual(differences(lines("late", ...steps.slice(0, -1)), lines(...steps)), [{ left: [0], right: [] }, { left: [], right: [19] }]);
  assert.deepEqual(differences(lines(), lines("a")), [{ left: [], right: [0] }]);
  // Too many lines for the exact way: place by place.
  const many = (offset) => lines(...Array.from({ length: 3000 }, (_, index) => (index % 2 === 0 ? `${index}` : `${index + offset}`)));
  assert.equal(differences(many(0), many(5000)).length, 1500);
});
