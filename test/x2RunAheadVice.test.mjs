// Captures and scenarios that send the commands of many stops in one write, against the way with a stop per frame, on a
// real x64sc. Both ways drive the same emulator through the same program. Skipped without VICE.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseTimeline, runScenario } from "../src/testing/scenario.js";
import { ViceScenarioDriver } from "../src/testing/scenarioRunnerVice.js";
import { captureConsecutiveViceFrames } from "../src/testing/viceFrameCapture.js";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";
import { ViceClient } from "../src/vice/viceClient.js";
import { realViceSession } from "./helpers/gd1Vice.mjs";
import { gateVice, withViceLock } from "./helpers/knowledgeVice.mjs";

const freePort = () => new Promise((resolve, reject) => {
  const socket = net.createServer().once("error", reject);
  socket.listen(0, "127.0.0.1", () => { const { port } = socket.address(); socket.close(() => resolve(port)); });
});

/**
 * Shows the number of the frame: its low four bits as the border colour, the next four as the background of an empty
 * screen. The interrupt on line 14 comes before the first displayed line. `mode` 1 ends in a JAM and 2 in a BRK, in frame 150.
 */
const PROGRAM = `* = $c000
 sei
 lda #$7f
 sta $dc0d
 lda $dc0d
 ldx #0
 lda #32
clear: sta $0400,x
 sta $0500,x
 sta $0600,x
 sta $0700,x
 inx
 bne clear
 lda #<irq
 sta $0314
 lda #>irq
 sta $0315
 lda #$1b
 sta $d011
 lda #14
 sta $d012
 lda #1
 sta $d019
 sta $d01a
 cli
main: inc spin
 jmp main
irq: inc count
 lda count
 sta $d020
 lsr
 lsr
 lsr
 lsr
 sta $d021
 lda #1
 sta $d019
 lda $dc00
 and #$10
 bne free
 inc held
free: lda count
 cmp #150
 bne done
 lda mode
 beq done
 lsr
 bcs jammed
broken: brk
jammed: .byte 2
done: jmp $ea81
count: .byte 0
held: .byte 0
mode: .byte 0
spin: .byte 0
`;

/** Runs `fn(client, symbols)` with a monitor connection of its own to a VICE that executes the program. */
async function withProgram(t, viceArgs, fn) {
  const vice = gateVice(t, { display: true });
  if (!vice) return;
  const { symbols } = assemblyToPrgDetailed(PROGRAM);
  const port = await freePort();
  await withViceLock(() => realViceSession({ port, display: ":91", vice, viceArgs }, async (call) => {
    await call("c64_program", { op: "upload_run_asm", program: PROGRAM });
    await call("c64_memory", { op: "wait_until", condition: { type: "equals", address: "$0315", bytes: "C0" }, timeoutMs: 20_000 });
    const client = new ViceClient();
    await client.connect(port);
    try {
      await fn(client, symbols);
    } finally {
      if (!client.cpuRunning) await client.exitMonitor();
      client.close();
    }
  }));
}

/** The client, or the same one with a stop per frame. */
const oneStopPerFrame = (client) => new Proxy(client, {
  get: (target, name) => { const value = name === "holdsBatch" ? false : target[name]; return typeof value === "function" ? value.bind(target) : value; },
});

for (const [standard, viceArgs] of [["PAL", "-pal"], ["NTSC", "-ntsc"]]) {
  test(`[A:TOOL-696c] x64sc ${standard}: both ways to capture return every frame once with the same pictures, and leave the machine as it was`, async (t) => {
    await withProgram(t, viceArgs, async (client, symbols) => {
      const count = symbols.get("count");
      const state = async () => ({ checkpoints: await client.checkpointList(), redraw: (await client.resourceGet("RefreshOnBreak")).value, standard: (await client.resourceGet("MachineVideoStandard")).value, vector: (await client.memGet(0x0314, 0x0315)).toString("hex") });
      const before = await state();
      const capture = async (monitor, frames) => {
        const pictures = await captureConsecutiveViceFrames({
          debugSessionOpen: () => false,
          withExclusiveMonitor: async (fn) => { try { return await fn(monitor); } finally { if (!client.cpuRunning) await client.exitMonitor(); } },
        }, frames);
        assert.equal(client.cpuRunning, true);
        const { debugWidth: width, debugHeight: height } = pictures[0];
        const shown = pictures.map(({ pixels }) => pixels[100 * width + 125] + 16 * pixels[(standard === "PAL" ? 150 : 130) * width + 296]);
        assert.deepEqual(shown, shown.map((_, index) => (shown[0] + index) % 256), "consecutive frames");
        // One border colour from the first displayed line to the last: the picture is not made of two frames.
        for (const [index, { pixels }] of pictures.entries()) {
          const colours = new Set(Array.from({ length: height }, (_, y) => pixels[y * width + 125]));
          colours.delete(0); // outside the displayed area
          assert.ok(colours.size <= 1, `picture ${index} shows ${colours.size} border colours`);
        }
        return new Map(pictures.map(({ pixels }, index) => [shown[index], Buffer.from(pixels)]));
      };
      const ahead = await capture(client, 300);
      const stepped = await capture(oneStopPerFrame(client), 40);
      for (const [number, pixels] of stepped) assert.ok(pixels.equals(ahead.get(number)), `the pictures of frame ${number} are equal`);
      assert.deepEqual(await state(), before);
      await client.exitMonitor();
      const seen = new Set();
      for (let look = 0; look < 40 && seen.size < 2; look += 1) { await delay(50); seen.add((await client.memGet(count, count))[0]); await client.exitMonitor(); }
      assert.equal(seen.size, 2, "the program goes on");
    });
  });
}

test("x64sc: a scenario gives the same result both ways, also when the program crashes", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "run-ahead-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  await withProgram(t, "-pal", async (client, symbols) => {
    const timeline = (frames) => parseTimeline([
      { frame: 20, input: { joy2: ["fire"] } },
      { frame: 45, input: { joy2: [] } },
      // None of these is true, so that the result shows what the run has read.
      ...frames.map((frame) => ({ frame, assert: [
        { memory: { at: "count", type: "u8", equals: 256 - 1 } }, { memory: { at: "held", type: "u8", equals: 255 } },
        { memory: { at: "spin", type: "u8", min: 0, max: 0 } }, { frameHash: "00000000" },
      ] })),
    ], 180);
    // All snapshots come first, because the crashed CPU of one mode would be in the snapshot of the next.
    const snapshotOf = (mode) => path.join(directory, `mode${mode}.vsf`);
    for (const mode of [0, 1, 2]) {
      await client.memSet(symbols.get("count"), Buffer.from([0, 0, mode]));
      await client.dumpSnapshot(snapshotOf(mode));
    }
    for (const [mode, verdict] of [[0, undefined], [1, "jam"], [2, "brk"]]) {
      const snapshot = snapshotOf(mode);
      for (const clock of [{ kind: "raster", line: 251 }, ...(mode === 0 ? [{ kind: "raster", line: 100 }] : []), { kind: "address", address: symbols.get("irq"), label: "irq" }]) {
        const run = async (monitor) => {
          const driver = new ViceScenarioDriver(monitor, {
            source: { kind: "snapshot", path: snapshot }, clock, bootToBasic: async () => ({ promptOk: true }), captureDirectory: async () => directory, frameTimeoutMs: 3000,
          });
          return await runScenario(timeline([60, 61, 110, 170]), driver, { maxFrames: 180, symbols });
        };
        const ahead = await run(client);
        const stepped = await run(oneStopPerFrame(client));
        const where = `mode ${mode}, ${JSON.stringify(clock)}`;
        assert.deepEqual(ahead, stepped, where);
        const crash = ahead.failed.find(({ kind }) => kind === "crash");
        assert.equal(crash?.observed.verdict, verdict, where);
        assert.ok(ahead.failed.length > 12);
      }
    }
    assert.deepEqual(await client.checkpointList(), []);
  });
});
