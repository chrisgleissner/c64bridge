/** What a game has to do around the calls of a SIDSource game build, in one short line per rule. */

/** Video frames per second: clock / (cycles per line x lines), 6569 and 6567R8. */
export const FRAMES_PER_SECOND = { PAL: 985_248 / (63 * 312), NTSC: 1_022_727 / (65 * 263) } as const;
const LINES = { PAL: 312, NTSC: 263 } as const;

/**
 * The step of an 8-bit accumulator that keeps the tempo of a score on the other video standard. A PAL score on NTSC needs
 * fewer calls: add `step` at each call point and call only on carry. An NTSC score on PAL needs more: add `step` after each
 * call and call once more on carry.
 */
export function otherStandard(score: "PAL" | "NTSC"): { other: "PAL" | "NTSC"; step: number; extra: boolean; percent: number } {
  const other = score === "PAL" ? "NTSC" : "PAL";
  const ratio = FRAMES_PER_SECOND[score] / FRAMES_PER_SECOND[other];
  return { other, step: Math.round((ratio % 1) * 256), extra: ratio > 1, percent: Math.round((1 / ratio - 1) * 100) };
}

export function gameCallRules(contract: { system: "PAL" | "NTSC"; playCallsPerFrame: number; songs?: ReadonlyArray<{ playCallsPerFrame: number }> }): string[] {
  const { system, playCallsPerFrame, songs } = contract;
  const { other, step, extra, percent } = otherStandard(system);
  const adapt = extra
    ? `add ${step} to a byte after each call and call play again on carry`
    : `add ${step} to a byte at each call point and call play only on carry`;
  const calls = Math.max(playCallsPerFrame, ...(songs ?? []).map((song) => song.playCallsPerFrame));
  return [
    `Tempo: playCallsPerFrame calls a frame are right on ${system} only. On ${other} they are ${Math.abs(percent)}% too ${percent > 0 ? "fast" : "slow"}: ${adapt}. X of init sets the pitch table, not the tempo.`,
    ...(calls > 1
      ? [`Spacing: space ${calls} calls evenly over the frame, one every ${Math.floor(LINES[system] / calls)} raster lines on ${system}. Back to back, the steps between frames are lost.`]
      : []),
    "Decimal mode: cld before every call. An interrupt between SED and CLD keeps D set, and one play call with D set can derail the music.",
    "Interrupts: sei before init and cli after it, also for a song change. A play call inside init can corrupt the new song. stop and sfx need it only when $0314 does not lead to the game's handler.",
    "Stop: after stop do not call play until the next init. A play call continues the song and turns the volume on again.",
  ];
}
