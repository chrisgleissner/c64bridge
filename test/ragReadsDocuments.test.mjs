// A client whose model cannot read resources reaches every text through a tool: c64_rag docs with an address as `q`.
import test from "node:test";
import assert from "node:assert/strict";
import { connect, startServer } from "./helpers/modernClient.mjs";

test("c64_rag docs returns the text that the address in q names, as resources/read does", async (t) => {
  const client = await connect(await startServer(t, { transport: "stdio" }));
  for (const uri of ["c64://help/c64_graphics#convert_sprites", "c64://skills/graphics-demo", "c64://skills", "c64://graphics/vic/spec#Sprites"]) {
    const read = await client.ok("resources/read", { uri });
    const asked = await client.ok("tools/call", { name: "c64_rag", arguments: { op: "docs", q: ` ${uri} ` } });
    assert.ok(!asked.isError, uri);
    assert.equal(asked.content[0].text, read.contents[0].text, uri);
  }
});

test("an address that names nothing is an error that says how to search", async (t) => {
  const client = await connect(await startServer(t, { transport: "stdio" }));
  const asked = await client.ok("tools/call", { name: "c64_rag", arguments: { op: "docs", q: "c64://help/c64_nothing" } });
  assert.equal(asked.isError, true);
  assert.match(asked.content[0].text, /c64:\/\/help\/c64_nothing.*words/s);
});

test("a question that only mentions an address is still a search", async (t) => {
  const client = await connect(await startServer(t, { transport: "stdio" }));
  const asked = await client.ok("tools/call", { name: "c64_rag", arguments: { op: "docs", q: "what does c64://graphics/vic/spec say on sprites" } });
  assert.match(asked.content[0].text, /score=|Nothing found/);
});
