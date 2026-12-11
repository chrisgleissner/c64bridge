import test from "#test/runner";
import assert from "#test/assert";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { uciProgram } from "../scripts/hil/knowledge/uci-asm.mjs";
import { check, groupA, groupB, groupC, groupD, groupE, groupF, groupF2, groupG, groupH, httpChecks, VERBS, D_EXPECTED_BODY } from "../scripts/hil/knowledge/cases/uci-http.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

test("every group of uci-http has at most 24 commands and assembles", { skip: skipOnBun }, async () => {
  const url = (p) => `http://192.168.1.185:8080${p}`;
  for (const g of [groupA, groupB, groupC, groupD, groupE, groupF, groupF2, (u) => groupG(u, "http://192.168.1.185:9/"), groupH]) {
    const entries = g(url);
    assert.ok(entries.length <= 24, `${entries.length} commands`);
    await assemble(uciProgram(entries.map((x) => ({ bytes: x.bytes, after: x.after })), { stub: "* = $0801\n" }));
  }
});

test("the two verb groups cover all nine verbs once", { skip: skipOnBun }, () => {
  const url = (p) => p;
  const names = [...groupF(url), ...groupF2(url)].filter((x) => x.label.startsWith("create.")).map((x) => x.label);
  assert.equal(names.length, 9);
  assert.equal(new Set(names).size, 9);
});

test("check reports a wrong status and a wrong response", { skip: skipOnBun }, () => {
  const slot = { timeout: false, status: "000 OK", resp: "\0", respCount: 1, statTotal: 6 };
  assert.deepEqual(check(slot, { status: "000 OK", resp: "\0" }), []);
  assert.ok(check({ ...slot, status: "500 X" }, { status: "000 OK" }).length >= 1);
  assert.ok(check({ ...slot, resp: "\u0001" }, { status: "000 OK", resp: "\0" }).length >= 1);
  assert.ok(check(slot, { status: "000 OK", statusCount: 7 }).length >= 1);
});

// ---- httpChecks: one negative case per bound ----
const ok = () => ({ bad: {}, slots: {} });
function good() {
  const R = { A: ok(), B: ok(), C: ok(), D: ok(), E: ok(), F: ok(), G: ok(), H: ok() };
  R.A.slots["raw.big"] = { blocks: 3 };
  R.G.slots["exch.slow"] = { cycles: 2000000 };
  R.G.slots["exch.https"] = { status: "000 OK", respCount: 5 };
  const body = Buffer.from(JSON.stringify(D_EXPECTED_BODY));
  const req = (path, o = {}) => ({ path, method: "GET", headers: {}, raw: `GET ${path} HTTP/1.1`, version: "HTTP/1.1", body: Buffer.alloc(0), ...o });
  const requests = [
    req("/hello"), req("/hello"), req("/big"), req("/hjson", { headers: { "x-test": "def" } }),
    req("/echo", { method: "POST", headers: { "content-type": "application/json", "content-length": String(body.length) }, body }),
    req("/echo", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: Buffer.from("n=42&s=a%20b") }),
    req("/echo", { method: "PUT", headers: { "content-type": "application/octet-stream", "content-length": "8" } }),
    req("/echo", { method: "PUT", headers: { "content-type": "application/octet-stream" } }),
    req("/echo", { method: "PUT", headers: { "content-type": "text/x-kc" } }),
    ...VERBS.map(([, name]) => req(`/verb-${name}`, { method: name })),
  ];
  requests[1] = req("/hello", { raw: "GET /hello HTTP/1.1" });
  return { R, requests };
}
const failing2 = ({ R, requests }) => httpChecks(R, requests).checks.filter(([, v]) => !v).map(([k]) => k.split(":")[0].slice(0, 40));
test("httpChecks passes on a complete good exchange", { skip: skipOnBun }, () => {
  const g = good();
  assert.deepEqual(failing2(g), []);
});
test("httpChecks fails when a single bound or comparison is reverted", { skip: skipOnBun }, () => {
  const count = (mut) => { const g = good(); mut(g); return failing2(g).length; };
  assert.equal(count((g) => { g.R.A.slots["raw.big"].blocks = 2; }), 1, "mutation 1");
  assert.equal(count((g) => { g.requests.find((r) => r.path === "/big").headers.range = "bytes=0-"; }), 1, "mutation 2");
  assert.equal(count((g) => { g.R.G.slots["exch.slow"].cycles = 1800000; }), 1, "mutation 3");
  assert.equal(count((g) => { g.R.A.bad["raw.many"] = ["x"]; }), 1, "mutation 4");
  assert.equal(count((g) => { g.requests.find((r) => r.method === "PUT" && r.headers["content-length"] === "8").headers["content-length"] = "9"; }), 1, "mutation 5");
  assert.equal(count((g) => { g.requests.splice(g.requests.findIndex((r) => r.headers["content-type"] === "text/x-kc"), 1); }), 1, "mutation 6");
  assert.equal(count((g) => { const j = g.requests.find((r) => /json/.test(r.headers["content-type"] ?? "")); j.headers["content-length"] = "1"; }), 1, "mutation 7");
  assert.equal(count((g) => { g.requests.find((r) => r.path === "/verb-TRACE").method = "GET"; }), 1, "mutation 8");
  assert.equal(count((g) => { g.requests.splice(g.requests.findIndex((r) => r.path === "/hello" && r.raw.startsWith("GET /hello") && g.requests.indexOf(r) === 1), 1); }), 1, "mutation 9");
  assert.equal(count((g) => { g.R.H.bad.body17 = ["x"]; }), 1, "mutation 10");
});
