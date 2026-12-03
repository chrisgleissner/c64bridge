// Reading GET /v1/machine:menu_screen: 1000 character bytes (40 x 25 cells) followed by 1000 colour bytes.
// The character bytes are the menu's own ASCII characters, not C64 screen codes; bit 7 marks reverse text.
// A colour byte holds the foreground in bits 0-3 and the background in bits 4-7, and the selected menu line has a
// non-zero background (1541ultimate software/io/c64/screen.cc, measured on a C64 Ultimate 1.2.1 and an
// Ultimate 64 Elite, 2026-12-03; doc/c64u/c64-rest-api.md REST-127).

const COLUMNS = 40;
const ROWS = 25;
const CELLS = COLUMNS * ROWS;

/** Text of menu cells: ASCII with the reverse bit removed; frame graphics and other control bytes become spaces. */
export function menuScreenText(cells: Uint8Array): string {
  let text = "";
  for (const byte of cells) {
    const code = byte & 0x7f;
    text += code >= 0x20 && code < 0x7f ? String.fromCharCode(code) : " ";
  }
  return text;
}

const normalise = (text: string): string => text.replace(/\s+/g, " ").toUpperCase();

/** True when the character part of the matrix contains `expected` (case and spacing ignored). */
export function menuMatrixIncludes(matrix: Uint8Array, expected: string): boolean {
  const characters = matrix.length >= CELLS * 2 ? matrix.subarray(0, CELLS) : matrix;
  return normalise(menuScreenText(characters)).includes(normalise(expected));
}

/**
 * True when a highlighted run of cells contains `expected`. A cell is highlighted when its background nibble is
 * not zero or its character is reverse. Each row is checked on its highlighted cells only, so the frame of a menu
 * window and the text of unselected lines never count. A matrix without the colour part verifies nothing.
 */
export function selectedMenuRowIncludes(matrix: Uint8Array, expected: string): boolean {
  if (matrix.length < CELLS * 2) return false;
  const wanted = normalise(expected).trim();
  if (!wanted) return false;
  for (let row = 0; row < ROWS; row += 1) {
    let run: number[] = [];
    const runs: number[][] = [];
    for (let column = 0; column < COLUMNS; column += 1) {
      const cell = row * COLUMNS + column;
      const highlighted = (matrix[CELLS + cell]! & 0xf0) !== 0 || (matrix[cell]! & 0x80) !== 0;
      if (highlighted) run.push(matrix[cell]!);
      else if (run.length) { runs.push(run); run = []; }
    }
    if (run.length) runs.push(run);
    if (runs.some((cells) => normalise(menuScreenText(Uint8Array.from(cells))).includes(wanted))) return true;
  }
  return false;
}

/** The 25 rows of the character part as 40-character strings, and the first row with a cell on a non-zero background (or null). */
export function decodeMenuScreen(matrix: Uint8Array): { rows: string[]; selectedRow: number | null } | null {
  if (matrix.length < CELLS * 2) return null;
  const rows: string[] = [];
  let selectedRow: number | null = null;
  for (let row = 0; row < ROWS; row += 1) {
    const start = row * COLUMNS;
    rows.push(menuScreenText(matrix.subarray(start, start + COLUMNS)));
    if (selectedRow === null) {
      for (let column = 0; column < COLUMNS; column += 1) {
        const cell = start + column;
        // Background colour only: the C64U title logo uses reverse characters on rows that are not a selection.
        if ((matrix[CELLS + cell]! & 0xf0) !== 0) { selectedRow = row; break; }
      }
    }
  }
  return { rows, selectedRow };
}
