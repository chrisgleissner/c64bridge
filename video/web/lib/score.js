// Pure helpers for the music chapter: the display rows of a recorded score file, the notes of a groove and the SID's
// envelope times.

/** Breaks a text at spaces into rows of at most `width` characters. */
function wrapWordsAt(text, width) {
  return text.split(" ").reduce((rows, word) => {
    const next = rows.length ? `${rows.at(-1)} ${word}` : word;
    if (rows.length && next.length <= width) rows[rows.length - 1] = next;
    else rows.push(word);
    return rows;
  }, []);
}

/**
 * Breaks a long line of a score at bar lines. When a bar does not fit, every bar of the line is shown as two halves,
 * so that the rows stay regular. What is still too long breaks at spaces. Continuation rows are indented.
 */
export function wrapScoreLine(line, columns, indent = 8) {
  if (line.length <= columns) return [line];
  const bars = line.split(/(?<=\|) /);
  const halve = bars.length > 1 && bars.some((bar) => bar.length > columns - indent);
  const pieces = !halve ? bars : bars.flatMap((bar) => {
    const words = bar.split(" ");
    // Break before the drum, or else the note, that is nearest to the middle of the bar.
    const middle = words.length / 2;
    const starts = (pattern) => words.map((word, i) => (i > 0 && pattern.test(word) ? i : -1)).filter((i) => i > 0);
    const drums = starts(/^[ks]$/);
    const at = (drums.length ? drums : starts(/^[A-G]#?\d/)).sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle))[0] ?? Math.ceil(middle);
    return [words.slice(0, at).join(" "), words.slice(at).join(" ")];
  });
  return pieces.flatMap((piece, p) => wrapWordsAt(piece, columns - (p === 0 ? 0 : indent))
    .map((row, k) => (p === 0 && k === 0 ? row : " ".repeat(indent) + row)));
}

/** The file as display rows: [{ line (1-based), first, text }]. */
export function scoreRows(text, columns) {
  return text.replace(/\n$/, "").split("\n").flatMap((line, i) =>
    wrapScoreLine(line, columns).map((row, k) => ({ line: i + 1, first: k === 0, text: row })));
}

const STEPS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** MIDI number of a note name such as "A#4". */
export function noteNumber(name) {
  const found = /^([A-G])(#?)(-?\d)$/.exec(name);
  if (!found) throw new Error(`not a note: ${name}`);
  return 12 * (Number(found[3]) + 1) + STEPS[found[1]] + (found[2] ? 1 : 0);
}

/** The notes of a groove string: { steps, notes: [{ at, length, name, number }] }. `~` holds, `-` rests. */
export function grooveNotes(groove) {
  const tokens = groove.split(/\s+/).filter((token) => token && token !== "|");
  const notes = [];
  let held;
  tokens.forEach((token, at) => {
    if (token === "~") {
      if (held) held.length += 1;
      return;
    }
    held = undefined;
    const name = token.split("@")[0];
    if (!/^[A-G]#?-?\d$/.test(name)) return;
    held = { at, length: 1, name, number: noteNumber(name) };
    notes.push(held);
  });
  return { steps: tokens.length, notes };
}

/** Attack times of the SID in milliseconds; decay and release take three times as long. */
export const ATTACK_MS = Object.freeze([2, 8, 16, 24, 38, 56, 68, 80, 100, 250, 500, 800, 1000, 3000, 5000, 8000]);

/** The lines in which two versions of a file differ: [{ line, before, after }]. */
export function changedLines(before, after) {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length !== b.length) throw new Error("the two scores do not have the same number of lines");
  return a.flatMap((text, i) => (text === b[i] ? [] : [{ line: i + 1, before: text, after: b[i] }]));
}
