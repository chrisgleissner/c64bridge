// Shot `game` (SCRIPT.md): Pulse Guard is run through the server and played by the showcase pilot for 4300 frames.
// The pilot reads the game's variables with c64_memory and steers with c64_input, one c64_batch per frame.
import fs from "node:fs";
import path from "node:path";
import { buildGame } from "../../examples/sidwave-showcase/build.mjs";
import { JOY, gameReader, pilot } from "../../examples/sidwave-showcase/lib/pilot.mjs";
import { alignSound } from "../lib/step.mjs";

export const FRAMES = 4300;
const TITLE_FRAMES = 340;
const MIN_TITLE_FRAMES = 300;
const REQUIRED_STATES = ["title", "play", "warn", "boss", "bossDies"];

export const hex4 = (address) => `$${address.toString(16).toUpperCase().padStart(4, "0")}`;

/**
 * A VICE label file of the addresses of the program. The assembler's symbol list also holds constants: those below the
 * load address and those written in capitals are left out, so that a disassembly does not name them as addresses.
 */
export function viceLabels(labels) {
  return Object.entries(labels)
    .filter(([name, value]) => /^[A-Za-z_]\w*$/.test(name) && /[a-z]/.test(name) && Number.isInteger(value) && value >= 0x0801 && value <= 0xffff)
    .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
    .map(([name, value]) => `al C:${value.toString(16).padStart(4, "0")} .${name}\n`)
    .join("");
}

/** The `productions` inputs of a shot: pulse_guard.prg, .labels.json, .build.json and .vs in `directory`. */
export async function buildPulseGuard(directory) {
  const game = await buildGame({ quiet: true, dir: directory });
  fs.writeFileSync(path.join(directory, "pulse_guard.vs"), viceLabels(game.labels));
  return game;
}

const controlsOf = (bits) => Object.entries(JOY).filter(([, bit]) => bits & bit).map(([name]) => name.toLowerCase());

/** The clips of SCRIPT.md as [first, end) frame ranges, from the first frame of each state. */
export function clipRanges(first) {
  return {
    "boss-fight": [first.boss + 100, first.boss + 500],
    title: [190, 340],
    "first-wave": [first.play + 100, first.play + 600],
    "boss-arrives": [first.warn - 50, first.boss + 500],
    "boss-dies": [first.bossDies - 50, first.bossDies + 150],
  };
}

export default {
  name: "game",
  async run(shot) {
    const { labels } = await buildPulseGuard(shot.workDir);
    const read = gameReader(labels);
    const decoded = [];
    let previous;
    let since = 0;

    await shot.tool("c64_memory", { op: "wait_for_text", pattern: "READY.", timeoutMs: 15000 });
    await shot.call(1, "c64_input", { op: "joystick", port: 2, controls: ["up", "down", "left", "right", "fire"], action: "release" });
    await shot.call(2, "c64_debug", { op: "create_checkpoint", address: hex4(labels.irq), label: "frame interrupt" });
    await shot.call(3, "c64_program", { op: "run_prg", path: `${shot.workRel}/pulse_guard.prg`, symbolsFile: `${shot.workRel}/pulse_guard.vs` });

    await shot.step({
      count: FRAMES,
      read: { address: "vars", length: labels.vars_end - labels.vars },
      leaveStopped: true, // the sound recording then ends with the last frame
      // The timing of examples/sidwave-showcase/lib/session.mjs, without its careless mode.
      pilot: async (bytes, frame) => {
        const state = await read({ read: async () => bytes });
        if (state.state !== previous) {
          shot.transition(state.state, frame);
          since = frame;
          previous = state.state;
        }
        const { score, wave, shield } = state;
        decoded.push({ state: state.state, wave, shield, score, hex: bytes.toString("hex") });
        const tap = (after) => (frame - since >= after && frame % 20 < 4 ? JOY.FIRE : 0);
        if (state.state === "title") return controlsOf(tap(TITLE_FRAMES));
        if (state.state === "over") return controlsOf(tap(620));
        return controlsOf(pilot(state));
      },
    });

    const first = {};
    for (const { state, frame } of shot.transitions) first[state] ??= frame;
    const missing = REQUIRED_STATES.filter((state) => first[state] === undefined);
    if (missing.length) throw new Error(`the game did not reach ${missing.join(", ")}: ${JSON.stringify(shot.transitions)}`);
    if (first.title !== 0 || first.play - first.title < MIN_TITLE_FRAMES) {
      throw new Error(`the title screen is not on screen for the first ${MIN_TITLE_FRAMES} frames: ${JSON.stringify(shot.transitions)}`);
    }
    for (const [name, [from, end]] of Object.entries(clipRanges(first))) shot.range(name, from, end - from);

    // The memory reads of the batch responses are elided from the trace with the pixels, so they are kept here.
    fs.writeFileSync(path.join(shot.shotDir, "vars.json"), `${JSON.stringify({ address: labels.vars, length: labels.vars_end - labels.vars, frames: decoded })}\n`);
    shot.afterRecording = (wav) => {
      const { offset, difference } = alignSound({ wavFile: wav, frames: FRAMES });
      shot.audioOffsetSeconds = offset;
      shot.extra.soundDifferenceSeconds = Math.round(difference * 1000) / 1000;
    };
  },
};
