// Program starts on a real x64sc behind the MCP server: the starter project of every installed toolchain runs, and the
// start-and-verify rule holds for programs run twice, after a pause and at a breakpoint. Skipped without VICE (see
// test/helpers/knowledgeVice.mjs); the same rules are tested against mocks in startVerification.test.mjs.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { realViceSession } from "./helpers/gd1Vice.mjs";
import { gateVice, haveTool, withViceLock } from "./helpers/knowledgeVice.mjs";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TOOLCHAINS = { builtin: [], "64tass": ["64tass"], ca65: ["ca65", "ld65"], oscar64: ["oscar64"] };
// On a busy host the emulator can take longer than the default 2 s until a program has ended.
const SLOW_HOST = { C64BRIDGE_POLL_MAX_MS: "8000" };
const directory = () => fs.mkdtempSync(path.join(os.tmpdir(), "start-vice-"));

const byteAt = async (call, address) => parseInt((await call("c64_memory", { op: "read", address, length: 1 })).hexData.replace("$", ""), 16);
const running = async (call) => (await call("c64_debug", { op: "get_monitor_state" })).cpu;

test("real VICE: the starter project of every installed toolchain builds and runs", async (t) => {
  const vice = gateVice(t, { display: true });
  if (!vice) return;
  await withViceLock(() => realViceSession({ port: 6641, display: ":153", vice }, async (call) => {
    for (const [toolchain, tools] of Object.entries(TOOLCHAINS)) {
      if (!tools.every(haveTool)) { t.diagnostic?.(`${toolchain} is not installed`); continue; }
      const dir = path.join(directory(), "game");
      await call("c64_project", { op: "init", dir, name: "game", toolchain });
      const built = await call("c64_project", { op: "build", dir });
      assert.equal(built.ok, true, JSON.stringify(built));
      await call("c64_program", { op: "run_prg", path: built.prgPath });
      const colours = new Set();
      for (let i = 0; i < 10; i += 1) { await delay(50); colours.add(await byteAt(call, "$D020") & 15); }
      // After a reset the border is light blue (14); it stays so after a BASIC error, and the starter changes it.
      if (toolchain === "oscar64") assert.ok(colours.size > 1, "the border colour cycles");
      else assert.deepEqual([...colours], [5], toolchain);
    }
  }));
});

test("real VICE: program starts report what happened", async (t) => {
  const vice = gateVice(t, { display: true });
  if (!vice) return;
  await withViceLock(() => realViceSession({ port: 6642, display: ":154", vice, env: SLOW_HOST }, async (call) => {
    const basic = (program) => call("c64_program", { op: "upload_run_basic", program, verify: true });
    const asm = (program, verify = true) => call("c64_program", { op: "upload_run_asm", program, verify });
    // The same program twice gives the same screen and the same answer.
    for (let run = 0; run < 2; run += 1) {
      assert.equal((await basic('10 PRINT "HI"')).verified, true);
      assert.equal((await asm("*=$c000\n ldx #0\nl: lda t,x\n beq e\n jsr $ffd2\n inx\n bne l\ne: rts\nt: .byte \"HI\",0")).verified, true);
    }
    await assert.rejects(asm("*=$c000\nstart: jmp start"), /could not be verified.*not a sign of a crash/);
    await assert.rejects(asm("*=$a000\nstart: lda #1\n sta $0400\nh: jmp h"), /BASIC ROM is visible/);
    await assert.rejects(basic("10 PRINT 1/0"), /DIVISION BY ZERO/);
    // The longest accepted BASIC line is skipped by the ROM.
    assert.equal((await basic(`10 REM${"A".repeat(249)}\n20 PRINT "OK"`)).verified, true);

    // Machine code without RTS runs into BRK, which clears the screen; the same program with RTS prints DONE.
    const loader = (count, data) => `10 FOR I=0 TO ${count}:READ A:POKE 49152+I,A:NEXT\n20 SYS 49152\n30 PRINT "DONE"\n40 DATA ${data}`;
    // The BRK is part of the data: a start does not clear $C005, which still holds code of the programs above.
    const crashed = await basic(loader(5, "169,1,141,32,208,0"));
    assert.deepEqual([crashed.verified, crashed.undecided], [false, true]);
    const returned = await basic(loader(5, "169,1,141,32,208,96"));
    assert.equal(returned.verified, true);
    assert.match(returned.screen, /DONE/);

    // Both cases of a source letter are one PETSCII code; {$c8} is the capital of the lower-case character set.
    await basic('10 PRINT CHR$(147)CHR$(14)"{$c8}ello Hello"');
    assert.equal((await call("c64_memory", { op: "read", address: "$0400", length: 11 })).hexData.replace(/[^0-9a-f]/gi, "").toUpperCase(), "48050C0C0F2008050C0C0F");

    // A pause or a breakpoint stop from before the start does not hold the new program.
    const counter = "*=$c000\n sei\nloop: inc $c100\n jmp loop";
    const counts = async () => { const first = await byteAt(call, "$C100"); await delay(20); return first !== await byteAt(call, "$C100") || first !== await byteAt(call, "$C100"); };
    await asm(counter, false);
    await call("c64_system", { op: "pause" });
    await asm(counter, false);
    await delay(300);
    assert.equal(await running(call), "running");
    assert.equal(await counts(), true);
    const { id } = await call("c64_debug", { op: "create_checkpoint", address: "$C001" }).then((data) => data.checkpoint ?? data);
    await call("c64_debug", { op: "wait_for_state", timeoutMs: 5000 });
    assert.equal(await running(call), "stopped");
    // The kept breakpoint stops the new program at its first instructions, and the result says so.
    const held = await asm(counter);
    assert.equal(held.stopped, true);
    await call("c64_debug", { op: "delete_checkpoint", id });
    await asm(counter, false);
    await delay(300);
    assert.equal(await running(call), "running");
    assert.equal(await counts(), true);

    // $C6 is an ordinary address for a program that switches the KERNAL off.
    for (const origin of ["*=$c000\n", ""]) {
      await asm(`${origin}start: sei\n lda #1\n sta $c6\nloop: lda $d012\n cmp #250\n bne loop\n inc $c6\n jmp loop`, false);
      const { outcome, writes } = await call("c64_debug", { op: "try_run", address: "start", frames: 3 });
      assert.match(`${outcome} ${writes}`, /^still running after 3\.\d frames .*\$00C6=/);
    }

    // A program with a cartridge signature in RAM does not take over the next start.
    await asm("*=$8000\n .word start,start\n .byte $c3,$c2,$cd,$38,$30\nstart: inc $d020\n jmp start", false);
    assert.equal((await basic('10 PRINT "FREE"')).verified, true);
  }));
});

test("real VICE: a program that executes a JAM opcode is reported with the address; one that returns or loops is not", async (t) => {
  const vice = gateVice(t, { display: true });
  if (!vice) return;
  await withViceLock(() => realViceSession({ port: 6643, display: ":155", vice, env: SLOW_HOST }, async (call) => {
    const asm = (program) => call("c64_program", { op: "upload_run_asm", program, verify: true });
    await assert.rejects(asm("* = $c000\n lda #1\n sta $0400\nbad: .byte 2\n"), /JAM opcode \$02 at bad \(\$C005\)/);
    await assert.rejects(asm("* = $c000\n .byte 2\n"), /JAM opcode \$02 at \$C000/);
    const stub = [0x01, 0x08, 0x0b, 0x08, 0x0a, 0, 0x9e, 0x32, 0x30, 0x36, 0x31, 0, 0, 0];
    const run = (name, code) => {
      const file = path.join(directory(), name);
      fs.writeFileSync(file, Buffer.from([...stub, ...code]));
      return call("c64_program", { op: "run_prg", path: file, verify: true });
    };
    await assert.rejects(run("jam.prg", [0xa9, 1, 0x8d, 0, 4, 2]), /JAM opcode \$02 at \$0812/);
    assert.equal((await run("rts.prg", [0xa9, 1, 0x8d, 0, 4, 0x60, 2])).verified, true);
    assert.equal((await run("loop.prg", [0xee, 0, 4, 0x4c, 0x0d, 8, 2])).running, true);
    await assert.rejects(call("c64_program", { op: "upload_run_basic", program: "10 POKE 49152,2\n20 SYS 49152", verify: true }), /JAM opcode \$02 at \$C000/);
  }));
});
