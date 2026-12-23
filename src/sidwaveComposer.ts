import { generateSidwave, type MusicStyle } from "sidwave/generate";
import type { SystemMode } from "sidwave/sidwave";

export interface ComposeScoreOptions {
  root: string;
  style: MusicStyle;
  seed: number;
  system: SystemMode;
  profile?: string;
  cycleBudget?: number;
}

export function composeScore(options: ComposeScoreOptions) {
  return generateSidwave(options);
}
