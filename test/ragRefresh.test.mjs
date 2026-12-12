import test from "#test/runner";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const cases = new URL("./fixtures/rag-refresh-cases.mjs", import.meta.url);

if (process.versions.bun) {
  test("RAG refresh scenarios use an isolated asset root", async () => {
    // Bun can share the environment and module cache across test files.
    await promisify(execFile)(
      process.env.C64BRIDGE_TEST_NODE_BIN || "node",
      ["--import", "tsx/esm", "--test", fileURLToPath(cases)],
      { cwd: fileURLToPath(new URL("..", import.meta.url)), timeout: 20_000 },
    ).catch((error) => {
      throw new Error(`${error.message}\n${error.stdout ?? ""}`);
    });
  });
} else {
  await import(cases.href);
}
