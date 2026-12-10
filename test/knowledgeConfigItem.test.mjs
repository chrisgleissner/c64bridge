import test from "#test/runner";
import assert from "#test/assert";
import { allowedValues, itemOf } from "../scripts/hil/knowledge/config-item.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

const answer = { "U64 Specific Settings": { "Turbo Control": { current: "Off", default: "Off", values: ["Off", "Manual", 3] }, "Badline": { current: 1, min: 0, max: 9 } } };

test("allowedValues returns the values of a list item as strings", { skip: skipOnBun }, () => {
  assert.deepEqual(allowedValues(answer, "U64 Specific Settings", "Turbo Control"), ["Off", "Manual", "3"]);
});

test("allowedValues is null for a numeric item and for a missing one", { skip: skipOnBun }, () => {
  assert.equal(allowedValues(answer, "U64 Specific Settings", "Badline"), null);
  assert.equal(allowedValues(answer, "U64 Specific Settings", "Nope"), null);
  assert.equal(itemOf(undefined, "a", "b"), null);
});
