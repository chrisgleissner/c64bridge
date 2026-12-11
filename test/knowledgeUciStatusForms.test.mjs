import test from "#test/runner";
import assert from "#test/assert";
import { commands, problems, statusChecks } from "../scripts/hil/knowledge/cases/uci-status-forms.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

const slot = (status, resp = "", respCount = resp.length) => ({ timeout: false, status, resp, respCount, afterBusy: 0x20 });

test("problems accepts the expected statuses and rejects a wrong status or a wrong response", { skip: skipOnBun }, () => {
  const list = commands("192.168.1.185", 5000, 5001, 5002);
  const slots = Object.fromEntries(list.map((x) => [x.label, slot(typeof x.exp.status === "string" ? x.exp.status : "x", "")]));
  slots["dos.stat.missing"] = slot("82,FILE NOT FOUND");
  slots["net.read.range"] = slot("82,PARAMETER(S) OUT OF RANGE");
  slots["dos.create.nodir"] = slot("NO PATH");
  slots["net.read.empty"] = slot("02,NO DATA: 11");
  slots["net.refused"] = slot("11,ERROR ON CONNECT: 111");
  slots["net.nohost"] = slot("84,UNRESOLVED HOST");
  slots["net.read.closed"] = slot("01,CONNECTION CLOSED BY HOST");
  slots["net.count"] = slot("00,OK", "\x01");
  slots["net.open"] = slot("00,OK", "\x00");
  slots["dos1.path"] = slot("00,OK", "/");
  slots["dos2.path"] = slot("00,OK", "/Temp/");
  assert.deepEqual(problems(slots, list), {});
  slots["dos.create.nodir"] = slot("82,FILE NOT FOUND");
  slots["dos2.path"] = slot("00,OK", "/");
  assert.deepEqual(Object.keys(problems(slots, list)).sort(), ["dos.create.nodir", "dos2.path"]);
});

function goodSlots(list) {
  const slots = Object.fromEntries(list.map((x) => [x.label, slot(typeof x.exp.status === "string" ? x.exp.status : "x", "")]));
  Object.assign(slots, {
    "dos.stat.missing": slot("82,FILE NOT FOUND"), "net.read.range": slot("82,PARAMETER(S) OUT OF RANGE"), "dos.create.nodir": slot("NO PATH"),
    "net.read.empty": slot("02,NO DATA: 11"), "net.refused": slot("11,ERROR ON CONNECT: 111"), "net.nohost": slot("84,UNRESOLVED HOST"),
    "net.read.closed": slot("01,CONNECTION CLOSED BY HOST"), "net.count": slot("00,OK", "\x01"), "net.open": slot("00,OK", "\x00"),
    "dos1.path": slot("00,OK", "/"), "dos2.path": slot("00,OK", "/Temp/"),
  });
  return slots;
}

test("statusChecks passes on the good slots and each check fails when its own slots are reverted", { skip: skipOnBun }, () => {
  const list = commands("192.168.1.185", 5000, 5001, 5002);
  const verdicts = (mut) => { const s = goodSlots(list); mut(s); return statusChecks(s, problems(s, list)).map(([, ok]) => ok); };
  assert.deepEqual(verdicts(() => {}), [true, true, true, true]);
  assert.deepEqual(verdicts((s) => { s["dos.create.nodir"] = slot("82,FILE NOT FOUND"); }), [false, true, true, true]);
  assert.deepEqual(verdicts((s) => { s["dos.create.nodir"] = slot("00,OK"); }), [false, true, true, true]);
  assert.deepEqual(verdicts((s) => { s["dos.stat.missing"] = slot("84,UNRESOLVED HOST"); }), [true, false, true, true]);
  assert.deepEqual(verdicts((s) => { s["net.read.range"] = slot("82,FILE NOT FOUND"); }), [true, false, false, true]);
  for (const l of ["net.read.empty", "net.nohost", "net.refused", "net.read.closed"]) assert.deepEqual(verdicts((s) => { s[l] = slot("00,OK"); }), [true, true, false, true], l);
  assert.deepEqual(verdicts((s) => { s["dos2.path"] = slot("00,OK", "/"); }), [true, true, true, false]);
  assert.deepEqual(verdicts((s) => { s["dos1.path"] = slot("00,OK", "/Temp/"); }), [true, true, true, false]);
});
