import assert from "node:assert/strict";
import { test } from "node:test";
import { countWording } from "../web/components/story.js";

test("a count of one takes a singular noun", () => {
  assert.equal(countWording("Drum voice: 1 hits dropped"), "Drum voice: 1 hit dropped");
  assert.equal(countWording("Drum voice: 2 hits dropped"), "Drum voice: 2 hits dropped");
  assert.equal(countWording("Drum voice: 11 hits dropped"), "Drum voice: 11 hits dropped");
});
