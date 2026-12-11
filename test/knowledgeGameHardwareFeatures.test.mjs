import test from "node:test";
import assert from "node:assert/strict";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { ACIA_VALUES, holders, joystickFailures, opticalFailures, joystickProgram, reuSizeFailures } from "../scripts/hil/knowledge/cases/game-hardware-features.mjs";

test("reuSizeFailures wants 16 MB in the list", () => {
  assert.deepEqual(reuSizeFailures([" 128 KB", "16 MB"]), []);
  assert.equal(reuSizeFailures(["128 KB", "8 MB"]).length, 1);
  assert.equal(reuSizeFailures(undefined).length, 1);
});

test("holders lists the categories that contain an item", () => {
  assert.deepEqual(holders({ A: { x: 1 }, B: { y: 1 }, C: { x: 2 } }, "x"), ["A", "C"]);
});

test("the ACIA values and the joystick program", async () => {
  assert.ok((await assemble(joystickProgram)).prg.length > 0);
});

test("opticalFailures wants both items and exactly the seven ACIA values", () => {
  const acia = { values: ACIA_VALUES.map((v) => ` ${v}`) };
  assert.deepEqual(opticalFailures({ values: [] }, acia), []);
  assert.equal(opticalFailures(undefined, acia).length, 1);
  assert.equal(opticalFailures({}, undefined).length, 1);
  assert.equal(opticalFailures({}, { values: ACIA_VALUES.slice(1) }).length, 1, "a value missing");
  assert.equal(opticalFailures({}, { values: [...ACIA_VALUES, "DE80/NMI"] }).length, 1, "an extra value");
});

test("joystickFailures: bits 5-7 must read 0 and the five lines 1", () => {
  assert.deepEqual(joystickFailures(0x1f), []);
  assert.equal(joystickFailures(0xff).length, 1);
  assert.equal(joystickFailures(0x1e).length, 1);
});
