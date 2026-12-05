import test from "#test/runner";
import assert from "#test/assert";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeContext } from "../scripts/hil/knowledge/device.mjs";
import { fixtureFile } from "../scripts/hil/knowledge/cases/rest-conformance.mjs";

// A knowledge HIL run with --no-ledger writes no ledger row, so it must not replace a committed REST fixture: the
// fixture names the ledger row of its recording (restMockConformance.test.mjs). Three --no-ledger runs on 2026-12-04
// overwrote test/fixtures/knowledge/rest/u64-ea0ec543.json before this rule.
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const be = { info: {} };

test("a --no-ledger run writes the REST fixture into its artifact directory", () => {
  const ctx = makeContext("u64", be, { workDir: "/w", artifactDir: "/tmp/artifacts/rest-conformance", recordFixtures: false }).ctx;
  assert.equal(fixtureFile(ctx, "ea0ec543"), "/tmp/artifacts/rest-conformance/u64-ea0ec543.json");
});

test("a ledger run writes the committed REST fixture", () => {
  const ctx = makeContext("c64u", be, { workDir: "/w", artifactDir: "/tmp/artifacts/rest-conformance" }).ctx;
  assert.equal(fixtureFile(ctx, "1.2.1"), path.join(repo, "test/fixtures/knowledge/rest/c64u-1.2.1.json"));
});

test("REST fixture inputs include the case and request definitions", async () => {
  const { restInputsSha256 } = await import("../scripts/hil/knowledge/cases/rest-conformance.mjs");
  assert.match(restInputsSha256(), /^[0-9a-f]{64}$/);
  assert.notEqual(restInputsSha256([Buffer.from("a"), Buffer.from("bc")]), restInputsSha256([Buffer.from("ab"), Buffer.from("c")]));
  assert.notEqual(restInputsSha256([Buffer.from("a"), Buffer.from("b")]), restInputsSha256([Buffer.from("a"), Buffer.from("c")]));
});

// The CPU port probe of rest-conformance (knowledge coverage review H3, #274). The CPU-side reads come from the parked
// program, which copies what the 6510 reads at $00, $01 and $A000-$A003 to CPU_VIEW in a loop.
const bytes = (hex) => ({ status: 200, contentType: "application/octet-stream", hex });
// Defaults: the answers of the U64 ae97834cc (ledger 2026-12-05T00:45:06.168Z): REST shows the written $36 at $0001,
// the CPU keeps $37 and sees BASIC ROM.
const visibility = ({ restZp = "2f37", restZpAfter = "2f36", restA000 = "94e37be3", restA000After = "94e37be3", cpu = "2f3794e37be3", cpuAfter = "2f3794e37be3" } = {}) => [
  { request: { path: "/v1/machine:readmem?address=0000&length=2" }, ...bytes(restZp) },
  { request: { path: "/v1/machine:readmem?address=A000&length=4" }, ...bytes(restA000) },
  { request: { path: "/v1/machine:readmem?address=CFF0&length=6" }, ...bytes(cpu) },
  { request: { method: "PUT", path: "(computed)" }, status: 200, contentType: "application/json", json: { address: "0001-0001", errors: [] } },
  { request: { path: "/v1/machine:readmem?address=0000&length=2" }, ...bytes(restZpAfter) },
  { request: { path: "/v1/machine:readmem?address=A000&length=4" }, ...bytes(restA000After) },
  { request: { path: "/v1/machine:readmem?address=CFF0&length=6" }, ...bytes(cpuAfter) },
];

test("CPU port probe: the comparison names the REST and the CPU view of $00, $01 and $A000 before and after the write", async () => {
  const { cpuPortComparison } = await import("./conformance/rest-cases.mjs");
  assert.deepEqual(cpuPortComparison(visibility()), {
    rest: { before: { zp: "2f37", a000: "94e37be3" }, after: { zp: "2f36", a000: "94e37be3" } },
    cpu: { before: { zp: "2f37", a000: "94e37be3" }, after: { zp: "2f37", a000: "94e37be3" } },
    restShowsWrite: true, cpuPortUnchanged: true, cpuA000Unchanged: true,
  });
});

test("rest-conformance checks REST-136 on writemem-cpu-port and REST-137 on the CPU port probe", async () => {
  const { ASSERTION_CHECKS } = await import("../scripts/hil/knowledge/cases/rest-conformance.mjs");
  const find = (id) => ASSERTION_CHECKS.find((x) => x.ids.includes(id));
  // REST-136: PUT address=0001 data=37 answers 200 0001-0001, and readmem 0000 length 2 returns $37 at $0001. $0000 is
  // RAM that the KERNAL reset leaves at $2F on the U64 ae97834cc (00 in the older fixtures), so it is not checked.
  const r136 = find("REST-136");
  assert.deepEqual(r136.defs, ["writemem-cpu-port"]);
  const port = (address, hex) => ({ "writemem-cpu-port": [
    { request: { method: "PUT", path: "/v1/machine:writemem?address=0001&data=37" }, status: 200, json: { address, errors: [] } },
    { request: { method: "GET", path: "/v1/machine:readmem?address=0000&length=2" }, status: 200, hex }] });
  for (const hex of ["0037", "2f37"]) assert.equal(r136.check("u64", port("0001-0001", hex))[0], true, hex);
  assert.equal(r136.check("u64", port("0001-0001", "2f36"))[0], false);
  assert.equal(r136.check("u64", port("0000-0000", "2f37"))[0], false);
  // REST-137: REST shows the written value at $0001 while the 6510 keeps its port value and BASIC ROM: REST addresses RAM.
  const r137 = find("REST-137");
  assert.deepEqual(r137.defs, ["writemem-cpu-port-visibility"]);
  const run = (raw) => r137.check("u64", { "writemem-cpu-port-visibility": raw })[0];
  assert.equal(run(visibility()), true);
  // The CPU sees the written value (the write reached the port): fail.
  assert.equal(run(visibility({ cpuAfter: "2f3600000000" })), false);
  assert.equal(run(visibility({ cpuAfter: "2f3694e37be3" })), false);
  // REST does not show the written value, or the CPU-side read is missing: fail.
  assert.equal(run(visibility({ restZpAfter: "2f37" })), false);
  assert.equal(run(visibility().filter((st) => !st.request.path.includes("CFF0"))), false);
});

test("rest-conformance: Wake On Wi-Fi is recorded by its definition and checked only under ULT-185", async () => {
  const { REST_CASES } = await import("./conformance/rest-cases.mjs");
  const { ASSERTION_CHECKS } = await import("../scripts/hil/knowledge/cases/rest-conformance.mjs");
  // A definition's own check carries no ID, so its failure would make every verdict of the run not-checked.
  assert.equal(REST_CASES.find((d) => d.id === "configs-wake-on-wifi").check, undefined);
  const a = ASSERTION_CHECKS.find((x) => x.ids.includes("ULT-185"));
  assert.deepEqual([a.defs, a.targets], [["configs-wake-on-wifi"], ["c64u"]]);
  const answer = (item) => ({ "configs-wake-on-wifi": [{ status: 200, json: { "U64 Specific Settings": item ? { "Wake On Wi-Fi": item } : {}, errors: [] } }] });
  assert.equal(a.check("c64u", answer({ values: ["Disabled", "Enabled"], default: "Disabled" }))[0], true);
  assert.equal(a.check("c64u", answer({ values: ["Disabled", "Enabled"], default: "Enabled" }))[0], false);
  assert.equal(a.check("c64u", answer(undefined))[0], false);
});

// HIL safety ordering (#274): the CPU port probe parks the 6510 in a RAM loop (runPrg, then waitByte for its ready
// byte) before REST writes $0001, and resets the machine after the probe, also when a request fails.
async function cpuPortServer(events, { failAfterWrite = false } = {}) {
  const http = await import("node:http");
  const mem = { "0000": "0037", A000: "94e37be3", CFF0: "2f3794e37be3" };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const address = u.searchParams.get("address");
    if (req.method === "PUT") {
      events.push(`PUT ${address}=${u.searchParams.get("data")}`);
      if (address === "0001") mem["0000"] = `00${u.searchParams.get("data")}`;
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ address: "0001-0001", errors: [] }));
      return;
    }
    events.push(`GET ${address}`);
    if (failAfterWrite && events.some((e) => e.startsWith("PUT ")) && address === "A000") { req.socket.destroy(); return; }
    res.writeHead(200, { "Content-Type": "application/octet-stream" }).end(Buffer.from(mem[address], "hex"));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { server, host: `127.0.0.1:${server.address().port}` };
}

test("rest-conformance parks the CPU before it writes $0001 and resets after the probe", async () => {
  const { runDefinition } = await import("../scripts/hil/knowledge/cases/rest-conformance.mjs");
  const { REST_CASES } = await import("./conformance/rest-cases.mjs");
  const def = REST_CASES.find((d) => d.id === "writemem-cpu-port-visibility");
  for (const failAfterWrite of [false, true]) {
    const events = [];
    const { server, host } = await cpuPortServer(events, { failAfterWrite });
    let program = "";
    const ctx = {
      writemem: async (addr, bytes) => { events.push(`writemem ${addr.toString(16)}=${bytes}`); },
      runPrg: async (src) => { program = src; events.push("runPrg"); },
      waitByte: async (addr) => { events.push(`waitByte ${addr.toString(16)}`); return 0xa5; },
      reset: async () => { events.push("reset"); },
    };
    try {
      const run = runDefinition(ctx, host, def);
      if (failAfterWrite) await assert.rejects(run); else await run;
    } finally { server.close(); }
    const at = (e) => events.indexOf(e);
    assert.ok(at("writemem cfff=0") < at("runPrg") && at("runPrg") < at("waitByte cfff"), events.join(", "));
    assert.ok(at("waitByte cfff") < at("PUT 0001=36"), events.join(", "));
    assert.equal(events.at(-1), "reset", events.join(", "));
    assert.ok(at("PUT 0001=36") < at("reset"));
    // The parked program copies the CPU's reads of $00, $01 and $A000-$A003 to $CFF0-$CFF5.
    assert.match(program, /lda \$00\n sta \$cff0\n lda \$01\n sta \$cff1\n ldx #3\ncp: lda \$a000,x\n sta \$cff2,x/);
  }
});
