import { wireMeta } from "../helpers/wireMeta.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "#test/runner";
import assert from "#test/assert";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { assertToolUnsupported } from "../helpers/toolAssertions.mjs";
import { getChargenGlyphs } from "../../src/chargen.js";

function writeTempDiskImage() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-suite-d64-"));
  const file = path.join(dir, "demo.d64");
  fs.writeFileSync(file, Buffer.alloc(174848));
  return file;
}

function getTextContent(result) {
  return result.content.find((entry) => entry.type === "text");
}

function buildTestSidSourceDoc() {
  return {
    sidsource: 1.7,
    title: "Duck Test",
    tempo: 110,
    mode: "PAL",
    length_bars: 2,
    voices: [
      {
        id: 1,
        name: "Lead",
        waveform: "triangle",
        adsr: [2, 2, 10, 3],
        pulse_width: 2048,
        patterns: {
          main: {
            type: "arpeggio",
            notes: ["C4", "E4", "G4"],
          },
        },
      },
    ],
    timeline: [
      {
        section: "A",
        bars: 2,
        layers: {
          v1: "main",
        },
      },
    ],
  };
}

const CHAR_TO_SCREEN = (() => {
  const map = new Map();
  for (const glyph of getChargenGlyphs()) {
    if (!glyph || typeof glyph.screenCode !== "number") {
      continue;
    }
    if (glyph.basic && glyph.basic.length === 1 && !map.has(glyph.basic)) {
      map.set(glyph.basic, glyph.screenCode & 0xff);
    }
    const ascii = String.fromCharCode(glyph.petsciiCode & 0xff);
    if (!map.has(ascii)) {
      map.set(ascii, glyph.screenCode & 0xff);
    }
  }
  if (!map.has(" ")) {
    map.set(" ", 0x20);
  }
  return map;
})();

const SPACE_SCREEN_CODE = CHAR_TO_SCREEN.get(" ") ?? 0x20;

function writeScreenTextAsCodes(state, row, column, text) {
  const columns = 40;
  const base = 0x0400 + (row * columns) + column;
  const screenEnd = 0x0400 + 0x03e8;
  const rowStart = 0x0400 + (row * columns);
  state.memory.fill(SPACE_SCREEN_CODE, rowStart, rowStart + columns);
  for (let i = 0; i < text.length; i += 1) {
    const code = CHAR_TO_SCREEN.get(text[i]) ?? SPACE_SCREEN_CODE;
    const offset = base + i;
    if (offset >= 0x0400 && offset < screenEnd) {
      state.memory[offset] = code;
    }
  }
}

function toolIsAvailable(ctx, toolName) {
  if (typeof ctx.isToolSupported === "function") {
    try {
      return ctx.isToolSupported(toolName);
    } catch {
      return false;
    }
  }
  return true;
}

function assertUnsupportedOperation(result, platform, expectedTool) {
  assert.equal(result.isError, true);
  assert.equal(wireMeta(result)?.error?.kind, "execution");
  assert.equal(wireMeta(result)?.error?.code, "unsupported_platform");
  assert.equal(wireMeta(result)?.error?.details?.platform, platform);
  if (expectedTool) {
    assert.equal(wireMeta(result)?.error?.details?.tool, expectedTool);
  }
}

async function callTool(ctx, toolName, args) {
  const supported = toolIsAvailable(ctx, toolName);
  const result = await ctx.client.request(
    {
      method: "tools/call",
      params: {
        name: toolName,
        arguments: args,
      },
    },
    CallToolResultSchema,
  );

  if (!supported) {
    assertToolUnsupported(result, toolName, ctx.platform);
  }

  return { result, supported };
}

async function callToolUntil(ctx, toolName, args, predicate, {
  timeoutMs = 10_000,
  intervalMs = 250,
  description = toolName,
} = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await callTool(ctx, toolName, args);
    if (!last.supported || predicate(last.result)) {
      return last;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(
    `Timed out waiting for ${description}; lastMetadata=${JSON.stringify(wireMeta(last?.result) ?? null)}`,
  );
}

export function registerMcpServerCallToolTests(withSharedMcpClient) {
  test("CallTool returns structured error for unknown tools", async () => {
    await withSharedMcpClient(async ({ client }) => {
      const result = await client.request(
        {
          method: "tools/call",
          params: {
            name: "nonexistent_tool",
          },
        },
        CallToolResultSchema,
      );

      assert.ok(Array.isArray(result.content), "CallTool result should contain content array");
      assert.ok(result.content.length > 0, "CallTool result should include at least one message");

      const first = getTextContent(result);
      assert.ok(first, "Expected text response content");
      assert.equal(first.type, "text");
      assert.match(first.text, /Unknown tool/i);
      assert.match(first.text, /allowed: .*c64_memory/);

      assert.ok(Object.keys(wireMeta(result)).length > 0, "CallTool result should include metadata for errors");
      assert.ok(wireMeta(result)?.error, "Metadata should expose error details");
      assert.equal(wireMeta(result)?.error?.kind, "validation");
    });
  });

  test("c64_program upload_run_basic operation proxies to C64 client", async () => {
    await withSharedMcpClient(async (ctx) => {
      const { mockServer } = ctx;
      const program = `10 PRINT "HELLO"\n20 GOTO 10`;
      const runCountBefore = mockServer.state.runCount;
      const { result, supported } = await callTool(ctx, "c64_program", {
        op: "upload_run_basic",
        program,
      });

      if (!supported) {
        return;
      }

      assert.ok(Array.isArray(result.content));
      const textContent = getTextContent(result);
      assert.ok(textContent, "Expected text response content");
      assert.match(textContent.text, /BASIC program uploaded/i);

      assert.ok(wireMeta(result)?.success, "metadata should flag success");
      assert.equal(wireMeta(result)?.details?.result ?? "ok", "ok");
      if (ctx.platform === "vice") {
        assert.equal(mockServer.state.runCount, runCountBefore, "vice mode must not run programs on the C64U mock");
        return;
      }

      assert.equal(mockServer.state.runCount, runCountBefore + 1, "mock server should execute program once");
      assert.ok(mockServer.state.lastPrg, "mock server should receive PRG payload");
    });
  });

  test("c64_program upload_run_asm assembles source and runs program", async () => {
    await withSharedMcpClient(async (ctx) => {
      const { mockServer } = ctx;
      // No origin: the assembler puts a 10 SYS02062 stub at $0801 and the code at $080E.
      const program = `\nstart:\n      lda #$01\n      sta $0400\n      rts\n    `;
      const loadCountBefore = mockServer.state.loadCount;

      const { result, supported } = await callTool(ctx, "c64_program", {
        op: "upload_run_asm",
        program,
      });

      if (!supported) {
        return;
      }

      assert.ok(Array.isArray(result.content));
      const textContent = getTextContent(result);
      assert.ok(textContent, "Expected text response content");
      assert.match(textContent.text, /Assembly program assembled/i);

      assert.ok(wireMeta(result)?.success, "metadata should flag success");
      if (ctx.platform === "vice") {
        assert.equal(mockServer.state.loadCount, loadCountBefore, "vice mode must not load via the C64U mock");
        assert.equal(result.structuredContent?.data?.kind, "upload_run_asm");
        assert.equal(result.structuredContent?.data?.format, "prg");
        return;
      }

      // HARD01-018: assembled machine code is loaded (not LOAD+RUN) and
      // entered via a typed SYS to its own entry point.
      assert.equal(mockServer.state.loadCount, loadCountBefore + 1, "mock server should load the assembled program once");
      assert.ok(mockServer.state.lastLoadedPrg, "mock server should receive the loaded PRG payload");
      assert.equal(mockServer.state.memory[0x0805], 0x9e, "the SYS stub should land at $0801");
      assert.equal(mockServer.state.memory[0x080e], 0xa9, "assembled LDA opcode should land at its own address");
    });
  });

  test("Drive and storage tools operate via MCP", async () => {
    await withSharedMcpClient(async (ctx) => {
      const { mockServer } = ctx;

      const listCall = await callTool(ctx, "c64_disk", { op: "list_drives" });
      if (!listCall.supported) {
        return;
      }
      const { result: listResult } = listCall;

      assert.equal(wireMeta(listResult)?.success, true, "list_drives operation should succeed");
      assert.ok(wireMeta(listResult)?.drives, "drives_list should include drive metadata");

      if (ctx.platform === "vice") {
        // VICE auto-detects the image type; explicit overrides must be rejected, not ignored.
        const { result: overrideResult } = await callTool(ctx, "c64_disk", {
          op: "mount",
          drive: "drive8",
          image: "/tmp/demo.d64",
          type: "d64",
          attachmentMode: "readwrite",
        });
        assert.notEqual(wireMeta(overrideResult)?.success, true, "VICE mount type/mode override should be rejected");
      }

      // VICE attaches an image from the host file system, so it must exist there.
      const viceImage = ctx.platform === "vice" ? writeTempDiskImage() : null;
      const { result: mountResult } = await callTool(ctx, "c64_disk", {
        op: "mount",
        drive: "drive8",
        image: viceImage ?? "/tmp/demo.d64",
        ...(ctx.platform === "vice" ? {} : { type: "d64", attachmentMode: "readwrite" }),
      });

      assert.equal(wireMeta(mountResult)?.success, true, "mount operation should succeed");
      if (ctx.platform === "vice") {
        assert.equal(wireMeta(mountResult)?.drive, "drive8");
        assert.equal(wireMeta(mountResult)?.image, viceImage);
      } else {
      assert.equal(mockServer.state.lastDriveOperation?.action, "mount");
      assert.deepEqual(mockServer.state.drives.a.mountedImage, {
        image: "/tmp/demo.d64",
        type: "d64",
        mode: "readwrite",
      });
      }

      const modeCall = await callTool(ctx, "c64_drive", {
        op: "set_mode",
        drive: "drive8",
        mode: "1571",
      });
      if (!modeCall.supported) {
        return;
      }
      const { result: modeResult } = modeCall;

      assert.equal(wireMeta(modeResult)?.success, true, "set_mode operation should succeed");
      if (ctx.platform === "vice") {
        assert.equal(wireMeta(modeResult)?.mode, "1571");
      } else {
        assert.equal(mockServer.state.drives.a.mode, "1571");
      }

      const { result: onResult } = await callTool(ctx, "c64_drive", {
        op: "power_on",
        drive: "drive8",
      });

      assert.equal(wireMeta(onResult)?.success, true, "power_on operation should succeed");
      if (ctx.platform === "vice") {
        assert.equal(wireMeta(onResult)?.power, "on");
      } else {
        assert.equal(mockServer.state.drives.a.power, "on");
      }

      const { result: offResult } = await callTool(ctx, "c64_drive", {
        op: "power_off",
        drive: "drive8",
      });

      assert.equal(wireMeta(offResult)?.success, true, "power_off operation should succeed");
      if (ctx.platform === "vice") {
        assert.equal(wireMeta(offResult)?.power, "off");
      } else {
        assert.equal(mockServer.state.drives.a.power, "off");
      }

      const { result: resetResult } = await callTool(ctx, "c64_drive", {
        op: "reset",
        drive: "drive8",
      });

      assert.equal(wireMeta(resetResult)?.success, true, "reset operation should succeed");
      if (ctx.platform === "vice") {
        assert.equal(wireMeta(resetResult)?.drive, "drive8");
      } else {
        assert.equal(mockServer.state.drives.a.resetCount, 1);
      }

      // drive8 goes through the facade's bus-number resolution to firmware drive a.
      const { result: romResult } = await callTool(ctx, "c64_drive", {
        op: "load_rom",
        drive: "drive8",
        path: "/roms/custom.rom",
      });

      if (ctx.platform === "vice") {
        assertUnsupportedOperation(romResult, ctx.platform, "drive_load_rom");
      } else {
        assert.equal(wireMeta(romResult)?.success, true, "load_rom operation should succeed");
        assert.equal(mockServer.state.drives.a.lastRom, "/roms/custom.rom");
      }

      const { result: removeResult } = await callTool(ctx, "c64_disk", {
        op: "unmount",
        drive: "drive8",
      });

      if (ctx.platform === "vice") {
        assertUnsupportedOperation(removeResult, ctx.platform, "drive_remove");
      } else {
        assert.equal(wireMeta(removeResult)?.success, true, "unmount operation should succeed");
        assert.equal(mockServer.state.drives.a.mountedImage, null);
      }

      const { result: infoResult } = await callTool(ctx, "c64_disk", {
        op: "file_info",
        path: "/tmp/demo.d64",
      });

      if (ctx.platform === "vice") {
        assertUnsupportedOperation(infoResult, ctx.platform, "file_info");
      } else {
        assert.equal(wireMeta(infoResult)?.success, true, "file_info operation should succeed");
        assert.equal(mockServer.state.lastFileInfo, "/tmp/demo.d64");
      }

      const { result: createD64Result } = await callTool(ctx, "c64_disk", {
        op: "create_image",
        format: "d64",
        path: "/tmp/new.d64",
        tracks: 35,
        diskname: "DISK1",
      });

      if (ctx.platform === "vice") {
        assertUnsupportedOperation(createD64Result, ctx.platform, "create_image");
        return;
      }

      assert.equal(wireMeta(createD64Result)?.success, true, "create_image (d64) should succeed");

      const { result: createD71Result } = await callTool(ctx, "c64_disk", {
        op: "create_image",
        format: "d71",
        path: "/tmp/new.d71",
        diskname: "DISK2",
      });

      assert.equal(wireMeta(createD71Result)?.success, true, "create_image (d71) should succeed");

      const { result: createD81Result } = await callTool(ctx, "c64_disk", {
        op: "create_image",
        format: "d81",
        path: "/tmp/new.d81",
        diskname: "DISK3",
      });

      assert.equal(wireMeta(createD81Result)?.success, true, "create_image (d81) should succeed");

      const { result: createDnpResult } = await callTool(ctx, "c64_disk", {
        op: "create_image",
        format: "dnp",
        path: "/tmp/new.dnp",
        tracks: 80,
        diskname: "DISK4",
      });

      assert.equal(wireMeta(createDnpResult)?.success, true, "create_image (dnp) should succeed");
      assert.equal(mockServer.state.createdImages.length, 4, "All disk creations should be tracked");
      const createdTypes = mockServer.state.createdImages.map((entry) => entry.type).sort();
      assert.deepEqual(createdTypes, ["d64", "d71", "d81", "dnp"], "Disk creation types should match requests");
    });
  });

  test("run_crt on VICE takes a host file and names one that does not exist", async () => {
    await withSharedMcpClient(async (ctx) => {
      if (ctx.platform !== "vice") return;
      const missing = path.join(os.tmpdir(), "c64bridge-no-such-cartridge.crt");
      const { result } = await callTool(ctx, "c64_program", { op: "run_crt", path: missing });
      assert.equal(result.isError, true);
      assert.match(getTextContent(result).text, /(no such file|not found|does not exist).*c64bridge-no-such-cartridge\.crt/i);
    });
  });

  test("c64_sound grouped platform restrictions are enforced via MCP", async () => {
    await withSharedMcpClient(async (ctx) => {
      const { result: sidResult, supported } = await callTool(ctx, "c64_sound", {
        op: "play_sid_file",
        path: "//USB0/demo.sid",
      });

      if (!supported) {
        return;
      }

      const { result: modResult } = await callTool(ctx, "c64_sound", {
        op: "play_mod_file",
        path: "//USB0/demo.mod",
      });

      if (ctx.platform !== "vice") {
        return;
      }

      assertUnsupportedOperation(sidResult, ctx.platform, "sidplay_file");
      assertUnsupportedOperation(modResult, ctx.platform, "modplay_file");
    });
  });

  test("c64_graphics capture_frame returns normalized frame data via MCP", async () => {
    await withSharedMcpClient(async (ctx) => {
      const { result, supported } = await callToolUntil(
        ctx,
        "c64_graphics",
        { op: "capture_frame" },
        (candidate) => wireMeta(candidate)?.success === true,
        {
          timeoutMs: 20_000,
          intervalMs: 500,
          description: `${ctx.platform} capture_frame`,
        },
      );

      if (!supported) {
        return;
      }

      assert.equal(wireMeta(result)?.success, true, "capture_frame should succeed");
      assert.equal(result.structuredContent?.type, "json");
      const frame = result.structuredContent?.data?.frames?.[0];
      assert.ok(frame, "capture_frame should return at least one frame");
      assert.ok(frame.complete, "captured frame should be complete");
      assert.ok(frame.byteLength > 0, "captured frame should include bytes");

      if (ctx.platform === "vice") {
        assert.equal(result.structuredContent?.data?.backend, "vice");
        assert.equal(frame.width, 504); // VICE returns debugWidth, the whole display buffer of x64sc 3.10 PAL, not the UDP stream width
        assert.equal(frame.height, 312);
      } else {
        assert.equal(result.structuredContent?.data?.backend, "c64u");
        assert.equal(frame.width, 384);
        assert.equal(frame.height, 272);
        assert.equal(ctx.mockServer.state.streams.video.active, false);
        assert.ok(ctx.mockServer.state.streams.video.packetsSent >= 68);
      }
    });
  });

  test("c64_sound capture_samples returns streamed PCM data via MCP", async () => {
    await withSharedMcpClient(async (ctx) => {
      const { result, supported } = await callTool(ctx, "c64_sound", {
        op: "capture_samples",
      });

      if (!supported) {
        return;
      }

      if (ctx.platform === "vice") {
        assertUnsupportedOperation(result, ctx.platform, "capture_samples");
        return;
      }

      assert.equal(wireMeta(result)?.success, true, "capture_samples should succeed");
      assert.equal(result.structuredContent?.type, "json");
      assert.equal(result.structuredContent?.data?.backend, "c64u");
      assert.equal(result.structuredContent?.data?.samplePairs, 256);
      assert.equal(result.structuredContent?.data?.channels, 2);
      assert.equal(result.structuredContent?.data?.samples?.encoding, "base64");
      assert.equal(ctx.mockServer.state.streams.audio.active, false);
      assert.ok(ctx.mockServer.state.streams.audio.packetsSent >= 2);
    });
  });

  test("c64_sound compile_play and c64_graphics render_petscii_art run through MCP", async () => {
    await withSharedMcpClient(async (ctx) => {
      const { result: audioResult, supported: audioSupported } = await callTool(ctx, "c64_sound", {
        op: "compile_play",
        sidsource: buildTestSidSourceDoc(),
        dryRun: true,
      });

      if (audioSupported) {
        assert.equal(wireMeta(audioResult)?.success, true);
        assert.equal(wireMeta(audioResult)?.dryRun, true);
        assert.equal(wireMeta(audioResult)?.ranOnC64, false);
      }

      const { result: graphicsResult, supported: graphicsSupported } = await callTool(ctx, "c64_graphics", {
        op: "render_petscii_art",
        text: "DUCKS",
        dryRun: true,
        backgroundColor: 6,
        borderColor: 14,
      });

      if (!graphicsSupported) {
        return;
      }

      assert.equal(wireMeta(graphicsResult)?.dryRun, true);
      assert.equal(wireMeta(graphicsResult)?.ranOnC64, false);
      assert.equal(graphicsResult.structuredContent?.type, "json");
      assert.ok(Array.isArray(graphicsResult.structuredContent?.data?.rowHex));
      assert.equal(graphicsResult.structuredContent?.data?.ranOnC64, false);
    });
  });

  test("c64_rag basic retrieval returns references", async () => {
    await withSharedMcpClient(async (ctx) => {
      const { result, supported } = await callTool(ctx, "c64_rag", {
        op: "basic",
        q: "print reverse text",
        k: 2,
      });

      if (!supported) {
        return;
      }

      assert.ok(Array.isArray(result.content));
      const textContent = getTextContent(result);
      assert.ok(textContent, "Expected text response content");
      // The first address of a search result is the section it found; whole documents are named only without a hit.
      const hits = result.structuredContent?.data?.refs?.length ?? 0;
      assert.match(textContent.text, hits > 0 ? /^1\. c64:\/\/\S+#/ : /^Nothing found\. General documents:\n- c64:\/\//);

      assert.ok(wireMeta(result)?.success, "metadata should flag success");
      assert.ok(result.structuredContent?.data?.refs, "should return structured refs");
      assert.ok(result.structuredContent?.data?.refs.length <= 2);
    });
  });

  test("Developer configuration tools operate via MCP", async () => {
    await withSharedMcpClient(async (ctx) => {
      const { mockServer } = ctx;
      const list = await callTool(ctx, "c64_config", { op: "list" });
      if (!list.supported) {
        return;
      }
      const listResult = list.result;
      assert.equal(wireMeta(listResult)?.success, true, "list operation should succeed");
      const listContent = getTextContent(listResult);
      assert.ok(listContent, "config_list should return text content");
      const categories = listResult.structuredContent?.data?.categories ?? [];
      assert.ok(Array.isArray(categories), "config_list should return categories array");
      const categoryNames = categories.map((entry) => {
        if (typeof entry === "string") {
          return entry;
        }
        if (entry && typeof entry === "object" && typeof entry.name === "string") {
          return entry.name;
        }
        return null;
      }).filter(Boolean);
      if (ctx.platform === "vice") {
        assert.ok(categoryNames.includes("VICE"));
      } else {
        assert.ok(categoryNames.includes("Audio"));
      }
      assert.equal(listResult.structuredContent?.type, "json");
      assert.ok(listContent.text.startsWith(ctx.platform === "vice" ? "categories:\n- name: VICE\n" : `categories: ${categories.join(", ")}\n`), listContent.text);

      const category = ctx.platform === "vice" ? "VICE" : "Audio";
      const item = ctx.platform === "vice" ? "SoundVolume" : "Volume";
      const setValue = ctx.platform === "vice" ? 11 : 11;
      const batchPayload = ctx.platform === "vice"
        ? {
            VICE: {
              SoundVolume: 9,
              Drive8Type: 8,
            },
          }
        : {
            Audio: {
              Balance: "left",
            },
            Video: {
              Mode: "NTSC",
            },
          };

      const { result: getItemResult } = await callTool(ctx, "c64_config", {
        op: "get",
        category,
        item,
      });

      assert.equal(wireMeta(getItemResult)?.success, true, "get operation should succeed");
      assert.equal(wireMeta(getItemResult)?.category, category);
      assert.equal(wireMeta(getItemResult)?.item, item);

      const { result: setResult } = await callTool(ctx, "c64_config", {
        op: "set",
        category,
        item,
        value: setValue,
      });

      assert.equal(wireMeta(setResult)?.success, true, "set operation should succeed");
      if (ctx.platform === "vice") {
        assert.equal(wireMeta(setResult)?.category, "VICE");
        assert.equal(wireMeta(setResult)?.item, "SoundVolume");
        assert.equal(wireMeta(setResult)?.value, 11);
      } else {
        assert.equal(mockServer.state.configs.Audio.Volume, "11");
      }

      const { result: batchResult } = await callTool(ctx, "c64_config", {
        op: "batch_update",
        ...batchPayload,
      });

      assert.equal(wireMeta(batchResult)?.success, true, "batch_update operation should succeed");
      if (ctx.platform === "vice") {
        assert.equal(wireMeta(batchResult)?.categoryCount, 1);
        assert.ok(Array.isArray(wireMeta(batchResult)?.details?.results));
        assert.equal(wireMeta(batchResult)?.details?.results.length, 2);
        assert.ok(wireMeta(batchResult)?.details?.results.every((entry) => entry.success === true));
      } else {
        assert.equal(mockServer.state.configs.Audio.Balance, "left");
        assert.equal(mockServer.state.configs.Video.Mode, "NTSC");
      }

      const { result: saveResult } = await callTool(ctx, "c64_config", { op: "save_flash" });

      if (ctx.platform === "vice") {
        assertUnsupportedOperation(saveResult, ctx.platform, "config_save_to_flash");
      } else {
        assert.equal(wireMeta(saveResult)?.success, true, "save_flash operation should succeed");
        assert.ok(mockServer.state.flashSnapshot, "flash snapshot should be captured after save");
      }

      const { result: resetResult } = await callTool(ctx, "c64_config", { op: "reset_defaults" });

      if (ctx.platform === "vice") {
        assertUnsupportedOperation(resetResult, ctx.platform, "config_reset_to_default");
      } else {
        assert.equal(wireMeta(resetResult)?.success, true, "reset_defaults operation should succeed");
        assert.equal(mockServer.state.configs.Audio.Volume, "6", "reset should restore default volume");
      }

      const { result: loadResult } = await callTool(ctx, "c64_config", { op: "load_flash" });

      if (ctx.platform === "vice") {
        assertUnsupportedOperation(loadResult, ctx.platform, "config_load_from_flash");
      } else {
        assert.equal(wireMeta(loadResult)?.success, true, "load_flash operation should succeed");
        assert.equal(mockServer.state.configs.Video.Mode, "NTSC", "load should restore saved snapshot");
      }
    });
  });

  test("Streaming tools operate via MCP", async () => {
    await withSharedMcpClient(async (ctx) => {
      const { mockServer } = ctx;
      const { result: startResult, supported } = await callTool(ctx, "c64_stream", {
        op: "start",
        stream: "audio",
        target: "127.0.0.1:9000",
      });

      if (!supported) {
        return;
      }

      assert.equal(wireMeta(startResult)?.success, true, "start operation should succeed");
      assert.equal(mockServer.state.streams.audio.active, true);
      assert.equal(mockServer.state.streams.audio.target, "127.0.0.1:9000");

      const { result: stopResult } = await callTool(ctx, "c64_stream", {
        op: "stop",
        stream: "audio",
      });

      assert.equal(wireMeta(stopResult)?.success, true, "stop operation should succeed");
      assert.equal(mockServer.state.streams.audio.active, false);
    });
  });

}
