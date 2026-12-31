import test from "#test/runner";
import assert from "#test/assert";
import { RunningCalls } from "../src/mcp/runningCalls.js";

test("the end of the server cancels the running calls and waits until they are over", async () => {
  const calls = new RunningCalls();
  const steps = [];
  const call = calls.run(async () => {
    await new Promise((resolve) => calls.signal.addEventListener("abort", resolve, { once: true }));
    await new Promise((resolve) => setImmediate(resolve));
    steps.push(calls.signal.reason.name);
    return "result";
  });
  const failed = calls.run(async () => { throw new Error("no"); });
  await assert.rejects(failed, /no/);
  await calls.end();
  steps.push("ended");
  assert.deepEqual(steps, ["AbortError", "ended"]);
  assert.equal(await call, "result");
});

test("the end of the server without a running call does not wait", async () => {
  const calls = new RunningCalls();
  assert.equal(await calls.run(async () => 1), 1);
  await calls.end();
  assert.equal(calls.signal.aborted, true);
});
