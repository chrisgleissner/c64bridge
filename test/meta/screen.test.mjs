import test from "#test/runner";
import assert from "#test/assert";
import { metaModule } from "../../src/tools/meta/index.js";
import { toolRegistry } from "../../src/tools/registry/index.js";
import { createLogger, tmpPath } from "./helpers.mjs";
import fs from "node:fs/promises";

function createSprite(fillFn) {
  const bytes = new Uint8Array(63);
  const setPixel = (x, y) => {
    if (x < 0 || x > 23 || y < 0 || y > 20) return;
    const byteIndex = Math.floor(x / 8);
    const bitIndex = 7 - (x % 8);
    const index = (y * 3) + byteIndex;
    bytes[index] |= (1 << bitIndex);
  };
  for (let y = 0; y < 21; y += 1) {
    for (let x = 0; x < 24; x += 1) {
      if (fillFn(x, y)) setPixel(x, y);
    }
  }
  return bytes;
}

test("wait_for_screen_text resolves when pattern appears", async () => {
  let calls = 0;
  const ctx = {
    client: {
      async readScreen() { calls += 1; return calls < 2 ? "booting..." : "READY."; },
    },
    logger: createLogger(),
  };
  const res = await metaModule.invoke("wait_for_screen_text", { pattern: "READY.", timeoutMs: 500, intervalMs: 20 }, ctx);
  assert.equal(res.metadata?.success, true);
  const body = res.structuredContent?.data;
  assert.equal(body?.matched, true);
  assert.ok(body?.elapsedMs >= 0);
});

test("a timeout names the text and shows the screen, directly and inside a batch", async () => {
  const screen = ["", "?SYNTAX  ERROR   ", "READY.", ...Array(22).fill(" ".repeat(40))].join("\n");
  const platform = { id: "c64u", features: [], limitedFeatures: [] };
  const ctx = { client: { readScreen: async () => screen }, logger: createLogger(), rag: {}, platform, setPlatform: () => platform };
  const args = { op: "wait_for_text", pattern: "NEVER", timeoutMs: 30, intervalMs: 20 };
  const expected = 'Text "NEVER" did not appear within 30 ms. Screen (without blank rows):\n?SYNTAX  ERROR\nREADY.';
  const direct = await toolRegistry.invoke("c64_memory", args, ctx);
  assert.equal(direct.isError, true);
  assert.equal(direct.content[0].text, expected);
  assert.equal(direct.metadata.error.details.screen, screen);
  const batch = await toolRegistry.invoke("c64_batch", { commands: [{ tool: "c64_memory", args }] }, ctx);
  assert.equal(batch.structuredContent.data.results[0].error, expected);

  const regex = await toolRegistry.invoke("c64_memory", { ...args, pattern: "a|b", isRegex: true }, { ...ctx, client: { readScreen: async () => " \n " } });
  assert.equal(regex.content[0].text, "No match for /a|b/ appeared within 30 ms. The screen was blank.");
});

test("wait_for_screen_text fails on timeout", async () => {
  const ctx = {
    client: { async readScreen() { return "never"; } },
    logger: createLogger(),
  };
  const res = await metaModule.invoke("wait_for_screen_text", { pattern: "READY.", timeoutMs: 50, intervalMs: 20 }, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
});

test("extract_sprites_from_ram finds sprites and writes files", async () => {
  const spriteA = createSprite((x, y) => x === y || x === (23 - y));
  const spriteB = createSprite((x, y) => y >= 8 && y <= 12 && x >= 4 && x <= 19);
  const stride = 64;
  const blob = new Uint8Array(stride * 2);
  blob.set(spriteA, 0);
  blob.set(spriteB, stride);
  const hex = Buffer.from(blob).toString("hex").toUpperCase();

  let pauseCalls = 0;
  let resumeCalls = 0;
  let readCalls = 0;

  const out = tmpPath("sprites", "out");
  await fs.rm(out.dir, { recursive: true, force: true });

  const ctx = {
    platform: { id: "c64u" },
    client: {
      async pause() { pauseCalls += 1; return { success: true }; },
      async resume() { resumeCalls += 1; return { success: true }; },
      async readMemory(address, length) {
        readCalls += 1;
        assert.equal(address, "$2000");
        assert.equal(length, String(blob.length));
        return { success: true, data: `$${hex}` };
      },
    },
    logger: createLogger(),
  };

  const result = await metaModule.invoke("extract_sprites_from_ram", {
    address: "$2000",
    length: blob.length,
    stride,
    maxSprites: 4,
    outputDir: out.dir,
  }, ctx);

  assert.equal(result.metadata?.success, true);
  assert.equal(readCalls, 1);
  assert.equal(pauseCalls, 1);
  assert.equal(resumeCalls, 1);

  const payload = result.structuredContent?.data;
  assert.ok(Array.isArray(payload?.sprites));
  assert.equal(payload?.sprites.length, 2);
  const [first, second] = payload.sprites;
  assert.ok(first.boundingBox);
  assert.ok(second.boundingBox);
  assert.ok(first.totalSetBits > 0);
  assert.equal(payload.outputFiles.length, 2);
  for (const file of payload.outputFiles) {
    await fs.access(file.path);
  }
});

test("extract_sprites_from_ram surfaces firmware failures", async () => {
  let pauseCalls = 0;
  let resumeCalls = 0;
  const ctx = {
    platform: { id: "c64u" },
    client: {
      async pause() { pauseCalls += 1; return { success: true }; },
      async resume() { resumeCalls += 1; return { success: true }; },
      async readMemory() { return { success: false, details: { reason: "boom" } }; },
    },
    logger: createLogger(),
  };

  const result = await metaModule.invoke("extract_sprites_from_ram", {
    address: "$2000",
    length: 256,
    stride: 64,
  }, ctx);

  assert.equal(result.isError, true);
  assert.equal(result.metadata?.error?.kind, "execution");
  assert.equal(pauseCalls, 1);
  assert.equal(resumeCalls, 1);
});

test("rip_charset_from_ram extracts charset from specific address", async () => {
  // Create a mock charset with some variation
  const charset = new Uint8Array(2048);
  // Fill with pattern that looks like character data
  for (let charIndex = 0; charIndex < 256; charIndex += 1) {
    const offset = charIndex * 8;
    // Create varied patterns for first 128 chars
    if (charIndex < 128) {
      charset[offset] = charIndex % 256;
      charset[offset + 1] = (charIndex * 2) % 256;
      charset[offset + 2] = (charIndex * 3) % 256;
      charset[offset + 3] = 0xFF;
      charset[offset + 4] = (charIndex * 4) % 256;
      charset[offset + 5] = (charIndex * 5) % 256;
      charset[offset + 6] = (charIndex * 6) % 256;
      charset[offset + 7] = 0x00;
    }
  }
  const hex = Buffer.from(charset).toString("hex").toUpperCase();

  let pauseCalls = 0;
  let resumeCalls = 0;
  let readCalls = 0;

  const out = tmpPath("charset", "out");
  await fs.rm(out.dir, { recursive: true, force: true });
  const outputPath = `${out.dir}/charset.bin`;

  const ctx = {
    platform: { id: "c64u" },
    client: {
      async pause() { pauseCalls += 1; return { success: true }; },
      async resume() { resumeCalls += 1; return { success: true }; },
      async readMemory(address, length) {
        readCalls += 1;
        assert.equal(address, "$3000");
        assert.equal(length, "2048");
        return { success: true, data: `$${hex}` };
      },
    },
    logger: createLogger(),
  };

  const result = await metaModule.invoke("rip_charset_from_ram", {
    address: "$3000",
    outputPath,
  }, ctx);

  assert.equal(result.metadata?.success, true);
  assert.equal(readCalls, 1);
  assert.equal(pauseCalls, 1);
  assert.equal(resumeCalls, 1);

  const payload = result.structuredContent?.data;
  assert.equal(payload?.found, true);
  assert.ok(payload?.charset);
  assert.equal(payload?.charset.address, "$3000");
  assert.equal(payload?.charset.sizeBytes, 2048);
  assert.ok(payload?.charset.nonEmptyChars > 0);
  assert.ok(payload?.outputFile);
  assert.equal(payload?.outputFile.path, outputPath);

  // Verify file was written
  await fs.access(outputPath);
  const written = await fs.readFile(outputPath);
  assert.equal(written.length, 2048);
});

test("rip_charset_from_ram reports not found when no valid charset", async () => {
  // Create mostly empty data
  const emptyData = new Uint8Array(2048);
  const hex = Buffer.from(emptyData).toString("hex").toUpperCase();

  let pauseCalls = 0;
  let resumeCalls = 0;

  const ctx = {
    platform: { id: "c64u" },
    client: {
      async pause() { pauseCalls += 1; return { success: true }; },
      async resume() { resumeCalls += 1; return { success: true }; },
      async readMemory() {
        return { success: true, data: `$${hex}` };
      },
    },
    logger: createLogger(),
  };

  const result = await metaModule.invoke("rip_charset_from_ram", {
    address: "$2000",
  }, ctx);

  assert.equal(result.metadata?.success, true);
  assert.equal(pauseCalls, 1);
  assert.equal(resumeCalls, 1);

  const payload = result.structuredContent?.data;
  assert.equal(payload?.found, false);
  assert.ok(payload?.message);
});

test("rip_charset_from_ram scans common locations", async () => {
  // Create a mock charset
  const charset = new Uint8Array(2048);
  for (let charIndex = 0; charIndex < 128; charIndex += 1) {
    const offset = charIndex * 8;
    charset[offset] = charIndex % 256;
    charset[offset + 1] = (charIndex * 2) % 256;
    charset[offset + 2] = 0xFF;
    charset[offset + 3] = (charIndex * 3) % 256;
  }
  const hex = Buffer.from(charset).toString("hex").toUpperCase();

  let pauseCalls = 0;
  let resumeCalls = 0;
  let readCalls = 0;

  const ctx = {
    platform: { id: "c64u" },
    client: {
      async pause() { pauseCalls += 1; return { success: true }; },
      async resume() { resumeCalls += 1; return { success: true }; },
      async readMemory(address, length) {
        readCalls += 1;
        // Return valid charset data for $3000, empty for others
        if (address === "$3000") {
          return { success: true, data: `$${hex}` };
        }
        const empty = Buffer.alloc(2048).toString("hex").toUpperCase();
        return { success: true, data: `$${empty}` };
      },
    },
    logger: createLogger(),
  };

  const result = await metaModule.invoke("rip_charset_from_ram", {
    scanRange: "common",
  }, ctx);

  assert.equal(result.metadata?.success, true);
  assert.equal(pauseCalls, 1);
  assert.equal(resumeCalls, 1);
  // HARD06 META-13: $D018 and $DD00 (active charset), then $3800 $3000 $2800 $2000 $0800; no block read overlaps $D000-$DFFF
  assert.equal(readCalls, 7);

  const payload = result.structuredContent?.data;
  assert.equal(payload?.found, true);
  assert.ok(payload?.charset);
  assert.ok(payload?.candidates >= 1);
});

function screenCtx(screenText, counter) {
  return {
    client: { async readScreen() { if (counter) counter.reads += 1; return screenText; } },
    logger: createLogger(),
  };
}

test("wait_for_screen_text rejects catastrophic, backreference, oversized and invalid patterns without reading the screen", async () => {
  const bun = typeof globalThis.Bun !== "undefined";
  const bad = [...(bun ? ["(a+)+$", "(a*)*b", "(x+y?){2,}", "(a|b+)*c", "(a)\\1", "(?<n>a)\\k<n>"] : []), "a".repeat(201), "(unclosed"];
  for (const pattern of bad) {
    const counter = { reads: 0 };
    const res = await metaModule.invoke("wait_for_screen_text", { pattern, isRegex: true, timeoutMs: 100, intervalMs: 20 }, screenCtx("A".repeat(1000), counter));
    assert.equal(res.isError, true, pattern);
    assert.equal(res.metadata?.error?.kind, "validation", pattern);
    assert.equal(counter.reads, 0, pattern);
  }
});

test("wait_for_screen_text runs backreference patterns on Node", async () => {
  if (typeof globalThis.Bun !== "undefined") return;
  const res = await metaModule.invoke("wait_for_screen_text", { pattern: "(a)\\1", isRegex: true, timeoutMs: 100, intervalMs: 20 }, screenCtx("xaay"));
  assert.equal(res.isError, undefined);
  assert.equal(res.structuredContent?.data?.match?.text, "aa");
});

test("wait_for_screen_text stops a catastrophic pattern with the timeout error", async () => {
  if (typeof globalThis.Bun !== "undefined") return;
  const started = Date.now();
  const res = await metaModule.invoke("wait_for_screen_text", { pattern: "^(a+)+$", isRegex: true, timeoutMs: 1000 }, screenCtx("a".repeat(40) + "!"));
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /\^\(a\+\)\+\$.*250 ms/);
  assert.ok(Date.now() - started < 1500);
  const second = await metaModule.invoke("wait_for_screen_text", { pattern: "x", timeoutMs: 100 }, screenCtx("x"));
  assert.equal(second.metadata?.success, true);
});

test("wait_for_screen_text accepts ordinary regular expressions and literal text that looks like a regex", async () => {
  const ok = await metaModule.invoke("wait_for_screen_text", { pattern: "(?:RE|AD)+Y\\.?$", isRegex: true, timeoutMs: 100, intervalMs: 20 }, screenCtx("READY."));
  assert.equal(ok.isError, undefined);
  const literal = await metaModule.invoke("wait_for_screen_text", { pattern: "(a+)+", timeoutMs: 100, intervalMs: 20 }, screenCtx("x (a+)+ y"));
  assert.equal(literal.isError, undefined);
});

test("wait_for_screen_text bounds timeoutMs and intervalMs", async () => {
  const tooLong = await metaModule.invoke("wait_for_screen_text", { pattern: "x", timeoutMs: 120001 }, screenCtx("x"));
  assert.equal(tooLong.metadata?.error?.kind, "validation");
  const tooFast = await metaModule.invoke("wait_for_screen_text", { pattern: "x", intervalMs: 19 }, screenCtx("x"));
  assert.equal(tooFast.metadata?.error?.kind, "validation");
});

test("wait_for_screen_text clamps intervalMs above 5000 and warns", async () => {
  const timedOut = await metaModule.invoke("wait_for_screen_text", { pattern: "yes", timeoutMs: 150, intervalMs: 9000 }, screenCtx("never"));
  assert.equal(timedOut.metadata?.error?.kind, "execution");
  assert.match(timedOut.metadata?.error?.details?.warnings?.[0] ?? "", /9000.*5000/);
  const matched = await metaModule.invoke("wait_for_screen_text", { pattern: "yes", timeoutMs: 150, intervalMs: 9000 }, screenCtx("yes"));
  assert.match(matched.structuredContent?.data?.warnings?.[0] ?? "", /9000.*5000/);
});

test("wait_for_screen_text timeout result includes the last screen text", async () => {
  const res = await metaModule.invoke("wait_for_screen_text", { pattern: "READY.", timeoutMs: 60, intervalMs: 20 }, screenCtx("LOADING..."));
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
  assert.equal(res.metadata?.error?.details?.screen, "LOADING...");
});

test("waitForScreenText is exported for reuse and does not throw on timeout", async () => {
  const { waitForScreenText } = await import("../../src/tools/meta/screen.js");
  const timedOut = await waitForScreenText({ async readScreen() { return "abc"; } }, { pattern: "zzz", timeoutMs: 40, intervalMs: 20 });
  assert.equal(timedOut.matched, false);
  assert.equal(timedOut.screen, "abc");
  const hit = await waitForScreenText({ async readScreen() { return "abc"; } }, { pattern: "B", timeoutMs: 40, intervalMs: 20 });
  assert.equal(hit.matched, true);
  assert.equal(hit.match.index, 1);
});

test("wait_for_screen_text rejects overlapping alternation under a quantifier instead of hanging", async () => {
  const bun = typeof globalThis.Bun !== "undefined";
  const screen = "a".repeat(28);
  const ctx = { client: { async readScreen() { return screen; } }, logger: createLogger() };
  for (const pattern of ["(a|a)+c", "(.|.)+X", "(a|aa)+$", "(?:a|[ab])*c"]) {
    const started = Date.now();
    const res = await metaModule.invoke("wait_for_screen_text", { pattern, isRegex: true, timeoutMs: 200, intervalMs: 20 }, ctx);
    if (bun) {
      assert.equal(res.isError, true, pattern);
      assert.equal(res.metadata?.error?.kind, "validation", pattern);
    } else {
      assert.ok(Date.now() - started < 2000, pattern);
      assert.ok(res.isError === undefined || /250 ms/.test(res.content?.[0]?.text ?? ""), pattern);
    }
  }
});

test("wait_for_screen_text still accepts a repeated group of distinct literal alternatives", async () => {
  const ctx = { client: { async readScreen() { return "ABABAB"; } }, logger: createLogger() };
  const res = await metaModule.invoke("wait_for_screen_text", { pattern: "(a|b)+", isRegex: true, timeoutMs: 200, intervalMs: 20 }, ctx);
  assert.equal(res.metadata?.success, true);
  assert.equal(res.structuredContent?.data?.match?.text, "ABABAB");
});

test("screen patterns are limited to three unbounded repeats", async () => {
  const bun = typeof globalThis.Bun !== "undefined";
  const started = Date.now();
  const ctx = { client: { async readScreen() { return "x".repeat(1000); } }, logger: createLogger() };
  const res = await metaModule.invoke("wait_for_screen_text", { pattern: "a*a*a*a*c", isRegex: true, timeoutMs: 200 }, ctx);
  if (bun) {
    assert.equal(res.isError, true);
    assert.equal(res.metadata?.error?.kind, "validation");
  } else {
    assert.ok(Date.now() - started < 2000);
    assert.ok(res.isError === undefined || res.metadata?.error?.kind === "execution");
  }
});

test("createScreenMatcher stops a pattern that the static checks cannot classify", async () => {
  // V8 enforces the vm timeout inside the regular expression engine; Bun does not.
  if (typeof globalThis.Bun !== "undefined") return;
  const { createScreenMatcher } = await import("../../src/tools/meta/screen.js");
  const match = createScreenMatcher(/a*a*a*a*a*a*a*a*c/, 100);
  const started = Date.now();
  assert.throws(() => match("a".repeat(1000)), /longer than 100 ms/);
  assert.ok(Date.now() - started < 2000);
  assert.deepEqual(createScreenMatcher(/b+/)("aabbb"), { index: 2, text: "bbb" });
});

test("wait_for_screen_text returns within timeoutMs even with a long interval", async () => {
  const ctx = { client: { async readScreen() { return "never"; } }, logger: createLogger() };
  const started = Date.now();
  const res = await metaModule.invoke("wait_for_screen_text", { pattern: "READY.", timeoutMs: 150, intervalMs: 5000 }, ctx);
  assert.equal(res.isError, true);
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
});

test("wait_for_screen_text gives up on a stalled screen read at the deadline", async () => {
  const ctx = { client: { readScreen: () => new Promise(() => {}) }, logger: createLogger() };
  const started = Date.now();
  const res = await metaModule.invoke("wait_for_screen_text", { pattern: "READY.", timeoutMs: 150 }, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
});

test("matching a screen does not delay the timers that follow", async () => {
  // Bun 1.3.1 fires the next timers only about once per second after a vm call with a timeout.
  const { createScreenMatcher } = await import("../../src/tools/meta/screen.js");
  const match = createScreenMatcher(/b+/);
  let slowest = 0;
  for (let i = 0; i < 4; i += 1) {
    match("aabbb");
    const started = performance.now();
    await new Promise((resolve) => setTimeout(resolve, 300));
    slowest = Math.max(slowest, performance.now() - started);
  }
  assert.ok(slowest < 700, `a 300 ms timer took ${Math.round(slowest)} ms`);
});

test("wait_for_screen_text matches on a read made just before the deadline", async () => {
  let calls = 0;
  const ctx = { client: { async readScreen() { calls += 1; return calls >= 2 ? "READY." : "x"; } }, logger: createLogger() };
  const res = await metaModule.invoke("wait_for_screen_text", { pattern: "READY.", timeoutMs: 300, intervalMs: 5000 }, ctx);
  assert.equal(res.metadata?.success, true);
});

test("HARD03-008 backtracking-heavy patterns are rejected or finish within 1 s on a full screen", async () => {
  const screen = Array.from({ length: 25 }, () => "a".repeat(39) + "x").join("\n");
  const patterns = ["[^!]*[^!]*[^!]*!", "[\\s\\S]*[\\s\\S]*[\\s\\S]*Z", "[^!]{0,999}".repeat(6) + "!"];
  const ctx = { client: { async readScreen() { return screen; } }, logger: createLogger() };
  for (const pattern of patterns) {
    const started = Date.now();
    const res = await metaModule.invoke("wait_for_screen_text", { pattern, isRegex: true, timeoutMs: 200, intervalMs: 20 }, ctx);
    assert.ok(Date.now() - started < 1000, `${pattern} took ${Date.now() - started} ms`);
    if (typeof globalThis.Bun !== "undefined") {
      assert.equal(res.metadata?.error?.kind, "validation", pattern);
    }
  }
});

test("screen pattern budget rejects optional and nested backtracking on runtimes without interruption", async () => {
  const { assertSafeScreenPattern } = await import("../../src/tools/meta/screen.js");
  const originalBun = globalThis.Bun;
  if (originalBun === undefined) globalThis.Bun = {};
  try {
    for (const pattern of [
      "a?".repeat(27) + "b",
      "((a+))+b",
      "((a|aa))+b",
      "[\\x00-\\uFFFF]*[\\x00-\\uFFFF]*Z",
      "\\u000a*\\u000a*Z",
    ]) {
      assert.throws(() => assertSafeScreenPattern(pattern), /repeat|quantifier|alternatives/i, pattern);
    }
    for (const pattern of ["a??b??c??", "(?:READY|ERROR)?", "([|])+", "R[A-Z]+Y\\.", ".*READY.*"]) {
      assert.doesNotThrow(() => assertSafeScreenPattern(pattern), pattern);
    }
  } finally {
    if (originalBun === undefined) delete globalThis.Bun;
  }
});

test("HARD03-008 simple patterns still work under the stricter budget", async () => {
  const ctx = { client: { async readScreen() { return "READY.\n"; } }, logger: createLogger() };
  for (const pattern of ["READY.", ".*READY.*", "R[A-Z]+Y\\.", "\\d{2,4}|READY\\.?"]) {
    const res = await metaModule.invoke("wait_for_screen_text", { pattern, isRegex: true, timeoutMs: 100, intervalMs: 20 }, ctx);
    assert.equal(res.metadata?.success, true, pattern);
  }
});

test("screen wait cancellation wins over an in-flight matching read", async () => {
  const { waitForScreenText } = await import("../../src/tools/meta/screen.js");
  let deliver;
  const controller = new AbortController();
  const pending = waitForScreenText({ readScreen: () => new Promise((resolve) => { deliver = resolve; }) }, {
    pattern: "READY.", timeoutMs: 1000, signal: controller.signal,
  });
  controller.abort();
  deliver("READY.");
  const result = await pending;
  assert.equal(result.matched, false);
  assert.equal(result.cancelled, true);
});

test("screen wait cancellation releases a stalled read promptly", async () => {
  const { waitForScreenText } = await import("../../src/tools/meta/screen.js");
  const controller = new AbortController();
  const pending = waitForScreenText({ readScreen: () => new Promise(() => {}) }, {
    pattern: "READY.", timeoutMs: 1000, signal: controller.signal,
  });
  controller.abort();
  let timer;
  try {
    const result = await Promise.race([pending, new Promise((resolve) => { timer = setTimeout(() => resolve({ stalled: true }), 250); })]);
    assert.equal(result.stalled, undefined);
    assert.equal(result.cancelled, true);
  } finally { clearTimeout(timer); }
});

test("screen repeat budget counts optional escaped punctuation as repeats", async () => {
  const { assertSafeScreenPattern } = await import("../../src/tools/meta/screen.js");
  const originalBun = globalThis.Bun;
  if (originalBun === undefined) globalThis.Bun = {};
  try {
    for (const atom of ["\\*", "\\+", "\\?", "\\}", "}"]) {
      assert.throws(() => assertSafeScreenPattern(`${atom}?`.repeat(30) + "X"), /repeat/i, atom);
    }
    for (const pattern of ["\\*?\\+?\\??", "a*?b+?c??", "a{1,3}?b{1,3}?c{1,3}?"]) {
      assert.doesNotThrow(() => assertSafeScreenPattern(pattern), pattern);
    }
  } finally {
    if (originalBun === undefined) delete globalThis.Bun;
  }
});

test("HARD06 META-8 regex anchors match at screen row boundaries", async () => {
  const { waitForScreenText } = await import("../../src/tools/meta/screen.js");
  const screen = ["**** BASIC V2 ****", "", "READY.", "RUN", "", "HELLO", "", "READY."].join("\n");
  const client = { readScreen: async () => screen };
  for (const pattern of ["^HELLO$", "^RUN$", "^READY\\.$"]) {
    const result = await waitForScreenText(client, { pattern, isRegex: true, timeoutMs: 100, intervalMs: 20 });
    assert.equal(result.matched, true, pattern);
  }
  const miss = await waitForScreenText(client, { pattern: "^ELLO$", isRegex: true, timeoutMs: 50, intervalMs: 20 });
  assert.equal(miss.matched, false);
});
