import test from "#test/runner";
import assert from "#test/assert";

test("the reason of a cancelled call survives a garbage collection", async () => {
  for (let index = 0; index < 5; index += 1) {
    const controller = new AbortController();
    controller.abort(new Error(`cancelled ${index}`));
    await 0;
    globalThis.Bun?.gc(true);
    assert.equal(controller.signal.reason?.message, `cancelled ${index}`);
    assert.throws(() => controller.signal.throwIfAborted(), /cancelled/);
  }
});
