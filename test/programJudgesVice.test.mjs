// The judges of c64_program run_and_check on a real x64sc, with the KERNAL interrupt, bad lines and NTSC that the model of
// programJudges.test.mjs lacks. Skipped without VICE (see test/helpers/knowledgeVice.mjs).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compileSidSourceToPrg, parseSidSource } from "sidsource";
import test from "#test/runner";
import assert from "#test/assert";
import { ViceBackend } from "../src/device.js";
import { programModule } from "../src/tools/registry/program.js";
import { NO_CLOCK, RIGHT, START_UP, WRONG } from "./fixtures/judgeCorpus.mjs";
import { CHECKED } from "./fixtures/reviewCorpus.mjs";
import { AUTOSTART, FROM_ZERO_PAGE, LEAVES, NO_BASIC_LINE, SYS_ELSEWHERE, UNDER_ROM } from "./fixtures/startCorpus.mjs";
import { gateVice, withViceLock } from "./helpers/knowledgeVice.mjs";

const quiet = { debug() {}, info() {}, warn() {}, error() {} };

/** Runs `fn` with the VICE of `vice` in the environment and without another emulator test at the same time. */
async function alone(vice, fn) {
  const settings = { VICE_TEST_TARGET: "", VICE_BINARY: vice.binary, VICE_VISIBLE: "false", VICE_WARP: "true", VICE_ARGS: "-sounddev dummy", ...(vice.env.XDG_DATA_HOME ? { XDG_DATA_HOME: vice.env.XDG_DATA_HOME } : {}) };
  const before = Object.fromEntries(Object.keys(settings).map((name) => [name, process.env[name]]));
  Object.assign(process.env, settings);
  try {
    return await withViceLock(async () => await fn(new ViceBackend({ host: "127.0.0.1", port: 6643 })));
  } finally {
    for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
}

/** Calls the operation. A VICE of its own ends with the call; the one of the backend would keep the test process alive. */
async function invoke(backend, args, main = (fn) => backend.withSecondEmulator({}, fn)) {
  const client = { viceRunsHere: async () => true, viceBreakpoints: async () => [], viceExclusiveMonitor: main, viceSecondEmulator: async (options, fn) => await backend.withSecondEmulator(options, fn) };
  const result = await programModule.invoke("c64_program", { op: "run_and_check", ...args }, { client, rag: {}, logger: quiet, platform: { id: "vice", features: [], limitedFeatures: [] }, setPlatform() {} });
  return result.content[0].text;
}

const vicetest = (title, fn) => test(`real VICE: ${title}`, { timeout: 300_000 }, async (t) => {
  const vice = gateVice(t);
  if (vice) await fn((args) => alone(vice, (backend) => invoke(backend, args)));
});

/** So many programs run while the others wait for the lock, on two emulators. */
const GROUP = 8;
const programs = [];
/** The reports of a group by its number. */
const groups = new Map();

/** The programs of a group, each on the next emulator that is free; one that broke is not used again. */
async function runGroup(vice, first) {
  const waiting = programs.slice(first, first + GROUP).map((args, index) => ({ args, index }));
  const reports = [];
  const worker = async (backend) => {
    while (waiting.length > 0) {
      await backend.withSecondEmulator({}, async (client, tools) => {
        for (let next = waiting.shift(); next; next = waiting.shift()) {
          try {
            // The program before still runs, so the machine is reset, unlike one that has just booted.
            reports[next.index] = { text: await invoke(backend, next.args, (fn) => fn(client, tools)) };
          } catch (error) {
            reports[next.index] = { error };
            return;
          }
        }
      });
    }
  };
  await alone(vice, (backend) => Promise.all([worker(backend), worker(backend)]));
  return reports;
}

/** A test of the reports on several programs. They run together with those of the tests beside it. */
function grouped(title, runs, fn) {
  const places = runs.map((args) => programs.push(args) - 1);
  test(`real VICE: ${title}`, { timeout: 600_000 }, async (t) => {
    const vice = gateVice(t);
    if (!vice) return;
    const texts = [];
    for (const place of places) {
      const first = place - place % GROUP;
      if (!groups.has(first)) groups.set(first, runGroup(vice, first));
      const { text, error } = (await groups.get(first))[place - first];
      if (error) throw error;
      texts.push(text);
    }
    fn(...texts);
  });
}

/** The lines of a report that begin with `head`, without it and without the lines of the source. */
const lines = (text, head) => text.split("\n").filter((line) => line.startsWith(head)).map((line) => line.slice(head.length).replace(/, line [\w.:]+\)/g, ")")).join("\n");
const GOES_ON = /^\d+ frames \(\w+\): (?:the main loop at .* ran \d+ times|the program waits at .* since frame \d+|the main program .* since frame \d+|the main program never waited).*\.\n/;

for (const [name, program] of Object.entries(RIGHT)) {
  grouped(`no fault in ${name}`, [{ program, frames: 260 }], (text) => {
    assert.match(text, GOES_ON);
    assert.equal(lines(text, "Fault: "), "", text);
  });
}

for (const [name, { source, first, fault, seen }] of Object.entries(WRONG)) {
  grouped(`the report names ${name}`, [{ program: source, frames: 300 }], (text) => {
    if (first) assert.match(text.split("\n")[0].replace("NTSC", "PAL"), first);
    if (fault) assert.match(lines(text, "Fault: "), new RegExp(fault.source, "m"), text);
    if (seen) assert.match(lines(text, "- "), new RegExp(seen.source, "m"), text);
  });
}

for (const [kind, { good, bad, fault, seen }] of Object.entries(CHECKED)) {
  grouped(`the planted fault ${kind} is found, and the correct program passes`, [{ program: good, frames: 200 }, { program: bad, frames: 200 }], (right, wrong) => {
    assert.match(right, GOES_ON);
    assert.equal(lines(right, "Fault: "), "", right);
    if (fault) assert.match(lines(wrong, "Fault: "), fault, wrong);
    if (seen) assert.match(lines(wrong, "- "), seen, wrong);
  });
}

vicetest("a tune without a clock is not called in time", async (run) => assert.match(await run({ program: NO_CLOCK, frames: 300 }), /\n- The main program starts notes .* and looks at no raster line, interrupt or timer/));

// SYS starts these programs in direct mode, in which the KERNAL waits for a line of BASIC as well.
const ASKS = `*=$c000
start: ldx #0
p: lda text,x
 beq read
 jsr $ffd2
 inx
 bne p
read: jsr $ffcf
 cmp #$0d
 bne read
 lda #$0d
 jsr $ffd2
 inc turns
 jmp start
text: !pet "what now", 0
turns: !byte 0`;
vicetest("a program that reads lines with CHRIN goes on", async (run) => {
  const text = await run({ program: ASKS, frames: 400, script: [{ waitFor: "WHAT NOW" }, { type: "north{RETURN}" }, { type: "south{RETURN}" }, { after: 40 }], watch: ["turns"] });
  assert.match(text, /^400 frames \(\w+\): the program waits for a key in the KERNAL\.\n(?!Fault)/, text);
  assert.match(text, /Watched: turns 2 /);
});

vicetest("a loop that stands still on NTSC is named with its wait", async (run) => {
  const program = "*=$c000\nstart: lda #$1b\n sta $d011\nmain: bit $d011\n bpl main\n lda $d012\n cmp #$2c\n bne main\nw2: bit $d011\n bmi w2\n inc n\n jmp main\nn: !byte 0";
  const text = await run({ program, frames: 200, bothStandards: true });
  assert.match(text, /^200 frames \(PAL\): the main loop at .* ran \d+ times, once per frame, to the end\.\n(?!Fault)/, text);
  assert.match(text, /\n200 frames \(NTSC\): the program hangs since frame \d+.*\nFault on NTSC: The wait at main \(\$C0[0-9A-F]{2}, line 4\) for the raster beam never ends: no line fulfils it\. NTSC has lines 0 to 262\./);
});

vicetest("a raster line that the interrupt of the KERNAL hides is not blamed on the loop", async (run) => {
  const program = "*=$c000\nstart: lda #$1b\n sta $d011\nmain: lda #251\nw: cmp $d012\n bne w\n inc $0400\nw2: cmp $d012\n beq w2\n jmp main";
  const text = await run({ program, frames: 500 });
  assert.match(text, /\n- Main loop: \d+ passes came a frame later, .* KERNAL IRQ.* ran while line 251 went by, which the wait at w \(\$C0[0-9A-F]{2}, line 5\) looks for\./, text);
});

vicetest("a program that loads over the zero page did not start, and its load range is the cause", async (run) => {
  const text = await run({ program: FROM_ZERO_PAGE, frames: 60 });
  assert.match(text, /^The program did not start \((PAL|NTSC)\)\.\nFault: The program did not start: its PRG loads from \$00A5 to \$0C10, over the zero page, .* to execute SYS165\. The first byte of the output is fx_a \(\$00A5, line 2\)\. The CPU was at \S.* instead\.\nPictures/, text);
  assert.doesNotMatch(text, /FX_WARN/);
});

vicetest("the other ways not to start are named", async (run) => {
  assert.match(await run({ program: UNDER_ROM, frames: 60 }), /\nFault: The program did not start: it loads from \$A000 to \$A00A into the RAM below the ROM/);
  assert.match(await run({ program: SYS_ELSEWHERE, frames: 60 }), /\nFault: The program did not start: its BASIC line calls SYS49152 \(\$C000\), but the PRG loads only from \$0801 to/);
  assert.match(await run({ program: NO_BASIC_LINE, frames: 60 }), /\nFault: The program did not start: RUN looks for a BASIC line at \$0801, but the output begins there with start \(\$0801, line \d\)\./);
  assert.match(await run({ program: LEAVES, frames: 60 }), /^The program crashed with BRK in frame 0 \(\w+\)\.\nFault: .*BRK.* at \$0002.*off \(\$C004, line 5\)/);
});

vicetest("a program that does not start fails its cases and both standards with the cause", async (run) => {
  const cases = [{ name: "a", script: [{ after: 5 }] }, { name: "b", script: [{ waitFor: "X" }] }];
  assert.match(await run({ program: FROM_ZERO_PAGE, cases }), /: 2 failed\.\nFAILED a, b, the program did not start: its PRG loads from \$00A5 to \$0C10, over the zero page, /);
  assert.match(await run({ program: NO_BASIC_LINE, cases, bothStandards: true }), /: 4 failed\.\nFAILED a \(PAL\), .*, the program did not start: RUN looks for a BASIC line at \$0801/);
  const both = await run({ program: FROM_ZERO_PAGE, frames: 60, bothStandards: true });
  assert.match(both, /^The program did not start \((PAL|NTSC)\)\.\nFault: The program did not start: its PRG loads from/, both);
  assert.doesNotMatch(both, /frame clock/i);
});

vicetest("a BRK that the program's own interrupt handler takes fails its case", async (run) => {
  const script = [{ after: 60, joy2: "fire" }, { after: 60, expect: { ticks: "> 0" } }];
  const taken = await run({ program: WRONG["a BRK that the interrupt handler takes for an interrupt"].source, cases: [{ name: "fire", script }] });
  assert.match(taken, /FAILED fire, .*: the program crashed: BRK at bad\+5 \(\$C0[0-9A-F]{2}, line \d+\); the interrupt handler irq \(\$C0[0-9A-F]{2}, line \d+\) took it for an interrupt/, taken);
  assert.match(await run({ program: RIGHT["calls through BRK"], cases: [{ name: "fire", script: [...script, { expect: { calls: "> 0" } }] }] }), /all passed/);
});

vicetest("a start-up that does not end is said to have no main loop", async (run) => {
  const text = await run({ program: START_UP(0), frames: 200 });
  assert.match(text, /^200 frames \(\w+\): the main program never waited, and ran between b(\+\d+)? \(\$C0.*\n- The display is off /s, text);
  assert.match(await run({ program: START_UP(1), frames: 200 }), /^200 frames \(\w+\): the main loop at .*, to the end\.\n/);
});

vicetest("a program that starts itself through a vector that it loads over runs, and the range is a fact", async (run) => {
  assert.match(await run({ program: AUTOSTART, frames: 60 }), /^60 frames \(\w+\): the main program never waited, .*\n(?!Fault).*Loads from \$0326 to \$03\w\w, over the vectors at \$0300 to \$0333[;.]/s);
});

// The oracle is the score: its tempo, and the length after which it starts again.
vicetest("run_and_check measures tempo, key and length of a compiled score", async (run) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "review-music-"));
  try {
    const file = path.join(directory, "tune.prg");
    // Eighths, six bars of 4/4 at 125 BPM: 11.52 s.
    const score = {
      sidsource: 1.8, tempo: 125, title: "Oracle",
      instruments: { bass: { waveform: "saw", adsr: [0, 4, 8, 2] }, lead: { waveform: "pulse", adsr: [0, 4, 8, 2] } },
      voices: [
        { id: 1, instrument: "bass", patterns: { a: { length: 0.5, groove: "A2 A2 C3 E3 A2 G2 F2 E2" } } },
        { id: 2, instrument: "lead", patterns: { a: { length: 0.5, groove: "E4 C4 D4 B3 C4 A3 B3 G3" } } },
      ],
      sections: { low: { bars: 5, layers: { v1: "a", v2: "a" } }, high: { bars: 1, layers: { v1: "a+12", v2: "a+12" } } },
      timeline: ["low", "high"], loop_to: 1,
    };
    fs.writeFileSync(file, compileSidSourceToPrg(parseSidSource(JSON.stringify(score))).prg);
    const text = await run({ path: file, frames: 1500 });
    assert.match(text, /Music: first note at 0\.0 s, .*100% of the notes start on a grid of (?:239|240)\.\d ms/);
    assert.match(text, /100% of the pitches in C major \/ A minor; it starts again after 11\.5 s\./);
    assert.match(text, /Notes: voice 1: \d+ pitched E2 to E4; voice 2: \d+ pitched G3 to E5\./);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
