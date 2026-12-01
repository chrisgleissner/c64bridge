import test from "#test/runner";
import assert from "#test/assert";

// mcp-server.ts auto-starts a live server on import unless opted out (it is
// always imported as a side effect by src/index.ts in real deployments, so
// it cannot gate on "am I the entrypoint"). A plain top-level `import` would
// run before this opt-out could be set, so load it dynamically instead. The
// override must be restored immediately: every test file in this repo's Bun
// runs share one process, and leaving this set would silently disable
// auto-start for every server spawned by unrelated test files afterward.
const previousSkipAutoStart = process.env.C64BRIDGE_SKIP_AUTO_START;
process.env.C64BRIDGE_SKIP_AUTO_START = "1";
const { renderPlatformStatusMarkdown } = await import("../src/mcp-server.js");
if (previousSkipAutoStart === undefined) delete process.env.C64BRIDGE_SKIP_AUTO_START;
else process.env.C64BRIDGE_SKIP_AUTO_START = previousSkipAutoStart;

function createFakeClient(overrides = {}) {
  return {
    getAvailableBackends() {
      return ["c64u"];
    },
    async getNativeEndpointCapabilities() {
      return { machineInput: "available", machineMenuScreen: "unknown" };
    },
    ...overrides,
  };
}

test("HARD01-031 renderPlatformStatusMarkdown returns quickly even when the machine:input probe never resolves", async () => {
  const client = createFakeClient({
    async getNativeEndpointCapabilities() {
      // Simulate an unreachable/booting Ultimate: the probe never settles.
      return new Promise(() => {});
    },
  });

  const start = Date.now();
  const markdown = await renderPlatformStatusMarkdown(client);
  const elapsed = Date.now() - start;

  // Must return well inside the 10s facade HTTP timeout; the resource is
  // documented as a cheap, side-effect-free metadata read.
  assert.ok(elapsed < 2_000, `expected a fast bounded response, took ${elapsed}ms`);
  assert.match(markdown, /machine:input.*\*\*unknown\*\*/s);
});

test("renderPlatformStatusMarkdown reports a confirmed capability without waiting for the timeout", async () => {
  const client = createFakeClient();
  const start = Date.now();
  const markdown = await renderPlatformStatusMarkdown(client);
  const elapsed = Date.now() - start;

  assert.ok(elapsed < 500, `expected an immediate response, took ${elapsed}ms`);
  assert.match(markdown, /machine:input.*\*\*available\*\*/s);
});

test("platform status lists unsupported operations per backend", async () => {
  const markdown = await renderPlatformStatusMarkdown(createFakeClient());
  const vice = markdown.slice(markdown.indexOf("### VICE"));
  assert.match(vice, /Unsupported operations of supported tools \(\d+\):.*`c64_disk\.unmount`/);
  const u2 = markdown.slice(markdown.indexOf("### U2"), markdown.indexOf("### VICE"));
  assert.match(u2, /Unsupported operations of supported tools \(\d+\):.*`c64_input\.joystick`/);
  const c64u = markdown.slice(markdown.indexOf("### C64U"), markdown.indexOf("### U2"));
  // c64_debug runs only profile_border and diagnose on c64u, so its other operations are listed, together with c64_test.record, c64_test.matrix and c64_test.fuzz, which run on VICE only.
  const listed = /Unsupported operations of supported tools \(\d+\): (.*)/.exec(c64u)[1].split(", ");
  assert.ok(listed.includes("`c64_debug.get_registers`"));
  assert.ok(!listed.includes("`c64_debug.diagnose`"));
  assert.ok(!listed.includes("`c64_debug.profile_border`"));
  assert.ok(listed.every((operation) => operation.startsWith("`c64_debug.") || operation === "`c64_test.record`" || operation === "`c64_test.matrix`" || operation === "`c64_test.fuzz`"), listed.join(", "));
});

test("platform status reports the active access mode", async () => {
  const previous = process.env.C64BRIDGE_ACCESS;
  try {
    delete process.env.C64BRIDGE_ACCESS;
    assert.match(await renderPlatformStatusMarkdown(createFakeClient()), /Access mode: `full` \(`C64BRIDGE_ACCESS`/);
    process.env.C64BRIDGE_ACCESS = "no-destructive";
    assert.match(await renderPlatformStatusMarkdown(createFakeClient()), /Access mode: `no-destructive`/);
    process.env.C64BRIDGE_ACCESS = "read-only";
    assert.match(await renderPlatformStatusMarkdown(createFakeClient()), /Access mode: `read-only`/);
  } finally {
    if (previous === undefined) delete process.env.C64BRIDGE_ACCESS;
    else process.env.C64BRIDGE_ACCESS = previous;
  }
});
