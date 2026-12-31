// What a caller is told when the device refuses, fails or does not answer.
import http from "node:http";
import net from "node:net";
import test from "#test/runner";
import assert from "#test/assert";
import { C64Client } from "../src/c64Client.js";
import { toolRegistry } from "../src/tools/registry/index.js";

const logger = { debug() {}, info() {}, warn() {}, error() {} };

async function serve(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}`;
}

async function closedPort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}

async function invoke(baseUrl, tool, args) {
  const ctx = { client: new C64Client(baseUrl), rag: {}, logger, platform: { id: "c64u", features: [], limitedFeatures: [] }, setPlatform() {} };
  const result = await toolRegistry.invoke(tool, args, ctx);
  return { failed: result.isError === true, text: JSON.stringify(result) };
}

const status = (code, body) => (request, response) => {
  request.resume();
  response.writeHead(code, { "Content-Type": "application/json", Connection: "close" });
  response.end(body);
};

test("c64_stream status fails when the device refuses, fails or does not answer", async (t) => {
  const urls = {
    403: await serve(t, status(403, '{ "errors" : [ "Forbidden." ] }')),
    500: await serve(t, status(500, '{ "errors" : [ "Internal Error" ] }')),
    closed: await closedPort(),
  };
  for (const [name, url] of Object.entries(urls)) {
    const result = await invoke(url, "c64_stream", { op: "status", listenMs: 100 });
    assert.equal(result.failed, true, `${name}: ${result.text}`);
  }
});

test("c64_stream status still answers on firmware without a stream list", async (t) => {
  const url = await serve(t, status(404, '{ "errors" : [ "Not found" ] }'));
  const result = await invoke(url, "c64_stream", { op: "status", listenMs: 100 });
  assert.equal(result.failed, false, result.text);
});

const read = { op: "read", address: "$0400", length: 16 };

test("a refused password, a device that is off and a cut answer each say what to do", async (t) => {
  const forbidden = await serve(t, status(403, '{ "errors" : [ "Forbidden." ] }'));
  for (const [tool, args] of [["c64_memory", read], ["c64_system", { op: "reset" }], ["c64_config", { op: "list" }]]) {
    const result = await invoke(forbidden, tool, args);
    assert.equal(result.failed, true, result.text);
    assert.match(result.text, /Set C64U_PASSWORD \(U2_PASSWORD\) to the device's network password/, tool);
  }

  const off = await closedPort();
  const client = new C64Client(off);
  const ctx = { client, rag: {}, logger, platform: { id: "c64u", features: [], limitedFeatures: [] }, setPlatform() {} };
  // The first request finds no device; the second is held back.
  for (const attempt of [1, 2]) {
    const result = JSON.stringify(await toolRegistry.invoke("c64_memory", read, ctx));
    assert.match(result, /Check that the device is on and C64U_HOST is right, or use c64_select_backend vice/, `attempt ${attempt}`);
  }

  const cut = await serve(t, (request, response) => {
    request.resume();
    response.writeHead(200, { "Content-Type": "application/json", "Content-Length": 100, Connection: "close" });
    response.write('{ "errors"', () => response.destroy());
  });
  const result = await invoke(cut, "c64_system", { op: "reset" });
  assert.equal(result.failed, true, result.text);
  assert.match(result.text, /may or may not have taken effect: check the machine, then repeat/);
});

test("an HTML error page to a memory read is reported as text, not as a byte map", async (t) => {
  const page = `<html><body>${"Not Found ".repeat(200)}</body></html>`;
  const url = await serve(t, (request, response) => {
    request.resume();
    response.writeHead(404, { "Content-Type": "text/html", Connection: "close" });
    response.end(page);
  });
  const result = await invoke(url, "c64_memory", read);
  assert.equal(result.failed, true, result.text);
  assert.match(result.text, /<html>/);
  assert.doesNotMatch(result.text, /"0":\s*60|0=60/);
  assert.ok(result.text.length < 1500, `${result.text.length} characters`);
});
