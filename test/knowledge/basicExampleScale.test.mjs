import test from "#test/runner";
import assert from "#test/assert";
import { readFileSync, readdirSync } from "node:fs";
import { knowledgeTest } from "../helpers/knowledge.mjs";

// Oracle: equal temperament (A4 = 440 Hz) and the SID formula f = value * clock / 2^24 with the PAL clock 985248 Hz.
// An earlier example labelled register high bytes 30..60 as C..C; those play about 451..902 Hz, not a C major scale.
// The melody of "Alle meine Entchen" (C D E F G G, A A A A G, F F F F E E, D D D D C) is the independent oracle for the second file.
const dir = new URL("../../data/basic/examples/audio/", import.meta.url);
const PAL = 985248;
const c4 = 440 * 2 ** (-9 / 12);
const SEMITONES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const sequences = {
  "c-major-scale-pleasant.bas": [..."CDEFGABC"].map((n, i) => SEMITONES[n] + (i === 7 ? 12 : 0)),
  "alle-meine-entchen-expressive.bas": [..."CDEFGG" + "AAAAG" + "FFFFEE" + "DDDDC"].map((n) => SEMITONES[n]),
};

/** Frequencies (Hz, PAL) of every voice 1 note, in program order; POKE 54272 is the low and 54273 the high register byte. */
const notesOf = (source) =>
  [...source.matchAll(/POKE ?54272, ?(\d+): ?POKE ?54273, ?(\d+)/g)].map((m) => (Number(m[2]) * 256 + Number(m[1])) * PAL / 2 ** 24);

knowledgeTest(["BAS-065"], "every BASIC music example plays the notes of its melody in tune on PAL within 0.1 %", () => {
  const files = readdirSync(dir).filter((f) => f.endsWith(".bas"));
  assert.deepEqual(files.sort(), Object.keys(sequences).sort(), "a music example without an oracle sequence must be added to this test");
  for (const file of files) {
    const notes = notesOf(readFileSync(new URL(file, dir), "utf8"));
    const semitones = sequences[file];
    assert.equal(notes.length, semitones.length, `${file}: note count`);
    notes.forEach((hz, i) => {
      const expected = c4 * 2 ** (semitones[i] / 12);
      assert.ok(Math.abs(hz / expected - 1) < 0.001, `${file} note ${i}: ${hz.toFixed(2)} Hz, expected ${expected.toFixed(2)} Hz`);
    });
  }
});

test("the previous expressive example (high byte only, low byte 0) is detected as out of tune", () => {
  const old = notesOf("POKE 54272,0:POKE 54273,30");
  assert.ok(Math.abs(old[0] / c4 - 1) > 0.5, `${old[0].toFixed(1)} Hz is not C4`);
});

// Oracle: BASIC V2 TAB(n) (ROM $AAF8-$AB13) prints n - column spaces and nothing when n <= column; it never moves left.
// The cursor starts in column 0 after CHR$(147), on row 1: PRINT CHR$(147) itself ends with a carriage return (ROM $AAD7),
// and so does each PRINT without a trailing ';'. The cursor-row arithmetic below is only a model of the program; the measured rows ($D6 in VICE) are in basicVice.test.mjs. The screen has rows 0-24 and scrolls when the cursor leaves row 24.
/** Row the cursor is on after `rows` star rows printed below a PRINT CHR$(147); a value above 24 means the screen scrolled. */
export const cursorRowAfter = (rows) => 1 + rows;
knowledgeTest(["BAS-066"], "wave.bas draws one star per row at the sine column; row arithmetic only, the cursor position is measured in basicVice.test.mjs", () => {
  const src = readFileSync(new URL("../../data/basic/examples/video/wave.bas", import.meta.url), "utf8");
  assert.ok(/\n\d+ PRINT CHR\$\(147\)\n/.test(src), "line with PRINT CHR$(147) before the loop");
  assert.equal(cursorRowAfter(23), 24, "23 rows: cursor ends on row 24");
  assert.ok(cursorRowAfter(24) > 24, "negative case: 24 rows scroll the screen once");
  const range = /FOR X=(\d+) TO (\d+)/.exec(src);
  const yExpr = /\n\d+ Y=([^\n]*)/.exec(src);
  const y = yExpr[1].replace(/INT/g, "Math.floor").replace(/SIN/g, "Math.sin");
  const printLine = /PRINT ((?:TAB\([^)]*\);)+)"\*"/.exec(src);
  assert.ok(printLine, "PRINT line with TAB terms");
  const tabs = [...printLine[1].matchAll(/TAB\(([^)]*)\)/g)].map((m) => m[1]);
  const rows = Number(range[2]) - Number(range[1]) + 1;
  assert.ok(cursorRowAfter(rows) <= 24, `${rows} star rows after the CR of CHR$(147) leave the cursor on row ${cursorRowAfter(rows)}; the screen scrolls above row 24`);
  const columns = [];
  for (let X = Number(range[1]); X <= Number(range[2]); X++) {
    const Y = new Function("X", `return ${y};`)(X);
    let column = 0;
    for (const t of tabs) {
      const n = new Function("X", "Y", `return ${t};`)(X, Y);
      if (n > column) column = n; // TAB moves right only
    }
    assert.equal(column, Y, `row ${X}: star in column ${column}, intended ${Y}`);
    assert.ok(column >= 0 && column < 40);
    columns.push(column);
  }
  assert.ok(Math.max(...columns) - Math.min(...columns) >= 15, "wave amplitude");
  assert.ok(columns.indexOf(Math.max(...columns)) < columns.indexOf(Math.min(...columns)), "crest then trough of one sine period");
});
