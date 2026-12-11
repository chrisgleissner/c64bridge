import test from "#test/runner";
import assert from "#test/assert";
import { commands, problems } from "../scripts/hil/knowledge/cases/uci-status-forms.mjs";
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
