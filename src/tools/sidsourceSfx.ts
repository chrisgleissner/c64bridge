/**
 * `c64_sound` op `audition_sfx`: builds the SIDSource game player with a sound effect (a preset from `data/sound/sfx`
 * or the effects of a score) into one PRG with a small wrapper program. The wrapper initialises the player, calls
 * `play` at the rate of the score, calls the `sfx` entry once after a few calls and stores the outcome in fixed RAM, with a per-run nonce, which the
 * operation reads back.
 */
import { randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileSidSource, parseSidSource, type ParsedSidSource } from "sidsource";
import { assemblyToPrgDetailed } from "./translation/assembler.js";
import { hostSidSourceReadOptions } from "../sidsourceHost.js";
import { cancelGeneratedSidPlayback, resolveSidSystem } from "./audio.js";
import { ToolExecutionError, ToolValidationError } from "./errors.js";
import { clearViceSymbols } from "./translation/symbolRegistry.js";
import { SFX_PRESETS } from "./sidsourceSfxPresets.js";
import { backendOf, parseScore, readInput, scoreText, SCORE, type Definition } from "./sidsourceShared.js";

const PRESET_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "data", "sound", "sfx");

/** The silent host score around a preset fragment: one voice that holds a rest, so only the effect sounds. */
export function sfxHostScore(fragment: string, mode: "PAL" | "NTSC"): string {
  return `sidsource: 1.7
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

/** Player address in the audition PRG: directly above the wrapper, so the PRG is one contiguous block. */
export const AUDITION_ORIGIN = 0x0900;
/** Fixed RAM of the wrapper (free page-2 bytes): outcome, heartbeat, call counter, "called" flag. */
export const AUDITION_RESULT = 0x02f0;
/** Outcome byte values: the `sfx` call has not happened, accepted (carry clear), rejected (carry set). */
export const OUTCOME = { pending: 0, accepted: 1, rejected: 2 } as const;
/** Play calls before the `sfx` call. */
const DELAY_CALLS = 5;

/**
 * The wrapper program: a BASIC `SYS 2061` line, then init, a loop that calls play at each underflow of
 * CIA 1 timer A (evenly spaced, at the rate of the score on either video standard) and one `sfx` call after DELAY_CALLS calls.
 * $02F0 gets 1 (started) or 2 (rejected), $02F1 counts play calls and $02F4 holds the run's nonce.
 */
export function auditionWrapperSource(o: {
  init: number; play: number; sfx: number; clock: 0 | 1; effect: number; voice: number | undefined; playCallsPerSecond: number; nonce: number;
}): string {
  const hex = (n: number) => `$${n.toString(16).toUpperCase().padStart(4, "0")}`;
  const latch = Math.round((o.clock === 1 ? 1_022_727 : 985_248) / o.playCallsPerSecond) - 1;
  return `* = $0801
        .byte $0B,$08,$0A,$00,$9E,$32,$30,$36,$31,$00,$00,$00
        sei
        lda #$${o.nonce.toString(16).padStart(2, "0")}
        sta $02F4
        lda #$00
        sta $02F0
        sta $02F1
        sta $02F2
        sta $02F3
        lda #$00
        ldx #$0${o.clock}
        jsr ${hex(o.init)}
        lda #<${hex(latch)}
        sta $DC04
        lda #>${hex(latch)}
        sta $DC05
        lda $DC0D
        lda #$11
        sta $DC0E
wait:   lda $DC0D
        and #$01
        beq wait
        jsr ${hex(o.play)}
        inc $02F1
        lda $02F3
        bne wait
        inc $02F2
        lda $02F2
        cmp #$${DELAY_CALLS.toString(16).padStart(2, "0")}
        bcc wait
        lda #$${o.effect.toString(16).padStart(2, "0")}
        ldy #$${(o.voice ?? 0xff).toString(16).padStart(2, "0")}
        jsr ${hex(o.sfx)}
        lda #$01
        bcc store
        lda #$02
store:  sta $02F0
        lda #$01
        sta $02F3
        jmp wait
`;
}

/** One PRG: load address $0801, the wrapper, zero padding up to the player at AUDITION_ORIGIN, the player. */
export function auditionPrg(wrapperSource: string, player: Uint8Array): Buffer {
  const wrapper = assemblyToPrgDetailed(wrapperSource);
  const code = Buffer.from(wrapper.prg).subarray(2);
  if (0x0801 + code.length > AUDITION_ORIGIN) throw new ToolExecutionError("The audition wrapper does not fit below the player", { code: "wrapper_size" });
  return Buffer.concat([Buffer.from([0x01, 0x08]), code, Buffer.alloc(AUDITION_ORIGIN - 0x0801 - code.length), Buffer.from(player)]);
}

/** How long the operation waits for the outcome and how often it reads it; tests shorten both. */
export const AUDITION_TIMING = { timeoutMs: 10_000, pollMs: 200 };

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Reads the outcome byte and the call counter of the run with this nonce until the outcome is known and calls advance, or the time is up. */
async function readOutcome(ctx: Parameters<Definition["run"]>[1], facade: unknown, timeoutMs: number, nonce: number) {
  const deadline = Date.now() + timeoutMs;
  let last: { outcome: number; frames: number } = { outcome: 0, frames: 0 };
  let moved = false;
  for (;;) {
    ctx.signal?.throwIfAborted();
    try {
      const bytes = await ctx.client.readMemoryRaw(AUDITION_RESULT, 5, facade as never);
      // Bytes of another run (another nonce) are not this run's.
      const next = bytes[4] === nonce ? { outcome: bytes[0] ?? 0, frames: bytes[1] ?? 0 } : { outcome: 0, frames: 0 };
      if (last.frames !== 0 && next.frames !== last.frames) moved = true;
      last = next;
      if (moved && last.outcome !== OUTCOME.pending) return { ...last, moved };
    } catch {
      // The machine may still be starting; try again until the deadline.
    }
    if (Date.now() >= deadline) return { ...last, moved };
    await pause(AUDITION_TIMING.pollMs);
  }
}

export const auditionSfxDefinition: Definition = {
  op: "audition_sfx", effect: "write",
  description: "Play one game sound effect once; reports start and sfx cycles.",
  optional: ["sfxPreset", ...SCORE, "effect", "voice", "includeScore"],
  run: async (args, ctx) => {
    const named = args.sfxPreset !== undefined;
    if (named && (args.sidsource !== undefined || args.inputPath !== undefined)) {
      throw new ToolValidationError("Pass sfxPreset or a score, not both", { path: "$.sfxPreset" });
    }
    if (!named && args.sidsource === undefined && args.inputPath === undefined) {
      throw new ToolValidationError(`Pass sfxPreset (${SFX_PRESETS.join(", ")}) or a score with effects`, { path: "$.sfxPreset" });
    }
    if (args.voice !== undefined && args.voice > 3) {
      throw new ToolValidationError("voice is 1 to 3, a voice of the first SID", { path: "$.voice" });
    }
    const facade = await ctx.client.pinFacade?.();
    const backend = facade?.type ?? backendOf(ctx);
    const machine = await resolveSidSystem(ctx, undefined, facade);

    let score: string;
    let document: ParsedSidSource;
    if (named) {
      if (!SFX_PRESETS.includes(args.sfxPreset as (typeof SFX_PRESETS)[number])) {
        throw new ToolValidationError(`Unknown sfxPreset "${args.sfxPreset}"`, { path: "$.sfxPreset", details: { allowed: SFX_PRESETS } });
      }
      score = sfxHostScore(readFileSync(join(PRESET_DIR, `${args.sfxPreset}.yaml`), "utf8"), machine.system);
      document = parseSidSource(score, hostSidSourceReadOptions);
    } else {
      const input = await readInput(args);
      score = scoreText(input);
      document = parseScore(input);
    }
    const effects = document.effects ?? [];
    if (effects.length === 0) throw new ToolValidationError("The score defines no effects", { path: "$.sidsource" });
    const index = args.effect ?? 0;
    if (index >= effects.length) {
      throw new ToolValidationError(`effect is 0 to ${effects.length - 1}`, { path: "$.effect", details: { effects: effects.map((e) => e.name) } });
    }
    const chosen = effects[index]!;
    if (args.voice !== undefined && !chosen.voices.includes(args.voice)) {
      throw new ToolValidationError(`Effect ${chosen.name} may use voices ${chosen.voices.join(", ")}`, { path: "$.voice" });
    }
    if (document.songs && document.songs.length > 1) {
      throw new ToolValidationError("Audition a score with one song", { path: "$.sidsource" });
    }

    // The game build at the address it runs at: its player bytes go into the PRG and its emulator run gives the cycles.
    const build = compileSidSource(document, { target: "game", origin: AUDITION_ORIGIN, measure: true });
    const measured = build.cycles.withEffects;
    if (measured?.sfxWorst == null) throw new ToolExecutionError("The game build reported no sfx cycles", { code: "unmeasured" });
    const entries = build.contract.entryPoints;
    const nonce = randomInt(1, 256);
    const source = auditionWrapperSource({
      init: entries.init, play: entries.play, sfx: entries.sfx, clock: machine.system === "NTSC" ? 1 : 0,
      effect: index, voice: args.voice, playCallsPerSecond: build.contract.playCallsPerSecond, nonce,
    });
    const prg = auditionPrg(source, build.combined);

    ctx.signal?.throwIfAborted();
    await cancelGeneratedSidPlayback(ctx.client);
    // A result from an earlier program must not be taken for this run's.
    try {
      await ctx.client.writeMemoryRaw?.(AUDITION_RESULT, new Uint8Array(5), facade);
    } catch {
      // The run below resets the machine anyway.
    }
    const started = await ctx.client.runPrg(prg, facade);
    if (!started.success) {
      throw new ToolExecutionError("The backend reported a failure while starting the audition program", { details: started.details as Record<string, unknown> | undefined });
    }
    clearViceSymbols();
    const outcome = await readOutcome(ctx, facade, AUDITION_TIMING.timeoutMs, nonce);
    const status = !outcome.moved ? "no_response" : outcome.outcome === OUTCOME.accepted ? "accepted"
      : outcome.outcome === OUTCOME.rejected ? "rejected" : "no_response";
    const triggered = status === "accepted";
    const frames = build.contract.effects?.find((entry) => entry.index === index)?.frames;
    const notes = ["The audition program runs with interrupts masked and never returns to BASIC: keyboard and BASIC input are unavailable until the machine is reset or another program starts. The player keeps running until then."];
    const warnings: string[] = [];
    if (!named && document.song.mode !== machine.system) {
      warnings.push(`The score is ${document.song.mode} but the machine is ${machine.system}; the audition keeps the pitch and tempo of the score. A game has to adapt its play calls: see callRules of op compile.`);
    }
    if (!named) notes.push("The music of the score plays together with the effect.");
    if (status === "no_response") notes.push("The program did not report a result in time: the machine may not have run it. Nothing is confirmed.");
    if (status === "rejected") notes.push("The player rejected the sfx call (voice not allowed for the effect, or no voice free).");
    return {
      summary: triggered
        ? `Effect ${index} (${chosen.name}) started once on ${backend}; the game build measures at most ${measured.sfxWorst} cycles per sfx call.`
        : `Effect ${index} (${chosen.name}) did not start on ${backend}: ${status}.`,
      triggered, status, backend, system: machine.system,
      effect: { index, name: chosen.name, priority: chosen.priority, voices: chosen.voices, playCalls: frames },
      ...(named ? { sfxPreset: args.sfxPreset } : {}),
      gameBuildCyclesPerSfxCall: {
        worst: measured.sfxWorst, kind: "measured",
        source: `game build at $${AUDITION_ORIGIN.toString(16)} on the bundled CPU emulator; the player in the audition program is these bytes; worst over every effect of the score; the wrapper's call is the same jsr`,
        calls: measured.calls,
      },
      gameBuildCyclesPerPlayCallWithEffects: { worst: measured.worst, average: measured.average, kind: "measured" },
      program: { loadAddress: 0x0801, bytes: prg.length, player: AUDITION_ORIGIN, sfxEntry: entries.sfx, outcomeAddress: AUDITION_RESULT },
      framesObserved: Math.floor(outcome.frames / Math.max(1, build.contract.playCallsPerFrame)),
      notes,
      ...(warnings.length ? { warnings } : {}),
      ...(args.includeScore ? { sidsource: score } : {}),
    };
  },
};
