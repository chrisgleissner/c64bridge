import test from "#test/runner";
import assert from "#test/assert";
import { parseTimeline } from "../src/testing/scenario.js";
import { evaluateAssert } from "../src/testing/assertions.js";
import { analyzeCapturedAudio, countClicks, judgeAudio, observeRegisters, unsupportedAudioFields } from "../src/audio/audioAssertion.js";

const RATE = 48000;

function registers(overrides = {}) {
  const r = new Uint8Array(0x19);
  for (const [index, value] of Object.entries(overrides)) r[Number(index)] = value;
  return r;
}
/** Voice 1 gated pulse at frequency $2000, master volume 15. */
const voice1 = () => registers({ 1: 0x20, 4: 0x41, 0x18: 0x0f });

const sine = (seconds, hz, amplitude) => Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => amplitude * Math.sin((2 * Math.PI * hz * i) / RATE));
const square = (seconds, hz, amplitude) => Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => (Math.floor((i * hz * 2) / RATE) % 2 === 0 ? amplitude : -amplitude));

const observer = (sid, audio) => ({
  readMemory: async () => new Uint8Array(1),
  readIo: async (address, length) => sid.slice(address - 0xd400, address - 0xd400 + length),
  readScreenText: async () => "",
  frameHash: async () => "0".repeat(64),
  ...(audio ? { captureAudio: async () => audio } : {}),
});
const run = (expectation, obs) => evaluateAssert({ audio: expectation }, obs, new Map());

// ------------------------------------------------------------------------------------------ parsing
test("audio assertion parses voice, active, clicksMax and levelMin", () => {
  const [step] = parseTimeline([{ frame: 3, assert: [{ audio: { voice: 2, active: true, levelMin: 50 } }] }], 10);
  assert.deepEqual(step.assert[0], { audio: { voice: 2, active: true, levelMin: 50 } });
});

test("audio assertion validation names the path of the defect", () => {
  const bad = (audio, pattern) => assert.throws(() => parseTimeline([{ frame: 1, assert: [{ audio }] }], 10), pattern);
  bad({}, /needs voice/);
  bad({ voice: 4, active: true }, /\$\.timeline\[0\]\.assert\[0\]\.audio\.voice/);
  bad({ voice: 1 }, /voice needs active or levelMin/);
  bad({ active: "yes" }, /audio\.active/);
  bad({ levelMin: 101 }, /audio\.levelMin/);
  bad({ clicksMax: -1 }, /audio\.clicksMax/);
  bad({ active: true, tone: 1 }, /tone/);
});

// ------------------------------------------------------------------------------------------ registers (VICE)
test("register source: a gated voice with a waveform, frequency and volume is active", async () => {
  const outcome = await run({ voice: 1, active: true, levelMin: 100 }, observer(voice1()));
  assert.equal(outcome.passed, true, JSON.stringify(outcome));
  assert.equal(outcome.kind, "audio");
});

test("register source: each condition that silences a voice makes active false", () => {
  assert.equal(observeRegisters(voice1(), 1).active, true);
  assert.equal(observeRegisters(registers({ 1: 0x20, 4: 0x40, 0x18: 0x0f }), 1).active, false, "gate off");
  assert.equal(observeRegisters(registers({ 1: 0x20, 4: 0x01, 0x18: 0x0f }), 1).active, false, "no waveform");
  assert.equal(observeRegisters(registers({ 4: 0x41, 0x18: 0x0f }), 1).active, false, "frequency zero");
  assert.equal(observeRegisters(registers({ 1: 0x20, 4: 0x49, 0x18: 0x0f }), 1).active, false, "test bit");
  assert.equal(observeRegisters(registers({ 1: 0x20, 4: 0x41, 0x18: 0x00 }), 1).active, false, "volume zero");
});

test("register source: voices are told apart and the level is the master volume in percent", async () => {
  const sid = registers({ 1: 0x20, 4: 0x41, 0x18: 0x0c }); // voice 1 sounds at volume 12
  assert.equal((await run({ voice: 2, active: false }, observer(sid))).passed, true);
  assert.equal((await run({ voice: 2, active: true }, observer(sid))).passed, false);
  assert.equal((await run({ voice: 1, levelMin: 80 }, observer(sid))).passed, true); // 12/15 = 80
  assert.equal((await run({ voice: 1, levelMin: 81 }, observer(sid))).passed, false);
  const voice3 = registers({ 15: 0x10, 18: 0x81, 0x18: 0x0f }); // noise on voice 3
  assert.equal((await run({ voice: 3, active: true }, observer(voice3))).passed, true);
  assert.equal((await run({ active: true }, observer(voice3))).passed, true, "any voice");
});

test("register source: clicksMax cannot be measured and fails with the reason", async () => {
  const outcome = await run({ clicksMax: 0 }, observer(voice1()));
  assert.equal(outcome.passed, false);
  assert.match(JSON.stringify(outcome.observed), /needs captured audio/);
});

// ------------------------------------------------------------------------------------------ captured audio (hardware)
test("sample source: a tone is active at its peak level, silence is inactive", async () => {
  const tone = { samples: sine(0.2, 440, 0.5), sampleRate: RATE };
  const outcome = await run({ active: true, levelMin: 45, clicksMax: 0 }, observer(voice1(), tone));
  assert.equal(outcome.passed, true, JSON.stringify(outcome));
  assert.equal(outcome.observed.level, 50);
  assert.equal(outcome.observed.source, "samples");
  assert.equal((await run({ active: false }, observer(voice1(), { samples: new Float32Array(9600), sampleRate: RATE }))).passed, true);
  assert.equal((await run({ active: true }, observer(voice1(), { samples: new Float32Array(9600), sampleRate: RATE }))).passed, false);
  assert.equal((await run({ levelMin: 60 }, observer(voice1(), tone))).passed, false);
});

test("sample source: isolated impulses count as clicks, waveform edges do not", async () => {
  assert.equal(countClicks(square(0.2, 200, 0.6), RATE), 0, "square wave edges");
  assert.equal(countClicks(sine(0.2, 1000, 0.8), RATE), 0, "sine");
  const clicked = sine(0.4, 300, 0.1);
  for (const at of [3000, 9000, 15000]) clicked[at] = 0.9; // one-sample spikes
  assert.equal(countClicks(clicked, RATE), 3);
  const outcome = await run({ clicksMax: 2 }, observer(voice1(), { samples: clicked, sampleRate: RATE }));
  assert.equal(outcome.passed, false);
  assert.equal(outcome.observed.clicks, 3);
  assert.equal((await run({ clicksMax: 3 }, observer(voice1(), { samples: clicked, sampleRate: RATE }))).passed, true);
});

test("clicks are counted the same at 44.1 and 48 kHz", () => {
  for (const rate of [44100, 48000]) {
    const at = (ms) => Math.round((ms * rate) / 1000);
    const make = (seconds, hz, amplitude) => Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => amplitude * Math.sin((2 * Math.PI * hz * i) / rate));
    const clicked = make(0.4, 300, 0.1);
    for (const ms of [50, 150, 250]) clicked[at(ms)] = 0.9;
    assert.equal(countClicks(clicked, rate), 3, `${rate} Hz`);
    const edges = Float32Array.from({ length: Math.round(0.3 * rate) }, (_, i) => (Math.floor((i * 100) / rate) % 2 === 0 ? 0.6 : -0.6));
    assert.equal(countClicks(edges, rate), 0, `${rate} Hz square`);
  }
});

test("click counting takes linear time: a 20 s capture is analysed in well under a second of CPU", () => {
  const samples = sine(20, 220, 0.3);
  samples[1000] = 0.95;
  const before = process.cpuUsage();
  assert.equal(countClicks(samples, RATE), 1);
  const used = process.cpuUsage(before);
  assert.ok((used.user + used.system) / 1000 < 1000, `${(used.user + used.system) / 1000} ms`);
});

test("voice 3 off ($D418 bit 7) silences voice 3 unless it is routed through the filter", () => {
  const voice3 = (extra) => registers({ 15: 0x10, 18: 0x41, 0x18: 0x8f, ...extra });
  assert.equal(observeRegisters(voice3({}), 3).active, false);
  assert.equal(observeRegisters(voice3({ 0x17: 0x04 }), 3).active, true);
  assert.equal(observeRegisters(voice3({ 0x18: 0x0f }), 3).active, true);
});

test("backend-dependent fields are named for rejection", () => {
  assert.deepEqual(unsupportedAudioFields({ clicksMax: 0, voice: 1, active: true }, "vice"), ["clicksMax"]);
  assert.deepEqual(unsupportedAudioFields({ clicksMax: 0, voice: 1, active: true }, "hardware"), ["voice"]);
  assert.deepEqual(unsupportedAudioFields({ active: true, levelMin: 5 }, "vice"), []);
});

test("sample source: a voice cannot be separated from the mix", async () => {
  const outcome = await run({ voice: 1, active: true }, observer(voice1(), { samples: sine(0.1, 440, 0.5), sampleRate: RATE }));
  assert.equal(outcome.passed, false);
  assert.match(JSON.stringify(outcome.observed), /mix of all voices/);
});

test("analyzeCapturedAudio of an empty capture is inactive with level 0", () => {
  assert.deepEqual(analyzeCapturedAudio({ samples: new Float32Array(0), sampleRate: RATE }), { source: "samples", active: false, level: 0, clicks: 0 });
});

test("clicksMax fails as not measurable when lost sound was filled; level and activity still count", () => {
  const samples = Float32Array.from({ length: 9600 }, (_, n) => 0.5 * Math.sin(n / 10));
  const filled = analyzeCapturedAudio({ samples, sampleRate: 48000, filledMs: 8 });
  assert.equal(filled.clicks, undefined);
  const verdict = judgeAudio({ clicksMax: 5 }, filled);
  assert.equal(verdict.passed, false);
  assert.match(verdict.observed.unmeasurable[0], /lost over Wi-Fi/);
  assert.equal(judgeAudio({ active: true, levelMin: 40 }, filled).passed, true);
  assert.equal(judgeAudio({ clicksMax: 5 }, analyzeCapturedAudio({ samples, sampleRate: 48000 })).passed, true);
});

test("sound that was not seen proves nothing when much of the capture was lost", () => {
  const quiet = new Float32Array(12_000);
  const loud = Float32Array.from({ length: 12_000 }, (_, n) => 0.5 * Math.sin(n / 10));
  const judge = (expectation, samples, filledMs) => judgeAudio(expectation, analyzeCapturedAudio({ samples, sampleRate: 48000, filledMs }));
  // 242 of 250 ms are a fill
  for (const expectation of [{ active: false }, { active: true }, { levelMin: 40 }]) {
    const verdict = judge(expectation, quiet, 242);
    assert.equal(verdict.passed, false, JSON.stringify(expectation));
    assert.match(verdict.observed.unmeasurable[0], /97 % of the sound was lost over Wi-Fi/);
  }
  // the fill repeats sound of the C64, so what is heard was played
  assert.equal(judge({ active: true, levelMin: 40 }, loud, 242).passed, true);
  const played = judge({ active: false }, loud, 242);
  assert.deepEqual([played.passed, played.observed.unmeasurable], [false, undefined]);
  // one lost packet in 250 ms is no reason to refuse
  assert.equal(judge({ active: false }, quiet, 8).passed, true);
  assert.equal(judge({ levelMin: 40 }, quiet, 8).observed.unmeasurable, undefined);
});
