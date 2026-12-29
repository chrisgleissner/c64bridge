/**
 * The grid of an imported MIDI, MusicXML or ABC file. The importers move every note to a grid of 0.25 beats unless they
 * get another one, which bends triplets, and the MIDI and MusicXML importers do not count that as a loss.
 */
import { convert, type ConvertResult } from "sidsource";
import { importAbc, importMidi, importMusicXml, maxSeverity } from "sidsource/export";
import { ToolValidationError } from "./errors.js";

type Options = NonNullable<Parameters<typeof convert>[1]>;
/** `clamped`: the importer limits a tempo of the file to TEMPO_RANGE. */
interface Shift { notes: number; moved: number; beats: number; clamped: boolean }

const DEFAULT_GRID = 0.25;
/** Grids in beats, the coarsest first: 16ths, then triplets of eighths and 16ths, 32nds, 16ths with triplets, 64ths, 32nds with triplets. */
const GRIDS = [DEFAULT_GRID, 1 / 3, 1 / 6, 1 / 8, 1 / 12, 1 / 16, 1 / 24];
/** Grids of triplets have no exact decimal form. A value this close to one of them, such as 0.083333, means that grid. */
const TRIPLET_GRIDS = [4 / 3, 2 / 3, 1 / 3, 1 / 6, 1 / 12, 1 / 24, 1 / 48];
const TRIPLET_TOLERANCE = 0.005;
/** Tempos that the MIDI and MusicXML importers write; a score may have 30 to 900 BPM. */
const TEMPO_RANGE = "30 to 220 BPM";
/** Onsets this close to a cell are on it: tick values are rounded. */
const TOLERANCE_BEATS = 0.01;
/** A cell shorter than one frame of an NTSC machine is not played reliably. */
const MIN_CELL_SECONDS = 1 / 60;

/** The grid that the caller means: the exact fraction for a rounded one, and any other value as it is. */
export function exactGrid(grid: number): number {
  return TRIPLET_GRIDS.find((exact) => Math.abs(grid - exact) <= TRIPLET_TOLERANCE * exact) ?? grid;
}

/** How far the importer of `format` moves the note starts on `grid`, and the shortest cell. */
function probe(format: string, bytes: Uint8Array, options: Options, grid: number): Shift & { cellSeconds: number } {
  const settings = { grid, validate: false };
  let yaml: string, shift: Shift;
  if (format === "midi") {
    const { yaml: text, report } = importMidi(bytes, settings);
    const { notes, moved, maxErrorTicks } = report.quantisation;
    [yaml, shift] = [text, { notes, moved, beats: maxErrorTicks / report.ppq, clamped: report.tempoChanges.clamped > 0 }];
  } else if (format === "musicxml") {
    const { yaml: text, report } = importMusicXml(bytes, settings);
    const { notes, moved, maxErrorBeats } = report.quantisation;
    [yaml, shift] = [text, { notes, moved, beats: maxErrorBeats, clamped: report.tempoChanges.clamped > 0 }];
  } else {
    const { yaml: text, report, losses } = importAbc(bytes, { ...settings, ...(options.song ? { song: options.song } : {}) });
    const moved = Number(losses.map((loss) => /^(\d+) ABC note\(s\) are moved/.exec(loss)?.[1]).find(Boolean) ?? 0);
    [yaml, shift] = [text, { notes: report.notes, moved, beats: moved ? grid / 2 : 0, clamped: false }];
  }
  const fastest = Math.max(...[...yaml.matchAll(/\btempo: ([\d.]+)/g)].map((match) => Number(match[1])), 30);
  return { ...shift, cellSeconds: (grid * 60) / fastest };
}

/** The coarsest grid on which every note start lies, or undefined when there is none, as in a recorded performance. */
function fittingGrid(format: string, bytes: Uint8Array, options: Options): number | undefined {
  for (const grid of GRIDS) {
    try {
      const { beats, cellSeconds } = probe(format, bytes, options, grid);
      if (grid < DEFAULT_GRID && cellSeconds < MIN_CELL_SECONDS) continue;
      if (beats <= TOLERANCE_BEATS) return grid;
    } catch {
      // The grid does not divide a bar of this file, or the file cannot be read; `convert` reports the latter.
    }
  }
  return undefined;
}

const beatsText = (grid: number) => {
  const cells = Math.round(1 / grid);
  return Math.abs(cells * grid - 1) < 1e-9 && cells > 1 ? `1/${cells} beat` : `${grid} beats`;
};

/**
 * `convert` of sidsource with the grid on which the notes of the file lie, or the grid of the caller. Notes that still move are an
 * approximation in `losses`, and so is a tempo that the importer limits.
 */
export async function convertOnGrid(bytes: Uint8Array, format: string, given: Options): Promise<ConvertResult> {
  const options = given.grid === undefined ? given : { ...given, grid: exactGrid(given.grid) };
  const quantised = ["midi", "musicxml", "abc"].includes(format);
  if (options.grid !== undefined && !quantised && format !== "mus") {
    throw new ToolValidationError("grid applies to MIDI, MusicXML, ABC and MUS files only", { path: "$.grid" });
  }
  if (!quantised) return convert(bytes, options);
  const fitted = options.grid ?? fittingGrid(format, bytes, options);
  let result: ConvertResult;
  // `convert` lists the grid among its defaults when it did not get one.
  try {
    result = await convert(bytes, fitted === undefined ? options : { ...options, grid: fitted });
  } catch (error) {
    // A finer grid makes a longer score, which may exceed a limit that the default grid keeps.
    if (options.grid !== undefined || fitted === undefined || fitted === DEFAULT_GRID || options.signal?.aborted) throw error;
    result = await convert(bytes, options);
  }
  const grid = options.grid ?? (result.defaults.grid === undefined ? fitted ?? DEFAULT_GRID : DEFAULT_GRID);
  if (options.grid === undefined) result.defaults.grid = grid;
  // The ABC importer reports the notes that it moves and the tempo that it limits itself.
  const shift = format === "abc" ? undefined : probe(format, bytes, options, grid);
  const losses: ConvertResult["losses"] = [];
  if (shift && shift.beats > TOLERANCE_BEATS) {
    losses.push({
      stage: "read", code: "timing.quantised", severity: "approx", count: shift.moved,
      message: `${shift.moved} of ${shift.notes} note starts moved to the grid of ${beatsText(grid)}, by up to ${Math.round(shift.beats * 1000) / 1000} beats. Set grid (beats) to the shortest step of the music, such as 1/12 = 0.083333 for triplets with 16ths.`,
    });
  }
  if (shift?.clamped) {
    losses.push({
      stage: "read", code: `${format}.tempo.clamped`, severity: "approx", count: 1,
      message: `The file has a tempo outside ${TEMPO_RANGE}. It is limited to that range, so the music plays there at another speed than in the file. A score may have 30 to 900 BPM: write a faster tempo into it.`,
    });
  }
  if (losses.length > 0) {
    result.losses = [...result.losses, ...losses];
    result.severity = maxSeverity(result.losses);
  }
  return result;
}
