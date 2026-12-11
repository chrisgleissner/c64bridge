import test from "node:test";
import assert from "node:assert/strict";
import { BASELINE, VARIANT_IDS, effectFailures, effectProgram, logLengthAfterWrap, modelLabels, variantFailures, variants } from "../scripts/hil/knowledge/cases/turbo-configuration.mjs";

const items = (over = {}) => ({ ...BASELINE, ...over });
const byName = (target, name) => variants(target).find((v) => v.name === name);

test("model labels: the registers label, the other model's label and an out-of-list CPU Speed differ per model", () => {
  assert.deepEqual(modelLabels("u64"), { regs: "U64 Turbo Registers", other: "C64U Turbo Registers", outside: "64", top: "48" });
  assert.deepEqual(modelLabels("c64u"), { regs: "C64U Turbo Registers", other: "U64 Turbo Registers", outside: "5", top: "64" });
  assert.match(byName("c64u", "otherLabel").text, /Turbo Control=U64 Turbo Registers/);
  assert.match(byName("u64", "outside").text, /CPU Speed=64\n/);
});

test("every variant has IDs and a check of its own", () => {
  for (const v of variants("u64")) assert.ok(VARIANT_IDS[v.name]?.length, v.name);
});

test("variantFailures: a spaced value that selects ' 6' passes, an unchanged or wrong item fails", () => {
  const v = byName("u64", "spaced");
  const ok = { status: "00,OK", log: "", logLength: 0, items: items({ "Turbo Control": "Manual", "CPU Speed": " 6" }) };
  assert.deepEqual(variantFailures(v, ok), []);
  assert.equal(variantFailures(v, { ...ok, items: items({ "Turbo Control": "Manual" }) }).length, 1);
  assert.equal(variantFailures(v, { ...ok, status: "89,CONFIG FILE HAD ERRORS" }).length, 1);
});

test("variantFailures: an invalid line gives 89 with the log line and stores the valid line only", () => {
  const v = byName("u64", "mhz");
  const ok = { status: "89,CONFIG FILE HAD ERRORS", log: "Line 2: Value '4 MHz' is not a valid choice for item CPU Speed\n", logLength: 63, items: items({ "Badline Timing": "Disabled" }) };
  assert.deepEqual(variantFailures(v, ok), []);
  assert.equal(variantFailures(v, { ...ok, items: items({ "CPU Speed": " 4", "Badline Timing": "Disabled" }) }).length, 1);
  assert.equal(variantFailures(v, { ...ok, log: "" }).length, 1);
});

test("logLengthAfterWrap: the 508-byte log buffer starts again after 508 characters", () => {
  assert.equal(logLengthAfterWrap([]), 0);
  assert.equal(logLengthAfterWrap(["x"]), "Line 2: Value 'x' is not a valid choice for item CPU Speed\n".length);
  const one = "Line 2: Value 'bogus0' is not a valid choice for item CPU Speed\n".length;
  assert.equal(logLengthAfterWrap(Array.from({ length: 8 }, () => "bogus0")), 8 * one - 508 > 0 ? 8 * one - 508 : 508);
  assert.ok(logLengthAfterWrap(Array.from({ length: 30 }, (_, i) => `bogus${i}`)) <= 508);
});

test("variantFailures: the reply data of a long log has the length of the wrapped log buffer", () => {
  const v = byName("c64u", "longLog");
  const ok = { status: "89,CONFIG FILE HAD ERRORS", log: "Line 2: ", logLength: v.logLength, items: items() };
  assert.deepEqual(variantFailures(v, ok), []);
  assert.equal(variantFailures(v, { ...ok, logLength: 511 }).length, 1);
});

test("effectFailures: the speed changes only after the valid load, the invalid load stores the value", () => {
  const to = { item: " 8", ratio: 8 };
  assert.deepEqual(effectFailures({ ratios: [2, 2.01, 8], items: { afterInvalid: " 8" } }, 2, to), []);
  assert.equal(effectFailures({ ratios: [2, 8, 8], items: { afterInvalid: " 8" } }, 2, to).length, 1);
  assert.equal(effectFailures({ ratios: [2, 2, 2], items: { afterInvalid: " 8" } }, 2, to).length, 1);
  assert.equal(effectFailures({ ratios: [2, 2, 8], items: { afterInvalid: " 2" } }, 2, to).length, 1);
});

test("effectProgram assembles and stores the three timings at $C300", async () => {
  const { assemble } = await import("../scripts/hil/knowledge/device.mjs");
  const src = effectProgram("/Temp/a.cfg", "/Temp/b.cfg");
  assert.match(src, /lda #\$c3\n sta \$fc/);
  const { prg } = await assemble(src);
  assert.ok(prg.length > 200);
});

test("retainedFailures: a value that survives either reset fails", async () => {
  const { retainedFailures } = await import("../scripts/hil/knowledge/cases/turbo-configuration.mjs");
  assert.deepEqual(retainedFailures({ written: 0x0f, unchanged: 0x0f, afterSwitchOnly: 0, afterRegsReset: 0, afterManualReset: 0 }), []);
  assert.equal(retainedFailures({ written: 0x0f, unchanged: 0x0f, afterSwitchOnly: 0, afterRegsReset: 0, afterManualReset: 0x0f }).length, 1);
  assert.equal(retainedFailures({ written: 0x0f, unchanged: 0x0f, afterSwitchOnly: 0, afterRegsReset: 0x0f, afterManualReset: 0x0f }).length, 2);
});
test("retainedFailures: a switch without a reset that clears the value fails", async () => { const { retainedFailures } = await import("../scripts/hil/knowledge/cases/turbo-configuration.mjs"); assert.equal(retainedFailures({ written: 0x0f, unchanged: 0x0f, afterSwitchOnly: 0x0f, afterRegsReset: 0, afterManualReset: 0 }).length, 1);
  assert.equal(retainedFailures({ written: 0x0f, unchanged: 0, afterSwitchOnly: 0, afterRegsReset: 0, afterManualReset: 0 }).length, 1, "the control: an unchanged mode must keep the value"); });

test("d031Program polls $D031 into $C102 only when asked", async () => {
  const { d031Program } = await import("../scripts/hil/knowledge/cases/turbo-configuration.mjs");
  const { assemble } = await import("../scripts/hil/knowledge/device.mjs");
  assert.ok(!d031Program(true).includes("$c102"));
  assert.ok(d031Program(true, true).includes("sta $c102"));
  assert.ok((await assemble(d031Program(true, true))).prg.length > 0);
});
