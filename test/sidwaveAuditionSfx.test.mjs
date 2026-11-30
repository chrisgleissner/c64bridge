// `c64_sound` op `audition_sfx` against a recording VICE-style client: every shipped preset builds, is started once,
// is triggered through the sfx entry, and its measured cycles per sfx call are reported.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { compileSidwave, compileSidwaveToPrg, parseSidwave } from "sidwave";
import { toolRegistry } from "../src/tools/registry/index.js";
import { createLogger } from "./meta/helpers.mjs";
import { sfxHostScore } from "../src/tools/sidwaveSfx.js";
import { SFX_PRESETS } from "../src/tools/sidwaveSfxPresets.js";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const NAMES = ["explosion", "game_over", "hit", "jump", "menu_blip", "pickup", "power_up", "shot"];

function machine({ refuse = false } = {}) {
  const played = [];
  const keys = [];
  return {
    played, keys,
    client: {
      async readMemoryRaw() { return new Uint8Array([1]); },
      async readScreen() { return "READY.\n"; },
      async runPrg(bytes) {
        played.push(Buffer.from(bytes));
        return refuse ? { success: false, details: { message: "busy" } } : { success: true };
      },
      async sidplayAttachment() { throw new Error("not expected"); },
      async injectKeyboardQueue(bytes) { keys.push(Buffer.from(bytes).toString("latin1")); return { delivered: bytes.length }; },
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

test("the shipped presets are the documented set, one fragment file each", () => {
  assert.deepEqual([...SFX_PRESETS], NAMES);
  assert.deepEqual(fs.readdirSync(path.join(root, "data/sound/sfx")).map((file) => file.replace(/\.yaml$/, "")).sort(), NAMES);
  for (const name of NAMES) {
    const fragment = fs.readFileSync(path.join(root, "data/sound/sfx", `${name}.yaml`), "utf8");
    const document = parseSidwave(sfxHostScore(fragment, "PAL"));
    assert.deepEqual(document.effects.map((effect) => effect.name), [name]);
  }
});

test("each preset builds, starts once and reports its measured cycles per sfx call", async () => {
  for (const preset of NAMES) {
    const { result, data, text, ctx } = await audition({ preset });
    assert.notEqual(result.isError, true, text);
    assert.equal(data.played, true);
    assert.equal(data.effect.name, preset);
    assert.equal(data.cyclesPerSfxCall.kind, "measured");
    assert.ok(data.cyclesPerSfxCall.worst > 20 && data.cyclesPerSfxCall.worst < 931, `${preset}: ${data.cyclesPerSfxCall.worst}`);
    assert.ok(data.effect.playCalls >= 3, preset);
    // The figure is the one the sidwave game build measures for the same score.
    const document = parseSidwave(sfxHostScore(fs.readFileSync(path.join(root, "data/sound/sfx", `${preset}.yaml`), "utf8"), "PAL"));
    const build = compileSidwave(document, { target: "game", origin: 0x8000, measure: true });
    assert.equal(data.cyclesPerSfxCall.worst, build.cycles.withEffects.sfxWorst);
    // One program was started and the trigger calls the sfx entry of that program.
    assert.equal(ctx.played.length, 1);
    assert.deepEqual(ctx.played[0], Buffer.from(compileSidwaveToPrg(document).prg));
    assert.equal(ctx.keys.length, 1);
    assert.equal(ctx.keys[0], `POKE780,0:POKE782,255:SYS${data.trigger.address}\r`);
  }
});

test("a score with several effects triggers the chosen effect on the chosen voice", async () => {
  const score = `sidwave: 1.4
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
  const { data, ctx, text, result } = await audition({ sidwave: score, effect: 1, voice: 3 });
  assert.notEqual(result.isError, true, text);
  assert.equal(data.effect.name, "b");
  assert.equal(ctx.keys[0], `POKE780,1:POKE782,3:SYS${data.trigger.address}\r`);
  assert.equal(data.effect.playCalls, 4);
});

test("bad requests are refused before anything is started", async () => {
  for (const [args, pattern] of [
    [{}, /Pass preset/],
    [{ preset: "nope" }, /preset/],
    [{ preset: "shot", sidwave: "x" }, /not both/],
    [{ preset: "shot", effect: 1 }, /effect is 0 to 0/],
    [{ preset: "shot", voice: 4 }, /voice is 1 to 3/],
    [{ sidwave: "sidwave: 1.3\ntitle: t\ntempo: 120\nvoices:\n  - { id: 1, waveform: triangle, patterns: { q: { notes: [C4] } } }\ntimeline:\n  - { bars: 1, layers: { v1: q } }\n" }, /no effects/],
  ]) {
    const { result, text, ctx } = await audition(args);
    assert.equal(result.isError, true, JSON.stringify(args));
    assert.match(text, pattern);
    assert.equal(ctx.played.length, 0);
  }
});

test("a backend that refuses the program fails the call and nothing is triggered", async () => {
  const { result, ctx } = await audition({ preset: "shot" }, machine({ refuse: true }));
  assert.equal(result.isError, true);
  assert.equal(ctx.keys.length, 0);
});

test("audition_sfx is a write operation", async () => {
  const previous = process.env.C64BRIDGE_ACCESS;
  process.env.C64BRIDGE_ACCESS = "read-only";
  try {
    await assert.rejects(audition({ preset: "shot" }), /effect "write".*read-only/);
  } finally {
    if (previous === undefined) delete process.env.C64BRIDGE_ACCESS; else process.env.C64BRIDGE_ACCESS = previous;
  }
});
