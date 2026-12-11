import test from "node:test";
import assert from "node:assert/strict";
import { FIELDS, SWITCHES, identFailures, vicItems } from "../scripts/hil/knowledge/cases/ultimate-features.mjs";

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
});

test("SWITCHES holds the off values of the document", () => {
  assert.equal(SWITCHES.find((s) => s.item === "Turbo Control").def, "Off");
  assert.equal(SWITCHES.length, 6);
});
