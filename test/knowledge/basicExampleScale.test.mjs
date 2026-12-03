import test from "#test/runner";
import assert from "#test/assert";
import { readFileSync } from "node:fs";

// Oracle: equal temperament (A4 = 440 Hz) and the SID formula f = value * clock / 2^24 with the PAL clock 985248 Hz.
// The example previously labelled register high bytes 30..60 as C..C; those play about 451..902 Hz, not a C major scale.
const source = readFileSync(new URL("../../data/basic/examples/audio/c-major-scale-pleasant.bas", import.meta.url), "utf8");
const PAL = 985248;
const semitones = [0, 2, 4, 5, 7, 9, 11, 12];
const c4 = 440 * 2 ** (-9 / 12);

test("c-major-scale-pleasant.bas plays C4..C5 of a major scale on PAL within 0.1 %", () => {
  const notes = [...source.matchAll(/POKE 54272,(\d+):POKE 54273,(\d+)/g)].map((m) => (Number(m[2]) * 256 + Number(m[1])) * PAL / 2 ** 24);
  assert.equal(notes.length, semitones.length);
  notes.forEach((hz, i) => {
    const expected = c4 * 2 ** (semitones[i] / 12);
    assert.ok(Math.abs(hz / expected - 1) < 0.001, `note ${i}: ${hz.toFixed(2)} Hz, expected ${expected.toFixed(2)} Hz`);
  });
});
