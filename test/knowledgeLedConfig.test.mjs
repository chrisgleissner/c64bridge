import test from "#test/runner";
import assert from "#test/assert";
import { ledItemProblems } from "../scripts/hil/knowledge/cases/led-config.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

const hues = ["Red", ...Array.from({ length: 23 }, (_, i) => `Hue ${i}`), "White"];
const group = (modes, patterns) => ({
  "LedStrip Mode": { values: modes }, "LedStrip Pattern": { values: patterns }, "Strip Intensity": { min: 0, max: 31 },
  "Fixed Color": { values: hues }, "Color tint": { values: ["Pure"] }, "LedStrip SID Select": { values: ["UltiSID1-A"] }, "LedStrip Auto SID Mode": { values: ["Enabled", "Disabled"] },
});
const modes = ["Off", "Fixed Color", "SID Music", "Rainbow", "Rainbow Sparkle", "Sparkle", "Default", "Programmatic"];
const good = () => ({
  case: group(modes, ["SingleColor", "Left to Right", "Right to Left", "Serpentine", "Outward"]),
  keyboard: group(modes.filter((m) => m !== "Sparkle"), ["Single Color", "Left to Right", "Right to Left", "Outward", "Circular"]),
});

test("ledItemProblems accepts the documented items", { skip: skipOnBun }, () => {
  assert.deepEqual(ledItemProblems(good()), []);
});

test("ledItemProblems reports a missing item, a keyboard Sparkle mode, 24 colours and a wrong intensity range", { skip: skipOnBun }, () => {
  const a = good(); delete a.keyboard["Color tint"];
  assert.equal(ledItemProblems(a).length, 1);
  const b = good(); b.keyboard["LedStrip Mode"].values = modes;
  assert.equal(ledItemProblems(b).length, 1);
  const c = good(); c.case["Fixed Color"].values = hues.slice(1);
  assert.equal(ledItemProblems(c).length, 1);
  const d = good(); d.case["Strip Intensity"].max = 63;
  assert.equal(ledItemProblems(d).length, 1);
});
