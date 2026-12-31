/** Server instructions that fit how a client uses them. */

/**
 * For a client that repeats the instructions in the description of every tool, as Codex does (seen with 0.180.0): 20 copies of
 * the full text hide the tools behind them. Its list of servers shows the first line only.
 */
const REPEATED_INSTRUCTIONS = [
  "Commodore 64: VICE and Ultimate hardware. Check a program, also its music: c64_program run_and_check; own test: run_js; fault: c64_debug diagnose; image to .prg: c64_graphics render_bitmap; score: c64_sidsource.",
  "Nearly every tool needs `op`. \"...\": more arguments, in c64://help/<tool>#<op>. Print the description of one tool, not of all.",
].join("\n");

/** The instructions for the client that has introduced itself. */
export function instructionsFor(clientName: string | undefined, full: string, backend: string): string {
  return /^codex/i.test(clientName ?? "") ? `${REPEATED_INSTRUCTIONS} Active backend: ${backend}.` : full;
}
