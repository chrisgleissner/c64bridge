// `c64_sound` op `audition_sfx` on a real VICE, through the MCP server: the SID register writes of the run (the dump
// sound device writes a file and plays nothing) contain the first note of the effect and no music.
//
// Runs only with C64BRIDGE_SIDSOURCE_VICE_E2E=1 (needs x64sc and Xvfb):
//   VICE_PORT=6525 VICE_XVFB_DISPLAY=:125 C64BRIDGE_SIDSOURCE_VICE_E2E=1 node scripts/run-tests.mjs test/sidsourceAuditionSfxVice.test.mjs
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createConnectedClient } from "./helpers/mcpTestClient.mjs";

const enabled = process.env.C64BRIDGE_SIDSOURCE_VICE_E2E === "1";
const port = Number(process.env.VICE_PORT || 6525);
const display = process.env.VICE_XVFB_DISPLAY || ":125";

const portInUse = () => new Promise((resolve) => {
  const socket = net.connect(port, "127.0.0.1");
  socket.once("connect", () => { socket.destroy(); resolve(true); });
  socket.once("error", () => resolve(false));
});

/** Frequency register values written to the three voices while the gate of that voice is on, from a VICE dump. */
function voiceFrequencies(dump) {
  const registers = new Uint8Array(32);
  const sounding = [new Set(), new Set(), new Set()];
  for (const line of dump.split("\n")) {
    const [, register, value] = line.trim().split(/\s+/).map(Number);
    if (!(register >= 0 && register < 32)) continue;
    registers[register] = value;
    for (let voice = 0; voice < 3; voice += 1) {
      if (registers[voice * 7 + 4] & 1) sounding[voice].add(registers[voice * 7] | (registers[voice * 7 + 1] << 8));
    }
  }
  return sounding;
}

/** Values written to a voice's control register, in order, from a VICE dump. */
function controlWrites(dump, voice) {
  const writes = [];
  for (const line of dump.split("\n")) {
    const [, register, value] = line.trim().split(/\s+/).map(Number);
    if (register === voice * 7 + 4) writes.push(value);
  }
  return writes;
}

async function auditionOnVice(t, sfxPreset, check) {
  assert.equal(await portInUse(), false, `port ${port} is in use`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-audition-sfx-"));
  const dump = path.join(work, "sfx.dump");
  const connection = await createConnectedClient({ env: {
    C64_MODE: "vice", C64BRIDGE_CONFIG: "", VICE_PORT: String(port), VICE_XVFB_DISPLAY: display, FORCE_XVFB: "1",
    VICE_VISIBLE: "false", VICE_WARP: "false", VICE_TEST_TARGET: "",
    VICE_ARGS: `-sounddev dump -soundarg ${dump} -limitcycles 25000000`,
  } });
  t.after(async () => {
    await connection.close().catch(() => {});
    fs.rmSync(work, { recursive: true, force: true });
  });
  const result = await connection.client.callTool({ name: "c64_sound", arguments: { op: "audition_sfx", sfxPreset } }, undefined, { timeout: 120_000 });
  assert.notEqual(result.isError, true, result.content?.[0]?.text);
  const data = result.structuredContent?.data ?? result.structuredContent;
  assert.equal(data.triggered, true, JSON.stringify(data.notes));
  assert.equal(data.status, "accepted");
  assert.equal(data.gameBuildCyclesPerSfxCall.kind, "measured");
  for (const deadline = Date.now() + 90_000; await portInUse();) {
    assert.ok(Date.now() < deadline, "VICE did not end after its cycle limit");
    await delay(500);
  }
  check(fs.readFileSync(dump, "utf8"));
  t.diagnostic(`${sfxPreset}: ${data.gameBuildCyclesPerSfxCall.worst} cycles per sfx call (game build); frames observed ${data.framesObserved}`);
}

test("audition_sfx plays the shot preset on VICE and its first note reaches the SID", { skip: !enabled, timeout: 240_000 }, (t) =>
  auditionOnVice(t, "shot", (dump) => {
    // shot: 2600 Hz on PAL is register 44275.
    const expected = Math.round((2600 * 16_777_216) / 985_248);
    const voices = voiceFrequencies(dump);
    assert.ok(voices.some((set) => [...set].some((value) => Math.abs(value / expected - 1) < 0.003)),
      `no voice sounds ${expected}; got ${JSON.stringify(voices.map((set) => [...set].slice(0, 8)))}`);
  }));

test("audition_sfx plays the hit preset on VICE: the pulse tone gets its own gate edge", { skip: !enabled, timeout: 240_000 }, (t) =>
  auditionOnVice(t, "hit", (dump) => {
    // noise on, gate off, pulse on (a new attack), gate off; the effect's voice is one of the three.
    const wanted = [0x81, 0x80, 0x41, 0x40];
    const found = [0, 1, 2].some((voice) => {
      const writes = controlWrites(dump, voice);
      return writes.some((_, start) => wanted.every((value, offset) => writes[start + offset] === value));
    });
    assert.ok(found, "no voice writes control 81, 80, 41, 40 in this order");
  }));
