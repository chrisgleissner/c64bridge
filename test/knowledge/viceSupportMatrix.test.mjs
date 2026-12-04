// Support claims of doc/vice/support-matrix.md against the platform metadata of the tool registry
// (src/platform.ts describePlatformCapabilities, the source of the generated README tables and mcp/ files).
import assert from "#test/assert";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { describePlatformCapabilities } from "../../src/platform.js";
import { toolRegistry } from "../../src/tools/registry/index.js";
import { createLogger } from "../meta/helpers.mjs";

const caps = describePlatformCapabilities(toolRegistry.list());
const vice = caps.platforms.vice;
const supportedOnVice = (tool, op) => vice.tools.includes(tool) && !vice.unsupported_operations.includes(`${tool}.${op}`);

knowledgeTest(["VICE-004"], "VICE supports program execution, memory, input, debugging, snapshots and drive operations", () => {
  for (const tool of ["c64_program", "c64_memory", "c64_input", "c64_debug", "c64_vice", "c64_drive", "c64_graphics"]) {
    assert.ok(vice.tools.includes(tool), `${tool} is available on VICE`);
  }
  for (const [tool, op] of [["c64_program", "upload_run_basic"], ["c64_program", "run_prg"], ["c64_memory", "read"], ["c64_memory", "write"], ["c64_input", "write_text"], ["c64_input", "key"], ["c64_input", "joystick"], ["c64_debug", "create_checkpoint"], ["c64_vice", "snapshot_save"], ["c64_vice", "snapshot_restore"], ["c64_drive", "reset"], ["c64_graphics", "capture_frame"]]) {
    assert.ok(supportedOnVice(tool, op), `${tool}.${op} is supported on VICE`);
  }
  // negative: the checker knows an unsupported operation (physical input needs REST machine:input)
  assert.ok(!supportedOnVice("c64_input", "keyboard"));
});

knowledgeTest(["VICE-005"], "firmware file searches, flash configuration, streaming and printing are not available on VICE", () => {
  const unsupported = new Set([...vice.unsupported_tools, ...vice.unsupported_operations]);
  for (const name of ["c64_disk.find_paths", "c64_config.load_flash", "c64_config.save_flash", "c64_stream", "c64_printer"]) {
    assert.ok(unsupported.has(name), `${name} is unsupported on VICE`);
  }
  assert.ok(!unsupported.has("c64_memory.read"));
  // the same names are supported on the Ultimate backend
  const c64u = caps.platforms.c64u;
  assert.ok(c64u.tools.includes("c64_stream") && c64u.tools.includes("c64_printer"));
  assert.ok(!c64u.unsupported_operations.includes("c64_disk.find_paths"));
});

knowledgeTest(["VICE-003"], "an operation outside the VICE list is refused with unsupported_platform", async () => {
  const context = { client: {}, platform: { id: "vice", features: [], limitedFeatures: [] }, rag: {}, logger: createLogger(), setPlatform() {} };
  await assert.rejects(() => toolRegistry.invoke("c64_stream", { op: "stop" }, context), (error) => error.code === "unsupported_platform" && error.details.platform === "vice");
  // operation level: the tool exists on VICE, the operation does not
  await assert.rejects(() => toolRegistry.invoke("c64_input", { op: "keyboard", inputs: ["a"] }, context), (error) => error.code === "unsupported_platform" && error.details.platform === "vice");
});
