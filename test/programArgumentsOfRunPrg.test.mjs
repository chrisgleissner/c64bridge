// run_prg takes location and verify, and models pass both to run_and_check and run_js too.
import test from "#test/runner";
import assert from "#test/assert";
import { programModule } from "../src/tools/registry/program.js";

const quiet = { debug() {}, info() {}, warn() {}, error() {} };
const call = async (args) => {
  const result = await programModule.invoke("c64_program", { path: "/tmp/c64bridge-no-such-program.asm", ...args }, { client: {}, logger: quiet, platform: { id: "vice", features: [], limitedFeatures: [] } });
  assert.equal(result.isError, true);
  return result.content[0].text;
};

for (const op of [{ op: "run_and_check" }, { op: "run_js", code: "run(1)" }]) {
  test(`${op.op} accepts location host and verify true, which describe what it does anyway`, async () => {
    assert.doesNotMatch(await call({ ...op, location: "host", verify: true }), /Unexpected property/);
  });

  test(`${op.op} refuses values that it cannot honour`, async () => {
    assert.match(await call({ ...op, location: "device" }), /Unexpected property "location"/);
    assert.match(await call({ ...op, verify: false }), /Unexpected property "verify"/);
  });
}
