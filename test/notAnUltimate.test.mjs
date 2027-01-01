// An answer without the firmware's JSON shape is not a success. Every JSON route of the firmware ends in
// ResponseWrapper::json_response (software/api/routes.h), which adds an `errors` array to each answer since the
// first REST release; readmem, menu_screen, measure and screenshot answer binary, /v1/help answers HTML.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "#test/runner";
import assert from "#test/assert";
import { C64Client } from "../src/c64Client.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { createLoggingHttpClient } from "../src/loggingHttpClient.js";

const logger = { debug() {}, info() {}, warn() {}, error() {} };

async function serve(t, answer) {
  const server = http.createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      const body = typeof answer === "function" ? answer(request) : answer;
      response.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
      response.end(body);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}`;
}

const BODIES = {
  "router page": "<html><body>Router login</body></html>",
  "foreign JSON": '{"name":"printer","status":"ready"}',
  truncated: '{"product":"C64 Ultim',
  "truncated after errors": '{ "errors" : [ ], "x" : "',
  empty: "",
};

async function invoke(baseUrl, tool, args) {
  const ctx = { client: new C64Client(baseUrl), rag: {}, logger, platform: { id: "c64u", features: [], limitedFeatures: [] }, setPlatform() {} };
  try {
    const result = await toolRegistry.invoke(tool, args, ctx);
    return { failed: result.isError === true, text: JSON.stringify(result) };
  } catch (error) {
    return { failed: true, text: String(error.message) };
  }
}

const directory = () => fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-shape-"));

for (const [name, body] of Object.entries(BODIES)) {
  test(`${name}: memory write, config set and snapshot fail`, async (t) => {
    const url = await serve(t, body);
    const file = path.join(directory(), "snapshot.json");
    for (const [tool, args] of [
      ["c64_memory", { op: "write", address: "$0400", bytes: "01" }],
      ["c64_config", { op: "set", category: "Audio Mixer", item: "Vol", value: "0 dB" }],
      ["c64_config", { op: "snapshot", path: file }],
    ]) {
      const result = await invoke(url, tool, args);
      assert.equal(result.failed, true, `${tool} ${args.op}: ${result.text}`);
      assert.match(result.text, /does not answer as an Ultimate/);
      assert.ok(!result.text.includes("Router login"), result.text);
    }
    assert.equal(fs.existsSync(file), false);
  });
}

test("a 200 answer with errors fails memory write, silence_all, config get and snapshot", async (t) => {
  const url = await serve(t, '{ "errors" : [ "The machine is busy." ] }');
  const file = path.join(directory(), "snapshot.json");
  for (const [tool, args] of [
    ["c64_memory", { op: "write", address: "$0400", bytes: "01" }],
    ["c64_sound", { op: "silence_all" }],
    ["c64_config", { op: "get", category: "Audio Mixer", item: "Vol" }],
    ["c64_config", { op: "set", category: "Audio Mixer", item: "Vol", value: "0 dB" }],
    ["c64_config", { op: "snapshot", path: file }],
  ]) {
    const result = await invoke(url, tool, args);
    assert.equal(result.failed, true, `${tool} ${args.op}: ${result.text}`);
    assert.match(result.text, /The machine is busy/);
  }
  assert.equal(fs.existsSync(file), false);
});

test("a device that lists no configuration category gives no snapshot", async (t) => {
  const url = await serve(t, '{ "categories" : [ ], "errors" : [ ] }');
  const file = path.join(directory(), "snapshot.json");
  const result = await invoke(url, "c64_config", { op: "snapshot", path: file });
  assert.equal(result.failed, true, result.text);
  assert.equal(fs.existsSync(file), false);
});

test("answers that real firmware sends are accepted", async (t) => {
  const answers = [
    ["/v1/version", '{ \n  "version" : "0.1",\n  "errors" : [  ]\n}'],
    // Firmware before 1541ultimate e7871e636 does not escape strings, so a quote in a value gives invalid JSON.
    ["/v1/configs/a", '{ \n  "a" : { \n  "Name" : "say "hi""\n},\n  "errors" : [  ]\n}'],
    ["/v1/help", "<html><body><h1>Help</h1></body></html>"],
    ["/v1/machine:readmem", "\u0001\u0002"],
  ];
  const url = await serve(t, (request) => answers.find(([route]) => request.url.startsWith(route))[1]);
  const http_ = createLoggingHttpClient({ baseURL: url, timeout: 2000 });
  for (const [route] of answers) assert.equal((await http_.instance.request({ url: route })).status, 200, route);
});

test("unescaped older JSON with errors fails", async (t) => {
  const url = await serve(t, '{ \n  "errors" : [ "Value "x" is not a valid choice" ]\n}');
  const http_ = createLoggingHttpClient({ baseURL: url, timeout: 2000 });
  await assert.rejects(() => http_.instance.request({ url: "/v1/configs/a/b", method: "put" }), /not a valid choice/);
});
