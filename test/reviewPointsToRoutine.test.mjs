// A finding of run_and_check that names a routine must lead to it: the address is readable and has the code.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import { createConnectedClient } from "./helpers/mcpTestClient.mjs";

test("the routine that the finding about an unsteady raster write names can be read by its address", async () => {
  const [address] = /c64:\/\/gamedev\/techniques#[a-z-]+/.exec(fs.readFileSync("src/testing/review/picture.ts", "utf8"));
  const connection = await createConnectedClient();
  try {
    const result = await connection.client.callTool({ name: "c64_rag", arguments: { op: "docs", q: address } });
    assert.ok(!result.isError, JSON.stringify(result.content));
    const text = result.content[0].text;
    assert.match(text, /irq2:\s+txs/);
    assert.ok(text.length < 6000, `${text.length} characters`);
  } finally { await connection.close(); }
});
