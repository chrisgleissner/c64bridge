// run_and_check, run_js, trace, try_run (VICE only), find_variable, build_image and read_image
import fs from "node:fs";
import path from "node:path";
import { assert } from "../lib.mjs";

const J = (v) => JSON.stringify(v);
/** Counts in $C100 once per frame, while the joystick is left alone. */
const COUNTER = `*=$c000
start: lda #0
 sta count
loop: lda $d012
 cmp #200
 bne loop
 lda $dc00
 and #16
 beq loop
 jsr step
wait: lda $d012
 cmp #200
 beq wait
 jmp loop
step: inc count
 lda count
 sta $0400
 rts
*=$c100
count: .byte 0
`;
const HANGS = "*=$c000\nstart: lda flag\n cmp #7\n bne start\n rts\nflag: .byte 1\n";

export default {
  "c64_program.run_and_check": {
    async run(c) {
      const file = path.join(c.work, "counter.asm");
      fs.writeFileSync(file, COUNTER);
      const labels = path.join(c.work, "counter.lbl");
      fs.writeFileSync(labels, "al C:c100 .count\n");
      const good = await c.must("c64_program", {
        op: "run_and_check", path: file, frames: 120, bothStandards: true, watch: ["count"], zoom: [24, 51, 64, 32],
        script: [{ after: 20, joy2: "fire" }, { after: 20, expect: { count: "> 5" } }], pilot: [{ if: "count > 60", shot: "sixty" }],
      }, { timeoutMs: 180000 });
      assert.match(good.text, /PAL/);
      assert.match(good.text, /NTSC/);
      assert.doesNotMatch(good.text, /Fault/);
      const bad = await c.must("c64_program", { op: "run_and_check", program: HANGS, frames: 100 }, { timeoutMs: 120000 });
      assert.match(bad.text, /never ends/, bad.text.slice(0, 400));
      const cases = await c.must("c64_program", { op: "run_and_check", program: '10 OPEN 1,8,2,"NOTE,S,W":PRINT#1,"HI":CLOSE 1:PRINT "DONE"', disk: "full", cases: [{ name: "room", disk: { files: [] }, script: [{ waitFor: "DONE" }], expectFiles: { NOTE: true } }] }, { timeoutMs: 180000 });
      assert.match(cases.text, /passed/, cases.text.slice(0, 400));
      const prg = path.join(c.work, "counter.prg");
      fs.writeFileSync(prg, Buffer.from([0x00, 0xc0, 0xee, 0x00, 0xc1, 0x4c, 0x00, 0xc0]));
      await c.must("c64_program", { op: "run_and_check", path: prg, symbolsFile: labels, frames: 60 }, { timeoutMs: 120000 });
    },
  },
  "c64_program.run_js": {
    async run(c) {
      const code = 'run(50); const a = peek("count"); joy2("fire"); run(10); joy2(""); log("moved", peek("count") > a); return a > 20;';
      const one = await c.must("c64_program", { op: "run_js", program: COUNTER, code, bothStandards: true, disk: "no disk" }, { timeoutMs: 180000 });
      assert.match(one.text, /true/, one.text.slice(0, 400));
      const old = path.join(c.work, "old.asm"), now = path.join(c.work, "now.asm");
      fs.writeFileSync(old, COUNTER);
      fs.writeFileSync(now, COUNTER.replace("inc count", "inc count\n inc count"));
      const two = await c.must("c64_program", { op: "run_js", path: now, compare: old, code: 'run(40); log(peek("count") > 60);' }, { timeoutMs: 180000 });
      assert.match(two.text, /differ/, two.text.slice(0, 400));
      const labels = path.join(c.work, "js.lbl"), prg = path.join(c.work, "js.prg");
      fs.writeFileSync(labels, "al C:c100 .count\n");
      fs.writeFileSync(prg, Buffer.from([0x00, 0xc0, 0xee, 0x00, 0xc1, 0x4c, 0x00, 0xc0]));
      await c.must("c64_program", { op: "run_js", path: prg, symbolsFile: labels, code: 'run(5); return peek("count");' }, { timeoutMs: 120000 });
    },
  },
  "c64_debug.trace": {
    async run(c) {
      await c.must("c64_program", { op: "upload_run_asm", program: COUNTER });
      const stores = await c.must("c64_debug", { op: "trace", address: "count", length: 1, access: "store", frames: 5, maxHits: 4 });
      assert.match(stores.text, /step/, stores.text.slice(0, 400));
      await c.must("c64_debug", { op: "trace", address: "step", access: "execute", condition: "PC == $C000 || PC != 0", frames: 5, entry: "step" });
    },
  },
  "c64_debug.try_run": {
    async run(c) {
      await c.must("c64_program", { op: "upload_run_asm", program: COUNTER });
      const back = await c.must("c64_debug", { op: "try_run", address: "step", regs: "A=1", set: { count: 41 }, frames: 2 });
      assert.match(back.text, /returned/, back.text.slice(0, 400));
      assert.match(back.text, /2A|42/, back.text.slice(0, 600));
      await c.must("c64_debug", { op: "try_run", address: "step", keep: true });
    },
  },
  "c64_memory.find_variable": {
    async run(c) {
      const [startAddress, endAddress] = ["$C100", "$C1FF"];
      await c.must("c64_memory", { op: "write", address: "$C120", bytes: "05" });
      await c.must("c64_memory", { op: "find_variable", test: "start", startAddress, endAddress });
      await c.must("c64_memory", { op: "write", address: "$C120", bytes: "04" });
      const found = await c.must("c64_memory", { op: "find_variable", test: "changed" });
      assert.match(found.text, /C120/, found.text.slice(0, 400));
    },
  },
  "c64_disk.build_image": {
    async run(c) {
      const prg = path.join(c.work, "hello.prg"), image = path.join(c.work, "built.d64");
      fs.writeFileSync(prg, Buffer.from([1, 8, 11, 8, 10, 0, 0x9e, 0x32, 0x30, 0x36, 0x31, 0, 0, 0, 0x60]));
      fs.rmSync(image, { force: true });
      await c.must("c64_disk", { op: "build_image", path: image, diskname: "hil", files: [{ path: prg }] });
      assert.equal(fs.statSync(image).size, 174848);
      await c.mustFail("c64_disk", { op: "build_image", path: image, files: [{ path: prg }] }, /overwrite/);
      await c.must("c64_disk", { op: "build_image", path: image, overwrite: true, files: [{ path: prg, name: "HELLO" }] });
    },
  },
  "c64_disk.read_image": {
    async run(c) {
      const prg = path.join(c.work, "in.prg"), image = path.join(c.work, "read.d64"), out = path.join(c.work, "out.prg");
      const bytes = Buffer.from([1, 8, 11, 8, 10, 0, 0x9e, 0x32, 0x30, 0x36, 0x31, 0, 0, 0, 0x60]);
      fs.writeFileSync(prg, bytes);
      await c.must("c64_disk", { op: "build_image", path: image, overwrite: true, files: [{ path: prg, name: "HELLO" }] });
      const list = await c.must("c64_disk", { op: "read_image", path: image });
      assert.match(list.text, /HELLO/i, J(list.val).slice(0, 300));
      await c.must("c64_disk", { op: "read_image", path: image, name: "HELLO", outputPath: out, overwrite: true });
      assert.deepEqual(fs.readFileSync(out), bytes);
    },
  },
};
