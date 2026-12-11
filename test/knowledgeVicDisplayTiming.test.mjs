import test from "node:test";
import assert from "node:assert/strict";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { BORDER_LINES, VARIANTS, borderFailures, borderProgram, expectedLines, probeProgram, spriteFailures } from "../scripts/hil/knowledge/cases/vic-display-timing.mjs";

const table = (lines, first = 95, last = 150) => Array.from({ length: last - first + 1 }, (_, i) => (lines.has(first + i) ? 3 : 0));

test("expectedLines: Y+1..Y+21, and a second display only when the new Y is after the end of the first", () => {
  assert.deepEqual([...expectedLines(100)].length, 21);
  assert.ok(expectedLines(125).has(126) && expectedLines(125).has(146) && !expectedLines(125).has(125));
  assert.equal(expectedLines(115).size, 21);
});

test("spriteFailures names missing and extra lines", () => {
  const ok = table(expectedLines(125));
  assert.deepEqual(spriteFailures(125, ok), []);
  assert.equal(spriteFailures(115, ok).length, 1);
  const short = table(new Set([...expectedLines(100)].filter((l) => l !== 121)));
  assert.match(spriteFailures(100, short)[0], /121/);
});

test("borderFailures: both frames are checked", () => {
  const c = Object.fromEntries(BORDER_LINES.map((l) => [l, 0])), t = Object.fromEntries(BORDER_LINES.map((l) => [l, 1]));
  assert.deepEqual(borderFailures({ control: c, trick: t }), []);
  assert.equal(borderFailures({ control: t, trick: t }).length, BORDER_LINES.length);
  assert.equal(borderFailures({ control: c, trick: c }).length, BORDER_LINES.length);
});

test("the programs assemble", async () => {
  for (const y of Object.values(VARIANTS)) assert.ok((await assemble(probeProgram(y))).prg.length > 0);
  for (const t of [false, true]) assert.ok((await assemble(borderProgram(t))).prg.length > 0);
});
