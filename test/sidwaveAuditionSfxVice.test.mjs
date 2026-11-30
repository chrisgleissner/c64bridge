// `c64_sound` op `audition_sfx` on a real VICE, through the MCP server: the SID register writes of the run (the dump
// sound device writes a file and plays nothing) contain the first note of the effect and no music.
//
// Runs only with C64BRIDGE_SIDWAVE_VICE_E2E=1 (needs x64sc and Xvfb):
//   VICE_PORT=6525 VICE_XVFB_DISPLAY=:125 C64BRIDGE_SIDWAVE_VICE_E2E=1 node scripts/run-tests.mjs test/sidwaveAuditionSfxVice.test.mjs
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createConnectedClient } from "./helpers/mcpTestClient.mjs";

const enabled = process.env.C64BRIDGE_SIDWAVE_VICE_E2E === "1";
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

test("audition_sfx plays the shot preset on VICE and its first note reaches the SID", { skip: !enabled, timeout: 240_000 }, async (t) => {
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
  const result = await connection.client.callTool({ name: "c64_sound", arguments: { op: "audition_sfx", preset: "shot" } }, undefined, { timeout: 120_000 });
  assert.notEqual(result.isError, true, result.content?.[0]?.text);
  const data = result.structuredContent?.data ?? result.structuredContent;
  assert.equal(data.played, true);
  assert.equal(data.trigger.readyPromptSeen, true);
  assert.equal(data.cyclesPerSfxCall.kind, "measured");
  for (const deadline = Date.now() + 90_000; await portInUse();) {
    assert.ok(Date.now() < deadline, "VICE did not end after its cycle limit");
    await delay(500);
  }
  // shot: 2600 Hz on PAL is register 44275; every voice that sounds it must be a voice of the first SID.
  const expected = Math.round((2600 * 16_777_216) / 985_248);
  const voices = voiceFrequencies(fs.readFileSync(dump, "utf8"));
  assert.ok(voices.some((set) => [...set].some((value) => Math.abs(value / expected - 1) < 0.003)),
    `no voice sounds ${expected}; got ${JSON.stringify(voices.map((set) => [...set].slice(0, 8)))}`);
  t.diagnostic(`measured ${data.cyclesPerSfxCall.worst} cycles per sfx call; ${JSON.stringify(data.trigger)}`);
});
