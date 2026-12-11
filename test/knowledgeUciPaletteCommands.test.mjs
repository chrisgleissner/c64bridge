import test from "#test/runner";
import assert from "#test/assert";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { uciProgram } from "../scripts/hil/knowledge/uci-asm.mjs";
import { DEFAULT_COLORS, commands, disabledNoEffect, evaluate, ramOnly } from "../scripts/hil/knowledge/cases/uci-palette-commands.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

const base = Array.from({ length: 48 }, (_, i) => (i * 3 + 7) & 255);
const slot = (status, bytes = []) => ({ status, respHex: Buffer.from(bytes).toString("hex") });
function ideal() {
  const withColor = (src, i, rgb) => { const x = [...src]; x.splice(i * 3, 3, ...rgb); return x; };
  const afterColor = withColor(base, 2, [255, 255, 255]);
  return {
    get: slot("00,OK", base), "get.long": slot("81,INVALID PARAMS"),
    "set.short": slot("81,INVALID PARAMS"), "set.long": slot("81,INVALID PARAMS"), "set.ok": slot("00,OK"), "get.after_set": slot("00,OK", base),
    "color.short": slot("81,INVALID PARAMS"), "color.long": slot("81,INVALID PARAMS"), "color.index16": slot("81,INVALID PARAMS"), color: slot("00,OK"),
    "get.after_color": slot("00,OK", afterColor), "color.marker": slot("00,OK"), "get.after_marker": slot("00,OK", withColor(afterColor, 9, [0x12, 0x34, 0x56])),
    "reset.long": slot("81,INVALID PARAMS"), reset: slot("00,OK"), "get.after_reset": slot("00,OK", DEFAULT_COLORS),
  };
}
const failing = (r) => evaluate(r, base).filter(([, ok]) => !ok).length;

test("palette command group fits one program and the oracle has 16 colours", { skip: skipOnBun }, async () => {
  assert.equal(DEFAULT_COLORS.length, 48);
  const cmds = commands(base);
  assert.ok(cmds.length <= 24);
  await assemble(uciProgram(cmds.map((c) => c[1]), { stub: "* = $0801\n" }).replace("start:", "start:"));
});

test("evaluate accepts the documented replies and rejects each deviation", { skip: skipOnBun }, () => {
  assert.equal(failing(ideal()), 0);
  const bad = (f) => { const r = ideal(); f(r); return failing(r); };
  assert.equal(bad((r) => { r["set.long"] = slot("00,OK"); }), 1);
  assert.equal(bad((r) => { r["color.index16"] = slot("00,OK"); }), 1);
  assert.equal(bad((r) => { r["get.after_marker"] = slot("00,OK", base); }), 1);
  assert.equal(bad((r) => { r["get.after_reset"] = slot("00,OK", base); }), 1);
  assert.equal(bad((r) => { r["get.after_color"] = slot("00,OK", base); }), 1);
  assert.equal(bad((r) => { r["reset.long"] = slot("00,OK"); }), 1);
  assert.equal(bad((r) => { r["color.short"] = slot("00,OK"); }), 1);
  assert.equal(bad((r) => { r["get.long"] = slot("00,OK"); }), 1);
  assert.equal(bad((r) => { r["set.short"] = slot("00,OK"); }), 1);
  assert.ok(bad((r) => { r["get.after_set"] = slot("00,OK", DEFAULT_COLORS); }) >= 1);
});

test("RAM-only and Disabled checks fail on a changed configuration or colour 9", { skip: skipOnBun }, () => {
  assert.equal(ramOnly("{}", "{}"), true);
  assert.equal(ramOnly("{\"a\":1}", "{\"a\":2}"), false);
  assert.equal(disabledNoEffect(DEFAULT_COLORS), true);
  const changed = [...DEFAULT_COLORS]; changed[27] = 0xaa; changed[28] = 0xbb; changed[29] = 0xcc;
  assert.equal(disabledNoEffect(changed), false);
});
