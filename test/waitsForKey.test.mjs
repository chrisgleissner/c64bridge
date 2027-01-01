// A program that returned to BASIC is recognised also when the sample of the CPU falls into the interrupt of the KERNAL.
import test from "#test/runner";
import assert from "#test/assert";
import { waitsForKey } from "../src/testing/crashDiagnosis.js";

/** The ROM bytes that identify the handler, and a stack with the given bytes above SP. */
const machine = (...stack) => {
  const memory = new Uint8Array(0x10000);
  memory[0xff48] = 0x48; // PHA
  memory[0xea31] = 0x20; // JSR
  memory.set(stack, 0x1f1);
  return memory;
};
const SP = 0xf0;

test("the key loop is recognised directly, at the start of the interrupt, in its body and in a call of it", () => {
  assert.equal(waitsForKey(machine(), 0xe5cf, SP), true);
  assert.equal(waitsForKey(machine(0x22, 0xcf, 0xe5), 0xff48, SP), true);
  assert.equal(waitsForKey(machine(0, 0, 0, 0x22, 0xd1, 0xe5), 0xea6b, SP), true);
  assert.equal(waitsForKey(machine(0x7d, 0xea, 0, 0, 0, 0x22, 0xcd, 0xe5), 0xea9a, SP), true);
});

test("an interrupt of a running program, a BRK and RAM below the ROM are not a wait for a key", () => {
  assert.equal(waitsForKey(machine(0, 0, 0, 0x22, 0x10, 0x08), 0xea6b, SP), false);
  assert.equal(waitsForKey(machine(0, 0, 0, 0x32, 0xcf, 0xe5), 0xea6b, SP), false);
  assert.equal(waitsForKey(new Uint8Array(0x10000), 0xea6b, SP), false);
  assert.equal(waitsForKey(machine(0, 0, 0, 0x22, 0xcf, 0xe5), 0x0810, SP), false);
});
