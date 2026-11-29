import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { BM_COMMAND_NAME, bmName } from "../lib/bm-names.mjs";

test("BM_COMMAND_NAME matches the VICE command table", async () => {
  const source = await readFile(new URL("../../src/vice/viceClient.ts", import.meta.url), "utf8");
  const start = source.indexOf("BM_COMMAND_NAME");
  assert.notEqual(start, -1, "source contains BM_COMMAND_NAME");
  const end = source.indexOf("};", start);
  assert.notEqual(end, -1, "source table has a closing brace");
  const table = source.slice(start, end);
  const expected = Object.fromEntries(
    [...table.matchAll(/0x([\da-f]+):\s*"([^"]+)"/gi)].map(([, code, name]) => [
      Number.parseInt(code, 16),
      name,
    ]),
  );

  assert.deepEqual(BM_COMMAND_NAME, expected);
  assert.equal(Object.isFrozen(BM_COMMAND_NAME), true);
});

test("bmName returns known names and formats unknown commands", () => {
  assert.equal(bmName(0xcc), "reset");
  assert.equal(bmName(0x03), "command 0x03");
  assert.equal(bmName(0x0a), "command 0x0a");
});
