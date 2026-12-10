import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import { startMockC64Server } from "../scripts/mockC64Server.mjs";
import { decodeMenuScreen, selectedMenuRowIncludes } from "../src/menuScreen.js";

// Expected values in this file were read from an Ultimate 64 Elite running
// firmware 3.15 (git 7dbbd05e9) with machine:readmem after each step.

function hex(memory, address, length) {
  return Buffer.from(memory.subarray(address, address + length)).toString("hex");
}

async function loadPrg(mock, bytes) {
  const response = await fetch(`${mock.baseUrl}/v1/runners:load_prg`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: Buffer.from(bytes),
  });
  assert.equal(response.status, 200);
}

test("mock C64U starts with the BASIC pointers and screen of a reset machine", async (t) => {
  const mock = await startMockC64Server();
  t.after(() => mock.close());

  // TXTTAB=$0801, VARTAB/ARYTAB/STREND=$0803, FRETOP=$A000.
  assert.equal(hex(mock.state.memory, 0x2b, 10), "010803080308030800a0");
  assert.equal(hex(mock.state.memory, 0x0801, 2), "0000");
  // Screen RAM is cleared to spaces, not zero (screen code 0 is "@").
  assert.equal(mock.state.memory[0x0400 + 40 * 10], 0x20);
});

test("mock C64U load_prg sets the BASIC end pointers like the Ultimate 64", async (t) => {
  const mock = await startMockC64Server();
  t.after(() => mock.close());

  await loadPrg(mock, [0x00, 0xc0, 0xee, 0x20, 0xd0, 0x60]);
  assert.equal(hex(mock.state.memory, 0xc000, 4), "ee20d060");
  // VARTAB/ARYTAB/STREND point at the end of the loaded data; $0801 is untouched.
  assert.equal(hex(mock.state.memory, 0x2b, 10), "010804c004c004c000a0");
  assert.equal(hex(mock.state.memory, 0x0801, 2), "0000");
});

// Expected values from the firmware source, not from the mock: C64_Subsys::load_file_dma (software/io/c64/c64_subsys.cc
// @8094c1661, lines 849-858) pokes $2D-$32 and $AE/$AF with the end address, $90 = $40 and $35/$36 = $00/$A0. REST
// load_prg uses RUNCODE_DMALOAD (filetype_prg.cc start_prg(file, false)), so the boot-cart runner follows with
// `jsr $a533` (relink, bootcrt.tas:598, kept because only exit_basic patches it to BIT via $2C), CLR and `jmp $a474`.
// The ROM routines at $A533 (LNKPRG) and $A65E (CLR) leave $2D/$2E, $AE/$AF, $90 and $35/$36 alone and copy $2D/$2E to
// $2F-$32 (BASIC 901226-01 bytes).
test("mock C64U load_prg sets $AE/$AF, $90 and $35/$36 like the firmware DMA load (A:REST-130)", async (t) => {
  const mock = await startMockC64Server();
  t.after(() => mock.close());
  mock.state.memory.fill(0x55, 0x35, 0x37);
  mock.state.memory[0x90] = 0x00;
  mock.state.memory.fill(0x00, 0xae, 0xb0);

  await loadPrg(mock, [0x00, 0xc0, 0xee, 0x20, 0xd0, 0x60]);
  const end = 0xc004;
  assert.equal(hex(mock.state.memory, 0xae, 2), "04c0", "$AE/$AF = end address");
  assert.equal(mock.state.memory[0x90], 0x40, "$90 load status");
  assert.equal(hex(mock.state.memory, 0x35, 2), "00a0", "$35/$36 FRESPC");
  for (const p of [0x2d, 0x2f, 0x31]) assert.equal(mock.state.memory[p] | (mock.state.memory[p + 1] << 8), end);
});

test("mock C64U load_prg relinks raw machine code at $0801 like the Ultimate 64", async (t) => {
  const mock = await startMockC64Server();
  t.after(() => mock.close());

  await loadPrg(mock, [0x01, 0x08, 0xa9, 0x02, 0x8d, 0x20, 0xd0, 0x60, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x00]);
  // BASIC relinks the "line" at $0801: LDA #$02 becomes the link pointer $080E.
  assert.equal(hex(mock.state.memory, 0x0801, 13), "0e088d20d060112233445566" + "00");
  assert.equal(hex(mock.state.memory, 0x2b, 10), "01080e080e080e0800a0");
});

test("mock C64U reads the write-only SID registers as $00 like the Ultimate 64", async (t) => {
  const mock = await startMockC64Server();
  t.after(() => mock.close());
  await fetch(`${mock.baseUrl}/v1/machine:writemem?address=D404&data=11`, { method: "PUT" });
  const response = await fetch(`${mock.baseUrl}/v1/machine:readmem?address=D404&length=1`, { headers: { Accept: "application/octet-stream" } });
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [0x00]);
});

test("mock C64U rejects a memory read past $FFFF like the firmware", async (t) => {
  const mock = await startMockC64Server();
  t.after(() => mock.close());
  const response = await fetch(`${mock.baseUrl}/v1/machine:readmem?address=FFFD&length=6`);
  assert.equal(response.status, 400);
  assert.deepEqual((await response.json()).errors, ["Memory read exceeds location $FFFF"]);
});

// Oracle: the 2000-byte menus recorded on the devices (test/fixtures/knowledge/menu-screen, REST-127), read here from the
// files and their manifest, not from the mock.
for (const [profile, file] of [["c64u-1.2.1", "c64u-1.2.1-main-menu.bin"], ["c64u-3811a3e2", "c64u-3811a3e2-main-menu.bin"], ["u64-ea0ec543", "u64-ea0ec543-main-menu.bin"]]) {
  test(`mock ${profile} serves the recorded 2000-byte menu screen while a menu is shown`, async (t) => {
    const dir = new URL("./fixtures/knowledge/menu-screen/", import.meta.url);
    const recorded = fs.readFileSync(new URL(file, dir));
    const manifest = JSON.parse(fs.readFileSync(new URL("manifest.json", dir), "utf8")).files[file];
    const mock = await startMockC64Server({ profile });
    t.after(() => mock.close());
    await fetch(`${mock.baseUrl}/v1/machine:menu_button`, { method: "PUT" });
    const res = await fetch(`${mock.baseUrl}/v1/machine:menu_screen`);
    assert.equal(res.status, 200);
    const body = new Uint8Array(await res.arrayBuffer());
    assert.equal(body.length, 2000);
    assert.deepEqual(Buffer.from(body), recorded);
    assert.equal(decodeMenuScreen(body)?.selectedRow, manifest.selectedRow);
    assert.ok(selectedMenuRowIncludes(body, manifest.selectedText));
  });
}
