import test from "#test/runner";
import assert from "#test/assert";
import { readFileSync } from "node:fs";
import { machineControlModule } from "../src/tools/machineControl.js";
import { resultText } from "../src/mcp/resultText.js";
import { getPlatformStatus, setPlatform } from "../src/platform.js";

function createLogger() {
  return { debug() {}, info() {}, warn() {}, error() {} };
}

function createMockClient(overrides = {}) {
  return {
    async reset() { return { success: true, details: { message: "reset ok" } }; },
    async reboot() { return { success: true, details: { message: "reboot ok" } }; },
    async pause() { return { success: true, details: { message: "paused" } }; },
    async resume() { return { success: true, details: { message: "resumed" } }; },
    async poweroff() { return { success: true, details: { message: "powered off" } }; },
    async powerCycle() { return { success: true, details: { strategy: "tool_menu" } }; },
    async menuButton() { return { success: true, details: { message: "menu toggled" } }; },
    async readMenuScreen() { return Uint8Array.from([0x41, 0x01, 0x42, 0x02]); },
    ...overrides,
  };
}

const platform = (process.env.C64_MODE ?? "").toLowerCase() === "vice" ? "vice" : "c64u";
const isVice = platform === "vice";
const testC64uOnly = isVice ? test.skip : test;

testC64uOnly("read_menu_screen returns the raw matrix as base64 and no rows for a short matrix", async () => {
  const ctx = { client: createMockClient(), logger: createLogger() };
  const res = await machineControlModule.invoke("read_menu_screen", {}, ctx);
  assert.equal(res.isError, undefined);
  assert.equal(res.structuredContent?.data.encoding, "base64");
  assert.equal(res.structuredContent?.data.byteLength, 4);
  assert.equal(res.structuredContent?.data.matrix, "QQFCAg==");
});

testC64uOnly("read_menu_screen decodes a recorded C64U menu into 25 text rows and the selected row", async () => {
  // Fixture recorded from a C64 Ultimate 1.2.1 (test/fixtures/knowledge/menu-screen/manifest.json): ASCII characters, not screen codes.
  const bytes = new Uint8Array(readFileSync(new URL("./fixtures/knowledge/menu-screen/c64u-3811a3e2-main-menu.bin", import.meta.url)));
  const ctx = { client: createMockClient({ async readMenuScreen() { return bytes; } }), logger: createLogger() };
  const res = await machineControlModule.invoke("read_menu_screen", {}, ctx);
  const data = res.structuredContent?.data;
  assert.equal(data.byteLength, 2000);
  assert.equal(data.rows.length, 25);
  assert.ok(data.rows.every((row) => row.length === 40));
  assert.match(data.rows.join("\n"), /Disk File Browser/i);
  assert.equal(data.selectedRow, 3);
  assert.match(data.rows[3], /DISK FILE BROWSER/i);
  // The text holds the rows and the selection, not the matrix.
  const text = resultText(res);
  assert.ok(Buffer.byteLength(text) < 900, `${Buffer.byteLength(text)} bytes`);
  assert.match(text, /^3\|.*DISK FILE BROWSER/im);
  assert.match(text, /^selectedRow: 3$/m);
  assert.doesNotMatch(text, /matrix|base64/);
});

testC64uOnly("read_menu_screen finds the selected row of a recorded U64 menu", async () => {
  const bytes = new Uint8Array(readFileSync(new URL("./fixtures/knowledge/menu-screen/u64-ea0ec543-main-menu.bin", import.meta.url)));
  const ctx = { client: createMockClient({ async readMenuScreen() { return bytes; } }), logger: createLogger() };
  const data = (await machineControlModule.invoke("read_menu_screen", {}, ctx)).structuredContent?.data;
  assert.equal(data.selectedRow, 2);
  assert.match(data.rows[2], /Temp\s+RAM Disk/);
});

testC64uOnly("read_menu_screen returns fallback guidance when no matrix endpoint is available", async () => {
  const ctx = {
    client: createMockClient({ async readMenuScreen() { throw { response: { status: 404 } }; } }),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("read_menu_screen", {}, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
  assert.equal(res.metadata?.error?.code, "native_menu_screen_unavailable");
  assert.equal(res.metadata?.error?.details?.fallback, "rest_configuration_or_manual_menu");
  assert.match(res.content[0].text, /No menu matrix is available/);
});

test("power_cycle delegates to the platform-aware client flow", async () => {
  const res = await machineControlModule.invoke("power_cycle", {}, {
    client: createMockClient(), logger: createLogger(),
  });
  assert.equal(res.metadata?.success, true);
  assert.equal(res.metadata?.details?.strategy, "tool_menu");
});

async function runWithPlatform(target, fn) {
  const original = getPlatformStatus().id;
  try {
    setPlatform(target);
    await fn();
  } finally {
    setPlatform(original);
  }
}

// --- reset_c64 ---

test("reset_c64 succeeds with valid response", async () => {
  const ctx = {
    client: createMockClient(),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("reset_c64", {}, ctx);
  assert.equal(res.content?.[0].type, "text");
  assert.ok(res.content?.[0].text.includes("reset command issued successfully"));
  assert.equal(res.metadata?.success, true);
});

test("reset_c64 handles failure response", async () => {
  const ctx = {
    client: createMockClient({
      async reset() { return { success: false, details: { error: "hardware fault" } }; },
    }),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("reset_c64", {}, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
});

test("reset_c64 handles exception", async () => {
  const ctx = {
    client: createMockClient({
      async reset() { throw new Error("network error"); },
    }),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("reset_c64", {}, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "unknown");
});

test("reset_c64 handles failure with scalar details", async () => {
  const ctx = {
    client: createMockClient({
      async reset() { return { success: false, details: "simple error" }; },
    }),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("reset_c64", {}, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
});

// --- reboot_c64 ---

test("reboot_c64 succeeds with valid response", async () => {
  const ctx = {
    client: createMockClient(),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("reboot_c64", {}, ctx);
  assert.equal(res.content?.[0].type, "text");
  assert.ok(res.content?.[0].text.includes("reboot command issued successfully"));
  assert.equal(res.metadata?.success, true);
});

test("reboot_c64 handles failure response", async () => {
  const ctx = {
    client: createMockClient({
      async reboot() { return { success: false, details: null }; },
    }),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("reboot_c64", {}, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
});

test("reboot_c64 handles exception", async () => {
  const ctx = {
    client: createMockClient({
      async reboot() { throw new Error("connection refused"); },
    }),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("reboot_c64", {}, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "unknown");
});

// --- pause ---

testC64uOnly("pause succeeds with valid response", async () => {
  const ctx = {
    client: createMockClient(),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("pause", {}, ctx);
  assert.equal(res.content?.[0].type, "text");
  assert.ok(res.content?.[0].text.includes("execution paused"));
  assert.equal(res.metadata?.success, true);
});

testC64uOnly("pause handles failure response", async () => {
  const ctx = {
    client: createMockClient({
      async pause() { return { success: false, details: undefined }; },
    }),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("pause", {}, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
});

testC64uOnly("pause handles exception", async () => {
  const ctx = {
    client: createMockClient({
      async pause() { throw new Error("timeout"); },
    }),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("pause", {}, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "unknown");
});

// --- resume ---

testC64uOnly("resume succeeds with valid response", async () => {
  const ctx = {
    client: createMockClient(),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("resume", {}, ctx);
  assert.equal(res.content?.[0].type, "text");
  assert.ok(res.content?.[0].text.includes("execution resumed"));
  assert.equal(res.metadata?.success, true);
});

testC64uOnly("resume handles failure response", async () => {
  const ctx = {
    client: createMockClient({
      async resume() { return { success: false, details: { code: 500 } }; },
    }),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("resume", {}, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
});

testC64uOnly("resume handles exception", async () => {
  const ctx = {
    client: createMockClient({
      async resume() { throw new Error("hardware error"); },
    }),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("resume", {}, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "unknown");
});

// --- poweroff ---

test("poweroff succeeds with valid response", async () => {
  const ctx = {
    client: createMockClient(),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("poweroff", {}, ctx);
  assert.equal(res.content?.[0].type, "text");
  assert.ok(res.content?.[0].text.includes("Power off command acknowledged"));
  assert.equal(res.metadata?.success, true);
});

test("poweroff handles failure response", async () => {
  const ctx = {
    client: createMockClient({
      async poweroff() { return { success: false, details: 123 }; },
    }),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("poweroff", {}, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
});

test("poweroff handles exception", async () => {
  const ctx = {
    client: createMockClient({
      async poweroff() { throw new Error("communication error"); },
    }),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("poweroff", {}, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "unknown");
});

if (isVice) {
  test("poweroff succeeds on vice", () =>
    runWithPlatform("vice", async () => {
      const calls = [];
      const ctx = {
        client: createMockClient({
          async poweroff() {
            calls.push("poweroff");
            return { success: true, details: { shutdown: true } };
          },
        }),
        logger: createLogger(),
      };

      const res = await machineControlModule.invoke("poweroff", {}, ctx);
      assert.equal(res.metadata?.success, true);
      assert.deepEqual(calls, ["poweroff"]);
    }));
}

// --- menu_button ---

testC64uOnly("menu_button succeeds with valid response", async () => {
  const ctx = {
    client: createMockClient(),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("menu_button", {}, ctx);
  assert.equal(res.content?.[0].type, "text");
  assert.ok(res.content?.[0].text.includes("Menu button command sent"));
  assert.equal(res.metadata?.success, true);
});

testC64uOnly("menu_button handles failure response", async () => {
  const ctx = {
    client: createMockClient({
      async menuButton() { return { success: false, details: "disabled" }; },
    }),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("menu_button", {}, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "execution");
});

testC64uOnly("menu_button handles exception", async () => {
  const ctx = {
    client: createMockClient({
      async menuButton() { throw new Error("not available"); },
    }),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("menu_button", {}, ctx);
  assert.equal(res.isError, true);
  assert.equal(res.metadata?.error?.kind, "unknown");
});

if (isVice) {
  test("pause is unsupported on vice", () =>
    runWithPlatform("vice", async () => {
      const ctx = {
        client: createMockClient(),
        logger: createLogger(),
      };

      await assert.rejects(
        () => machineControlModule.invoke("pause", {}, ctx),
        (error) => error?.name === "ToolUnsupportedPlatformError",
      );
    }));

  test("resume is unsupported on vice", () =>
    runWithPlatform("vice", async () => {
      const ctx = {
        client: createMockClient(),
        logger: createLogger(),
      };

      await assert.rejects(
        () => machineControlModule.invoke("resume", {}, ctx),
        (error) => error?.name === "ToolUnsupportedPlatformError",
      );
    }));

  test("menu_button is unsupported on vice", () =>
    runWithPlatform("vice", async () => {
      const ctx = {
        client: createMockClient(),
        logger: createLogger(),
      };

      await assert.rejects(
        () => machineControlModule.invoke("menu_button", {}, ctx),
        (error) => error?.name === "ToolUnsupportedPlatformError",
      );
    }));
}

// --- poweroff recovery note ---

testC64uOnly("poweroff result and description state that power must be restored at the outlet", async () => {
  const ctx = { client: createMockClient(), logger: createLogger() };
  const res = await machineControlModule.invoke("poweroff", {}, ctx);
  const text = res.content[0].text;
  assert.match(text, /power must be restored at the outlet/);
  assert.match(text, /Power On After Power Loss/);
  assert.ok(!/automatic startup on power restoration/.test(text));

  const descriptor = machineControlModule.describeTools().find((tool) => tool.name === "poweroff");
  assert.match(descriptor.description, /power must be restored at the outlet/);
  // Only On restarts after poweroff: the control module records poweroff as "off", so Last State keeps it off
  // (1541ultimate software/u64ctrl/main/button_handler.c BUTTON_OFF -> power_store_last_state(0), TOOL-069).
  assert.match(descriptor.description, /Power On After Power Loss.*is On\b/);
  assert.match(descriptor.description, /Last State keeps it off/);
  assert.ok(!/On or Last State/.test(descriptor.description));
  assert.match(descriptor.description, /not on the Ultimate 64 Elite MK1/);
});

test("c64_system poweroff operation description states the power restoration requirement", async () => {
  const { systemModuleGroup } = await import("../src/tools/registry/system.js");
  const description = systemModuleGroup.describeTools()[0].inputSchema.description;
  const line = description.split("\n").find((entry) => entry.startsWith("- poweroff "));
  assert.match(line, /Restart by power button or outlet; outlet power starts it only if/);
  assert.match(line, /only if "Power On After Power Loss" is On\b/);
  assert.match(line, /not Last State/);
  assert.ok(!/On or Last State/.test(line));
  assert.match(line, /U64-II builds/);
  assert.match(line, /not U2/);
  assert.ok(!/automatic startup on power restoration/.test(line));
});

// --- F-01: waitForReady ---------------------------------------------------
test("reset, reboot and power_cycle wait for READY. when waitForReady is true", async () => {
  for (const [tool, op] of [["reset_c64", "reset"], ["reboot_c64", "reboot"], ["power_cycle", "powerCycle"]]) {
    let reads = 0;
    const ctx = {
      client: createMockClient({
        // First reads fail (device unreachable), then a blank screen, then READY.
        async readScreen() {
          reads += 1;
          if (reads === 1) throw new Error("ECONNREFUSED");
          if (reads === 2) return "  STARTING";
          return "\n READY.\n";
        },
      }),
      logger: createLogger(),
    };
    const res = await machineControlModule.invoke(tool, { waitForReady: true, readyTimeoutMs: 5000 }, ctx);
    assert.equal(res.isError, undefined, op);
    assert.equal(res.metadata.ready, true);
    assert.ok(res.metadata.readyElapsedMs >= 0);
    assert.ok(reads >= 3);
    assert.match(res.content[0].text, /READY\. prompt reached/);
  }
});

test("waitForReady timeout is reported as ready=false without failing the reset", async () => {
  const ctx = { client: createMockClient({ async readScreen() { return "BOOTING"; } }), logger: createLogger() };
  const res = await machineControlModule.invoke("reset_c64", { waitForReady: true, readyTimeoutMs: 700 }, ctx);
  assert.equal(res.isError, undefined);
  assert.equal(res.metadata.success, true);
  assert.equal(res.metadata.ready, false);
  assert.match(res.content[0].text, /not seen/);
});

test("reset without waitForReady does not read the screen and reports no ready field", async () => {
  const ctx = {
    client: createMockClient({ async readScreen() { throw new Error("must not be called"); } }),
    logger: createLogger(),
  };
  const res = await machineControlModule.invoke("reset_c64", {}, ctx);
  assert.equal(res.isError, undefined);
  assert.equal(res.metadata.ready, undefined);
  assert.equal(res.content[0].text, "C64 reset command issued successfully.");
  const bad = await machineControlModule.invoke("reset_c64", { waitForReady: true, readyTimeoutMs: 120001 }, ctx);
  assert.equal(bad.isError, true);
});

test("waitForReady ignores the READY. still on screen from before the reset", async () => {
  const stale = "\n READY.\n LIST\n";
  const ctx = { client: createMockClient({ async readScreen() { return stale; } }), logger: createLogger() };
  const res = await machineControlModule.invoke("reset_c64", { waitForReady: true, readyTimeoutMs: 1000 }, ctx);
  assert.equal(res.isError, undefined);
  assert.equal(res.metadata.ready, false);
});

test("waitForReady keeps to its timeout when a screen read never returns, and reports the last read error", async () => {
  const hanging = { client: createMockClient({ readScreen: () => new Promise(() => {}) }), logger: createLogger() };
  const started = Date.now();
  const res = await machineControlModule.invoke("reset_c64", { waitForReady: true, readyTimeoutMs: 600 }, hanging);
  assert.equal(res.metadata.ready, false);
  assert.ok(Date.now() - started < 600 + 2000 + 1000, `took ${Date.now() - started} ms`);

  const failing = { client: createMockClient({ async readScreen() { throw new Error("Request failed with status code 403"); } }), logger: createLogger() };
  const denied = await machineControlModule.invoke("reset_c64", { waitForReady: true, readyTimeoutMs: 600 }, failing);
  assert.equal(denied.metadata.ready, false);
  assert.match(denied.metadata.readyError, /403/);
  assert.match(denied.content[0].text, /403/);
});
