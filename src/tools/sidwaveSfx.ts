/**
 * `c64_sound` op `audition_sfx`: builds the SIDWave game player with a sound effect (a preset from `data/sound/sfx`
 * or the effects of a score), starts it on the active backend, triggers one effect through the `sfx` entry and
 * reports the measured cycles per `sfx` call.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileSidwave, compileSidwaveToPrg, parseSidwave, type ParsedSidwave } from "sidwave";
import { hostSidwaveReadOptions } from "../sidwaveHost.js";
import { cancelGeneratedSidPlayback, resolveSidSystem, startCompiledSidwave } from "./audio.js";
import { ToolExecutionError, ToolValidationError } from "./errors.js";
import { clearViceSymbols } from "./translation/symbolRegistry.js";
import { SFX_PRESETS } from "./sidwaveSfxPresets.js";
import { backendOf, parseScore, readInput, scoreText, SCORE, type Definition } from "./sidwaveShared.js";

const PRESET_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "data", "sound", "sfx");

/** The silent host score around a preset fragment: one voice that holds a rest, so only the effect sounds. */
export function sfxHostScore(fragment: string, mode: "PAL" | "NTSC"): string {
  return `sidwave: 1.4
title: SFX audition
tempo: 120
mode: ${mode}
voices:
  - id: 1
    waveform: triangle
    patterns:
      quiet: { groove: ["-"] }
timeline:
  - { bars: 1, layers: { v1: quiet } }
${fragment}`;
}

/** Address of the game build in the cycle measurement; the build is not written anywhere. */
const MEASURE_ORIGIN = 0x8000;

/** BASIC reads the registers for the sfx call from $030C (A), $030D (X), $030E (Y) and $030F (status). */
const triggerLine = (effect: number, voice: number | undefined, address: number) =>
  `POKE780,${effect}:POKE782,${voice ?? 255}:SYS${address}\r`;

/** Waits (bounded) for the BASIC READY prompt that the player's installer returns to. */
async function waitForReady(ctx: Parameters<Definition["run"]>[1]): Promise<boolean> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    ctx.signal?.throwIfAborted();
    try {
      if (/READY\./i.test(await ctx.client.readScreen())) return true;
    } catch {
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

export const auditionSfxDefinition: Definition = {
  op: "audition_sfx", effect: "write",
  description: "Play one game sound effect once and report its measured cycles per sfx call. Preset or score effects.",
  optional: ["preset", ...SCORE, "effect", "voice"],
  run: async (args, ctx) => {
    if (args.preset !== undefined && (args.sidwave !== undefined || args.inputPath !== undefined)) {
      throw new ToolValidationError("Pass preset or a score, not both", { path: "$.preset" });
    }
    if (args.preset === undefined && args.sidwave === undefined && args.inputPath === undefined) {
      throw new ToolValidationError(`Pass preset (${SFX_PRESETS.join(", ")}) or a score with effects`, { path: "$.preset" });
    }
    if (args.voice !== undefined && args.voice > 3) {
      throw new ToolValidationError("voice is 1 to 3, a voice of the first SID", { path: "$.voice" });
    }
    const facade = await ctx.client.pinFacade?.();
    const backend = facade?.type ?? backendOf(ctx);
    const machine = await resolveSidSystem(ctx, undefined, facade);

    let document: ParsedSidwave;
    if (args.preset !== undefined) {
      if (!SFX_PRESETS.includes(args.preset as (typeof SFX_PRESETS)[number])) {
        throw new ToolValidationError(`Unknown preset "${args.preset}"`, { path: "$.preset", details: { allowed: SFX_PRESETS } });
      }
      document = parseSidwave(sfxHostScore(readFileSync(join(PRESET_DIR, `${args.preset}.yaml`), "utf8"), machine.system), hostSidwaveReadOptions);
    } else {
      document = parseScore(await readInput(args));
    }
    const effects = document.effects ?? [];
    if (effects.length === 0) throw new ToolValidationError("The score defines no effects", { path: "$.sidwave" });
    const index = args.effect ?? 0;
    if (index >= effects.length) {
      throw new ToolValidationError(`effect is 0 to ${effects.length - 1}`, { path: "$.effect", details: { effects: effects.map((e) => e.name) } });
    }
    const chosen = effects[index]!;
    if (args.voice !== undefined && !chosen.voices.includes(args.voice)) {
      throw new ToolValidationError(`Effect ${chosen.name} may use voices ${chosen.voices.join(", ")}`, { path: "$.voice" });
    }

    // The measurement runs the game build on the bundled emulator; it covers every effect of the score.
    const build = compileSidwave(document, { target: "game", origin: MEASURE_ORIGIN, measure: true });
    const measured = build.cycles.withEffects;
    if (measured?.sfxWorst == null) throw new ToolExecutionError("The game build reported no sfx cycles", { code: "unmeasured" });

    const compiled = compileSidwaveToPrg(document);
    if (compiled.sfxAddress === undefined) throw new ToolExecutionError("The player has no sfx entry", { code: "no_sfx" });
    ctx.signal?.throwIfAborted();
    await cancelGeneratedSidPlayback(ctx.client);
    const started = await startCompiledSidwave(ctx.client, document, compiled, backend, { facade });
    if (!started.success) {
      throw new ToolExecutionError("The backend reported a failure while starting the player", { details: started.details as Record<string, unknown> | undefined });
    }
    clearViceSymbols();
    const ready = await waitForReady(ctx);
    const keys = Buffer.from(triggerLine(index, args.voice, compiled.sfxAddress), "ascii");
    const fed = await ctx.client.injectKeyboardQueue(keys, { ...(ctx.signal ? { signal: ctx.signal } : {}) });

    const frames = build.contract.effects?.find((entry) => entry.index === index)?.frames;
    return {
      summary: `Played effect ${index} (${chosen.name}) once on ${backend}: ${measured.sfxWorst} cycles per sfx call (measured).`,
      played: true, backend, system: machine.system,
      effect: { index, name: chosen.name, priority: chosen.priority, voices: chosen.voices, playCalls: frames },
      ...(args.preset !== undefined ? { preset: args.preset } : {}),
      cyclesPerSfxCall: { worst: measured.sfxWorst, kind: "measured", over: "every effect of the score", calls: measured.calls },
      cyclesPerPlayCallWithEffects: { worst: measured.worst, average: measured.average, kind: "measured" },
      trigger: { method: "basic_sys", address: compiled.sfxAddress, readyPromptSeen: ready, keysDelivered: fed.delivered },
      sfxEntry: "A = effect index, Y = voice 1 to 3 or $FF; carry clear = started, carry set = rejected",
    };
  },
};
