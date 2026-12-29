// What the architecture diagram shows (SPEC.md section 7.6). Pure data, without DOM or Node APIs.
//
// Every element has a `source`: "structure" (the user and the plain-words edge only), or a list of { file, pattern }
// that check 23 (lib/architecture-check.mjs) verifies like a claim: the pattern must match the repository file, with
// runs of white space as one space. Geometry is in the 1920 x 1080 design frame.

const at = (file, pattern) => ({ file, pattern });
const client = (name) => at("README.md", `\\| \\[${name}\\]`);

const U2_SUBSET = at("AGENTS.md", "U2, U2\\+, and U2\\+L use the `u2` profile, which is a firmware-defined subset");
const HARDWARE = at("README.md", "on a C64 Ultimate, Ultimate 64 or U2 cartridge");

export const ARCHITECTURE = {
  nodes: [
    { id: "user", primary: "You", source: "structure" },
    {
      id: "agent",
      primary: "Your AI agent",
      secondary: ["Claude Code, Codex,", "Copilot, Cursor, VS Code", "· its language model"],
      source: [client("Claude Code"), client("Codex CLI"), client("GitHub Copilot CLI"), client("Cursor"), at("README.md", "\\| \\[VS Code")],
    },
    {
      id: "bridge",
      primary: "c64bridge",
      secondary: ["MCP server on your computer,", "started by npx"],
      source: [at("README.md", "npx -y c64bridge@latest")],
    },
  ],
  edges: [
    { id: "user-agent", primary: "plain words", source: "structure" },
    {
      id: "mcp",
      primary: "MCP",
      secondary: ["JSON-RPC over stdio ·", "optional HTTP on", "localhost (--http)"],
      source: [at("src/mcp-server.ts", "indexOf\\(\"--http\"\\)"), at("AGENTS.md", "Prefer stdio"), at("README.md", "optional loopback HTTP transport")],
    },
    {
      id: "tcp",
      primary: "binary monitor",
      secondary: ["TCP 127.0.0.1:6502", "c64bridge can", "start VICE"],
      source: [at("README.md", "default Binary Monitor address is `127\\.0\\.0\\.1:6502`"), at("README.md", "it can launch VICE itself")],
    },
    {
      id: "http",
      primary: "REST API",
      secondary: ["HTTP ·", "X-Password header"],
      source: [at("AGENTS.md", "`networkPassword` is sent as the `X-Password` header on every REST request")],
    },
    {
      id: "udp",
      primary: "video and audio streams",
      secondary: ["UDP · C64 Ultimate", "and Ultimate 64 only"],
      source: [at("src/c64Client.ts", "createSocket\\(\"udp4\"\\)"), at("AGENTS.md", "but not `machine:input`, debug-register access, power-off, or streaming")],
    },
  ],
  // The inside of c64bridge, from the request's entry to the device. `files` are the muted source labels of the zoom.
  layers: [
    {
      id: "mcp-layer", primary: "MCP layer", secondary: "{tools} tools · resources · prompts · skills · tasks", files: ["src/mcp/"],
      source: [at("src/mcp/skillsAdapter.ts", "skills/list"), at("src/mcp/tasksAdapter.ts", "tasks/get"), at("AGENTS.md", "## Skills and Tasks")],
    },
    {
      id: "safety", primary: "Safety checks", secondary: "access mode C64BRIDGE_ACCESS · allowed host paths", files: ["src/tools/access.ts", "src/hostPaths.ts"],
      source: [at("src/tools/access.ts", "C64BRIDGE_ACCESS"), at("src/hostPaths.ts", "C64BRIDGE_ALLOWED_DIRS")],
    },
    {
      id: "tools", primary: "Tools", files: ["src/tools/registry/"],
      names: [
        "c64_program", "c64_memory", "c64_sound", "c64_system", "c64_select_backend", "c64_graphics", "c64_rag", "c64_disk", "c64_drive",
        "c64_printer", "c64_config", "c64_extract", "c64_stream", "c64_debug", "c64_vice", "c64_input", "c64_batch",
      ],
      source: [at("src/tools/registry/index.ts", "export const toolRegistry")],
    },
    {
      id: "local", primary: "On your computer", secondary: "SIDSource compile, convert, render · assembler · C64 knowledge search", files: ["src/sidsourceHost.ts", "src/rag/"],
      source: [
        at("src/sidsourceHost.ts", "from \"sidsource\""), at("src/rag/retriever.ts", "class LocalRagRetriever"),
        at("src/tools/programRunners.ts", "assemblyToPrgDetailed"), at("AGENTS.md", "`compile` \\(PRG, PSID or game build\\), `render`"),
      ],
    },
    {
      id: "backend", primary: "Backend switch", secondary: "vice · c64u · u2", files: ["src/platform.ts"],
      source: [at("src/platform.ts", "\"c64u\" \\| \"u2\" \\| \"vice\""), at("src/tools/backendSwitch.ts", "c64_select_backend")],
    },
    {
      id: "clients", primary: "Device clients", secondary: "binary monitor client · REST client · stream receiver", files: ["src/vice/", "src/c64Client.ts"],
      source: [at("src/vice/viceClient.ts", "class ViceClient"), at("src/c64Client.ts", "class C64Client"), at("src/c64Client.ts", "createSocket\\(\"udp4\"\\)")],
    },
  ],
  targets: [
    { id: "vice", primary: ["VICE emulator"], source: [at("README.md", "to the VICE emulator or to Ultimate hardware")] },
    { id: "c64u", primary: ["C64 Ultimate"], source: [HARDWARE] },
    { id: "u64", primary: ["Ultimate 64"], source: [HARDWARE] },
    { id: "u2", primary: ["C64 + Ultimate", "II+ / II+L"], secondary: ["a subset of the", "operations"], source: [at("README.md", "U2 / U2\\+ / U2\\+L"), U2_SUBSET] },
  ],
  // The plain labels that ride on the pulses.
  chips: [
    { id: "request", primary: "your request", source: "structure" },
    { id: "checked", primary: "checked", source: [at("src/tools/access.ts", "C64BRIDGE_ACCESS")] },
    { id: "tool", primary: "tool c64_program", source: [at("src/tools/registry/program.ts", "c64_program")] },
    { id: "device", primary: "backend vice", source: [at("src/platform.ts", "\"c64u\" \\| \"u2\" \\| \"vice\"")] },
    { id: "screen", primary: "screen", source: [at("AGENTS.md", "`read_screen`")] },
    { id: "memory", primary: "memory", source: [at("AGENTS.md", "Screen & memory: `c64_memory` \\(`read`")] },
    { id: "sound", primary: "sound", source: [at("AGENTS.md", "`capture_samples`")] },
  ],
};

/** The elements that have no source in the repository: the person who asks. */
export const STRUCTURAL = Object.freeze(["user", "user-agent", "request"]);

/**
 * 16 x 16 pixel-art icons, one string per row: "." is empty, "#" the accent of the element, "o" a darker detail.
 */
/**
 * The groups of the tools, in the order of the toolbox tour (timeline.yaml S10), with their colour (an index of the
 * --ui-* palette of web/style.css). The architecture zoom lays out its tool grid by them, one group per column part,
 * and the toolbox map uses the same colours, so that a tool keeps its colour from S02 to S10.
 */
export const TOOL_GROUPS = [
  { name: "Run", color: 15, tools: ["c64_program", "c64_input", "c64_system", "c64_select_backend", "c64_batch"] },
  { name: "Look inside", color: 15, tools: ["c64_memory", "c64_debug", "c64_graphics", "c64_extract"] },
  { name: "Sound", color: 15, tools: ["c64_sound"] },
  { name: "Disks and devices", color: 15, tools: ["c64_disk", "c64_drive", "c64_printer", "c64_stream", "c64_config", "c64_vice"] },
  { name: "Knowledge", color: 15, tools: ["c64_rag"] },
];
