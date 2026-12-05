import test from "#test/runner";
import assert from "#test/assert";
import { createProgressReporter } from "../src/mcp/progress.ts";
import { toolRegistry } from "../src/tools/registry/index.js";
import { registerHarnessSuite, withSharedMcpClient } from "./helpers/mcpTestHarness.mjs";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";

registerHarnessSuite("hard06-mcp-progress");

test("MCP-6 progress strictly increases, carries the total and keeps a heartbeat until stopped", async () => {
  const sent = [];
  const reporter = createProgressReporter("tok", (notification) => { sent.push(notification); }, { heartbeatMs: 20 });
  reporter.report(0, 2, "first");
  await new Promise((resolve) => setTimeout(resolve, 70));
  reporter.report(1, 2, "second");
  reporter.report(1, 2, "again");
  reporter.stop();
  const count = sent.length;
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(sent.length, count, "no notification after stop");
  assert.ok(sent.length >= 4, `${sent.length} notifications`);
  for (let index = 1; index < sent.length; index += 1) {
    assert.ok(sent[index].params.progress > sent[index - 1].params.progress, "progress increases");
  }
  assert.ok(sent.every((notification) => notification.method === "notifications/progress" && notification.params.progressToken === "tok"));
  assert.equal(sent.at(-1).params.total, 2);
});

test("MCP-6 flush waits until every progress notification has been handed to the transport", async () => {
  const delivered = [];
  const reporter = createProgressReporter("tok", (notification) => new Promise((resolve) => {
    setTimeout(() => { delivered.push(notification.params.progress); resolve(); }, 30);
  }), { heartbeatMs: 60_000 });
  reporter.report(1, 2);
  reporter.report(2, 2);
  reporter.stop();
  assert.equal(typeof reporter.flush, "function");
  await reporter.flush();
  assert.deepEqual(delivered, [1, 2], "the tool result is sent only after its progress notifications");
});

test("MCP-6 c64_batch reports one progress step per command through the context hook", async () => {
  const reports = [];
  const ctx = {
    client: { getActiveBackendType: async () => "c64u", getAvailableBackends: () => ["c64u"] },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    rag: {},
    platform: { id: "c64u", features: [], limitedFeatures: [] },
    setPlatform: () => ({ id: "c64u", features: [], limitedFeatures: [] }),
    reportProgress: (completed, total, message) => reports.push({ completed, total, message }),
  };
  await toolRegistry.invoke("c64_batch", {
    stopOnError: false,
    commands: [{ tool: "c64_memory", args: { op: "nope" } }, { tool: "c64_memory", args: { op: "nope" } }],
  }, ctx);
  assert.deepEqual(reports.map((entry) => [entry.completed, entry.total]), [[0, 2], [1, 2], [2, 2]]);
});

test("MCP-6 the server sends notifications/progress when the request carries a progress token", async () => {
  await withSharedMcpClient(async ({ client }) => {
    // Count the notifications as they arrive at the transport. The SDK client (1.32.1) runs notification
    // handlers one microtask after it reads a message but handles a response at once, removing the progress
    // handler: a notification that arrives in the same stdout chunk as the result never reaches onprogress.
    const transport = client.transport;
    const deliver = transport.onmessage;
    const seen = [];
    let resultSeen = false;
    transport.onmessage = (message, extra) => {
      if (message.method === "notifications/progress") seen.push({ ...message.params, afterResult: resultSeen });
      else if ("result" in message || "error" in message) resultSeen = true;
      return deliver(message, extra);
    };
    try {
      const result = await client.request(
        { method: "tools/call", params: { name: "c64_batch", arguments: { commands: [
          { tool: "c64_memory", args: { op: "read", address: "$0400", length: 1 } },
          { tool: "c64_memory", args: { op: "read", address: "$0401", length: 1 } },
        ] } } },
        CallToolResultSchema,
        { onprogress: () => {} },
      );
      assert.notEqual(result.isError, true);
    } finally {
      transport.onmessage = deliver;
    }
    assert.ok(seen.length >= 3, `${seen.length} progress notifications`);
    assert.equal(seen.at(-1).total, 2);
    assert.ok(seen.every((entry) => !entry.afterResult), "every progress notification arrives before the result");
  });
});
