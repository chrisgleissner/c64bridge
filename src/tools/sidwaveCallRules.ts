/** What a game has to do around the calls of a SIDWave game build, in one short line per rule. */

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
  const { system } = contract;
  const { other, step, extra, percent } = otherStandard(system);
  const adapt = extra
    ? `add ${step} to a byte after each call and call play again on carry`
    : `add ${step} to a byte at each call point and call play only on carry`;
  return [
    `Tempo: playCallsPerFrame calls a frame are right on ${system} only. On ${other} they are ${Math.abs(percent)}% too ${percent > 0 ? "fast" : "slow"}: ${adapt}. X of init sets the pitch table, not the tempo.`,
  ];
}
