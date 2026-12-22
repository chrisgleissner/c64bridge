import test from "#test/runner";
import assert from "#test/assert";
import { Buffer } from "node:buffer";
import { toolRegistry } from "../src/tools/registry/index.js";
import { setPlatform, getPlatformStatus } from "../src/platform.js";

const noopLogger = {
  debug() {}, info() {}, warn() {}, error() {},
};

function createInputContext({ platformId = "c64u", recorder } = {}) {
  const writes = [];
  const reads = [];
  const inputBatches = [];
  let ndx = 0;
  const memory = new Map();

  const stubClient = {
    async pinFacade() { return facade; },
    async injectKeyboardQueue(bytes, options) {
      const data = Buffer.isBuffer(bytes)
        ? bytes
        : Buffer.from(bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes));
      writes.push({ kind: "kbd_queue", bytes: Uint8Array.from(data), options });
      if (recorder?.onInject) recorder.onInject({ data, options });
    },
    async writeMemoryRaw(address, bytes) {
      const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
      writes.push({ kind: "mem_write", address, bytes: Uint8Array.from(buf) });
      memory.set(address, Uint8Array.from(buf));
    },
    async viceMemSet(address, bytes) {
      const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
      writes.push({ kind: "vice_mem_set", address, bytes: Uint8Array.from(buf) });
    },
    async viceJoystickPress(port, activeLowMask) {
      writes.push({ kind: "vice_joyport_set", port, activeLowMask });
      return activeLowMask;
    },
    async viceCpuStopped() { return false; },
    async viceJoystickTap(port, activeLowMask, durationMs) {
      writes.push({ kind: "vice_joystick_tap", port, activeLowMask, durationMs });
      return recorder?.hold ?? { frames: 1, heldMs: 20, standard: "PAL" };
    },
    async viceJoystickRelease(port, activeLowMask) {
      writes.push({ kind: "vice_joystick_release", port, activeLowMask });
      return recorder?.afterRelease ?? 0xff;
    },
    async readMemoryRaw(address, length) {
      reads.push({ address, length });
      return new Uint8Array(length);
    },
    async getActiveBackendType() {
      return platformId;
    },
    async sendInputEvents(batch) {
      if (recorder?.nativeInputUnavailable) {
        throw { response: { status: 404 } };
      }
      inputBatches.push(batch);
      return { errors: [], keyboard: { inputs: [] }, joysticks: [] };
    },
    async getInputState() {
      if (recorder?.nativeInputUnavailable) {
        throw { response: { status: 404 } };
      }
      return { errors: [], keyboard: { inputs: ["left_shift"] }, joysticks: [{ port: 2, inputs: ["fire2"] }] };
    },
  };

  const facade = {
    type: platformId,
    sendInputEvents: (batch) => stubClient.sendInputEvents(batch),
  };

  const ctx = {
    client: stubClient,
    rag: {},
    logger: noopLogger,
    platform: { id: platformId, features: [], limitedFeatures: [] },
    setPlatform,
  };

  return { ctx, writes, reads, memory, inputBatches, ndxRef: () => ndx };
}

test("c64_input is registered as a grouped tool with both backends", () => {
  const tool = toolRegistry.list().find((d) => d.name === "c64_input");
  assert.ok(tool, "c64_input should be registered");
  const platforms = tool.metadata?.platforms ?? [];
  assert.ok(platforms.includes("c64u"), "c64_input must be C64U-capable");
  assert.ok(platforms.includes("vice"), "c64_input must be VICE-capable");
  // Native REST-only operations are clearly marked for discovery.
  const opPlatforms = tool.metadata?.operationPlatforms ?? {};
  assert.deepEqual(opPlatforms.keyboard, ["c64u"]);
  assert.deepEqual(opPlatforms.release_all, ["c64u"]);
  assert.equal(tool.inputSchema.oneOf, undefined, "schema must be flattened for MCP client compatibility");
  assert.equal(tool.inputSchema.discriminator, undefined, "schema must not use top-level discriminator metadata");
  assert.deepEqual(tool.inputSchema.properties.op.enum, ["write_text", "key", "joystick", "keyboard", "release_all", "state"]);
  assert.ok(Array.isArray(tool.inputSchema["x-c64bridge-operations"]));
  assert.ok(tool.metadata.resources.includes("c64://memory/map"));
  assert.ok(!tool.metadata.resources.some((uri) => uri.startsWith("c64://specs/")));
});

test("c64_input.write_text injects PETSCII bytes via the shared keyboard queue (C64U)", async () => {
  const { ctx, writes } = createInputContext({ platformId: "c64u" });
  const result = await toolRegistry.invoke("c64_input", {
    op: "write_text",
    text: "HELLO{RETURN}",
  }, ctx);
  assert.equal(result.isError, undefined);
  const inject = writes.find((w) => w.kind === "kbd_queue");
  assert.ok(inject, "expected injectKeyboardQueue to be called");
  // HELLO + carriage return (13)
  assert.equal(inject.bytes.length, 6);
  assert.equal(inject.bytes[5], 13);
});

test("c64_input.write_text works the same way under VICE", async () => {
  const { ctx, writes } = createInputContext({ platformId: "vice" });
  const result = await toolRegistry.invoke("c64_input", {
    op: "write_text",
    text: "RUN{RETURN}",
  }, ctx);
  assert.equal(result.isError, undefined);
  const inject = writes.find((w) => w.kind === "kbd_queue");
  assert.ok(inject);
  assert.equal(inject.bytes.length, 4);
});

test("c64_input.write_text takes a doubly escaped newline as RETURN", async () => {
  const { ctx, writes } = createInputContext({ platformId: "vice" });
  const result = await toolRegistry.invoke("c64_input", { op: "write_text", text: "RUN\\nA\\r\\nB\nC{$5C}" }, ctx);
  assert.equal(result.isError, undefined);
  const inject = writes.find((w) => w.kind === "kbd_queue");
  assert.deepEqual(Array.from(inject.bytes), [0x52, 0x55, 0x4e, 13, 0x41, 13, 0x42, 13, 0x43, 0x5c]);
});

test("c64_input.write_text expands numeric PETSCII tokens", async () => {
  const { ctx, writes } = createInputContext({ platformId: "c64u" });
  const result = await toolRegistry.invoke("c64_input", {
    op: "write_text",
    text: "A{$1D}{29}{down}",
  }, ctx);

  assert.equal(result.isError, undefined);
  const inject = writes.find((w) => w.kind === "kbd_queue");
  assert.ok(inject);
  assert.deepEqual(Array.from(inject.bytes), [65, 29, 29, 17]);
});

test("c64_input.write_text types SHIFT letters by their code only, and says so for a text in both cases", async () => {
  const { ctx, writes } = createInputContext({ platformId: "vice" });
  const write = async (text) => (await toolRegistry.invoke("c64_input", { op: "write_text", text }, ctx)).content[0].text;
  assert.match(await write("Dear C64,"), /typed without SHIFT; \{\$C1\} to \{\$DA\}/);
  assert.equal(await write("{$C4}ear {CLR}c64\\n"), "Sent 10 character(s) to keyboard buffer.");
  assert.equal(await write("DEAR"), "Sent 4 character(s) to keyboard buffer.");
  assert.deepEqual([...writes.filter(({ kind }) => kind === "kbd_queue").at(-2).bytes].slice(0, 5), [0xc4, 0x45, 0x41, 0x52, 0x20]);
});

test("c64_input.write_text sends lowercase letters as PETSCII letters so BASIC accepts them", async () => {
  // On an Ultimate 64, typing ASCII "print 1+2" produced ?SYNTAX ERROR because
  // $61-$7A are shifted graphics characters in PETSCII.
  const { ctx, writes } = createInputContext({ platformId: "c64u" });
  const result = await toolRegistry.invoke("c64_input", {
    op: "write_text",
    text: "print \"hi\"{return}",
  }, ctx);
  assert.equal(result.isError, undefined);
  const inject = writes.find((w) => w.kind === "kbd_queue");
  assert.equal(String.fromCharCode(...inject.bytes), 'PRINT "HI"\r');
});

test("c64_input.write_text rejects unknown and malformed tokens and lists the valid ones, sending nothing", async () => {
  for (const text of ["{12AB}", "{$1G}", "{256}", "ab{unknown}"]) {
    const { ctx, writes } = createInputContext({ platformId: "c64u" });
    const result = await toolRegistry.invoke("c64_input", { op: "write_text", text }, ctx);
    assert.equal(result.isError, true, text);
    assert.equal(result.metadata?.error?.kind, "validation", text);
    assert.match(result.content[0].text, /Unknown token \{/);
    assert.match(result.content[0].text, /\{RETURN\}/);
    assert.equal(writes.find((w) => w.kind === "kbd_queue"), undefined, text);
  }
  const { ctx } = createInputContext({ platformId: "c64u" });
  const positioned = await toolRegistry.invoke("c64_input", { op: "write_text", text: "ab{unknown}" }, ctx);
  assert.match(positioned.content[0].text, /position 3/);
});

test("c64_input.write_text rejects characters without a PETSCII mapping, naming character and position", async () => {
  const { ctx, writes } = createInputContext({ platformId: "c64u" });
  const result = await toolRegistry.invoke("c64_input", { op: "write_text", text: "ok \u20ac" }, ctx);
  assert.equal(result.isError, true);
  assert.equal(result.metadata?.error?.kind, "validation");
  assert.match(result.content[0].text, /'\u20ac' \(U\+20AC\) at position 4/);
  assert.equal(writes.find((w) => w.kind === "kbd_queue"), undefined);
  const tab = await toolRegistry.invoke("c64_input", { op: "write_text", text: "a\tb" }, ctx);
  assert.equal(tab.isError, true);
});

test("c64_input.write_text maps newlines to RETURN", async () => {
  const { ctx, writes } = createInputContext({ platformId: "c64u" });
  const result = await toolRegistry.invoke("c64_input", { op: "write_text", text: "10 end\r\nrun\n" }, ctx);
  assert.equal(result.isError, undefined);
  const inject = writes.find((w) => w.kind === "kbd_queue");
  assert.equal(String.fromCharCode(...inject.bytes), "10 END\rRUN\r");
});

test("c64_input.key description does not claim to hold a key", async () => {
  const { keyArgsSchema } = await import("../src/tools/input.js");
  assert.ok(keyArgsSchema.jsonSchema.description.length > 0);
  assert.ok(!/hold/i.test(keyArgsSchema.jsonSchema.description));
});

test("c64_input.key sends a lowercase letter as the PETSCII letter", async () => {
  const { ctx, writes } = createInputContext({ platformId: "c64u" });
  const result = await toolRegistry.invoke("c64_input", { op: "key", key: "y" }, ctx);
  assert.equal(result.isError, undefined);
  const inject = writes.find((w) => w.kind === "kbd_queue");
  assert.deepEqual(Array.from(inject.bytes), [0x59]);
});

test("c64_input.key sends single-byte injections for token names", async () => {
  const { ctx, writes } = createInputContext({ platformId: "c64u" });
  const result = await toolRegistry.invoke("c64_input", {
    op: "key",
    key: "F1",
    count: 2,
  }, ctx);
  assert.equal(result.isError, undefined);
  const injects = writes.filter((w) => w.kind === "kbd_queue");
  assert.equal(injects.length, 1, "MEDIA-14: presses without a pause go out as one injection");
  assert.deepEqual([...injects[0].bytes], [133, 133], "F1 PETSCII = 133, twice");
  assert.equal(result.metadata?.presses, 2);
});

test("c64_input.key with durationMs keeps one injection per press", async () => {
  const { ctx, writes } = createInputContext({ platformId: "c64u" });
  const result = await toolRegistry.invoke("c64_input", { op: "key", key: "F1", count: 2, durationMs: 1 }, ctx);
  assert.equal(result.isError, undefined);
  const injects = writes.filter((w) => w.kind === "kbd_queue");
  assert.equal(injects.length, 2);
  for (const inject of injects) assert.deepEqual([...inject.bytes], [133]);
});

test("c64_input.key accepts single printable characters and reports duration metadata", async () => {
  const { ctx, writes } = createInputContext({ platformId: "vice" });
  const result = await toolRegistry.invoke("c64_input", {
    op: "key",
    key: "A",
    durationMs: 1,
  }, ctx);

  assert.equal(result.isError, undefined);
  assert.equal(result.metadata?.durationMs, 1);
  const inject = writes.find((w) => w.kind === "kbd_queue");
  assert.ok(inject);
  assert.deepEqual(Array.from(inject.bytes), [65]);
});

test("HARD01-014 c64_input.joystick uses native REST input on c64u and Joyport Set on vice", async () => {
  const { ctx: c64uCtx, inputBatches } = createInputContext({ platformId: "c64u" });
  const c64uResult = await toolRegistry.invoke("c64_input", {
    op: "joystick", port: 2, controls: ["right", "fire2"], action: "press",
  }, c64uCtx);
  assert.equal(c64uResult.isError, undefined);
  assert.deepEqual(inputBatches, [{ events: [{ kind: "joystick", port: 2, inputs: ["right", "fire2"], transition: "press" }] }]);

  const { ctx: viceCtx, writes } = createInputContext({ platformId: "vice" });
  const result = await toolRegistry.invoke("c64_input", {
    op: "joystick", port: 2, controls: ["right"], action: "press",
  }, viceCtx);
  assert.equal(result.isError, undefined);
  assert.deepEqual(writes.find((w) => w.kind === "vice_joyport_set"), { kind: "vice_joyport_set", port: 2, activeLowMask: 0xF7 });
});

test("c64_input.joystick maps an empty C64U release to the REST release_all event", async () => {
  const { ctx, inputBatches } = createInputContext({ platformId: "c64u" });
  const result = await toolRegistry.invoke("c64_input", {
    op: "joystick", port: 1, controls: [], action: "release",
  }, ctx);
  assert.equal(result.isError, undefined);
  assert.deepEqual(inputBatches, [{ events: [{ kind: "release_all" }] }]);
});

test("c64_input keyboard, release_all, and state expose Ultimate REST input", async () => {
  const { ctx, inputBatches } = createInputContext({ platformId: "c64u" });
  const keyboard = await toolRegistry.invoke("c64_input", {
    op: "keyboard", inputs: ["left_shift", "a"], transition: "tap",
  }, ctx);
  assert.equal(keyboard.isError, undefined);
  const release = await toolRegistry.invoke("c64_input", { op: "release_all" }, ctx);
  assert.equal(release.isError, undefined);
  const state = await toolRegistry.invoke("c64_input", { op: "state" }, ctx);
  assert.equal(state.isError, undefined);
  assert.deepEqual(inputBatches, [
    { events: [{ kind: "keyboard", inputs: ["left_shift", "a"], transition: "tap" }] },
    { events: [{ kind: "release_all" }] },
  ]);
  assert.deepEqual(state.structuredContent?.data.keyboard.inputs, ["left_shift"]);
});

test("c64_input gives fallback guidance when native input is absent", async () => {
  const { ctx } = createInputContext({ recorder: { nativeInputUnavailable: true } });
  const result = await toolRegistry.invoke("c64_input", {
    op: "keyboard", inputs: ["f1"], transition: "tap",
  }, ctx);
  assert.equal(result.isError, true);
  assert.equal(result.metadata?.error?.kind, "execution");
  assert.equal(result.metadata?.error?.code, "native_input_unavailable");
  assert.equal(result.metadata?.error?.details?.fallback, "key_or_write_text");
});

test("c64_input.joystick supports release and tap actions on vice", async () => {
  const { ctx, writes } = createInputContext({ platformId: "vice" });
  const releaseResult = await toolRegistry.invoke("c64_input", {
    op: "joystick", port: 1, controls: [], action: "release",
  }, ctx);
  const tapResult = await toolRegistry.invoke("c64_input", {
    op: "joystick", port: 2, controls: ["up", "fire"], action: "tap", durationMs: 10,
  }, ctx);

  assert.equal(releaseResult.isError, undefined);
  assert.equal(tapResult.isError, undefined);
  assert.deepEqual(writes, [
    { kind: "vice_joystick_release", port: 1, activeLowMask: 0x00 },
    { kind: "vice_joystick_tap", port: 2, activeLowMask: 0xEE, durationMs: 10 },
  ]);
  assert.match(tapResult.content[0].text, /up, fire for 1 PAL frame \(20 ms on the C64\)/);
  for (const [interrupted, text] of [["jam", /JAM opcode/], ["checkpoint", /checkpoint stopped the CPU.*still stopped/]]) {
    const { ctx: other } = createInputContext({ platformId: "vice", recorder: { hold: { frames: 3, heldMs: 60, standard: "PAL", interrupted } } });
    const early = await toolRegistry.invoke("c64_input", { op: "joystick", port: 2, controls: ["fire"], action: "tap" }, other);
    assert.match(early.content[0].text, /for 3 PAL frames/);
    assert.match(early.content[0].text, text);
  }
});

test("c64_input.joystick on vice names the controls that stay held", async () => {
  const { ctx, writes } = createInputContext({ platformId: "vice", recorder: { afterRelease: 0xf7, hold: { frames: 4, heldMs: 80, standard: "PAL", held: 0xf7 } } });
  const joystick = async (controls, action) => {
    const { content, structuredContent } = await toolRegistry.invoke("c64_input", { op: "joystick", port: 2, controls, action }, ctx);
    return [content[0].text, structuredContent.data.held];
  };
  assert.deepEqual(await joystick(["fire"], "tap"), ["Joystick port 2 tapped: fire for 4 PAL frames (80 ms on the C64). Still held: right.", ["right"]]);
  assert.deepEqual(await joystick(["fire"], "release"), ["Joystick port 2 released: fire. Still held: right.", ["right"]]);
  assert.deepEqual(writes.at(-1), { kind: "vice_joystick_release", port: 2, activeLowMask: 0xef });
});

test("c64_input.write_text rejects unrecognised key tokens cleanly", async () => {
  const { ctx } = createInputContext({ platformId: "vice" });
  const result = await toolRegistry.invoke("c64_input", {
    op: "key", key: "WHATEVER",
  }, ctx);
  assert.equal(result.isError, true);
});

test("c64_input.key rejects C128-only key names", async () => {
  const { ctx } = createInputContext({ platformId: "c64u" });
  for (const key of ["FLASH_OFF", "FLASH_ON", "ESCAPE", "TAB"]) {
    const result = await toolRegistry.invoke("c64_input", { op: "key", key }, ctx);
    assert.equal(result.isError, true, key);
  }
});

test("HARD03-032 c64_input.joystick tap on c64u holds press for durationMs and then releases", async () => {
  const { ctx, inputBatches } = createInputContext({ platformId: "c64u" });
  const sent = [];
  const base = ctx.client.sendInputEvents.bind(ctx.client);
  ctx.client.sendInputEvents = async (batch) => {
    sent.push({ at: Date.now(), batch });
    return base(batch);
  };
  const result = await toolRegistry.invoke("c64_input", {
    op: "joystick", port: 2, controls: ["fire2"], action: "tap", durationMs: 150,
  }, ctx);

  assert.equal(result.isError, undefined);
  assert.deepEqual(
    sent.map((entry) => entry.batch.events[0].transition),
    ["press", "release"],
  );
  assert.deepEqual(inputBatches[0], { events: [{ kind: "joystick", port: 2, inputs: ["fire2"], transition: "press" }] });
  assert.deepEqual(inputBatches[1], { events: [{ kind: "joystick", port: 2, inputs: ["fire2"], transition: "release" }] });
  assert.ok(sent[1].at - sent[0].at >= 140, `held for ${sent[1].at - sent[0].at} ms`);
});

test("native joystick tap releases the original backend after a backend switch", async () => {
  const { ctx, inputBatches } = createInputContext();
  const original = await ctx.client.pinFacade();
  let active = original;
  ctx.client.pinFacade = async () => active;
  const send = original.sendInputEvents;
  original.sendInputEvents = async (batch) => {
    const result = await send(batch);
    active = { type: "vice", async sendInputEvents() { throw new Error("release reached VICE"); } };
    return result;
  };

  const result = await toolRegistry.invoke("c64_input", {
    op: "joystick", port: 2, controls: ["fire"], action: "tap", durationMs: 10,
  }, ctx);

  assert.equal(result.isError, undefined);
  assert.deepEqual(inputBatches.map((batch) => batch.events[0].transition), ["press", "release"]);
});

test("native joystick taps keep overlapping input changes behind their release", async () => {
  for (const action of ["tap", "press", "release", "release_all"]) {
    const { ctx, inputBatches } = createInputContext();
    let acknowledgePress;
    let pressSent;
    const firstPress = new Promise((resolve) => { pressSent = resolve; });
    const acknowledgement = new Promise((resolve) => { acknowledgePress = resolve; });
    const send = ctx.client.sendInputEvents.bind(ctx.client);
    ctx.client.sendInputEvents = async (batch) => {
      const result = await send(batch);
      if (inputBatches.length === 1) {
        pressSent();
        await acknowledgement;
      }
      return result;
    };
    const first = toolRegistry.invoke("c64_input", {
      op: "joystick", port: 2, controls: ["fire"], action: "tap", durationMs: 10,
    }, ctx);
    await firstPress;
    const second = toolRegistry.invoke("c64_input", action === "release_all" ? { op: action } : {
      op: "joystick", port: 2, controls: ["fire"], action, durationMs: 10,
    }, ctx);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(inputBatches.length, 1, `${action} must wait until the tap releases`);
    acknowledgePress();
    const results = await Promise.all([first, second]);
    assert.ok(results.every((result) => result.isError === undefined));
    assert.deepEqual(inputBatches.slice(0, 2).map((batch) => batch.events[0].transition), ["press", "release"]);
    assert.equal(inputBatches[2].events[0].kind, action === "release_all" ? "release_all" : "joystick");
  }
});

test("native joystick tap releases after a lost press response and preserves the primary error", async () => {
  for (const releaseFails of [false, true]) {
    const { ctx } = createInputContext();
    let held = false;
    const transitions = [];
    ctx.client.sendInputEvents = async (batch) => {
      const transition = batch.events[0].transition;
      transitions.push(transition);
      if (transition === "press") {
        held = true;
        throw new Error("press response lost");
      }
      if (releaseFails) throw new Error("cleanup failed");
      held = false;
      return {};
    };
    const result = await toolRegistry.invoke("c64_input", {
      op: "joystick", port: 2, controls: ["fire"], action: "tap", durationMs: 10,
    }, ctx);
    assert.equal(result.isError, true);
    assert.deepEqual(transitions, ["press", "release"]);
    assert.equal(held, releaseFails);
    assert.match(result.content[0].text, /press response lost/);
    assert.equal(/cleanup failed/.test(result.content[0].text), false);
  }
});

test("HARD03-029 c64_input.write_text reports a feed stopped at a checkpoint as not typed", async () => {
  const { ctx } = createInputContext({ platformId: "vice" });
  ctx.client.injectKeyboardQueue = async () => ({ delivered: 3, status: "stopped", pending: 5, stoppedAt: 0x0810 });
  const result = await toolRegistry.invoke("c64_input", { op: "write_text", text: "HELLO WORLD" }, ctx);

  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent?.data?.success, false);
  assert.equal(result.structuredContent?.data?.status, "stopped");
  assert.equal(result.structuredContent?.data?.pending, 5);
  assert.equal(result.structuredContent?.data?.stoppedAt, 0x0810);
  const text = String(result.content?.[0]?.text ?? "");
  assert.match(text, /stopped/);
  assert.match(text, /\$0810/);
  assert.equal(/Sent 11 character/.test(text), false, text);
});

test("HARD03-029 c64_input.write_text reports a queued feed as held, not typed", async () => {
  const { ctx } = createInputContext({ platformId: "vice" });
  ctx.client.injectKeyboardQueue = async () => ({ delivered: 0, status: "queued", pending: 11 });
  const result = await toolRegistry.invoke("c64_input", { op: "write_text", text: "HELLO WORLD" }, ctx);

  assert.equal(result.structuredContent?.data?.status, "queued");
  assert.equal(result.structuredContent?.data?.pending, 11);
  assert.equal(result.structuredContent?.data?.stoppedAt, null);
  assert.match(String(result.content?.[0]?.text ?? ""), /queued|held/);
});

test("HARD03-029 c64_input.key stops at a checkpoint and does not press the remaining keys", async () => {
  const { ctx } = createInputContext({ platformId: "vice" });
  const calls = [];
  ctx.client.injectKeyboardQueue = async (bytes) => {
    calls.push(Array.from(bytes));
    return { delivered: 1, status: "stopped", pending: 0, stoppedAt: 0x0900 };
  };
  const result = await toolRegistry.invoke("c64_input", { op: "key", key: "a", count: 3 }, ctx);

  assert.equal(calls.length, 1);
  assert.equal(result.structuredContent?.data?.success, false);
  assert.equal(result.structuredContent?.data?.status, "stopped");
  assert.equal(result.structuredContent?.data?.stoppedAt, 0x0900);
  assert.equal(/^Pressed/.test(String(result.content?.[0]?.text ?? "")), false);
});

test("HARD03-029 c64_input.key reports success when every feed drained", async () => {
  const { ctx } = createInputContext({ platformId: "vice" });
  ctx.client.injectKeyboardQueue = async () => ({ delivered: 1, status: "drained", pending: 0 });
  const result = await toolRegistry.invoke("c64_input", { op: "key", key: "a", count: 2 }, ctx);

  assert.equal(result.isError, undefined);
  assert.equal(result.structuredContent?.data?.success, true);
  assert.equal(result.structuredContent?.data?.status, "drained");
});

test("c64_input.key takes SPACE and a name in braces, and lists the valid names for an unknown one", async () => {
  const { ctx } = createInputContext({ platformId: "vice" });
  const sent = [];
  ctx.client.injectKeyboardQueue = async (bytes) => { sent.push(...bytes); return { delivered: bytes.length, status: "drained", pending: 0 }; };
  for (const key of ["SPACE", " ", "{right}", "right", "enter", "{F1}", "{"]) {
    const result = await toolRegistry.invoke("c64_input", { op: "key", key }, ctx);
    assert.notEqual(result.isError, true, JSON.stringify(result.content));
  }
  assert.deepEqual(sent, [0x20, 0x20, 0x1d, 0x1d, 0x0d, 0x85, 0x7b]);
  const unknown = await toolRegistry.invoke("c64_input", { op: "key", key: "ESC" }, ctx);
  assert.match(unknown.content[0].text, /Unrecognised key: ESC\. Use a single character \(" " or SPACE for the space bar\) or a token name: .*\{RETURN\}/);
});
