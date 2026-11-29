import test from "node:test";
import assert from "node:assert/strict";
import { toSrt } from "../lib/srt.mjs";

test("toSrt emits numbered captions in absolute time order", () => {
  const result = toSrt({
    fps: 50,
    scenes: [
      { start: 100, captions: [{ from: 10, to: 140, text: "Later" }] },
      { start: 0, captions: [{ from: 0, to: 50, text: "Earlier" }] },
    ],
  });

  assert.equal(result,
    "1\n00:00:00,000 --> 00:00:01,000\nEarlier\n\n" +
    "2\n00:00:02,200 --> 00:00:04,800\nLater\n");
  assert.ok(result.endsWith("\n"));
  assert.ok(result.includes("\n\n"));
});

test("toSrt formats times beyond one hour", () => {
  const result = toSrt({
    fps: 1,
    scenes: [{ start: 3600, captions: [{ from: 1, to: 2, text: "Hour+" }] }],
  });

  assert.equal(result, "1\n01:00:01,000 --> 01:00:02,000\nHour+\n");
});

test("toSrt returns a final newline for no captions", () => {
  assert.equal(toSrt({ fps: 25, scenes: [] }), "\n");
});
