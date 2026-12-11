import test from "node:test";
import assert from "node:assert/strict";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { ACIA_VALUES, holders, joystickProgram, reuSizeFailures } from "../scripts/hil/knowledge/cases/game-hardware-features.mjs";

test("reuSizeFailures wants 16 MB in the list", () => {
  assert.deepEqual(reuSizeFailures([" 128 KB", "16 MB"]), []);
  assert.equal(reuSizeFailures(["128 KB", "8 MB"]).length, 1);
  assert.equal(reuSizeFailures(undefined).length, 1);
});

test("holders lists the categories that contain an item", () => {
  assert.deepEqual(holders({ A: { x: 1 }, B: { y: 1 }, C: { x: 2 } }, "x"), ["A", "C"]);
});

test("the ACIA values and the joystick program", async () => {
  assert.equal(ACIA_VALUES.length, 7);
  assert.ok((await assemble(joystickProgram)).prg.length > 0);
});
