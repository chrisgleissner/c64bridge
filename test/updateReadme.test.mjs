import { afterEach, describe, expect, it } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import {
  buildEnvironmentDocumentation,
  buildDocumentation,
  renderEnvironmentSection,
  renderTable,
  renderPromptsSection,
  renderResourcesSection,
  renderSkillsSection,
  renderSummarySection,
  renderToolsSection,
  updateReadme,
} from "../scripts/update-readme.ts";

const readmePath = new URL("../README.md", import.meta.url);
let readmeBackup;

afterEach(async () => {
  if (typeof readmeBackup === "string") {
    await writeFile(readmePath, readmeBackup, "utf8");
    readmeBackup = undefined;
  }
});

function renderToolsAsString() {
  return renderToolsSection().join("\n");
}

describe("update-readme grouped operations", () => {
  it("includes an operations table for grouped tools", () => {
    const output = renderToolsAsString();
    expect(output).toContain("#### c64_program");
    expect(output).toContain("| `run_prg`");
    expect(output).toContain("| `upload_run_basic`");
    expect(output).toContain("#### c64_memory");
    expect(output).toContain("| `wait_for_text`");
    expect(output).not.toContain("#####");
  });

  it("advertises microphone recording and analysis on C64U, U2, and VICE", () => {
    const output = renderToolsAsString();
    for (const op of ["record_analyze", "analyze"]) {
      const row = output.split("\n").find((line) => line.startsWith(`| \`${op}\` |`));
      expect(row).toBeDefined();
      expect(row.endsWith("| ✅ | ✅ | ✅ |")).toBe(true);
    }
  });

  it("renders summary, resources, and prompts sections", () => {
    const summary = renderSummarySection().join("\n");
    const environment = renderEnvironmentSection().join("\n");
    const resources = renderResourcesSection().join("\n");
    const prompts = renderPromptsSection().join("\n");

    expect(summary).toContain("This MCP server exposes");
    expect(environment).toContain("#### C64 Ultimate");
    expect(environment).toContain("C64U_HOST");
    expect(resources).toContain("### Resources");
    expect(resources).toContain("c64://basic/spec");
    expect(prompts).toContain("### Prompts");
    expect(prompts).toContain("basic-program");
  });

  it("links every resource, skill and prompt to a file in the repository", async () => {
    const { existsSync } = await import("node:fs");
    const { listKnowledgeResources } = await import("../src/rag/knowledgeIndex.ts");
    const { listSkillResources } = await import("../src/mcp/skills.ts");
    const resources = renderResourcesSection().join("\n");
    const skills = renderSkillsSection().join("\n");
    const prompts = renderPromptsSection().join("\n");
    const targets = (text) => [...text.matchAll(/\]\(([^)#]+)\)/g)].map((m) => m[1]);

    for (const resource of listKnowledgeResources()) {
      if (resource.relativePath) expect(resources).toContain(`[\`${resource.uri}\`](${resource.relativePath})`);
    }
    expect(resources).toContain("[`c64://sound/examples`](data/sound/examples/)");
    for (const skill of listSkillResources()) {
      const name = skill.uri.replace("c64://skills/", "");
      expect(skills).toContain(`[${name}](.github/skills/${name}/SKILL.md)`);
    }
    expect(skills).not.toContain("pr-converge");
    expect(prompts).toContain("[`preset-music-demo`](.github/skills/sid-music/SKILL.md)");
    for (const target of [...targets(resources), ...targets(skills), ...targets(prompts)]) {
      expect(existsSync(new URL(`../${target}`, import.meta.url))).toBe(true);
    }
  });

  it("builds complete MCP documentation with all major sections", () => {
    const output = buildDocumentation();
    const environment = buildEnvironmentDocumentation();
    expect(output).toContain("### Tools");
    expect(output).toContain("#### c64_program");
    expect(output).toContain("### Resources");
    expect(output).toContain("### Prompts");
    expect(output).toContain("| Operation | Description | Required Inputs | Optional Inputs | C64U | U2 | VICE |");
    expect(output).toContain("`address` + `length` means start address plus byte count");
    expect(environment).toContain("| Variable | Default | JSON Config Key | Description |");
    expect(environment).toContain("VICE_DIRECTORY");
  });

  it("renders custom grouped tools with platform overrides, verification details, and empty tools", () => {
    const output = renderToolsSection([
      {
        tools: [
          {
            name: "c64_custom",
            description: "Custom grouped tool.",
            inputSchema: {
              discriminator: { propertyName: "op" },
              oneOf: [
                {
                  description: "Uploads and verifies memory.",
                  type: "object",
                  properties: {
                    op: { const: "upload" },
                    payload: { type: "string", description: "Payload" },
                    verifyWrite: { type: "boolean", description: "Verify write" },
                  },
                  required: ["op", "payload"],
                },
                {
                  type: "object",
                  properties: {
                    op: { enum: ["probe"] },
                  },
                  required: ["op"],
                },
                null,
              ],
            },
            metadata: {
              platforms: ["c64u"],
              operationPlatforms: { probe: ["vice"] },
            },
          },
          {
            name: "c64_empty",
            description: "Ungrouped placeholder.",
            inputSchema: { type: "object", properties: {} },
            metadata: { platforms: ["c64u"] },
          },
        ],
      },
    ]).join("\n");

    expect(output).toContain("#### c64_custom");
    expect(output).toContain("| `upload` | Uploads and verifies memory. Supports verification. | `payload` | `verifyWrite` | ✅ |  |  |");
    expect(output).toContain("| `probe` | Operation probe | — | — |  |  | ✅ |");
    expect(output).toContain("#### c64_empty");
    expect(output).toContain("_No operations defined._");
  });

  it("renders flattened grouped schemas produced for Claude-compatible tools", () => {
    const output = renderToolsSection([
      {
        tools: [
          {
            name: "c64_flattened",
            description: "Flattened grouped tool.",
            inputSchema: {
              type: "object",
              description: [
                "Flattened operations for Claude.",
                "",
                "Operations:",
                "- upload: Upload bytes into memory.",
                "- probe: Probe emulator state.",
              ].join("\n"),
              properties: {
                op: { type: "string", enum: ["upload", "probe"] },
                payload: { type: "string", description: "Payload" },
                verifyWrite: { type: "boolean", description: "Verify write" },
              },
              required: ["op"],
              additionalProperties: false,
            },
            metadata: {
              platforms: ["c64u", "vice"],
              operationPlatforms: { upload: ["c64u"] },
            },
          },
        ],
      },
    ]).join("\n");

    expect(output).toContain("#### c64_flattened");
    expect(output).toContain("| `upload` | Upload bytes into memory. Supports verification. | — | `payload`, `verifyWrite` | ✅ |  |  |");
    expect(output).toContain("| `probe` | Probe emulator state. Supports verification. | — | `payload`, `verifyWrite` | ✅ |  | ✅ |");
  });

  it("renders required inputs from flattened grouped schema metadata", () => {
    const output = renderToolsSection([
      {
        tools: [
          {
            name: "c64_flattened_metadata",
            description: "Flattened grouped tool with operation metadata.",
            inputSchema: {
              type: "object",
              description: "Flattened operations.",
              properties: {
                op: { type: "string", enum: ["upload", "probe"] },
                payload: { type: "string", description: "Payload" },
                verifyWrite: { type: "boolean", description: "Verify write" },
              },
              required: ["op"],
              additionalProperties: false,
              "x-c64bridge-operations": [
                {
                  op: "upload",
                  description: "Upload bytes into memory.",
                  required: ["payload"],
                  optional: ["verifyWrite"],
                  inputSchema: {
                    type: "object",
                    properties: {
                      op: { const: "upload" },
                      payload: { type: "string", description: "Payload" },
                      verifyWrite: { type: "boolean", description: "Verify write" },
                    },
                    required: ["op", "payload"],
                    additionalProperties: false,
                  },
                },
                {
                  op: "probe",
                  description: "Probe emulator state.",
                  required: [],
                  optional: [],
                  inputSchema: {
                    type: "object",
                    properties: {
                      op: { const: "probe" },
                    },
                    required: ["op"],
                    additionalProperties: false,
                  },
                },
              ],
            },
            metadata: {
              platforms: ["c64u", "vice"],
            },
          },
        ],
      },
    ]).join("\n");

    expect(output).toContain("| `upload` | Upload bytes into memory. Supports verification. | `payload` | `verifyWrite` | ✅ |  | ✅ |");
    expect(output).toContain("| `probe` | Probe emulator state. | — | — | ✅ |  | ✅ |");
  });

  it("escapes tables and updates the generated README section", async () => {
    expect(renderTable(["A", "B"], [["left|side", "line1\nline2"]])).toContain("left|side");

    readmeBackup = await readFile(readmePath, "utf8");
    const minimalReadme = [
      "# Test README",
      "",
      "## Contents",
      "<!-- AUTO-GENERATED:TOC-START -->",
      "stale contents",
      "<!-- AUTO-GENERATED:TOC-END -->",
      "",
      "## Quick start",
      "```bash",
      "## Ignore this shell comment",
      "```",
      "",
      "## Runtime environment variable reference",
      "<!-- AUTO-GENERATED:ENV-VARS-START -->",
      "stale env",
      "<!-- AUTO-GENERATED:ENV-VARS-END -->",
      "",
      "## MCP API Reference",
      "<!-- AUTO-GENERATED:MCP-DOCS-START -->",
      "stale",
      "<!-- AUTO-GENERATED:MCP-DOCS-END -->",
      "",
    ].join("\n");
    await writeFile(readmePath, minimalReadme, "utf8");

    const updated = await updateReadme();
    const nextReadme = await readFile(readmePath, "utf8");
    const unchanged = await updateReadme();

    expect(updated).toBe(true);
    expect(nextReadme).toContain("### Tools");
    expect(nextReadme).toContain("#### C64 Ultimate");
    expect(nextReadme).toContain([
      "- [Quick start](#quick-start)",
      "- [Runtime environment variable reference](#runtime-environment-variable-reference)",
      "- [MCP API Reference](#mcp-api-reference)",
    ].join("\n"));
    expect(nextReadme).not.toContain("#ignore-this-shell-comment");
    expect(nextReadme).not.toContain("stale");
    // "$1E" in a tool description must be copied literally, not read as a "$1" capture reference.
    expect(nextReadme).toContain("port 2 reads $1E for up");
    expect(nextReadme).not.toContain("stale env");
    expect(unchanged).toBe(false);
  });

  it("throws when the README markers are missing", async () => {
    readmeBackup = await readFile(readmePath, "utf8");
    await writeFile(readmePath, "# Missing markers\n", "utf8");
    await expect(updateReadme()).rejects.toThrow("Could not find auto-generated section markers");
  });
});
