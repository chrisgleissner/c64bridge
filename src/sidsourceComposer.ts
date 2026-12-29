import { generateSidSource, type MusicStyle } from "sidsource/generate";
import type { SystemMode } from "sidsource/sidsource";

export interface ComposeScoreOptions {
  root: string;
  style: MusicStyle;
  seed: number;
  system: SystemMode;
  profile?: string;
  cycleBudget?: number;
}

export function composeScore(options: ComposeScoreOptions) {
  return generateSidSource(options);
}
