// c64_program run_and_check with typed input and disks on a real x64sc: the 1541, the text monitor and several emulators at
// once are what programCases.test.mjs has only as fakes. Skipped without VICE (see test/helpers/knowledgeVice.mjs).
import test from "#test/runner";
import assert from "#test/assert";
import { fileURLToPath } from "node:url";
import { ViceBackend } from "../src/device.js";
import { CASES_EXAMPLE } from "../src/tools/registry/programCheck.js";
import { programModule } from "../src/tools/registry/program.js";
import { gateVice, withViceLock } from "./helpers/knowledgeVice.mjs";

const NOTES = fileURLToPath(new URL("./fixtures/cases/notes.asm", import.meta.url));
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** Calls the operation on emulators of its own; `starts(number)` may refuse the start of one. */
async function check(vice, args, starts = () => {}) {
  const settings = { VICE_TEST_TARGET: "", VICE_BINARY: vice.binary, VICE_VISIBLE: "false", VICE_WARP: "true", VICE_ARGS: "-sounddev dummy -drive8type 1541", ...(vice.env.XDG_DATA_HOME ? { XDG_DATA_HOME: vice.env.XDG_DATA_HOME } : {}) };
  const before = Object.fromEntries(Object.keys(settings).map((name) => [name, process.env[name]]));
  Object.assign(process.env, settings);
  try {
    return await withViceLock(async () => {
      const backend = new ViceBackend({ host: "127.0.0.1", port: 6643 });
      let started = 0;
      const client = {
        viceRunsHere: async () => true, viceExclusiveMonitor: (fn) => backend.withExclusiveMonitor(fn),
        viceSecondEmulator: async (options, fn) => { started += 1; starts(started); return await backend.withSecondEmulator(options, fn); },
      };
      const result = await programModule.invoke("c64_program", { op: "run_and_check", ...args }, { client, rag: {}, logger: quiet, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {} });
      return result.content[0].text;
    });
  } finally {
    for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
}

const vicetest = (title, fn) => test(`real VICE: ${title}`, { timeout: 300_000 }, async (t) => {
  const vice = gateVice(t);
  if (vice) await fn((args, starts) => check(vice, args, starts));
});

vicetest("the example of cases in the help passes on both standards, also when an emulator does not start", async (run) => {
  const { op: _op, ...example } = CASES_EXAMPLE;
  const text = await run({ ...example, path: NOTES, bothStandards: true }, (number) => { if (number === 1) throw new Error("no start"); });
  assert.match(text, /^6 cases \(PAL and NTSC, \d VICE, \d+ s\): all passed\.\nok save: \+ "NOTES" \(SEQ, 1 block\)\nok load\nok disk full$/);
});

vicetest("a program meets the messages of the 1541 for each state of the disk", async (run) => {
  const save = (name, disk, message, more = {}) => ({ name, disk, script: [{ waitFor: "4 LOAD" }, { type: "1Bach{RETURN}3" }, { waitFor: message }], ...more });
  const text = await run({ path: NOTES, cases: [
    save("protected", "write protected", "DISK ERROR 26", { expectFiles: { NOTES: false } }), save("full", "full", "DISK ERROR 67"),
    save("directory", "directory full", "DISK ERROR 72"), save("none", "no disk", "DISK ERROR 21"), save("off", "drive off", "NO DRIVE"),
    { name: "removed", script: [{ waitFor: "4 LOAD" }, { disk: "remove" }, { type: "3" }, { waitFor: "DISK ERROR" }, { disk: "insert" }, { type: "3" }, { waitFor: "SAVED" }], expectFiles: { NOTES: true } },
    { name: "swapped", disk: { files: [{ name: "OLD", text: "X" }] }, script: [{ waitFor: "4 LOAD" }, { disk: { files: [] } }, { type: "3" }, { waitFor: "SAVED" }], expectFiles: { NOTES: false, OLD: true } },
  ] });
  assert.match(text, /^7 cases \(PAL, \d VICE, \d+ s\): all passed\./, text);
  assert.match(text, /\nok swapped: disk unchanged; on the other disk: \+ "NOTES" \(SEQ, 1 block\)$/);
});

vicetest("a BRK and a JAM in a case are named with their line", async (run) => {
  const program = ["*=$c000", "wait: jsr $ffe4", "beq wait", "cmp #$42", "beq broken", "cmp #$4a", "beq halted", "jsr $ffd2", "jmp wait", "broken: ldx #5", "brk", "halted: ldy #6", "jam: .byte $02"].join("\n ").replace(/\n (\w+:)/g, "\n$1");
  const text = await run({ program, cases: [{ name: "brk", script: [{ after: 20 }, { type: "xb" }] }, { name: "jam", script: [{ after: 20 }, { type: "j" }] }, { name: "fine", script: [{ after: 20 }, { type: "xyz" }, { waitFor: "XYZ" }, { expect: { $d800: 14 } }] }] });
  assert.match(text, /^3 cases \(PAL, \d VICE, \d+ s\): 1 passed, 2 failed\.\nok fine\n/, text);
  assert.match(text, /FAILED brk, step 2 \(type "xb"\): the program crashed: BRK at broken\+2 \(\$C0[0-9A-F]{2}, line 11\)/);
  assert.match(text, /FAILED jam, step 2 \(type "j"\): the CPU halted at a JAM opcode at jam \(\$C0[0-9A-F]{2}, line 13\)/);
});

vicetest("a checked run has a disk of its own, and waiting for the drive is no missed frame", async (run) => {
  const text = await run({ path: NOTES, frames: 500, bothStandards: true, disk: "write protected", script: [{ waitFor: "4 LOAD" }, { type: "1Bach{RETURN}3" }, { waitFor: "DISK ERROR 26" }] });
  assert.match(text, /^Checked \d+ frames \((PAL|NTSC)\): no fault\./, text);
  assert.match(text, /\nDisk: disk unchanged\.\n(NTSC|PAL): no other fault\./);
  const saved = await run({ path: NOTES, frames: 500, disk: { files: [] }, script: [{ waitFor: "4 LOAD" }, { type: "1Bach{RETURN}3" }, { waitFor: "SAVED" }, { type: "3" }, { waitFor: "SAVED" }] });
  assert.match(saved, /Did not wait, because the text of waitFor was on the screen before the input .*: script step 5\./, saved);
});
