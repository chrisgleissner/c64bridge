// The guard that keeps test runs away from real devices (test/setup/network-guard.mjs, loaded for every test process).
import http from "node:http";
import net from "node:net";
import axios from "axios";
import test from "#test/runner";
import assert from "#test/assert";
import { connectHost, guardEnabled, isAllowedHost, requestHost } from "./setup/network-guard.mjs";

const skip = guardEnabled() ? false : "the run targets a device";

test("a request to the default device host is refused by the guard, whatever client sends it", { skip }, async () => {
  const refused = async (run) => {
    const started = Date.now();
    await assert.rejects(run, (error) => /ECONNREFUSED|ConnectionRefused|Unable to connect/.test([error.code, error.message, error.cause?.code].join(" ")));
    assert.ok(Date.now() - started < 5000);
  };
  await refused(() => axios.get("http://c64u/v1/info", { timeout: 10_000 }));
  await refused(() => fetch("http://c64u/v1/info"));
  await refused(() => new Promise((resolve, reject) => http.get("http://c64u/v1/info", resolve).on("error", reject)));
  await refused(() => new Promise((resolve, reject) => net.connect(80, "c64u", resolve).on("error", reject)));
});

test("a server on this computer stays reachable", async () => {
  const server = http.createServer((_request, response) => response.end("ok"));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    assert.equal((await axios.get(url)).data, "ok");
    assert.equal(await (await fetch(url)).text(), "ok");
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("only this computer and reserved test names are allowed", () => {
  for (const host of [undefined, "", "localhost", "127.0.0.1", "127.1.2.3", "::1", "[::1]", "::ffff:127.0.0.1", "0.0.0.0", "192.0.2.1", "device.invalid"]) assert.equal(isAllowedHost(host), true, String(host));
  for (const host of ["c64u", "u64", "192.168.1.13", "10.0.0.1", "192.0.20.1", "example.com", "127.0.0.1.nip.io", "fe80::1"]) assert.equal(isAllowedHost(host), false, host);
});

test("the host is found in every call form", () => {
  assert.deepEqual([[80, "c64u"], [{ port: 80, host: "c64u" }], [[{ port: 80, host: "c64u" }, null]], [80], ["/tmp/socket"], [{ path: "/tmp/socket", host: "c64u" }]].map(connectHost),
    ["c64u", "c64u", "c64u", undefined, undefined, undefined]);
  assert.deepEqual([["http://c64u/v1"], [new URL("http://c64u/v1")], ["http://localhost/", { hostname: "c64u" }], [{ host: "c64u" }], [{ port: 80 }]].map(requestHost),
    ["c64u", "c64u", "c64u", "c64u", undefined]);
});

test("runs against a device switch the guard off", () => {
  assert.deepEqual([{}, { C64_TEST_TARGET: "mock" }, { C64_TEST_TARGET: "real" }, { C64_TEST_BASE_URL: "http://127.0.0.1:1" }].map(guardEnabled), [true, true, false, false]);
});
