// Shot `debug` (SCRIPT.md): Pulse Guard is stopped at the routine behind every sound effect after fire is pressed, and
// the registers, the code and the shot positions are read before it runs on.
import fs from "node:fs";
import path from "node:path";
import { readWav } from "../../examples/sidwave-showcase/lib/audio.mjs";
import { STATE } from "../../examples/sidwave-showcase/lib/pilot.mjs";
import { FPS } from "../../examples/sidwave-showcase/lib/vice.mjs";
import { memoryBytes } from "../lib/step.mjs";
import { readTrace } from "../lib/trace.mjs";
import { buildPulseGuard, hex4 } from "./game.mjs";

/** Wall time of play before the shot positions are read. S08 plays this sound for 8.6 s before the stop. */
const PLAY_MS = 9000;
/** Frames stepped after the resume: the length of the `resumed` part of S08. */
const RESUMED_FRAMES = 200;
const MAX_RETRIES = 5;
/** Vertical distance between the ship and a new shot (pulse_guard.asm, label `fire`). */
const SHOT_OFFSET = 14;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const round = (seconds) => Math.round(seconds * 1000) / 1000;

/** The seconds of sound VICE has written so far. */
function recordedSeconds(file) {
  const wav = readWav(file);
  return wav.samples.length / wav.rate / wav.channels;
}

/** Removes the call number from all but the last request and response of each call number. */
export function keepLastCalls(traceFile, numbers) {
  const records = readTrace(traceFile);
  const last = new Map();
  for (const record of records) if (numbers.includes(record.call)) last.set(`${record.call} ${record.kind}`, record.seq);
  for (const record of records) if (numbers.includes(record.call) && last.get(`${record.call} ${record.kind}`) !== record.seq) delete record.call;
  fs.writeFileSync(traceFile, records.map((record) => `${JSON.stringify(record)}\n`).join(""));
}

export default {
  name: "debug",
  async run(shot) {
    const { labels } = await buildPulseGuard(shot.workDir);
    const sound = path.join(shot.shotDir, "sound.wav");
    const still = async (capture) => shot.writer.add((capture ?? await shot.tool("c64_graphics", { op: "capture_frame", count: 1, includePixels: true })).data.frames[0]);
    const readByte = async (address) => memoryBytes(await shot.tool("c64_memory", { op: "read", address, length: 1 }))[0];
    const joystick = (controls, action, extra) => ({ op: "joystick", port: 2, controls, action, ...extra });

    await shot.tool("c64_memory", { op: "wait_for_text", pattern: "READY.", timeoutMs: 15000 });
    await shot.call(1, "c64_input", joystick(["up", "down", "left", "right", "fire"], "release"));
    const loaded = await shot.call(2, "c64_program", { op: "run_prg", path: `${shot.workRel}/pulse_guard.prg`, symbolsFile: `${shot.workRel}/pulse_guard.vs` });
    if (!/loaded and executed/i.test(loaded.text)) throw new Error(`call 2: ${loaded.text}`);
    await sleep(1000); // the title screen takes the tap
    await shot.call(3, "c64_input", joystick(["fire"], "tap", { durationMs: 200 }));
    await sleep(PLAY_MS);
    const state = STATE[await readByte("state")];
    if (state !== "play") throw new Error(`the game is in state ${state}, not play, ${PLAY_MS} ms after the fire tap`);
    shot.mark("running");
    await still();
    const running = recordedSeconds(sound);

    const before = memoryBytes(await shot.call(4, "c64_memory", { op: "read", address: "shot_y", length: 2 }));
    if (before.some((y) => y !== 0)) throw new Error(`a shot is active before fire is pressed: ${before.toString("hex")}`);
    const checkpoint = await shot.call(5, "c64_debug", { op: "create_checkpoint", address: "sfx", label: "sound effect requested" });
    const id = checkpoint.data?.checkpoint?.id;
    if (id === undefined) throw new Error(`create_checkpoint returned no id: ${checkpoint.text.slice(0, 300)}`);
    await shot.call(6, "c64_input", joystick(["fire"], "press"));

    let hit;
    let retries = 0;
    for (;;) {
      const stop = await shot.call(7, "c64_debug", { op: "wait_for_state", expectedPC: "sfx", timeoutMs: 5000, pollMs: 10 });
      hit = stop.data;
      if (hit?.matched !== true) throw new Error(`call 7 did not stop at sfx: ${stop.text}`);
      const a = hit.registers?.find((register) => register.name === "A")?.value;
      if (!Number.isInteger(a)) throw new Error(`call 7 reports no register A: ${stop.text}`);
      if (a === labels.sidwave_fx_shot) break;
      if (retries === MAX_RETRIES) throw new Error(`sfx was not entered with effect ${labels.sidwave_fx_shot} after ${MAX_RETRIES} retries (A = ${a})`);
      retries += 1;
      await shot.call(13, "c64_debug", { op: "continue_execution" });
    }
    const disassembly = await shot.call(8, "c64_memory", { op: "disassemble", address: "sfx", instructionCount: 6 });
    if (!disassembly.text.includes("sidwave_sfx")) throw new Error(`the disassembly names no label: ${disassembly.text}`);
    const after = memoryBytes(await shot.call(9, "c64_memory", { op: "read", address: "shot_y", length: 2 }));
    const py = await readByte("py");
    const fired = [...after].filter((y) => y !== 0);
    if (fired.length !== 1 || fired[0] !== py - SHOT_OFFSET) {
      throw new Error(`shot_y ${after.toString("hex")} does not hold one new shot at py - ${SHOT_OFFSET} = ${py - SHOT_OFFSET}`);
    }
    shot.mark("stopped");
    await still(await shot.call(10, "c64_graphics", { op: "capture_frame", count: 1, includePixels: true }));
    const stopped = recordedSeconds(sound);
    await shot.call(11, "c64_debug", { op: "delete_checkpoint", id });
    await shot.call(12, "c64_input", joystick(["fire"], "release"));
    await shot.call(13, "c64_debug", { op: "continue_execution" });

    const vector = memoryBytes(await shot.tool("c64_memory", { op: "read", address: "$0314", length: 2 }));
    await shot.tool("c64_debug", { op: "create_checkpoint", address: hex4(vector.readUInt16LE(0)), label: "frame interrupt" });
    shot.mark("resumed");
    const resumed = shot.writer.count;
    await shot.step({ count: RESUMED_FRAMES, leaveStopped: true });

    shot.extra.shotY = { before: [...before], after: [...after], py };
    shot.afterRecording = (wav) => {
      if (retries > 0) keepLastCalls(path.join(shot.shotDir, "trace.jsonl"), [7, 13]);
      // The recording ends with the last stepped frame. audioOffsetSeconds + frame / FPS holds for the resumed frames;
      // soundSeconds gives the position in sound.wav of each mark.
      const start = recordedSeconds(wav) - RESUMED_FRAMES / FPS;
      shot.audioOffsetSeconds = round(start - resumed / FPS);
      if (!(running < stopped && stopped < start + 0.1)) throw new Error(`sound positions are not in order: ${running}, ${stopped}, ${start}`);
      shot.extra.soundSeconds = { running: round(running), stopped: round(stopped), resumed: round(start) };
    };
  },
};
