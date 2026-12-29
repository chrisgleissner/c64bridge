// `c64_sound` op `audition_sfx` against a recording VICE-style client: every shipped preset builds, is started once,
// is triggered through the sfx entry, and its measured cycles per sfx call are reported.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { compileSidSource, compileSidSourceToPrg, parseSidSource } from "sidsource";
import { toolRegistry } from "../src/tools/registry/index.js";
import { createLogger } from "./meta/helpers.mjs";
import { AUDITION_ORIGIN, AUDITION_RESULT, AUDITION_TIMING, sfxHostScore } from "../src/tools/sidsourceSfx.js";
import { SFX_PRESETS } from "../src/tools/sidsourceSfxPresets.js";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const NAMES = ["explosion", "game_over", "hit", "jump", "menu_blip", "pickup", "power_up", "shot"];

/** A client that records the started program and answers reads of the outcome bytes like the wrapper would. */
function machine({ refuse = false, outcome = 1, frozen = false, staleNonce = false } = {}) {
  const played = [];
  const writes = [];
  let reads = 0;
  return {
    played, writes,
    client: {
      async readMemoryRaw(address, length) {
        if (address === 0x02a6) return new Uint8Array([1]);
        assert.equal(address, 0x02f0);
        assert.equal(length, 5);
        reads += 1;
        // The nonce the wrapper stores is in its code: lda #nonce, sta $02F4.
        const code = played[0]?.indexOf(Buffer.from([0x8d, 0xf4, 0x02])) ?? -1;
        const nonce = code > 1 ? played[0][code - 1] : 0;
        return Uint8Array.of(played.length === 0 ? 0 : outcome, frozen ? 7 : reads, 0, 0, staleNonce ? (nonce ^ 0x55) : nonce).subarray(0, length);
      },
      async writeMemoryRaw(address, bytes) { writes.push([address, Buffer.from(bytes)]); },
      async runPrg(bytes) {
        played.push(Buffer.from(bytes));
        return refuse ? { success: false, details: { message: "busy" } } : { success: true };
      },
      async sidplayAttachment() { throw new Error("not expected"); },
      async injectKeyboardQueue() { throw new Error("no typed trigger"); },
    },
    platform: { id: "vice", features: [], limitedFeatures: [] },
    rag: {},
    logger: createLogger(),
    setPlatform() {},
  };
}

async function audition(args, ctx = machine()) {
  const result = await toolRegistry.invoke("c64_sound", { op: "audition_sfx", ...args }, ctx);
  return { result, data: result.structuredContent?.data, text: result.content[0].text, ctx };
}

const fragment = (name) => fs.readFileSync(path.join(root, "data/sound/sfx", `${name}.yaml`), "utf8");

test("the shipped presets are the documented set, one fragment file each", () => {
  assert.deepEqual([...SFX_PRESETS], NAMES);
  assert.deepEqual(fs.readdirSync(path.join(root, "data/sound/sfx")).map((file) => file.replace(/\.yaml$/, "")).sort(), NAMES);
  for (const name of NAMES) {
    const fragment = fs.readFileSync(path.join(root, "data/sound/sfx", `${name}.yaml`), "utf8");
    const document = parseSidSource(sfxHostScore(fragment, "PAL"));
    assert.deepEqual(document.effects.map((effect) => effect.name), [name]);
  }
});

test("each preset builds into one PRG with a wrapper that calls the sfx entry, and reports the game build cycles", async () => {
  for (const preset of NAMES) {
    const { result, data, text, ctx } = await audition({ sfxPreset: preset });
    assert.notEqual(result.isError, true, text);
    assert.equal(data.triggered, true);
    assert.equal(data.status, "accepted");
    assert.equal(data.effect.name, preset);
    assert.equal(data.gameBuildCyclesPerSfxCall.kind, "measured");
    assert.ok(data.gameBuildCyclesPerSfxCall.worst > 20 && data.gameBuildCyclesPerSfxCall.worst < 931, `${preset}: ${data.gameBuildCyclesPerSfxCall.worst}`);
    assert.ok(data.effect.playCalls >= 3, preset);
    // The figure is the one the sidsource game build measures for the same score at the address the player runs at.
    const document = parseSidSource(sfxHostScore(fragment(preset), "PAL"));
    const build = compileSidSource(document, { target: "game", origin: AUDITION_ORIGIN, measure: true });
    assert.equal(data.gameBuildCyclesPerSfxCall.worst, build.cycles.withEffects.sfxWorst);
    // One program was started: the wrapper at $0801, the game build's bytes at $0900, and a jsr to the sfx entry with A and Y loaded.
    assert.equal(ctx.played.length, 1);
    const prg = ctx.played[0];
    assert.equal(prg.readUInt16LE(0), 0x0801);
    assert.deepEqual(prg.subarray(2 + AUDITION_ORIGIN - 0x0801), Buffer.from(build.combined));
    const sfx = build.contract.entryPoints.sfx;
    const call = Buffer.from([0xa9, 0x00, 0xa0, 0xff, 0x20, sfx & 0xff, sfx >> 8]);
    assert.ok(prg.subarray(2, 2 + AUDITION_ORIGIN - 0x0801).includes(call), `${preset}: lda #0, ldy #$FF, jsr sfx`);
    assert.equal(ctx.played[0].indexOf(Buffer.from([0x20, build.contract.entryPoints.init & 0xff, build.contract.entryPoints.init >> 8])) > 0, true, "init is called");
    assert.deepEqual(ctx.writes[0], [AUDITION_RESULT, Buffer.alloc(5)], "the outcome bytes are cleared before the run");
    assert.ok(data.notes.some((note) => /interrupts masked.*never returns to BASIC.*until the machine is reset/.test(note)));
    assert.ok(!data.notes.some((note) => /music/.test(note)), "a preset plays alone");
  }
});

test("[A:SWV-064] includeScore returns the preset as a score whose effect goes into a game build", async () => {
  const { data } = await audition({ sfxPreset: "shot", includeScore: true });
  const [shot] = parseSidSource(data.sidsource).effects;
  assert.equal(shot.name, "shot");
  // The effects entry of the returned score, copied into the score of a game.
  const effects = data.sidsource.slice(data.sidsource.indexOf("\neffects:"));
  const song = fs.readFileSync(path.join(root, "data/sound/examples/fuer_elise.yaml"), "utf8").replace(/^sidsource: .*$/m, "sidsource: 1.7");
  const build = compileSidSource(parseSidSource(`${song.trimEnd()}\n${effects}`), { target: "game", origin: 0x3000, measure: false });
  assert.deepEqual(build.contract.effects.map((effect) => effect.name), ["shot"]);
  assert.equal((await audition({ sfxPreset: "shot" })).data.sidsource, undefined);
  for (const file of [".github/skills/sid-music/SKILL.md", "data/gamedev/workflow.md"]) {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    assert.ok(!text.includes("data/sound/sfx"), `${file} names files that no tool can read`);
    assert.match(text, /audition_sfx[\s\S]*includeScore: true/);
  }
});

test("a score of the other video standard gets a warning", async () => {
  const score = `sidsource: 1.7
title: NTSC
tempo: 120
mode: NTSC
voices:
  - { id: 1, waveform: triangle, patterns: { q: { groove: ["-"] } } }
timeline:
  - { bars: 1, layers: { v1: q } }
effects:
  a: { priority: 1, steps: [{ freq: C5 }, { gate: false }] }
`;
  const { data } = await audition({ sidsource: score });
  assert.match(data.warnings[0], /NTSC.*machine is PAL/);
  const { data: preset } = await audition({ sfxPreset: "shot" });
  assert.equal(preset.warnings, undefined);
});

test("a score with several effects triggers the chosen effect on the chosen voice and says its music plays too", async () => {
  const score = `sidsource: 1.7
title: Two effects
tempo: 120
voices:
  - { id: 1, waveform: triangle, patterns: { q: { groove: ["-"] } } }
timeline:
  - { bars: 1, layers: { v1: q } }
effects:
  a: { priority: 1, steps: [{ freq: C5 }, { gate: false }] }
  b: { priority: 2, voices: [2, 3], steps: [{ freq: C6, wait: 3 }, { gate: false }] }
`;
  const { data, ctx, text, result } = await audition({ sidsource: score, effect: 1, voice: 3 });
  assert.notEqual(result.isError, true, text);
  assert.equal(data.effect.name, "b");
  const sfx = data.program.sfxEntry;
  assert.ok(ctx.played[0].includes(Buffer.from([0xa9, 0x01, 0xa0, 0x03, 0x20, sfx & 0xff, sfx >> 8])));
  assert.equal(data.effect.playCalls, 4);
  assert.ok(data.notes.some((note) => /music of the score plays/.test(note)));
});

test("a rejected sfx call is reported as not triggered", async () => {
  const { result, data } = await audition({ sfxPreset: "shot" }, machine({ outcome: 2 }));
  assert.notEqual(result.isError, true);
  assert.deepEqual([data.triggered, data.status], [false, "rejected"]);
  assert.ok(data.notes.some((note) => /rejected/.test(note)));
});

test("a machine that does not run the program is reported as no response, not as played", async () => {
  const saved = { ...AUDITION_TIMING };
  Object.assign(AUDITION_TIMING, { timeoutMs: 100, pollMs: 5 });
  try {
    for (const options of [{ outcome: 0 }, { frozen: true }, { staleNonce: true }]) {
      const { data } = await audition({ sfxPreset: "shot" }, machine(options));
      assert.deepEqual([data.triggered, data.status], [false, "no_response"], JSON.stringify(options));
    }
  } finally {
    Object.assign(AUDITION_TIMING, saved);
  }
});

test("bad requests are refused before anything is started", async () => {
  for (const [args, pattern] of [
    [{}, /Pass sfxPreset/],
    [{ sfxPreset: "nope" }, /sfxPreset/],
    [{ sfxPreset: "shot", sidsource: "x" }, /not both/],
    [{ sfxPreset: "shot", effect: 1 }, /effect is 0 to 0/],
    [{ sfxPreset: "shot", voice: 4 }, /voice is 1 to 3/],
    [{ sidsource: "sidsource: 1.7\ntitle: t\ntempo: 120\nvoices:\n  - { id: 1, waveform: triangle, patterns: { q: { notes: [C4] } } }\ntimeline:\n  - { bars: 1, layers: { v1: q } }\n" }, /no effects/],
  ]) {
    const { result, text, ctx } = await audition(args);
    assert.equal(result.isError, true, JSON.stringify(args));
    assert.match(text, pattern);
    assert.equal(ctx.played.length, 0);
  }
});

test("a backend that refuses the program fails the call", async () => {
  const { result } = await audition({ sfxPreset: "shot" }, machine({ refuse: true }));
  assert.equal(result.isError, true);
});

test("the shared preset argument keeps the music presets of generate and play_preset", async () => {
  const sound = toolRegistry.list().find((tool) => tool.name === "c64_sound");
  const preset = sound.inputSchema.properties.preset;
  assert.ok(preset.enum.includes("fuer_elise") && !preset.enum.includes("shot"));
});

test("audition_sfx is a write operation", async () => {
  const previous = process.env.C64BRIDGE_ACCESS;
  process.env.C64BRIDGE_ACCESS = "read-only";
  try {
    await assert.rejects(audition({ sfxPreset: "shot" }), /effect "write".*read-only/);
  } finally {
    if (previous === undefined) delete process.env.C64BRIDGE_ACCESS; else process.env.C64BRIDGE_ACCESS = previous;
  }
});
