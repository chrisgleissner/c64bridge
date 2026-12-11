import test from "node:test";
import assert from "node:assert/strict";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { FIELDS, SWITCHES, identFailures, registerFailures, registerProgram, vicItems } from "../scripts/hil/knowledge/cases/ultimate-features.mjs";

const probe = "ultimate-ident-probe";
const json = Buffer.from(JSON.stringify(Object.fromEntries(FIELDS.map((k) => [k, "x"]))));

test("identFailures accepts the documented replies", () => {
  assert.deepEqual(identFailures(Buffer.from(`${probe},host,menu`), json, probe), []);
});

test("identFailures names a missing host name, a changed echo and a missing JSON field", () => {
  assert.equal(identFailures(Buffer.from(`${probe}`), json, probe).length, 1);
  assert.equal(identFailures(Buffer.from(`other,host,menu`), json, probe).length, 1);
  const lacking = Buffer.from(JSON.stringify({ product: "x" }));
  assert.equal(identFailures(Buffer.from(`${probe},host,menu`), lacking, probe).length, FIELDS.length - 1);
  assert.match(identFailures(Buffer.from(`${probe},h,m`), Buffer.from("no"), probe)[0], /not JSON/);
});

test("vicItems finds only VIC extension items", () => {
  assert.deepEqual(vicItems({ A: { "Second VIC": {}, "Palette Definition": {}, "System Mode": {} } }), ["A/Second VIC"]);
  assert.deepEqual(vicItems({ "Data Streams": { "Stream VIC to": {} } }), []);
});

test("SWITCHES holds the off values of the document", () => {
  assert.equal(SWITCHES.find((s) => s.item === "Turbo Control").def, "Off");
  assert.equal(SWITCHES.length, 6);
});

test("registerFailures names a register that does not read $FF; the program assembles", async () => {
  assert.deepEqual(registerFailures([255, 255, 255, 255, 255, 255]), []);
  assert.match(registerFailures([255, 255, 3, 255, 255, 255])[0], /d031 reads \$3/);
  assert.ok((await assemble(registerProgram)).prg.length > 0);
});

test("defaultFor: the C64U 1.2.1 differs for the ACIA mapping and the ident service only", async () => {
  const { defaultFor } = await import("../scripts/hil/knowledge/cases/ultimate-features.mjs");
  const by = (item) => SWITCHES.find((s) => s.item === item);
  assert.equal(defaultFor(by("ACIA (6551) Mapping"), "u64"), "Off");
  assert.equal(defaultFor(by("ACIA (6551) Mapping"), "c64u"), "DE00/NMI");
  assert.equal(defaultFor(by("Ultimate Ident Service"), "c64u"), "Disabled");
  assert.equal(defaultFor(by("Turbo Control"), "c64u"), "Off");
});
