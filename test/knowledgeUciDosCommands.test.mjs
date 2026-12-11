import test from "#test/runner";
import assert from "#test/assert";
import { GROUP1, GROUP2, GROUP3, evaluate, infoRecord, problems } from "../scripts/hil/knowledge/cases/uci-dos-commands.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

const record = (size, name) => { const b = Buffer.alloc(12 + name.length); b.writeUInt32LE(size, 0); b.write("BIN", 8, "latin1"); b[11] = 0x20; b.write(name, 12, "latin1"); return b.toString("latin1"); };
const SAMPLE_STATUS = { "^01,": "01,DIRECTORY EMPTY", "^02,": "02,REQUEST TRUNCATED", "^82,": "82,FILE NOT FOUND", "^83,": "83,NO SUCH DIRECTORY", "^84,": "84,NO FILE TO CLOSE", "^85,": "85,NO FILE OPEN", "^89,": "89,NOT A DISK IMAGE", "^90,": "90,DRIVE NOT PRESENT", "^99,": "99,FUNCTION NOT IMPLEMENTED", "^21,": "21,UNKNOWN COMMAND", "^(NO FILESYSTEM|PATH DOESN'T EXIST)": "NO FILESYSTEM" };
const ideal = (group) => Object.fromEntries(group.map(([label, , exp]) => {
  const slot = { timeout: false, afterBusy: 0x20, blocks: 1, respCount: exp.respCount ?? 0, resp: exp.resp ?? "", statusHex: exp.statusHex ?? "", status: typeof exp.status === "string" ? exp.status : exp.status ? SAMPLE_STATUS[exp.status.source] : "00,OK" };
  return [label, { slot, exp }];
}));
const results = () => {
  const g1 = ideal(GROUP1), g2 = ideal(GROUP2), g3 = ideal(GROUP3);
  g1.stat.slot.resp = record(4, "a.bin"); g1.info.slot.resp = record(4, "a.bin"); g1.info.slot.respCount = 17; g2["stat.new"].slot.resp = record(1200, "c.bin"); g2["stat.copy"].slot.resp = record(1200, "d.bin");
  g2.read1200.slot.blocks = 3; g2.read1024b.slot.blocks = 2;
  g1.path.slot.resp = "/Temp/_kc-scratch/"; g1["path.sub"].slot.resp = "/Temp/_kc-scratch/kz";
  g3["path.before"].slot.resp = "/Temp/"; g3.home.slot.resp = "/USB2"; g3["home.path"].slot.resp = "/USB2";
  g3.time.slot.resp = "2026/12/10 23:59:59"; g3["time.weekday"].slot.resp = "THU 2026/12/10 23:59:59";
  return { g1, g2, g3 };
};
const failed = (r, cfg = "/USB2") => evaluate(r, cfg).filter(([, ok]) => !ok).length;

test("evaluate passes when every command answers as documented and the record parses", { skip: skipOnBun }, () => {
  const r = results();
  assert.deepEqual(problems(r.g1), {});
  assert.equal(failed(r), 0);
  assert.deepEqual(infoRecord(r.g1.stat.slot.resp), { size: 4, ext: "BIN", attrib: 0x20, name: "a.bin" });
});

test("evaluate fails for each statement that the reply contradicts", { skip: skipOnBun }, () => {
  const mutate = (f) => { const r = results(); f(r); return failed(r); };
  assert.ok(mutate((r) => { r.g1.stat.slot.resp = record(5, "a.bin"); }) >= 1);
  assert.ok(mutate((r) => { r.g2.read1200.slot.blocks = 2; }) >= 1);
  assert.ok(mutate((r) => { r.g1["close.none"].slot.status = "00,OK"; }) >= 1);
  assert.ok(mutate((r) => { r.g3["home.path"].slot.resp = "/"; }) >= 1);
  // A directory that changed is fine; with an empty Home Directory it must stay where it was, and the reply must equal GET_PATH.
  const same = results(); same.g3["path.before"].slot.resp = "/USB2"; assert.equal(failed(same, ""), 0);
  const moved = results(); moved.g3["path.before"].slot.resp = "/Temp/"; assert.ok(evaluate(moved, "").filter(([, ok]) => !ok).length >= 1);
  assert.equal(evaluate(moved, "/USB2").filter(([, ok]) => !ok).length, 0);
  assert.ok(mutate((r) => { r.g3.time.slot.resp = "2026/12/10"; }) >= 1);
  assert.ok(mutate((r) => { r.g3["time.weekday"].slot.resp = "FRI 2026/12/10 23:59:59"; }) >= 1);
  assert.ok(mutate((r) => { r.g2["copy.nonfolder"].slot.status = "00,OK"; }) >= 1);
  assert.ok(mutate((r) => { r.g1.echo.slot.resp = "x"; }) >= 1);
  assert.ok(mutate((r) => { r.g3["swap.noid"].slot.status = "00,OK"; }) >= 1);
  assert.ok(mutate((r) => { r.g1.read100.slot.statusHex = "3030"; }) >= 1);
  assert.ok(mutate((r) => { r.g1.info.slot.respCount = 12; }) >= 1);
  assert.ok(mutate((r) => { r.g2.read1024b.slot.blocks = 1; }) >= 1);
  assert.ok(mutate((r) => { r.g1.stat.slot.resp = record(4, "b.bin"); }) >= 1);
  assert.ok(mutate((r) => { r.g1.stat.slot.timeout = true; }) >= 1);
  assert.ok(mutate((r) => { r.g1["path.sub"].slot.resp = "/other"; }) >= 1);
  assert.ok(mutate((r) => { r.g2["delete.c"].slot.status = "82,FILE NOT FOUND"; }) >= 1);
  assert.ok(mutate((r) => { r.g3["mount.noid"].slot.status = "00,OK"; }) >= 1);
});
