// Roadmap F5 part 2: the non-network part of the UCI fixture on a real VICE
// (npm run test:vice:device, or VICE_TEST_TARGET=vice VICE_AVAILABLE=1). VICE has no UCI, so the program
// must report "UCI not detected" (res_code 2) and the test server must stay unused.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";
import { realVice, realViceSession } from "./helpers/gd1Vice.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

test("real VICE: the UCI fixture reports 'UCI not detected' and the test server logs no request", { skip: !realVice }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-uci-"));
  try {
    const file = path.join(here, "fixtures", "gd2", "ultimate", "uci-leaderboard.asm");
    const built = assemblyToPrgDetailed(fs.readFileSync(file, "utf8"), { fileName: file });
    const prgPath = path.join(dir, "uci.prg");
    const symbolsFile = path.join(dir, "uci.lbl");
    fs.writeFileSync(prgPath, built.prg);
    fs.writeFileSync(symbolsFile, [...built.symbols].map(([name, address]) => `al C:${address.toString(16).padStart(4, "0")} .${name}`).join("\n"));
    await realViceSession({ port: 6588, display: ":188" }, async (call) => {
      const result = await call("c64_test", {
        op: "run_scenario",
        program: { prgPath, symbolsFile },
        frameClock: { rasterLine: 251 },
        maxFrames: 40,
        timeline: [{ frame: 30, assert: [{ memory: { at: "res_code", type: "u8", equals: 2 } }, { screenText: { text: "2" } }] }],
        server: { kind: "leaderboard", port: 6591 },
      });
      assert.equal(result.passed, true, JSON.stringify(result.failed));
      assert.deepEqual(result.server.requests, []);
      assert.equal(result.server.host, "127.0.0.1");
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
