// c64_test, c64_batch, c64_select_backend
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import { assemble, assert, repoFile, sleep } from "../lib.mjs";

const J = (v) => JSON.stringify(v);

async function spriteProgram(c) {
  if (c.shared.sprite) return c.shared.sprite;
  const file = repoFile("test/fixtures/gd2/scenario/sprite.asm");
  const built = await assemble(fs.readFileSync(file, "utf8"), { dir: path.join(c.work, "sprite"), name: "sprite", fileName: file });
  return (c.shared.sprite = { prgPath: built.prgPath, symbolsFile: built.symbolsFile });
}

/** Fire from frame 10 to 99 and again from `secondPress`: X starts at 24 and rises once per frame while fire is held. */
const timeline = (secondPress, withHash) => [
  { frame: 10, input: { joy2: ["fire"] } },
  { frame: 50, assert: [{ sprite: { index: 0, x: 64 } }] },
  { frame: 100, input: { joy2: [] } },
  { frame: secondPress, input: { joy2: ["fire"] } },
  { frame: 150, assert: [{ sprite: { index: 0, x: 144 } }, { memory: { at: "th_frame", type: "u16", equals: 150 } }] },
  ...(withHash ? [{ frame: 300, assert: [{ frameHash: withHash }] }] : []),
];
const FRAME_CLOCK = { label: "frame_tick" };

export default {
  "c64_test.unit": {
    async run(c) {
      const MUL = `*=$C000
mul16: lda #0
 sta $02
 sta $03
 ldx #16
loop: lsr $FE
 ror $FD
 bcc skip
 clc
 lda $02
 adc $FB
 sta $02
 lda $03
 adc $FC
 sta $03
skip: asl $FB
 rol $FC
 dex
 bne loop
 rts
`;
      const mk = (a, b) => ({ in: { memory: [{ at: 0xfb, bytes: [a & 255, a >> 8, b & 255, b >> 8] }] }, expect: { memory: [{ at: 2, bytes: [(a * b) & 255, ((a * b) >> 8) & 255] }] } });
      const cases = [mk(3, 5), mk(255, 255), mk(1234, 56), mk(0, 999), mk(65535, 2)];
      const ok = (await c.must("c64_test", { op: "unit", source: MUL, entry: "mul16", cases })).val;
      assert.equal(ok.passed, true, J(ok.failures));
      assert.equal(ok.total, 5);
      assert.ok(ok.cycles.min > 0 && ok.cycles.max >= ok.cycles.min);
      const bad = (await c.must("c64_test", { op: "unit", source: "*=$C000\nf: lda #$12\n sta $0300\n rts\n", entry: "f", cases: [{ name: "wrong", expect: { a: 0x13 } }] })).val;
      assert.equal(bad.passed, false);
      assert.deepEqual(bad.failures[0].differences, [{ what: "a", expected: "$13", actual: "$12" }]);
    },
  },
  "c64_test.run_scenario": {
    skip: { u2: "unsupported per c64://platform/status" },
    timeoutMs: 300000,
    async run(c) {
      const program = await spriteProgram(c);
      const run = (second, hash, extra = {}) => c.must("c64_test", { op: "run_scenario", program, frameClock: FRAME_CLOCK, maxFrames: c.isVice ? 301 : 151, timeline: timeline(second, hash), verbose: true, ...extra }, { timeoutMs: 240000 });
      if (c.isVice) {
        const probe = await c.call("c64_test", { op: "run_scenario", program, frameClock: FRAME_CLOCK, maxFrames: 301, timeline: timeline(120, "00000000"), verbose: true }, { timeoutMs: 240000 });
        const hash = probe.data.steps.at(-1).asserts[0].observed;
        assert.ok(hash && hash !== "00000000", "no picture hash observed");
        const results = [];
        for (let i = 0; i < 3; i++) { const r = (await run(120, hash)).val; assert.equal(r.passed, true, J(r.failed)); results.push(J(r)); }
        assert.equal(new Set(results).size, 1, "run results differ from run to run");
        // hardReset: the run starts from a hard reset of the emulator and gives the same sprite results.
        const hr = (await c.must("c64_test", { op: "run_scenario", program, frameClock: FRAME_CLOCK, maxFrames: 151, timeline: timeline(120).filter((st) => !st.assert || st.frame <= 150), hardReset: true }, { timeoutMs: 240000 })).val;
        assert.equal(hr.passed, true, J(hr.failed));
      } else {
        const r = (await run(120)).val;
        assert.equal(r.passed, true, J(r.failed ?? r).slice(0, 600));
        assert.equal(r.mode, "exact", "the test-hook program should run in exact mode");
      }
      // An input shifted by one frame must fail with the sprite X off by one.
      const shifted = (await run(121, c.isVice ? undefined : undefined)).val;
      assert.equal(shifted.passed, false);
      const f = shifted.failed.find((e) => e.frame === 150 && e.kind === "sprite");
      assert.ok(f, J(shifted.failed).slice(0, 400));
      assert.deepEqual(f.observed, { x: 143 });
    },
  },
  "c64_test.record": {
    skip: { hw: "unsupported on Ultimate hardware per c64://platform/status" },
    async run(c) {
      const program = await spriteProgram(c);
      const outputPath = path.join(c.work, "recorded.json");
      const stimulus = [{ frame: 10, input: { joy2: ["fire"] } }, { frame: 100, input: { joy2: [] } }, { frame: 120, input: { joy2: ["fire"] } }];
      const r = await c.must("c64_test", { op: "record", program, frameClock: FRAME_CLOCK, frames: 301, outputPath, timeline: stimulus, overwrite: true }, { timeoutMs: 240000 });
      const tl = JSON.parse(fs.readFileSync(outputPath, "utf8"));
      assert.deepEqual(tl.slice(0, 3), stimulus);
      assert.equal(tl.at(-1).frame, 300);
      assert.ok(r.val.finalHash);
      await c.mustFail("c64_test", { op: "record", program, frameClock: FRAME_CLOCK, frames: 20, outputPath }, /exist|overwrite/i);
      c.shared.recorded = outputPath;
    },
  },
  "c64_test.replay": {
    skip: { u2: "unsupported per c64://platform/status" },
    timeoutMs: 300000,
    async run(c) {
      const program = await spriteProgram(c);
      const file = path.join(c.work, "replay.json");
      const tl = timeline(120).filter((s) => !s.assert || s.frame <= 150);
      fs.writeFileSync(file, JSON.stringify(tl));
      const r = (await c.must("c64_test", { op: "replay", program, frameClock: FRAME_CLOCK, timelinePath: file, maxFrames: 151 }, { timeoutMs: 240000 })).val;
      assert.equal(r.passed, true, J(r.failed ?? r).slice(0, 500));
      const bad = path.join(c.work, "replay-bad.json");
      fs.writeFileSync(bad, JSON.stringify(timeline(121).filter((s) => !s.assert || s.frame <= 150)));
      const rb = (await c.must("c64_test", { op: "replay", program, frameClock: FRAME_CLOCK, timelinePath: bad, maxFrames: 151 }, { timeoutMs: 240000 })).val;
      assert.equal(rb.passed, false, "a shifted replay must fail");
    },
  },

  // ---- c64_batch
  "c64_batch": {
    async run(c) {
      const r = await c.must("c64_batch", {
        commands: [
          { tool: "c64_memory", args: { op: "write", address: "$C000", bytes: "11 22" }, description: "w" },
          { tool: "c64_memory", args: { op: "read", address: "$C000", length: 2 }, description: "r" },
          { tool: "c64_rag", args: { op: "basic", q: "print", k: 1 } },
        ],
      });
      const t = J(r.val);
      assert.match(t, /1122/);
      assert.equal(r.val.results.length, 3);
      assert.equal(r.val.succeeded, 3);
      const bad = await c.call("c64_batch", { commands: [{ tool: "c64_memory", args: { op: "read", address: "C000" } }, { tool: "c64_rag", args: { op: "basic", q: "x" } }] });
      assert.ok(!bad.ok || /error|fail/i.test(bad.text), "a failing command was not reported");
    },
  },

  // ---- c64_select_backend
  "c64_select_backend.select": {
    noReset: true,
    last: true,
    async run(c) {
      const active = c.isVice ? "vice" : c.isU2 ? "u2" : "c64u";
      const ok = await c.must("c64_select_backend", { op: "select", backend: active });
      assert.match(J(ok.val), new RegExp(active));
      assert.match(await c.session.resource("c64://platform/status"), new RegExp("Current platform: `" + active + "`"));
    },
  },
};
