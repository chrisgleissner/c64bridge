import { generateSidwave, type GenerateOptions, type MusicStyle } from "sidwave/generate";
import type { SystemMode } from "sidwave/sidwave";

export interface ComposeScoreOptions {
  root: string;
  style: MusicStyle;
  seed: number;
  system: SystemMode;
  profile?: string;
  cycleBudget?: number;
}

/**
 * Composes a score with composer 2, the only generator that sidwave 0.13 keeps. sidwave 0.12 still declares the
 * composer 1 option `preset` as required, although composer 2 ignores it. The cast below only satisfies that
 * declaration; it can be removed once the package no longer requires `preset`.
 */
export function composeScore(options: ComposeScoreOptions) {
  const result = generateSidwave({ composer: 2, ...options } as GenerateOptions);
  if (!("sections" in result)) throw new Error("The composer returned no arrangement");
  return result;
}
