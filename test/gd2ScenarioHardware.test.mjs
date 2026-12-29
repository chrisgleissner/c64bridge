// Roadmap T1 (c) on the c64u mock backend: the test-hook program passes the scenario in exact mode.
// The mock runs no 6502 code, so the test steps a small machine model between REST requests: the
// real th_poll routine of the fixture runs on the mock's RAM through the sidsource CPU emulator, and the
// sprite logic of sprite.asm (X + 1 per frame while fire is held on port 2) is modelled in JavaScript.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Cpu6502 } from "../node_modules/sidsource/dist/sidSourceEmulator.js";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";
import { HardwareScenarioDriver } from "../src/testing/scenarioRunnerHardware.js";
import { evaluateAssert } from "../src/testing/assertions.js";
import { ScenarioValidationError, parseTimeline, runScenario } from "../src/testing/scenario.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { context, withMocks } from "./helpers/gd2Mocks.mjs";

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "gd2");

/** sprite.asm with the hook inlined, assembled at $C000 (the mock mirrors the firmware's BASIC relink at $0801). */
function buildProgram(withHook = true) {
  const hook = fs.readFileSync(path.join(fixtures, "testhook", "testhook.asm"), "utf8");
  const source = fs.readFileSync(path.join(fixtures, "scenario", "sprite.asm"), "utf8")
    .replace('.include "../testhook/testhook.asm"', hook);
  const result = assemblyToPrgDetailed(`* = $c000\n${source}`);
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? "/tmp"), "c64bridge-gd2-hw-"));
  const prgPath = path.join(dir, "sprite.prg");
  const symbolsFile = path.join(dir, "sprite.lbl");
  fs.writeFileSync(prgPath, result.prg);
  fs.writeFileSync(symbolsFile, [...result.symbols].map(([name, address]) => `al C:${address.toString(16).padStart(4, "0")} .${name}`).join("\n"));
  return { dir, prgPath, symbolsFile, symbols: result.symbols, program: withHook ? { prgPath, symbolsFile } : { prgPath } };
}

/**
 * A client whose reads of th_frame let the model run `perRead` frames while the machine runs. Each
 * frame calls the real th_tick of the fixture on the mock's RAM, which spins while th_frame equals
 * th_halt: a call that does not return is a halted CPU. With `ignoreHalt` the model is a program
 * whose frame tick does not halt.
 */
function steppedClient(client, c64u, symbols, { perRead = 1, ignoreHalt = false } = {}) {
  const memory = c64u.state.memory;
  const cpu = new Cpu6502(memory);
  const frameAddress = symbols.get("th_frame");
  const tick = () => {
    if (ignoreHalt) {
      const frame = (memory[frameAddress] | (memory[frameAddress + 1] << 8)) + 1;
      memory[frameAddress] = frame & 0xff;
      memory[frameAddress + 1] = frame >> 8;
    } else {
      cpu.sp = 0xff;
      try { cpu.call(symbols.get("th_tick"), {}, 100); } catch { return false; }
    }
    cpu.sp = 0xff;
    cpu.call(symbols.get("th_poll"));
    if ((memory[symbols.get("th_joy")] & 0x10) === 0) {
      const x = memory[0xd000] + 1;
      memory[0xd000] = x & 0xff;
      if (x > 0xff) memory[0xd010] ^= 1;
    }
    return true;
  };
  memory[0xd000] = 24;
  memory[0xd015] = 1;
  const proxy = new Proxy(client, {
    get(target, key) {
      if (key === "readMemoryRaw") {
        return (address, length) => {
          if (address === frameAddress) {
            for (let i = 0; i < perRead; i += 1) if (!tick()) break;
          }
          return target.readMemoryRaw(address, length);
        };
      }
      const value = target[key];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { proxy };
}

/** Fire from frame 10 to 99 and from `secondPress` on, as in the VICE run of gd2ScenarioVice.test.mjs. */
function timeline(secondPress) {
  return [
    { frame: 10, input: { joy2: ["fire"] } },
    { frame: 50, assert: [{ sprite: { index: 0, x: 64 } }] },
    { frame: 100, input: { joy2: [] } },
    { frame: secondPress, input: { joy2: ["fire"] } },
    { frame: 150, assert: [{ sprite: { index: 0, x: 144 } }, { memory: { at: "th_frame", type: "u16", equals: 150 } }] },
    { frame: 300, assert: [{ sprite: { index: 0, x: 294, enabled: true } }] },
  ];
}

const request = (program, secondPress) => ({
  op: "run_scenario", program, frameClock: { label: "frame_tick" }, maxFrames: 301, timeline: timeline(secondPress), verbose: true,
});

test("c64u mock: the test-hook program passes the 300-frame scenario in exact mode; the tape drives the input", async () => {
  const built = buildProgram();
  try {
    await withMocks("c64u", async (client, _vice, c64u) => {
      const { proxy } = steppedClient(client, c64u, built.symbols);
      const result = await toolRegistry.invoke("c64_test", request(built.program, 120), context(proxy, "c64u"));
      assert.equal(result.isError, undefined, JSON.stringify(result.content));
      const data = result.structuredContent.data;
      assert.equal(data.mode, "exact");
      assert.equal(data.passed, true, JSON.stringify(data.failed));
      assert.equal(data.framesRun, 301);
      assert.equal(data.steps.length, 6);
      // The driver wrote the tape and set the mode; it paused to read and resumed at the end.
      assert.equal(c64u.state.memory[built.symbols.get("th_mode")], 1, "th_mode was set (the hook sets it to 0 only at the tape end)");
      assert.ok(!c64u.state.lastPause, "the machine was never paused: th_halt holds the CPU");
      const halt = built.symbols.get("th_halt");
      assert.deepEqual([c64u.state.memory[halt], c64u.state.memory[halt + 1]], [0xff, 0xff], "th_halt is released at the end");
      assert.equal(c64u.state.resets, 1);
      assert.equal(c64u.state.loadCount, 1);
    });
  } finally {
    fs.rmSync(built.dir, { recursive: true, force: true });
  }
});

test("c64u mock: shifting one input step by one frame fails the assertion at frame 150", async () => {
  const built = buildProgram();
  try {
    await withMocks("c64u", async (client, _vice, c64u) => {
      const { proxy } = steppedClient(client, c64u, built.symbols);
      const result = await toolRegistry.invoke("c64_test", request(built.program, 121), context(proxy, "c64u"));
      const data = result.structuredContent.data;
      assert.equal(data.passed, false);
      assert.deepEqual(data.failed.find((entry) => entry.frame === 150 && entry.kind === "sprite"), {
        frame: 150, kind: "sprite", step: 4, expected: { x: 144 }, observed: { x: 143 },
      });
    });
  } finally {
    fs.rmSync(built.dir, { recursive: true, force: true });
  }
});

test("c64u mock: a program whose frame tick ignores th_halt gives a frame-clock failure, never evaluated at another frame", async () => {
  const built = buildProgram();
  try {
    await withMocks("c64u", async (client, _vice, c64u) => {
      const { proxy } = steppedClient(client, c64u, built.symbols, { perRead: 3, ignoreHalt: true });
      const result = await toolRegistry.invoke("c64_test", {
        op: "run_scenario", program: built.program, frameClock: { label: "frame_tick" }, maxFrames: 100,
        timeline: [{ frame: 50, assert: [{ sprite: { index: 0, x: 24 } }] }],
      }, context(proxy, "c64u"));
      const data = result.structuredContent.data;
      assert.equal(data.passed, false);
      assert.deepEqual(data.failed.map((entry) => entry.kind), ["frameClock", "sprite"]);
      assert.match(data.failed[0].observed, /Frame 50 was missed: th_frame already reads 51/);
      assert.equal(data.failed[1].observed, "not reached", "the assertion has no observation of its own");
      const halt = built.symbols.get("th_halt");
      assert.deepEqual([c64u.state.memory[halt], c64u.state.memory[halt + 1]], [0xff, 0xff], "th_halt is released after the failure");
    });
  } finally {
    fs.rmSync(built.dir, { recursive: true, force: true });
  }
});

/** Runs `steps` in tolerance mode on a fresh mock; the wall clock is a counter and each frame boundary crossed while sleeping runs the model. */
async function runTolerance(built, steps, check) {
  await withMocks("c64u", async (client, _vice, c64u) => {
    let time = 0;
    let frames = 0;
    const frameMs = 1000 / 50.125;
    const memory = c64u.state.memory;
    const driver = new HardwareScenarioDriver(client, {
      program: fs.readFileSync(built.prgPath),
      symbols: new Map(),
      now: () => time,
      sleep: async (ms) => {
        time += ms;
        while ((frames + 1) * frameMs <= time + 1e-6) {
          frames += 1;
          if (c64u.state.inputState.joysticks.find((joystick) => joystick.port === 2)?.inputs.includes("fire")) memory[0xd000] += 1;
        }
      },
    });
    assert.deepEqual(driver.modes, ["tolerance"]);
    memory[0xd000] = 24;
    const result = await runScenario(parseTimeline(steps, 100), driver, { maxFrames: 100 });
    check(result, c64u);
  });
}

test("c64u mock: a program without the hook runs in tolerance mode over REST; windowFrames absorb the timing", async () => {
  const built = buildProgram();
  try {
    // Fire is pressed at frame 10; the model moves the sprite at the end of each frame, so X is 63 at frame 49 and 64 at frame 50.
    await runTolerance(built, [
      { frame: 10, input: { joy2: ["fire"] } },
      { frame: 49, assert: [{ sprite: { index: 0, x: 64 }, windowFrames: 2 }] },
      { frame: 60, input: { joy2: [] } },
    ], (result, c64u) => {
      assert.equal(result.mode, "tolerance");
      assert.equal(result.passed, true, JSON.stringify(result.failed));
      assert.deepEqual(c64u.state.inputState.joysticks.find((joystick) => joystick.port === 2).inputs, [], "the fire line is released");
    });
    await runTolerance(built, [
      { frame: 10, input: { joy2: ["fire"] } },
      { frame: 49, assert: [{ sprite: { index: 0, x: 64 } }] },
    ], (result, c64u) => {
      assert.deepEqual(result.failed.map((entry) => entry.observed), [{ x: 63 }]);
      assert.deepEqual(c64u.state.inputState.joysticks.find((joystick) => joystick.port === 2).inputs, [], "the fire line is released after the run");
    });
  } finally {
    fs.rmSync(built.dir, { recursive: true, force: true });
  }
});

test("c64u: mode exact needs the hook labels; frameHash, captures and key input are refused before the machine is touched", async () => {
  const built = buildProgram();
  try {
    await withMocks("c64u", async (client, _vice, c64u) => {
      const noHook = await toolRegistry.invoke("c64_test", {
        op: "run_scenario", program: { prgPath: built.prgPath }, frameClock: { label: "x" }, maxFrames: 10, mode: "exact",
        timeline: [{ frame: 1, assert: [{ memory: { at: "$0400", type: "u8", min: 0 } }] }],
      }, context(client, "c64u"));
      assert.equal(noHook.isError, true);
      assert.match(noHook.content[0].text, /c64u runs scenarios in tolerance mode, not exact/);
      for (const [step, pattern] of [
        [{ frame: 1, assert: [{ frameHash: "abcdabcd" }] }, /frameHash assertions need the vice backend/],
        [{ frame: 1, capture: { name: "a" } }, /captures need the vice backend/],
        [{ frame: 1, input: { key: "Y" } }, /key input is not supported on hardware/],
      ]) {
        const result = await toolRegistry.invoke("c64_test", {
          op: "run_scenario", program: built.program, frameClock: { label: "frame_tick" }, maxFrames: 10, timeline: [step],
        }, context(client, "c64u"));
        assert.equal(result.isError, true);
        assert.match(result.content[0].text, pattern);
      }
      assert.equal(c64u.state.resets, 0, "no reset was sent");
    });
  } finally {
    fs.rmSync(built.dir, { recursive: true, force: true });
  }
});

test("c64u mock: assertions at frame 0 and only at assertion frames halt the CPU; the halt matches the VICE stop", async () => {
  const built = buildProgram();
  try {
    await withMocks("c64u", async (client, _vice, c64u) => {
      const { proxy } = steppedClient(client, c64u, built.symbols);
      const halts = [];
      const halt = built.symbols.get("th_halt");
      const spy = new Proxy(proxy, {
        get(target, key) {
          if (key === "writeMemoryRaw") {
            return (address, bytes) => {
              if (address === halt) halts.push(bytes[0] | (bytes[1] << 8));
              return target.writeMemoryRaw(address, bytes);
            };
          }
          const value = target[key];
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const result = await toolRegistry.invoke("c64_test", {
        op: "run_scenario", program: built.program, frameClock: { label: "frame_tick" }, maxFrames: 100,
        timeline: [
          { frame: 0, assert: [{ memory: { at: "th_frame", type: "u16", equals: 0 } }, { sprite: { index: 0, x: 24 } }] },
          { frame: 5, input: { joy2: ["fire"] } },
          { frame: 20, assert: [{ sprite: { index: 0, x: 39 } }] },
          { frame: 20, assert: [{ memory: { at: "th_frame", type: "u16", equals: 20 } }] },
        ],
      }, context(spy, "c64u"));
      const data = result.structuredContent.data;
      assert.equal(data.passed, true, JSON.stringify(data.failed));
      // First target before the start, the next target at the release after frame 0, then never when the run ends.
      assert.deepEqual(halts, [0, 20, 0xffff]);
    });
  } finally {
    fs.rmSync(built.dir, { recursive: true, force: true });
  }
});

test("c64u: tapeAddress below $0400, over the PRG or over a hook label is refused before the machine is touched", async () => {
  const built = buildProgram();
  try {
    await withMocks("c64u", async (client, _vice, c64u) => {
      for (const [address, pattern] of [
        [0x0200, /below minimum/],
        [0xc000, /overlaps the PRG/],
      ]) {
        const result = await toolRegistry.invoke("c64_test", {
          op: "run_scenario", program: { ...built.program, tapeAddress: address }, frameClock: { label: "frame_tick" }, maxFrames: 10,
          timeline: [{ frame: 1, assert: [{ memory: { at: "th_frame", type: "u16", min: 0 } }] }],
        }, context(client, "c64u"));
        assert.equal(result.isError, true, String(address));
        assert.match(result.content[0].text, pattern);
      }
      // A label that lies outside the PRG (data after its end).
      const symbols = new Map(built.symbols).set("th_joy", 0xc800);
      const driver = new HardwareScenarioDriver(client, { program: fs.readFileSync(built.prgPath), symbols, tapeAddress: 0xc7fe });
      await assert.rejects(
        () => runScenario(parseTimeline([{ frame: 1, assert: [{ memory: { at: "th_frame", type: "u16", min: 0 } }] }], 10), driver, { maxFrames: 10, symbols }),
        (error) => error instanceof ScenarioValidationError && /overlaps th_joy/.test(error.message),
      );
      // The hook's own variables count too: th_line holds the raster line while th_tick halts.
      const lineSymbols = new Map(built.symbols).set("th_line", 0xc900);
      const lineDriver = new HardwareScenarioDriver(client, { program: fs.readFileSync(built.prgPath), symbols: lineSymbols, tapeAddress: 0xc8ff });
      await assert.rejects(
        () => runScenario(parseTimeline([{ frame: 1, assert: [{ memory: { at: "th_frame", type: "u16", min: 0 } }] }], 10), lineDriver, { maxFrames: 10, symbols: lineSymbols }),
        (error) => error instanceof ScenarioValidationError && /overlaps th_line/.test(error.message),
      );
      assert.equal(c64u.state.resets, 0);
    });
  } finally {
    fs.rmSync(built.dir, { recursive: true, force: true });
  }
});

test("c64u mock: replay skips frameHash assertions with a note; run_scenario refuses them", async () => {
  const built = buildProgram();
  try {
    await withMocks("c64u", async (client, _vice, c64u) => {
      const { proxy } = steppedClient(client, c64u, built.symbols);
      const file = path.join(built.dir, "recorded.json");
      fs.writeFileSync(file, JSON.stringify([
        { frame: 3, input: { joy2: ["fire"] } },
        { frame: 20, assert: [{ memory: { at: "th_frame", type: "u16", equals: 20 } }, { frameHash: "abcdabcd" }] },
        { frame: 21, assert: [{ frameHash: "abcdabcd" }] },
      ]));
      const result = await toolRegistry.invoke("c64_test", {
        op: "replay", program: built.program, frameClock: { label: "frame_tick" }, timelinePath: file, maxFrames: 30,
      }, context(proxy, "c64u"));
      const data = result.structuredContent.data;
      assert.equal(data.passed, true, JSON.stringify(data.failed));
      assert.equal(data.mode, "exact");
      assert.deepEqual(data.notes, ["2 frameHash assertions skipped: the picture hash can only be checked on vice."]);
    });
  } finally {
    fs.rmSync(built.dir, { recursive: true, force: true });
  }
});

test("c64u mock: tolerance mode reports where frame 0 starts: the first th_frame change with the hook, the start command without it", async () => {
  const built = buildProgram();
  try {
    await withMocks("c64u", async (client, _vice, c64u) => {
      const { proxy } = steppedClient(client, c64u, built.symbols);
      let time = 0;
      const driver = new HardwareScenarioDriver(proxy, {
        program: fs.readFileSync(built.prgPath), symbols: built.symbols, now: () => time, sleep: async (ms) => { time += ms; },
      });
      const result = await runScenario(parseTimeline([{ frame: 2, assert: [{ memory: { at: "th_halt", type: "u16", equals: 0xffff } }] }], 10), driver, { maxFrames: 10, mode: "tolerance", symbols: built.symbols });
      assert.equal(result.mode, "tolerance");
      assert.equal(result.passed, true, JSON.stringify(result.failed));
      assert.deepEqual(driver.notes, []);
    });
    await withMocks("c64u", async (client) => {
      let time = 0;
      const driver = new HardwareScenarioDriver(client, {
        program: fs.readFileSync(built.prgPath), symbols: new Map(), now: () => time, sleep: async (ms) => { time += ms; },
      });
      await runScenario(parseTimeline([{ frame: 1, assert: [{ memory: { at: "$0400", type: "u8", min: 0 } }] }], 10), driver, { maxFrames: 10 });
      assert.equal(driver.notes.length, 1);
      assert.match(driver.notes[0], /counted from the moment the start command was sent/);
    });
  } finally {
    fs.rmSync(built.dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------------------- test server on the Ultimate path

function sendLine(port, text) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ port, host: "127.0.0.1" }, () => socket.write(text));
    socket.setEncoding("latin1");
    socket.once("data", (reply) => { socket.destroy(); resolve(reply.trim()); });
    socket.on("error", reject);
  });
}

function portClosed(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    socket.on("connect", () => { socket.destroy(); resolve(false); });
    socket.on("error", () => resolve(true));
  });
}

async function unusedPort() {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** Wraps the client so that `before` runs at the first frame read (the run is under way) and `fail` makes that read throw. */
function observedClient(proxy, { before, fail } = {}) {
  let first = true;
  return new Proxy(proxy, {
    get(target, key) {
      if (key === "readMemoryRaw") {
        return async (address, length) => {
          if (first) {
            first = false;
            await before?.();
            if (fail) throw fail;
          }
          return target.readMemoryRaw(address, length);
        };
      }
      const value = target[key];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

const serverTimeline = [{ frame: 5, assert: [{ sprite: { index: 0, x: 24 } }] }];

test("c64u mock: run_scenario with a server returns the request log and a loopback note, and closes the port", async () => {
  const built = buildProgram();
  try {
    await withMocks("c64u", async (client, _vice, c64u) => {
      const { proxy } = steppedClient(client, c64u, built.symbols);
      const port = await unusedPort();
      const seen = observedClient(proxy, { before: async () => { assert.equal(await sendLine(port, "SCORE C64 777\n"), "OK 1 1"); } });
      const result = await toolRegistry.invoke("c64_test", {
        op: "run_scenario", program: built.program, frameClock: { label: "frame_tick" }, maxFrames: 10, timeline: serverTimeline,
        server: { kind: "leaderboard", port },
      }, context(seen, "c64u"));
      assert.equal(result.isError, undefined, JSON.stringify(result.content));
      const data = result.structuredContent.data;
      assert.deepEqual(data.server.requests.map((entry) => [entry.request, entry.response]), [["SCORE C64 777", "OK 1 1"]]);
      assert.equal(data.server.host, "127.0.0.1");
      assert.ok(data.notes.some((note) => /which a real Ultimate cannot reach/.test(note)), JSON.stringify(data.notes));
      assert.equal(await portClosed(port), true);
    });
  } finally {
    fs.rmSync(built.dir, { recursive: true, force: true });
  }
});

test("c64u mock: the server port is closed when the run fails, and no loopback note appears with an explicit bind", async () => {
  const built = buildProgram();
  try {
    await withMocks("c64u", async (client, _vice, c64u) => {
      const { proxy } = steppedClient(client, c64u, built.symbols);
      const port = await unusedPort();
      let listening = false;
      const seen = observedClient(proxy, { before: async () => { listening = !(await portClosed(port)); }, fail: new Error("device lost") });
      const failed = await toolRegistry.invoke("c64_test", {
        op: "run_scenario", program: built.program, frameClock: { label: "frame_tick" }, maxFrames: 10, timeline: serverTimeline,
        server: { kind: "leaderboard", port },
      }, context(seen, "c64u"));
      assert.equal(failed.isError, true);
      assert.equal(listening, true, "the server was listening while the run was under way");
      assert.equal(await portClosed(port), true);
    });
    await withMocks("c64u", async (client, _vice, c64u) => {
      const { proxy } = steppedClient(client, c64u, built.symbols);
      const port = await unusedPort();
      const result = await toolRegistry.invoke("c64_test", {
        op: "run_scenario", program: built.program, frameClock: { label: "frame_tick" }, maxFrames: 10, timeline: serverTimeline,
        server: { kind: "leaderboard", port, bind: "loopback" },
      }, context(proxy, "c64u"));
      assert.equal(result.isError, undefined, JSON.stringify(result.content));
      assert.equal(result.structuredContent.data.notes, undefined);
    });
  } finally {
    fs.rmSync(built.dir, { recursive: true, force: true });
  }
});

test("c64u mock: audio assertions analyse captured audio, reject voice, and need a capture source", async () => {
  const built = buildProgram();
  try {
    await withMocks("c64u", async (client) => {
      const rate = 48000;
      const tone = Float32Array.from({ length: 4800 }, (_, i) => 0.4 * Math.sin((2 * Math.PI * 440 * i) / rate));
      let captures = 0;
      const make = (captureAudio) => new HardwareScenarioDriver(client, {
        program: fs.readFileSync(built.prgPath), symbols: new Map(), now: () => 0, sleep: async () => {}, ...(captureAudio ? { captureAudio } : {}),
      });
      const plan = (audio) => parseTimeline([{ frame: 1, assert: [{ audio }] }], 10);
      // No capture source: rejected before the machine is touched.
      await assert.rejects(() => make().start({ mode: "tolerance", steps: plan({ active: true }), actions: new Map(), asserts: [], lastFrame: 1, frames: [1] }), (error) => error.path === "$.timeline[0].assert[0].audio");
      // voice cannot be measured from captured audio.
      await assert.rejects(() => make(async () => ({ samples: tone, sampleRate: rate })).start({ mode: "tolerance", steps: plan({ voice: 1, active: true }), actions: new Map(), asserts: [], lastFrame: 1, frames: [1] }), (error) => error.path === "$.timeline[0].assert[0].audio.voice");
      // The observer analyses the mocked capture and never reads $D400.
      const driver = make(async () => { captures += 1; return { samples: tone, sampleRate: rate }; });
      const outcome = await evaluateAssert({ audio: { active: true, levelMin: 35, clicksMax: 0 } }, driver.observer, new Map());
      assert.equal(outcome.passed, true, JSON.stringify(outcome));
      assert.equal(captures, 1);
      assert.equal(outcome.observed.source, "samples");
    });
  } finally {
    fs.rmSync(built.dir, { recursive: true, force: true });
  }
});

test("tape planner: the default tape goes two pages after the PRG, or after the highest declared segment end", async () => {
  const { defaultTapeAddress } = await import("../src/testing/scenarioRunnerHardware.js");
  // Starfall: the PRG ends at $2990 (exclusive $2991) and the music variables run to $2B0A.
  assert.equal(defaultTapeAddress(0x2991), 0x2b00, "without segments: the page after the PRG end, plus one page");
  assert.equal(defaultTapeAddress(0x2991, 0x2b0a), 0x2d00, "with segments: after the highest segment end");
  assert.equal(defaultTapeAddress(0x2991, 0x1000), 0x2b00, "a segment end below the PRG end changes nothing");
  assert.equal(defaultTapeAddress(0xc100, 0xc1ff), 0xc300);
});

test("c64u mock: program.project runs the build output and places the tape after the declared segments", async () => {
  const built = buildProgram();
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? "/tmp"), "c64bridge-gd2-hwproj-"));
  try {
    const hook = fs.readFileSync(path.join(fixtures, "testhook", "testhook.asm"), "utf8");
    const source = fs.readFileSync(path.join(fixtures, "scenario", "sprite.asm"), "utf8").replace('.include "../testhook/testhook.asm"', hook);
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src", "main.asm"), ` .segment code\n* = $c000\n${source}`);
    fs.writeFileSync(path.join(dir, "c64project.json"), JSON.stringify({
      name: "hw", toolchain: { kind: "builtin" }, sources: ["src/main.asm"], entry: "src/main.asm",
      segments: [{ name: "code", start: "$C000", end: "$C7FF", kind: "code" }, { name: "vars", start: "$C800", end: "$C9FF", kind: "data" }],
    }));
    const build = await toolRegistry.invoke("c64_project", { op: "build", dir }, context(undefined, "vice"));
    assert.notEqual(build.isError, true, build.content[0].text);
    await withMocks("c64u", async (client, _vice, c64u) => {
      const { proxy } = steppedClient(client, c64u, built.symbols);
      const result = await toolRegistry.invoke("c64_test", { ...request({ project: dir }, 120) }, context(proxy, "c64u"));
      const data = result.structuredContent.data;
      assert.equal(data.mode, "exact", JSON.stringify(data));
      assert.equal(data.passed, true, JSON.stringify(data.failed));
      // The first tape run (frames 0-9 without input) is at $CB00, after the vars segment ($C9FF).
      assert.deepEqual([...c64u.state.memory.slice(0xcb00, 0xcb03)], [10, 0xff, 0xff]);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(built.dir, { recursive: true, force: true });
  }
});
