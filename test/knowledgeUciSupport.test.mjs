import test from "#test/runner";
import assert from "#test/assert";
import { assemble } from "../scripts/hil/knowledge/device.mjs";
import { buildCrt, parseProbe, probeSource } from "../scripts/hil/knowledge/crt.mjs";
import { BIG, MANY_HEADERS, hostAddressFor, route, startHttpServer } from "../scripts/hil/knowledge/hostserver.mjs";
import { dmaLocation, location } from "../scripts/hil/knowledge/cases/uci-detection-mapping.mjs";
import { DEFINED, UNKNOWN, evaluateScan, scanProgram, scanned } from "../scripts/hil/knowledge/cases/uci-code-scan.mjs";
const skipOnBun = typeof globalThis.Bun !== "undefined" ? "the knowledge HIL runner runs on Node only" : false;

test("location names the register block that answers and rejects a probe that did not run", { skip: skipOnBun }, () => {
  assert.equal(location({ dfOn: true, deOn: false }), "df");
  assert.equal(location({ dfOn: false, deOn: true }), "de");
  assert.equal(location({ dfOn: true, deOn: true }), "both");
  assert.equal(location({ dfOn: false, deOn: false }), "off");
});

test("dmaLocation accepts only $49 or $C9 and names the one block that holds it", { skip: skipOnBun }, () => {
  assert.equal(dmaLocation(0xc9, 0), "df");
  assert.equal(dmaLocation(0x49, 0x44), "df");
  assert.equal(dmaLocation(0, 0xc9), "de");
  assert.equal(dmaLocation(0xc9, 0x49), "both");
  assert.equal(dmaLocation(0, 0), "none");
  for (const b of [0x4a, 0x48, 0xc8, 0xff, 0x44, 0xd9]) assert.equal(dmaLocation(b, 0), "none", `$${b.toString(16)}`);
});

test("parseProbe needs the end marker and all 16 reads to be the UCI identifier", { skip: skipOnBun }, () => {
  const mem = new Uint8Array(0x60);
  assert.equal(parseProbe(mem).ran, false);
  mem[0] = 0xa5;
  mem.fill(0xc9, 0x40, 0x50);
  mem.fill(0x00, 0x30, 0x40);
  assert.deepEqual([parseProbe(mem).dfOn, parseProbe(mem).deOn], [true, false]);
  mem[0x4f] = 0x48;
  assert.equal(parseProbe(mem).dfOn, false);
});

test("buildCrt writes the C64 or C128 magic, type, subtype, lines and CHIP packets", { skip: skipOnBun }, () => {
  const data = Buffer.from([1, 2, 3]);
  const crt = buildCrt({ type: 5, subtype: 1, exrom: 1, game: 0, chips: [{ bank: 2, load: 0x8000, data }] });
  assert.equal(crt.subarray(0, 16).toString("latin1"), "C64 CARTRIDGE   ");
  assert.equal(crt.readUInt16BE(0x16), 5);
  assert.deepEqual([crt[0x18], crt[0x19], crt[0x1a]], [1, 0, 1]);
  assert.equal(crt.subarray(0x40, 0x44).toString("latin1"), "CHIP");
  assert.equal(crt.readUInt32BE(0x44), 19);
  assert.equal(crt.readUInt16BE(0x4a), 2);
  assert.equal(crt.readUInt16BE(0x4c), 0x8000);
  assert.equal(crt.readUInt16BE(0x4e), 3);
  assert.deepEqual([...crt.subarray(0x50)], [1, 2, 3]);
  assert.equal(buildCrt({ machine: 128, type: 0, chips: [] }).subarray(0, 16).toString("latin1"), "C128 CARTRIDGE  ");
});

test("the probe program assembles", { skip: skipOnBun }, async () => {
  assert.ok((await assemble(probeSource(0x8000))).prg.length > 20);
});

test("hostAddressFor picks the address in the device's /24 and throws without one", { skip: skipOnBun }, () => {
  const ifs = { lo: [{ family: "IPv4", address: "127.0.0.1" }], eth: [{ family: "IPv6", address: "::1" }, { family: "IPv4", address: "192.168.1.185" }, { family: "IPv4", address: "10.0.0.5" }] };
  assert.equal(hostAddressFor("192.168.1.146", ifs), "192.168.1.185");
  assert.throws(() => hostAddressFor("192.168.2.1", ifs));
});

test("the server routes: the big body is 2000 bytes, /many carries 40 headers, /echo returns the body, /hang delays 25 s", { skip: skipOnBun }, () => {
  assert.equal(route({ path: "/big" }).body.length, 2000);
  assert.equal(BIG.length, 2000);
  assert.equal(route({ path: "/many" }).headers.length, MANY_HEADERS.length);
  assert.ok(route({ path: "/many" }).headers.join("\r\n").length > 255);
  assert.equal(route({ path: "/echo", body: Buffer.from("xy") }).body.toString(), "xy");
  assert.equal(route({ path: "/hang" }).delayMs, 25000);
  assert.equal(route({ path: "/slow" }).delayMs, 2000);
  assert.ok(route({ path: "/hjson" }).headers.includes("X-Kc: one"));
  assert.ok(route({ path: "/hjson" }).headers.some((h) => /application\/json/.test(h)));
});

test("the server records requests with lower-case header names and the body", { skip: skipOnBun }, async () => {
  const server = await startHttpServer("127.0.0.1");
  try {
    const r = await fetch(server.url("/echo"), { method: "POST", headers: { "X-Test": "abc" }, body: "hello" });
    assert.equal(await r.text(), "hello");
    const seen = server.requests.find((q) => q.path === "/echo");
    assert.equal(seen.method, "POST");
    assert.equal(seen.headers["x-test"], "abc");
    assert.equal(seen.body.toString(), "hello");
  } finally { await server.close(); }
});

test("the scan skips exactly the defined codes and sends the rest", { skip: skipOnBun }, async () => {
  for (const t of [1, 3, 5, 6]) {
    assert.equal(scanned(t).length + DEFINED[t].length, 256);
    const src = scanProgram(t);
    assert.ok(src.includes(`cpy #${DEFINED[t].length}`));
    assert.ok(src.includes(`.byte ${DEFINED[t].map((k) => `$${k.toString(16)}`).join(", ")}`));
    assert.ok(src.includes(`lda #${t}\n sta $df1d`));
    assert.ok((await assemble(src)).prg.length < 0x3000);
  }
});

test("evaluateScan compares both status bytes exactly", { skip: skipOnBun }, () => {
  const mem = (t, first, second) => { const m = new Uint8Array(512); for (const c of scanned(t)) { m[c] = first; m[0x100 + c] = second; } return m; };
  assert.deepEqual(evaluateScan(5, mem(5, 0x04, 0x00)).bad, []);
  assert.equal(evaluateScan(5, mem(5, 0x04, 0x01)).bad.length, scanned(5).length);
  assert.equal(evaluateScan(5, mem(5, 0x05, 0x00)).bad.length, scanned(5).length);
  assert.deepEqual(evaluateScan(1, mem(1, 0x32, 0x31)).bad, []);
  assert.equal(evaluateScan(1, mem(1, 0x32, 0x30)).bad.length, scanned(1).length);
  assert.equal(evaluateScan(6, mem(6, 0x34, 0x31)).bad.length, scanned(6).length);
  const m = mem(3, 0x32, 0x31); m[0x80] = 0;
  assert.equal(evaluateScan(3, m).bad.length, 1);
  assert.deepEqual(UNKNOWN[5], [0x04, 0x00]);
});
