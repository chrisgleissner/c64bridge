import test from "#test/runner";
import assert from "#test/assert";
import { refuseCursor } from "../src/mcp/listCursor.js";

test("a list with one page refuses a cursor that it never gave out", () => {
  assert.throws(() => refuseCursor({ cursor: "page-2" }), (error) => error.code === -32602 && /Invalid cursor/.test(error.message));
  for (const params of [undefined, {}, { cursor: "" }]) refuseCursor(params);
});
