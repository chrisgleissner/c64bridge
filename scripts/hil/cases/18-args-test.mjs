// Arguments that change behaviour: c64_test.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { assemble, assert, repoFile } from "../lib.mjs";

const J = (v) => JSON.stringify(v);

async function sprite(c) {
  if (c.shared.sprite2) return c.shared.sprite2;
  const file = repoFile("test/fixtures/gd2/scenario/sprite.asm");
  const built = await assemble(fs.readFileSync(file, "utf8"), { dir: path.join(c.work, "sprite2"), name: "sprite", fileName: file });
  return (c.shared.sprite2 = { prgPath: built.prgPath, symbolsFile: built.symbolsFile });
}
const FC = { label: "frame_tick" };
const SHORT = [{ frame: 10, input: { joy2: ["fire"] } }, { frame: 50, assert: [{ sprite: { index: 0, x: 64 } }] }];
const closed = (port) => new Promise((res) => { const s = net.connect(port, "127.0.0.1"); s.once("connect", () => { s.destroy(); res(false); }); s.once("error", () => res(true)); });

export default {
  "(args) unit: prgPath, symbolsFile, defaultMaxCycles": {
    async run(c) {
      const built = await assemble("*=$C000\nadd1: clc\n adc #1\n rts\nforever: jmp forever\n", { dir: path.join(c.work, "unit"), name: "u" });
      // prgPath and symbolsFile instead of source: the entry is a label from the label file.
      const ok = (await c.must("c64_test", { op: "unit", prgPath: built.prgPath, symbolsFile: built.symbolsFile, entry: "add1", cases: [{ in: { a: 4 }, expect: { a: 5 } }, { in: { a: 255 }, expect: { a: 0, flags: { c: true, z: true } } }] })).val;
      assert.equal(ok.passed, true, J(ok.failures));
      assert.equal(ok.total, 2);
      // defaultMaxCycles bounds a runaway routine.
      const loop = (await c.must("c64_test", { op: "unit", prgPath: built.prgPath, symbolsFile: built.symbolsFile, entry: "forever", cases: [{}], defaultMaxCycles: 500 })).val;
      assert.equal(loop.passed, false);
      assert.match(J(loop.failures[0]), /more than 500 cycles/);
    },
  },
  "(args) run_scenario VICE: timelinePath, snapshot, mode, machine, server, replay verbose": {
    skip: { hw: "VICE-only arguments (snapshot); the hardware variants are in the next case" },
    timeoutMs: 400000,
    async run(c) {
      const program = await sprite(c);
      const tlFile = path.join(c.work, "short.json");
      fs.writeFileSync(tlFile, JSON.stringify(SHORT));
      // timelinePath: the same scenario from a file; mode exact is the only VICE mode.
      const a = (await c.must("c64_test", { op: "run_scenario", program, frameClock: FC, maxFrames: 60, timelinePath: tlFile, mode: "exact" }, { timeoutMs: 120000 })).val;
      assert.equal(a.passed, true, J(a.failed)); assert.equal(a.mode, "exact");
      // snapshot: start from a VICE snapshot of the running program.
      await c.must("c64_program", { op: "run_prg", path: program.prgPath, symbolsFile: program.symbolsFile });
      await new Promise((r) => setTimeout(r, 1500));
      const snap = path.join(c.work, "sprite.vsf");
      await c.must("c64_vice", { op: "snapshot_save", path: snap }, { timeoutMs: 60000 });
      const s = (await c.must("c64_test", { op: "run_scenario", program, snapshot: snap, frameClock: FC, maxFrames: 60, timeline: [{ frame: 5, assert: [{ memory: { at: "th_frame", type: "u16", min: 0 } }] }] }, { timeoutMs: 120000 })).val;
      assert.equal(s.passed, true, J(s.failed ?? s).slice(0, 400));
      // machine: an REU profile applies for the run and the configuration is restored afterwards.
      const before = path.join(c.work, "mach-before.json");
      await c.must("c64_config", { op: "snapshot", path: before });
      const m = (await c.must("c64_test", { op: "run_scenario", program, frameClock: FC, maxFrames: 60, timeline: SHORT, machine: { reu: { sizeMb: 2 } } }, { timeoutMs: 180000 })).val;
      assert.equal(m.passed, true, J(m.failed ?? m).slice(0, 300));
      assert.deepEqual((await c.must("c64_config", { op: "diff", path: before })).val.diff, {}, "the machine profile was not restored after the run");
      // server: the leaderboard server listens during the run, logs requests and closes its port.
      let port = 0;
      await new Promise((res) => { const p = net.createServer().listen(0, "127.0.0.1", () => { port = p.address().port; p.close(res); }); });
      const sv = (await c.must("c64_test", { op: "run_scenario", program, frameClock: FC, maxFrames: 30, timeline: [{ frame: 5, assert: [{ sprite: { index: 0, x: 24 } }] }], server: { kind: "leaderboard", port, bind: "loopback" } }, { timeoutMs: 120000 })).val;
      assert.ok(sv.server && Array.isArray(sv.server.requests), J(sv).slice(0, 300));
      assert.equal(await closed(port), true, "the server port stayed open after the run");
      // replay verbose adds the per-step detail.
      const rf = path.join(c.work, "rep.json");
      fs.writeFileSync(rf, JSON.stringify(SHORT));
      const quiet = (await c.must("c64_test", { op: "replay", program, frameClock: FC, timelinePath: rf, maxFrames: 60 }, { timeoutMs: 120000 })).val;
      const loud = (await c.must("c64_test", { op: "replay", program, frameClock: FC, timelinePath: rf, maxFrames: 60, verbose: true }, { timeoutMs: 120000 })).val;
      assert.ok(loud.steps && !quiet.steps, "verbose should add steps to the replay result only when set");
    },
  },
  "(args) run_scenario hardware: mode tolerance with windowFrames, machine profile, server": {
    skip: { vice: "hardware modes", u2: "run_scenario is unsupported on the U2 per c64://platform/status" },
    timeoutMs: 400000,
    async run(c) {
      const program = await sprite(c);
      // Tolerance mode injects through REST input; with "Joystick Swapper" = Swapped (the C64U here) port 2 reaches the program as port 1.
      const sw = (await c.must("c64_config", { op: "get", category: "U64 Specific Settings", item: "Joystick Swapper" })).val.value?.["U64 Specific Settings"]?.["Joystick Swapper"]?.current;
      const fire = sw === "Swapped" ? { joy1: ["fire"] } : { joy2: ["fire"] };
      const tol = (await c.must("c64_test", { op: "run_scenario", program, frameClock: FC, maxFrames: 70, mode: "tolerance", timeline: [{ frame: 10, input: fire }, { frame: 50, assert: [{ memory: { at: "$D000", type: "u8", min: 52, max: 76 }, windowFrames: 12 }] }] }, { timeoutMs: 180000 })).val;
      assert.equal(tol.mode, "tolerance");
      assert.equal(tol.passed, true, J(tol.failed));
      const refused = await c.call("c64_test", { op: "run_scenario", program: { prgPath: program.prgPath }, frameClock: FC, maxFrames: 10, mode: "exact", timeline: [{ frame: 1, assert: [{ memory: { at: "$0400", type: "u8", min: 0 } }] }] });
      assert.ok(!refused.ok && /exact/i.test(refused.text), "exact mode without the hook labels must be refused");
      const before = path.join(c.work, "hw-before.json");
      await c.must("c64_config", { op: "snapshot", path: before });
      const m = (await c.must("c64_test", { op: "run_scenario", program, frameClock: FC, maxFrames: 60, timeline: [{ frame: 10, input: fire }, { frame: 50, assert: [{ memory: { at: "$D000", type: "u8", min: 52, max: 76 }, windowFrames: 12 }] }], mode: "tolerance", machine: { reu: { sizeMb: 2 } } }, { timeoutMs: 180000 })).val;
      assert.equal(m.mode, "tolerance");
      assert.deepEqual((await c.must("c64_config", { op: "diff", path: before })).val.diff, {}, "the machine profile was not restored after the run");
      let port = 0;
      await new Promise((res) => { const p = net.createServer().listen(0, "127.0.0.1", () => { port = p.address().port; p.close(res); }); });
      const sv = (await c.must("c64_test", { op: "run_scenario", program, frameClock: FC, maxFrames: 30, timeline: [{ frame: 5, assert: [{ sprite: { index: 0, x: 24 }, windowFrames: 10 }] }], mode: "tolerance", server: { kind: "leaderboard", port } }, { timeoutMs: 180000 })).val;
      assert.ok(sv.server && Array.isArray(sv.server.requests));
      assert.ok((sv.notes ?? []).some((n) => /cannot reach/.test(n)), "a loopback server on hardware must carry the unreachable note");
      assert.equal(await closed(port), true);
    },
  },
  "(args) fuzz: policy script, maxFailures, frameTimeoutMs, snapshot; matrix diffEvery and mode": {
    skip: { hw: "VICE only" },
    timeoutMs: 400000,
    async run(c) {
      const program = await sprite(c);
      const out = (n) => path.join(c.work, n);
      // A scripted policy replaces the random input: the sprite moves while fire is held.
      const script = [{ frames: 30, joy2: ["fire"] }, { frames: 30, joy2: [] }];
      const base = { op: "fuzz", program, frameClock: FC, seed: 1, runs: 1, framesPerRun: 80, stateHash: [{ at: "$D000", length: 1 }], softlockFrames: 20 };
      const scripted = (await c.must("c64_test", { ...base, policy: { script }, maxFailures: 1, frameTimeoutMs: 20000, outputDir: out("fz1") }, { timeoutMs: 200000 })).val;
      assert.equal(scripted.policy, "script", J(scripted).slice(0, 200));
      // The sprite stops moving after frame 30 while the script is still running: a softlock after 20 frames, saved once (maxFailures 1).
      assert.ok(scripted.softlocked >= 1, `no softlock reported: ${J(scripted).slice(0, 300)}`);
      assert.ok(scripted.failuresNotSaved >= 0 && (scripted.softlocks ?? []).length <= 1 + scripted.failuresNotSaved);
      // snapshot instead of a PRG start.
      await c.must("c64_program", { op: "run_prg", path: program.prgPath, symbolsFile: program.symbolsFile });
      await new Promise((r) => setTimeout(r, 1500));
      const snap = out("fz.vsf");
      await c.must("c64_vice", { op: "snapshot_save", path: snap }, { timeoutMs: 60000 });
      const fromSnap = (await c.must("c64_test", { op: "fuzz", program: { symbolsFile: program.symbolsFile }, snapshot: snap, frameClock: FC, seed: 2, runs: 1, framesPerRun: 40, stateHash: [{ at: "$D000", length: 1 }], softlockFrames: 30, outputDir: out("fz2") }, { timeoutMs: 200000 })).val;
      assert.equal(fromSnap.runsCompleted, 1, J(fromSnap).slice(0, 300));
      // matrix: diffEvery is reported (raised to bound the trace) and mode exact is accepted.
      const tl = out("mx.json");
      fs.writeFileSync(tl, JSON.stringify(SHORT));
      const mx = (await c.must("c64_test", { op: "matrix", scenarioPath: tl, program, frameClock: FC, maxFrames: 60, axes: { videoStandard: ["PAL"] }, diffEvery: 5, mode: "exact" }, { timeoutMs: 300000 })).val;
      assert.ok(mx.diffEvery >= 5, `diffEvery ${mx.diffEvery}`);
    },
  },
};
