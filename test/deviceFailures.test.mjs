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
