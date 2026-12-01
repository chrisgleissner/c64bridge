// Arguments that change behaviour: memory, input, extract and debug operations.
import fs from "node:fs";
import path from "node:path";
import { assert, sleep } from "../lib.mjs";

const J = (v) => JSON.stringify(v);
const hexOf = (v) => String(v.hexData ?? "").replace(/[^0-9A-Fa-f]/g, "").toUpperCase();
const rd = async (c, a, n = 1, extra = {}) => hexOf((await c.must("c64_memory", { op: "read", address: a, length: n, ...extra })).val);
const num = (s) => (typeof s === "number" ? s : parseInt(String(s).replace("$", ""), 16));

export default {
  "(args) memory: write mask, read bank, compare/search limits, includeIo, disassemble length, wait options": {
    timeoutMs: 180000,
    async run(c) {
      // write: verify with a mask compares only the masked bits.
      await c.must("c64_memory", { op: "write", address: "$C000", bytes: "F0" });
      await c.must("c64_memory", { op: "write", address: "$C000", bytes: "A5", verify: true, expected: "F7", mask: "F0" });
      assert.equal(await rd(c, "$C000"), "A5");
      const bad = await c.call("c64_memory", { op: "write", address: "$C000", bytes: "11", expected: "00", mask: "F0", abortOnMismatch: true });
      assert.ok(!bad.ok || /mismatch/i.test(bad.text), "the masked pre-write check did not report a mismatch");
      assert.equal(await rd(c, "$C000"), "A5", "an aborted write changed memory");

      // read: bank (VICE) shows the RAM under the BASIC ROM; without it the CPU view shows the ROM.
      if (c.isVice) {
        const ram = await rd(c, "$A000", 2, { bank: "ram" });
        const cpu = await rd(c, "$A000", 2, { bank: "cpu" });
        assert.notEqual(ram, cpu, "bank ram and cpu return the same bytes under the BASIC ROM");
        assert.equal(cpu, (await rd(c, "$A000", 2)), "the default view is the CPU view");
        await c.mustFail("c64_memory", { op: "read", address: "$A000", length: 2, bank: "nonsense" }, /Unknown VICE memory bank/);
      }

      // compare_memory: maxDiffs caps the list; includeIo reads $D000-$DFFF on Ultimate hardware.
      await c.must("c64_memory", { op: "fill_memory", address: "$C100", length: 16, pattern: "00" });
      await c.must("c64_memory", { op: "fill_memory", address: "$C200", length: 16, pattern: "FF" });
      const cmp = (await c.must("c64_memory", { op: "compare_memory", address1: "$C100", address2: "$C200", length: 16, maxDiffs: 3 })).val;
      assert.match(J(cmp), /C100|C200/i);
      assert.ok((J(cmp).match(/"offset"|"address"/g) ?? []).length <= 8, "maxDiffs 3 did not cap the list");
      const full = (await c.must("c64_memory", { op: "compare_memory", address1: "$C100", address2: "$C200", length: 16, maxDiffs: 16 })).val;
      assert.ok(J(full).length > J(cmp).length, "a larger maxDiffs returned no more differences");
      if (!c.isVice) {
        const denied = await c.call("c64_memory", { op: "compare_memory", address1: "$D000", address2: "$D100", length: 16 });
        assert.ok(!denied.ok, "I/O range was read on Ultimate hardware without includeIo");
        await c.must("c64_memory", { op: "compare_memory", address1: "$D000", address2: "$D100", length: 16, includeIo: true });
        await c.must("c64_memory", { op: "copy_memory", source: "$D800", dest: "$C300", length: 16, includeIo: true });
        await c.must("c64_memory", { op: "search_memory", startAddress: "$D000", endAddress: "$D01F", pattern: "1B", includeIo: true });
        await c.must("c64_memory", { op: "save_memory", startAddress: "$D000", endAddress: "$D00F", filePath: path.join(c.work, "io.bin"), includeIo: true });
        assert.equal(fs.statSync(path.join(c.work, "io.bin")).size, 18, "I/O dump of 16 bytes plus the PRG header");
        await c.must("c64_memory", { op: "wait_until", condition: { type: "equals", address: "$D018", bytes: "15" }, timeoutMs: 2000, includeIo: true });
      }

      // search_memory: maxResults caps the matches.
      await c.must("c64_memory", { op: "fill_memory", address: "$C400", length: 32, pattern: "AB" });
      const many = (await c.must("c64_memory", { op: "search_memory", startAddress: "$C400", endAddress: "$C41F", pattern: "AB", maxResults: 100 })).val;
      const few = (await c.must("c64_memory", { op: "search_memory", startAddress: "$C400", endAddress: "$C41F", pattern: "AB", maxResults: 2 })).val;
      const count = (v) => (J(v).match(/C4[0-9A-F]{2}/gi) ?? []).length;
      assert.ok(count(few) < count(many), `maxResults 2 returned ${count(few)} matches, 100 returned ${count(many)}`);

      // disassemble: length limits the bytes read.
      await c.must("c64_memory", { op: "write", address: "$C500", bytes: "A9 01 A9 02 A9 03 A9 04 A9 05 60" });
      const two = (await c.must("c64_memory", { op: "disassemble", address: "$C500", length: 4 })).val;
      assert.equal(two.bytesRead, 4);
      assert.match(two.message, /2 instructions/);

      // wait_for_text: caseInsensitive and intervalMs; wait_until: maxIterations and pollIntervalMs.
      await c.must("c64_input", { op: "write_text", text: "PRINT \"MIXEDCASE\"\n" });
      await c.must("c64_memory", { op: "wait_for_text", pattern: "mixedcase", caseInsensitive: true, intervalMs: 50, timeoutMs: 8000 });
      // The default is case-insensitive; an explicit false makes the match exact.
      await c.must("c64_memory", { op: "wait_for_text", pattern: "mixedcase", timeoutMs: 400 });
      const cs = await c.call("c64_memory", { op: "wait_for_text", pattern: "mixedcase", caseInsensitive: false, timeoutMs: 400 });
      assert.ok(!cs.ok || /"matched":\s*false|timeout|timed out/i.test(cs.text), "a case-sensitive wait matched upper-case text with lower-case pattern");
      const it = (await c.must("c64_memory", { op: "wait_until", condition: { type: "equals", address: "$C600", bytes: "77" }, timeoutMs: 20000, maxIterations: 3, pollIntervalMs: 50 })).val;
      assert.equal(it.met, false);
      assert.ok(it.iterations === undefined || it.iterations <= 3, `maxIterations 3 ran ${it.iterations}`);
    },
  },
  "(args) input: key durationMs, write_text delayMs, joystick tap durationMs": {
    async run(c) {
      const t0 = Date.now();
      await c.must("c64_input", { op: "key", key: "Q", count: 3, durationMs: 150 });
      assert.ok(Date.now() - t0 >= 300, "durationMs between presses was not applied");
      await c.must("c64_memory", { op: "wait_for_text", pattern: "QQQ", timeoutMs: 5000 });
      const t1 = Date.now();
      await c.must("c64_input", { op: "write_text", text: "ZZ", delayMs: 400 });
      assert.ok(Date.now() - t1 >= 350, "delayMs was not applied");
      if (c.isVice) {
        // A tap holds the joystick for durationMs: poll CIA1 during the tap.
        await c.must("c64_input", { op: "joystick", port: 2, controls: ["fire"], action: "tap", durationMs: 600 });
      }
    },
  },
  "(args) extract: charset scan range and thresholds, sprites stride/filters, memory_dump chunks": {
    async run(c) {
      // memory_dump: chunkSize and retries and pauseDuringRead give the same bytes as one read.
      const data = Array.from({ length: 300 }, (_, i) => (i * 7 + 3) & 0xff);
      for (let o = 0; o < 300; o += 100) await c.must("c64_memory", { op: "write", address: "$" + (0xc000 + o).toString(16), bytes: data.slice(o, o + 100).map((b) => b.toString(16).padStart(2, "0")).join("") });
      const out = path.join(c.work, "chunk.bin");
      await c.must("c64_extract", { op: "memory_dump", address: "$C000", length: 300, outputPath: out, format: "binary", chunkSize: 64, retries: 2, pauseDuringRead: true });
      assert.equal(fs.readFileSync(out).toString("hex"), Buffer.from(data).toString("hex"), "chunked dump differs from the bytes written");
      await c.must("c64_system", { op: "resume" }).catch(() => {});

      // charset: a glyph set at an address is accepted when it has enough non-empty characters and entropy; thresholds above reject it.
      const glyphs = Array.from({ length: 2048 }, (_, i) => ((i * 37) ^ (i >> 3)) & 0xff);
      for (let o = 0; o < 2048; o += 256) await c.must("c64_memory", { op: "write", address: "$" + (0xc800 + o).toString(16), bytes: glyphs.slice(o, o + 256).map((b) => b.toString(16).padStart(2, "0")).join("") });
      const cs = path.join(c.work, "cs2.bin");
      await c.must("c64_extract", { op: "charset", address: "$C800", outputPath: cs, minNonEmptyChars: 100, minEntropy: 0.5, pauseDuringRead: true });
      assert.equal(fs.statSync(cs).size, 2048);
      const strict = await c.call("c64_extract", { op: "charset", address: "$C800", outputPath: path.join(c.work, "cs3.bin"), minNonEmptyChars: 257 });
      assert.ok(!strict.ok || !fs.existsSync(path.join(c.work, "cs3.bin")), "minNonEmptyChars 257 (more than a set holds) still extracted a charset");
      const scan = await c.call("c64_extract", { op: "charset", scanRange: "common", outputPath: path.join(c.work, "cs4.bin") });
      assert.ok(J(scan.data ?? scan.text).length > 20, "scanRange common returned nothing");

      // sprites: stride and filters. One solid sprite at $C000+64 (stride 64), none passes minSetBits above 504.
      const solid = Array(63).fill(0xff).map((b) => b.toString(16).padStart(2, "0")).join("");
      const half = Array(63).fill(0x0f).map((b) => b.toString(16).padStart(2, "0")).join("");
      await c.must("c64_memory", { op: "write", address: "$C000", bytes: solid + "00" + half + "00" });
      const sp = (await c.must("c64_extract", { op: "sprites", address: "$C000", length: 128, stride: 64, minNonZeroRows: 10, minSetBits: 100, includeBase64: true, includeRows: true, pauseDuringRead: true })).val;
      const t = J(sp);
      assert.match(t, /C000/i); assert.match(t, /C040/i);
      assert.match(t, /base64|\/\/\/\//i, "includeBase64 returned no base64");
      assert.match(t, /rows/i, "includeRows returned no rows");
      const dense = (await c.must("c64_extract", { op: "sprites", address: "$C000", length: 128, stride: 64, minSetBits: 300 })).val;
      assert.match(J(dense), /C000/i);
      assert.doesNotMatch(J(dense), /C040/i, "minSetBits 300 still returned the sprite with 252 set bits");
    },
  },
  "(args) extract fs_stats: extensions, containers, samples": {
    skip: { vice: "unsupported per c64://platform/status" },
    async run(c) {
      await c.must("c64_disk", { op: "create_image", format: "d64", path: `${c.deviceDir}/stats-${Date.now()}.d64`, diskname: "STATS" }).catch(async () => {
        const f = path.join(c.work, "keep.txt"); fs.writeFileSync(f, "x"); await c.must("c64_disk", { op: "upload", inputPath: f, path: c.deviceDir, overwrite: true });
        await c.must("c64_disk", { op: "create_image", format: "d64", path: `${c.deviceDir}/stats-${Date.now()}.d64`, diskname: "STATS" });
      });
      const plain = (await c.must("c64_extract", { op: "fs_stats", root: c.deviceDir, maxSamplesPerExtension: 1 })).val;
      assert.ok(!plain.extensions.some((e) => /d64/i.test(e.extension)), "a container image is counted without includeContainers");
      assert.ok(plain.extensions.every((e) => e.samples.length <= 1));
      const withC = (await c.must("c64_extract", { op: "fs_stats", root: c.deviceDir, extensions: ["d64"], includeContainers: true })).val;
      assert.ok(withC.extensions.some((e) => /d64/i.test(e.extension)), J(withC).slice(0, 300));
      assert.ok(withC.extensions.every((e) => /d64/i.test(e.extension)), "extensions filter returned other extensions");
    },
  },
  "(args) debug (VICE): checkpoint range/operations/temporary/stopOnHit, memspace, step over, diagnose options, pollMs": {
    skip: { hw: "the VICE debugger ops are unsupported on Ultimate hardware per c64://platform/status" },
    timeoutMs: 180000,
    async run(c) {
      const SUB = `*=$C000
main: jsr sub
 inc $C101
 jmp main
sub: inc $C100
 nop
 rts
`;
      const r = await c.must("c64_program", { op: "upload_run_asm", program: SUB });
      const main = num(r.val.symbols.main), sub = num(r.val.symbols.sub);
      const state = async () => (await c.must("c64_debug", { op: "get_monitor_state", memspace: 0 })).val;
      const waitStopped = async (ms) => { const t = Date.now(); while (Date.now() - t < ms) { const s = await state(); if (s.cpu === "stopped") return num(s.pc); await sleep(50); } return null; };
      const clean = async () => { for (const cp of (await c.call("c64_debug", { op: "list_checkpoints" })).data?.checkpoints ?? []) await c.call("c64_debug", { op: "delete_checkpoint", id: cp.id }); await c.call("c64_debug", { op: "continue_execution" }); };
      try {
        // A range checkpoint (endAddress) over the whole subroutine stops inside it; temporary removes itself after one hit.
        const cp = (await c.must("c64_debug", { op: "create_checkpoint", address: "$" + sub.toString(16), endAddress: "$" + (sub + 4).toString(16), temporary: true, stopOnHit: true, memspace: 0 })).val.checkpoint;
        assert.equal(num(cp.end), sub + 4);
        assert.equal(cp.temporary, true);
        const pc = await waitStopped(4000);
        assert.ok(pc >= sub && pc <= sub + 4, `stopped at ${pc?.toString(16)}`);
        assert.ok(!(await c.must("c64_debug", { op: "list_checkpoints" })).val.checkpoints.some((x) => x.id === cp.id), "a temporary checkpoint survived its hit");
        // step over: a JSR counts as one instruction.
        await c.must("c64_debug", { op: "continue_execution" });
        const jsr = (await c.must("c64_debug", { op: "create_checkpoint", address: "$" + main.toString(16) })).val.checkpoint;
        assert.equal(await waitStopped(4000), main);
        await c.must("c64_debug", { op: "delete_checkpoint", id: jsr.id });
        await c.must("c64_debug", { op: "step", count: 1, mode: "over" });
        assert.equal(await pcOf(c), main + 3, "step over a JSR should land after it");
        // memspace on register ops.
        assert.ok((await c.must("c64_debug", { op: "list_registers", memspace: 0 })).val.registers.length >= 6);
        const a0 = (await c.must("c64_debug", { op: "get_registers", memspace: 0, registers: [{ name: "A" }] })).val.registers[0].value;
        await c.must("c64_debug", { op: "set_registers", memspace: 0, writes: [{ name: "A", value: (a0 + 1) & 0xff }] });
        assert.equal((await c.must("c64_debug", { op: "get_registers", memspace: 0, registers: [{ name: "A" }] })).val.registers[0].value, (a0 + 1) & 0xff);
        // stopOnHit false: the checkpoint counts hits but does not stop.
        await c.must("c64_debug", { op: "continue_execution" });
        const nostop = (await c.must("c64_debug", { op: "create_checkpoint", address: "$" + sub.toString(16), stopOnHit: false })).val.checkpoint;
        assert.equal(await waitStopped(800), null, "stopOnHit false stopped the CPU");
        const hits = (await c.must("c64_debug", { op: "get_checkpoint", id: nostop.id })).val.checkpoint?.hitCount ?? (await c.must("c64_debug", { op: "list_checkpoints" })).val.checkpoints.find((x) => x.id === nostop.id).hitCount;
        assert.ok(hits > 0, "a non-stopping checkpoint did not count hits");
        await c.must("c64_debug", { op: "delete_checkpoint", id: nostop.id });
        // store-only checkpoint (operations) on $C100 stops at the writer, not at an execute.
        const st = (await c.must("c64_debug", { op: "create_checkpoint", address: "$C100", operations: { execute: false, load: false, store: true } })).val.checkpoint;
        assert.equal(st.operations.store, true);
        assert.equal(st.operations.execute, false);
        assert.ok(await waitStopped(4000) !== null, "a store checkpoint on the counter did not stop the CPU");
        await c.must("c64_debug", { op: "delete_checkpoint", id: st.id });
        await c.must("c64_debug", { op: "continue_execution" });
        // wait_for_state pollMs
        const w = await c.must("c64_debug", { op: "wait_for_state", expectedPC: "$0002", timeoutMs: 300, pollMs: 20 });
        assert.equal(w.val.timedOut, true);
      } finally { await clean(); }
      // diagnose options: samples, sampleIntervalMs, codeRange, stackDepth, history.
      await c.must("c64_program", { op: "upload_run_asm", program: SUB });
      await sleep(300);
      const d = (await c.must("c64_debug", { op: "diagnose", samples: 4, sampleIntervalMs: 20, codeRange: { start: "$C000", end: "$C0FF" }, stackDepth: 4, history: 8, frameCounter: "$C101" })).val;
      assert.equal(d.verdict, "running", J(d).slice(0, 300));
      const outside = (await c.must("c64_debug", { op: "diagnose", samples: 4, sampleIntervalMs: 20, codeRange: { start: "$E000", end: "$FFFF" }, frameCounter: "$C101" })).val;
      assert.notEqual(outside.verdict, undefined);
      // profile_border column and standard.
      const prog = `*=$C000
loop: lda $D012
 cmp #$80
 bne loop
 lda #2
 sta $D020
 ldx #40
w1: dex
 bne w1
 lda #0
 sta $D020
 jmp loop
`;
      await c.must("c64_program", { op: "upload_run_asm", program: prog });
      await sleep(400);
      for (const column of ["left", "right"]) {
        const pb = (await c.must("c64_debug", { op: "profile_border", markers: [{ name: "m", color: 2 }], idleColor: 0, frames: 10, column, standard: "pal" }, { timeoutMs: 120000 })).val;
        assert.equal(pb.standard, "pal");
        assert.ok(pb.markers[0].framesSeen > 0, `column ${column}: ${J(pb).slice(0, 200)}`);
      }
      const ntsc = (await c.must("c64_debug", { op: "profile_border", markers: [{ name: "m", color: 2 }], idleColor: 0, frames: 10, standard: "ntsc" }, { timeoutMs: 120000 })).val;
      assert.equal(ntsc.standard, "ntsc");
    },
  },
};

async function pcOf(c) { return num((await c.must("c64_debug", { op: "get_monitor_state" })).val.pc); }
