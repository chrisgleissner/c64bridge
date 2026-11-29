import assert from "node:assert/strict";
import test from "node:test";
import { voiceLines } from "../web/components/short-score.js";
import { architectureFrame } from "../web/lib/architecture.js";

test("the Short shows the first lines of each voice of the score, cut to the lane", () => {
  const voice = (id) => `  - id: ${id}\n    name: V${id}\n    instrument: lead\n    patterns:\n      p1:\n        groove: [${"C4, ".repeat(30)}]\n`;
  const lines = voiceLines(`title: x\nvoices:\n${[1, 2, 3].map(voice).join("")}timeline:\n  - section: s1\n`, 30);
  assert.deepEqual(lines[1].slice(0, 3), ["- id: 2", "  name: V2", "  instrument: lead"]);
  assert.ok(lines.every((block) => block.length === 4 && block[3].length === 30 && block[3].endsWith("…")));
  assert.throws(() => voiceLines("voices:\ntimeline:\n"), /three voices/);
});

test("the set-up diagram draws the targets at 35 % and the three outer nodes at full strength", () => {
  const svg = architectureFrame(10, { width: 1920, height: 304, zoom: 0, column: true, quiet: ["vice", "c64u", "u64", "u2"], step: 1, pulseFrame: 10 });
  for (const label of ["You", "Your AI agent", "c64bridge", "VICE emulator", "C64 Ultimate"]) assert.ok(svg.includes(`>${label}<`), label);
  // One group per quiet branch and per quiet node.
  assert.equal(svg.match(/<g opacity="0.35">/g).length, 8);
});
