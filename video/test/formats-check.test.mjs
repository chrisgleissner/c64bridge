import assert from "node:assert/strict";
import test from "node:test";
import { checkFormats, conversionFormats } from "../lib/formats-check.mjs";

const recorded = [
  { id: "goattracker", read: "yes", write: true, losses: "some conversion losses" },
  { id: "sid", read: "approximate", write: true, approximate: true },
  { id: "sf2", read: "approximate", write: true, approximate: true, writeNeeds: "driverPath" },
];

test("check 20 accepts a view derived from the recorded formats", () => {
  assert.deepEqual(checkFormats(recorded, conversionFormats(recorded)), []);
});

test("check 20 rejects broken format data", () => {
  const broken = conversionFormats(recorded);
  broken[1].read = "yes";
  broken[2].writeNeeds = null;
  const failures = checkFormats(recorded, broken);
  assert.ok(failures.some((failure) => failure.includes("sid.read")));
  assert.ok(failures.some((failure) => failure.includes("sf2.writeNeeds")));
  assert.ok(checkFormats(recorded, broken.slice(0, 2)).some((failure) => failure.includes("missing sf2")));
});
