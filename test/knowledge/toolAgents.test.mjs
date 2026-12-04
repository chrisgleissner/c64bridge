// Documented tool-surface facts of AGENTS.md, README.md and the skills (domain TOOL, auditor tool-1) against the
// implementation constants and behaviour. The documents are parsed, so a changed document value fails here.
import assert from "#test/assert";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { toolRegistry } from "../../src/tools/registry/index.js";
import { listAllowlistKeys } from "../../src/tasks/allowlist.js";
import { ACCESS_ENV_VAR, getAccessMode, isEffectAllowed, taskOperationEffect } from "../../src/tools/access.js";
import { DEFAULT_INLINE_MS, DEFAULT_TASK_TTL_MS, MAX_INLINE_MS, inlineWindowMs } from "../../src/tasks/engine.js";
import { DEFAULT_SKILL_PAGE_SIZE } from "../../src/mcp/skills.js";
import { loadPollConfig } from "../../src/tools/pollValidator.js";
import { MAX_BATCH_COMMANDS } from "../../src/tools/registry/batch.js";
import { MAX_CAPTURE_PAYLOAD_BYTES, MAX_PNG_FRAMES, RECORD_MAX_DURATION_MS, RECORD_MAX_FPS, RECORD_MAX_FRAMES } from "../../src/tools/registry/graphics.js";
import { SEQUENCE_MAX_FRAMES } from "../../src/assets/sequence.js";
import { VIDEO_STOPPED_AGE_MS } from "../../src/c64Client.js";
import { CYCLES_PER_LINE } from "../../src/testing/borderProfile.js";
import { DEFAULT_MAX_READ_BYTES, DISK_IMAGE_MAX_READ_BYTES, allowedHostRoots, resolveHostPath } from "../../src/hostPaths.js";
import { configCandidatePaths, loadConfig } from "../../src/config.js";
import { describePlatformCapabilities } from "../../src/platform.js";

// mcp-server.ts starts a live server on import unless this opt-out is set; restore it at once (shared process under Bun).
const previousSkipAutoStart = process.env.C64BRIDGE_SKIP_AUTO_START;
process.env.C64BRIDGE_SKIP_AUTO_START = "1";
const { checkHttpRequestAccess, connectivityProbeUrl, logConnectivity, parseCliOptions } = await import("../../src/mcp-server.js");
if (previousSkipAutoStart === undefined) delete process.env.C64BRIDGE_SKIP_AUTO_START;
else process.env.C64BRIDGE_SKIP_AUTO_START = previousSkipAutoStart;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const AGENTS = read("AGENTS.md");
const README = read("README.md");
const SYSTEM_CONTROL = read(".github/skills/system-control/SKILL.md");

/** Lines of `text` that carry the marker A:<id>. */
const linesWith = (text, id) => text.split("\n").filter((l) => new RegExp(`A:${id}(?![0-9a-z])`).test(l));
const oneLine = (text, id) => {
  const lines = linesWith(text, id);
  assert.ok(lines.length > 0, `no line with A:${id}`);
  return lines.join("\n");
};
const tool = (name) => toolRegistry.list().find((t) => t.name === name);
const ticks = (line) => [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
/** Set difference report; empty when the sets are equal. */
const diffSets = (documented, actual) => [
  ...[...documented].filter((x) => !actual.has(x)).map((x) => `documented but not implemented: ${x}`),
  ...[...actual].filter((x) => !documented.has(x)).map((x) => `implemented but not documented: ${x}`),
];

async function withEnv(vars, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  try {
    for (const [k, v] of Object.entries(vars)) (v === undefined ? delete process.env[k] : (process.env[k] = v));
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) (v === undefined ? delete process.env[k] : (process.env[k] = v));
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Task allowlist
// ---------------------------------------------------------------------------------------------------------------

/** `tool.op` keys of a bullet list (`- \`tool\`: \`op\`, ...`) or of a sentence (`tool` (`op`, ...)). */
export function parseToolOps(text) {
  const keys = new Set();
  let current;
  for (const token of ticks(text)) {
    if (/^c64_[a-z]+$/.test(token)) current = token;
    else if (/^c64_[a-z]+\.[a-z_]+$/.test(token)) keys.add(token);
    else if (current && /^[a-z_]+$/.test(token)) keys.add(`${current}.${token}`);
  }
  return keys;
}

knowledgeTest(["TOOL-064"], "every document that lists the task-capable operations lists exactly the allowlist", () => {
  const actual = new Set(listAllowlistKeys());
  assert.ok(actual.size >= 20);
  const agentsBlock = AGENTS.split("These operations can run as tasks:")[1].split("\n\n")[1];
  const readme = oneLine(README, "TOOL-064");
  const skill = oneLine(SYSTEM_CONTROL, "TOOL-064").split("Keys:")[1].split("Example")[0];
  for (const [name, text] of [["AGENTS.md", agentsBlock], ["README.md", readme.split("that does not finish")[0]], ["system-control skill", skill]]) {
    assert.deepEqual(diffSets(parseToolOps(text), actual), [], `${name} differs from src/tasks/allowlist.ts`);
  }
  // negative control: a document that drops one key or invents one is reported.
  const dropped = new Set(parseToolOps(agentsBlock));
  dropped.delete("c64_disk.upload");
  assert.deepEqual(diffSets(dropped, actual), ["implemented but not documented: c64_disk.upload"]);
  dropped.add("c64_memory.wait_forever");
  assert.equal(diffSets(dropped, actual).length, 2);
});

// ---------------------------------------------------------------------------------------------------------------
// Access modes and effects
// ---------------------------------------------------------------------------------------------------------------

knowledgeTest(["TOOL-016", "TOOL-068"], "C64BRIDGE_ACCESS: variable, values, default and unknown value", async () => {
  const row = AGENTS.split("\n").find((l) => l.startsWith("| `C64BRIDGE_ACCESS`"));
  assert.ok(row?.includes("A:TOOL-016"));
  assert.equal(ACCESS_ENV_VAR, "C64BRIDGE_ACCESS");
  for (const mode of ["full", "no-destructive", "read-only"]) assert.ok(row.includes(`\`${mode}\``), mode);
  assert.match(row, /`full` \(default\)/);
  assert.match(row, /unknown value is treated as `read-only`/);
  assert.equal(getAccessMode({}), "full");
  assert.equal(getAccessMode({ [ACCESS_ENV_VAR]: "no-destructive" }), "no-destructive");
  const err = process.stderr.write;
  process.stderr.write = () => true;
  try { assert.equal(getAccessMode({ [ACCESS_ENV_VAR]: "bogus" }), "read-only"); } finally { process.stderr.write = err; }
  // each mode allows exactly what the documentation says
  assert.deepEqual(["read", "write", "destructive"].map((e) => isEffectAllowed("read-only", e)), [true, false, false]);
  assert.deepEqual(["read", "write", "destructive"].map((e) => isEffectAllowed("no-destructive", e)), [true, true, false]);
  assert.deepEqual(["read", "write", "destructive"].map((e) => isEffectAllowed("full", e)), [true, true, true]);
  assert.match(oneLine(README, "TOOL-016"), /Unknown values fall back/);
  assert.match(oneLine(README, "TOOL-016"), /`read-only`/);
});

knowledgeTest(["TOOL-067", "TOOL-051", "TOOL-056", "TOOL-025", "TOOL-028", "TOOL-029"], "effects named in the documents: start_task, audio capture, record, select, batch", () => {
  const effect = (t, op) => tool(t).metadata.operationEffects[op];
  // start_task carries the effect of the operation it starts
  assert.equal(taskOperationEffect("c64_disk.upload"), "destructive");
  assert.equal(taskOperationEffect("c64_memory.wait_until"), "read");
  assert.equal(taskOperationEffect("c64_graphics.record"), "write");
  // audio capture is declared read although it starts a stream (AGENTS.md says so explicitly)
  for (const op of ["capture_samples", "analyze", "record_analyze"]) assert.equal(effect("c64_sound", op), "read", op);
  assert.equal(effect("c64_graphics", "capture_frame"), "read");
  assert.equal(effect("c64_graphics", "record"), "write");
  assert.equal(effect("c64_select_backend", "select"), "read");
  assert.equal(effect("c64_system", "poweroff"), "destructive");
  assert.equal(effect("c64_system", "power_cycle"), "destructive");
  assert.equal(effect("c64_disk", "upload"), "destructive");
  // grouped tools need op; only c64_batch has none
  const noOp = toolRegistry.list().filter((t) => !t.inputSchema?.properties?.op?.enum).map((t) => t.name);
  assert.deepEqual(noOp, ["c64_batch"]);
  for (const name of ["c64_program", "c64_memory", "c64_graphics", "c64_sound", "c64_system", "c64_config", "c64_rag", "c64_extract"]) {
    assert.ok(tool(name).inputSchema.properties.op.enum.length > 0, name);
  }
  assert.match(oneLine(AGENTS, "TOOL-029"), /Only `c64_batch` takes no `op`/);
});

// ---------------------------------------------------------------------------------------------------------------
// Numbers in the documents against exported constants and schemas
// ---------------------------------------------------------------------------------------------------------------

knowledgeTest(["TOOL-056", "TOOL-049", "TOOL-053", "TOOL-061", "TOOL-066", "TOOL-062", "TOOL-059"], "limits and defaults stated in AGENTS.md match the implementation", () => {
  const record = oneLine(AGENTS, "TOOL-056");
  assert.match(record, new RegExp(`at most ${RECORD_MAX_DURATION_MS / 1000} s, ${RECORD_MAX_FPS} fps and ${RECORD_MAX_FRAMES} frames`));
  const frame = oneLine(AGENTS, "TOOL-049");
  assert.match(frame, new RegExp(`at most ${MAX_PNG_FRAMES} frames; raw output is capped at ${MAX_CAPTURE_PAYLOAD_BYTES / 1048576} MiB`));
  assert.match(oneLine(AGENTS, "TOOL-053"), new RegExp(`\`frames\` \\(1 to ${SEQUENCE_MAX_FRAMES}\\)`));
  assert.match(oneLine(AGENTS, "TOOL-061"), new RegExp(`at most ${MAX_BATCH_COMMANDS} commands`));
  const waitMs = tool("c64_system").inputSchema.properties.waitMs;
  assert.match(oneLine(AGENTS, "TOOL-066"), new RegExp(`\`waitMs\` \\(${waitMs.minimum}-${waitMs.maximum}\\)`));
  assert.match(oneLine(README, "TOOL-066"), new RegExp(`\`waitMs\` \\(${waitMs.minimum}-${waitMs.maximum}\\)`));
  const rag = tool("c64_rag").inputSchema.properties.q ?? tool("c64_rag").inputSchema.properties.query;
  assert.match(oneLine(AGENTS, "TOOL-062"), new RegExp(`at most ${rag.maxLength} characters`));
  const listen = tool("c64_stream").inputSchema.properties.listenMs;
  const status = oneLine(AGENTS, "TOOL-059");
  assert.match(status, new RegExp(`listens for ${listen.default} ms by default`));
  assert.match(status, new RegExp(`older than ${VIDEO_STOPPED_AGE_MS} ms means the stream has stopped`));
  // the record schema accepts the documented maxima and nothing above them
  const props = tool("c64_graphics").inputSchema.properties;
  assert.equal(props.durationMs.maximum, RECORD_MAX_DURATION_MS);
  assert.equal(props.fps.maximum, RECORD_MAX_FPS);
});

knowledgeTest(["TOOL-020", "TOOL-021", "TOOL-022", "TOOL-023", "TOOL-079"], "environment variable defaults and ranges in the AGENTS.md table", async () => {
  const row = (name) => AGENTS.split("\n").find((l) => l.startsWith(`| \`${name}\``)) ?? assert.fail(`no row for ${name}`);
  assert.match(row("C64BRIDGE_TASK_INLINE_MS"), new RegExp(`\\(0-${MAX_INLINE_MS}, default ${DEFAULT_INLINE_MS}\\)`));
  assert.match(row("C64BRIDGE_TASK_TTL_MS"), new RegExp(`\\(0-86400000, default ${DEFAULT_TASK_TTL_MS}\\)`));
  assert.match(row("C64BRIDGE_SKILLS_PAGE_SIZE"), new RegExp(`default ${DEFAULT_SKILL_PAGE_SIZE}\\)`));
  assert.match(row("C64BRIDGE_DIAGNOSTICS_KEEP"), /default 200; files older than 30 days/);
  // the inline window accepts exactly 0..600000, an invalid value falls back to the default
  assert.equal(inlineWindowMs({ C64BRIDGE_TASK_INLINE_MS: "0" }), 0);
  assert.equal(inlineWindowMs({ C64BRIDGE_TASK_INLINE_MS: String(MAX_INLINE_MS) }), MAX_INLINE_MS);
  assert.equal(inlineWindowMs({ C64BRIDGE_TASK_INLINE_MS: String(MAX_INLINE_MS + 1) }), DEFAULT_INLINE_MS);
  assert.equal(inlineWindowMs({}), 1000);
  // screen poll window of verify:true runs
  await withEnv({ C64BRIDGE_POLL_MAX_MS: undefined, C64_TEST_TARGET: undefined, NODE_ENV: undefined }, () => {
    assert.match(row("C64BRIDGE_POLL_MAX_MS"), new RegExp(`default ${loadPollConfig().maxMs}[;)]`));
    assert.equal(loadPollConfig().maxMs, 2000);
  });
  await withEnv({ C64BRIDGE_POLL_MAX_MS: undefined, C64_TEST_TARGET: "mock", NODE_ENV: undefined }, () => {
    assert.equal(loadPollConfig().maxMs, 100);
    assert.match(row("C64BRIDGE_POLL_MAX_MS"), /100 under `NODE_ENV=test` or `C64_TEST_TARGET=mock`/);
  });
  assert.equal(DEFAULT_MAX_READ_BYTES, 16 * 1024 * 1024);
  assert.equal(DISK_IMAGE_MAX_READ_BYTES, 64 * 1024 * 1024);
  assert.match(oneLine(README, "TOOL-079"), /16 MiB, with 64 MiB for disk images/);
});

knowledgeTest(["TOOL-100"], "profile_border cycles per raster line: 63 PAL, 65 NTSC", () => {
  // Oracle: published video timing. PAL 985248 Hz and 312 lines, NTSC 1022727 Hz and 263 lines, with the
  // refresh rates 50.125 Hz and 59.826 Hz (VIC-AUG, section 2.1 / Mapping the C64): cycles per line = clock / (lines x rate).
  const pal = 985248 / (312 * 50.125);
  const ntsc = 1022727 / (263 * 59.826);
  assert.equal(CYCLES_PER_LINE.pal, Math.round(pal));
  assert.equal(CYCLES_PER_LINE.ntsc, Math.round(ntsc));
  assert.ok(Math.abs(pal - 63) < 0.01 && Math.abs(ntsc - 65) < 0.01);
  const line = oneLine(read(".github/skills/memory-debug/SKILL.md"), "TOOL-100");
  assert.match(line, new RegExp(`${CYCLES_PER_LINE.pal} \\(PAL\\) or ${CYCLES_PER_LINE.ntsc} \\(NTSC\\)`));
  assert.notEqual(CYCLES_PER_LINE.pal, 64); // the wrong, often quoted value
});

// ---------------------------------------------------------------------------------------------------------------
// Platform support
// ---------------------------------------------------------------------------------------------------------------

function platformsOf(toolName, op) {
  const t = tool(toolName);
  return t.metadata.operationPlatforms?.[op] ?? t.metadata.platforms ?? ["c64u"];
}

knowledgeTest(["TOOL-007", "TOOL-093", "TOOL-031", "TOOL-060", "TOOL-097", "TOOL-094", "TOOL-059", "TOOL-106"], "backend support named in the documents matches the declared platforms", () => {
  const sorted = (a) => [...a].sort();
  // U2 lacks machine:input, debug registers, power-off and streaming
  assert.ok(!platformsOf("c64_input", "keyboard").includes("u2"));
  assert.ok(!platformsOf("c64_config", "read_debugreg").includes("u2"));
  assert.ok(!platformsOf("c64_system", "poweroff").includes("u2"));
  assert.ok(!platformsOf("c64_stream", "start").includes("u2"));
  assert.ok(platformsOf("c64_system", "menu").includes("u2")); // menu_screen is supported on U2
  assert.deepEqual(sorted(platformsOf("c64_printer", "print_text")), ["c64u", "u2"]);
  assert.deepEqual(sorted(platformsOf("c64_program", "run_crt")), ["c64u", "u2"]);
  assert.ok(platformsOf("c64_program", "run_prg").includes("vice"));
  for (const op of ["fuzz", "matrix", "record"]) assert.deepEqual(platformsOf("c64_test", op), ["vice"], op);
  assert.ok(["c64u", "u2", "vice"].every((p) => platformsOf("c64_test", "unit").includes(p)));
  assert.deepEqual(sorted(platformsOf("c64_disk", "upload")), ["c64u", "u2"]);
  assert.deepEqual(sorted(platformsOf("c64_disk", "find_paths")), ["c64u", "u2"]);
  assert.deepEqual(platformsOf("c64_stream", "status"), ["c64u"]);
  assert.deepEqual(sorted(platformsOf("c64_graphics", "capture_frame")), ["c64u", "vice"]);
  assert.deepEqual(sorted(platformsOf("c64_graphics", "capture_sequence")), ["c64u", "vice"]);
  assert.deepEqual(platformsOf("c64_graphics", "record"), ["c64u"]);
  // the same facts as the published capability description
  const caps = describePlatformCapabilities(toolRegistry.list()).platforms;
  assert.ok(caps.u2.unsupported_tools.includes("c64_stream"));
  assert.ok(caps.vice.unsupported_tools.includes("c64_printer"));
  // documents
  assert.match(oneLine(AGENTS, "TOOL-007"), /not `machine:input`, debug-register access, power-off \(the firmware answers HTTP 501\), or streaming/);
  assert.match(oneLine(AGENTS, "TOOL-031"), /`run_crt` \(not on VICE\)/);
  assert.match(oneLine(AGENTS, "TOOL-060"), /`fuzz` \(VICE\)/);
  assert.match(oneLine(AGENTS, "TOOL-106"), /not on U2; `record` runs on C64U\/U64 only/);
});

// ---------------------------------------------------------------------------------------------------------------
// Host file access
// ---------------------------------------------------------------------------------------------------------------

knowledgeTest(["TOOL-011", "TOOL-012", "TOOL-013", "TOOL-013b", "TOOL-014", "TOOL-015"], "host path roots: cwd (not home or /), ~/.c64bridge, state dir, temp dir, extra roots, hidden components", async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tool-agents-")));
  const home = path.join(base, "home");
  const cwd = path.join(base, "work");
  const state = path.join(base, "state");
  const extra = path.join(base, "extra");
  for (const d of [home, cwd, state, extra, path.join(home, ".c64bridge")]) fs.mkdirSync(d, { recursive: true });
  const previousCwd = process.cwd();
  try {
    process.chdir(cwd);
    await withEnv({ HOME: home, C64BRIDGE_STATE_DIR: state, C64BRIDGE_ALLOWED_DIRS: undefined, C64BRIDGE_ALLOW_HIDDEN_PATHS: undefined }, () => {
      const roots = allowedHostRoots();
      for (const want of [cwd, path.join(home, ".c64bridge"), state, fs.realpathSync(os.tmpdir())]) assert.ok(roots.includes(want), `root ${want}`);
      assert.ok(resolveHostPath(path.join(cwd, "a.bin"), { purpose: "write" }));
      assert.ok(resolveHostPath(path.join(state, "a.bin"), { purpose: "write" }));
      // a location outside every root is rejected with the list of allowed roots
      const outside = "/usr/share/definitely-outside-roots.bin";
      assert.throws(() => resolveHostPath(outside, { purpose: "write" }), /outside the allowed directories[\s\S]*Allowed roots:/);
      // hidden components below a root are rejected unless allowed
      assert.throws(() => resolveHostPath(path.join(cwd, ".secret", "a.bin"), { purpose: "write" }), /hidden component/);
      // configuration files are refused even inside a root
      fs.writeFileSync(path.join(cwd, ".c64bridge.json"), "{}");
      assert.throws(() => resolveHostPath(path.join(cwd, ".c64bridge.json"), { purpose: "read" }), /server configuration or state file/);
    });
    await withEnv({ HOME: home, C64BRIDGE_STATE_DIR: state, C64BRIDGE_ALLOW_HIDDEN_PATHS: "1", C64_TASK_STATE_FILE: undefined, C64BRIDGE_CONFIG: undefined }, () => {
      assert.ok(resolveHostPath(path.join(cwd, ".secret", "a.bin"), { purpose: "write" }));
      // the override does not unprotect server configuration and state files (the check precedes the hidden rule)
      fs.writeFileSync(path.join(home, ".c64bridge.json"), "{}");
      fs.writeFileSync(path.join(state, "tasks.json"), "{}");
      for (const file of [path.join(cwd, ".c64bridge.json"), path.join(home, ".c64bridge.json"), path.join(state, "tasks.json")]) {
        assert.throws(() => resolveHostPath(file, { purpose: "read" }), /server configuration or state file/, file);
      }
    });
    await withEnv({ HOME: home, C64BRIDGE_STATE_DIR: state, C64BRIDGE_ALLOWED_DIRS: extra }, () => {
      assert.ok(allowedHostRoots().includes(extra));
      assert.ok(resolveHostPath(path.join(extra, "a.bin"), { purpose: "write" }));
    });
    await withEnv({ HOME: home, C64BRIDGE_STATE_DIR: state, C64BRIDGE_ALLOWED_DIRS: "*" }, () => {
      assert.ok(resolveHostPath("/usr/share/anywhere.bin", { purpose: "write" }));
    });
    // the working directory is not a root when it is the home directory or the filesystem root
    process.chdir(home);
    await withEnv({ HOME: home, C64BRIDGE_STATE_DIR: state }, () => {
      assert.ok(!allowedHostRoots().includes(home));
    });
    process.chdir(path.parse(base).root);
    await withEnv({ HOME: home, C64BRIDGE_STATE_DIR: state }, () => {
      assert.ok(!allowedHostRoots().includes(path.parse(base).root));
    });
  } finally {
    process.chdir(previousCwd);
    fs.rmSync(base, { recursive: true, force: true });
  }
  assert.match(oneLine(AGENTS, "TOOL-011"), /not when it is `~` or `\/`/);
});

// ---------------------------------------------------------------------------------------------------------------
// Configuration order
// ---------------------------------------------------------------------------------------------------------------

knowledgeTest(["TOOL-004", "TOOL-005"], "configuration file order: C64BRIDGE_CONFIG, ./.c64bridge.json, ~/.c64bridge.json, a file next to the package; a missing named file is an error", async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tool-agents-cfg-")));
  const home = path.join(base, "home");
  const cwd = path.join(base, "work");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  const write = (file, host) => fs.writeFileSync(file, JSON.stringify({ c64u: { host, port: 81 } }));
  const clean = { C64U_HOST: undefined, C64U_PORT: undefined, C64U_PASSWORD: undefined, U2_HOST: undefined, C64_MODE: undefined };
  const previousCwd = process.cwd();
  try {
    process.chdir(cwd);
    write(path.join(home, ".c64bridge.json"), "from-home");
    await withEnv({ ...clean, HOME: home, C64BRIDGE_CONFIG: undefined }, () => assert.equal(loadConfig().c64_host, "from-home:81"));
    write(path.join(cwd, ".c64bridge.json"), "from-cwd");
    await withEnv({ ...clean, HOME: home, C64BRIDGE_CONFIG: undefined }, () => assert.equal(loadConfig().c64_host, "from-cwd:81"));
    const named = path.join(base, "named.json");
    write(named, "from-env");
    await withEnv({ ...clean, HOME: home, C64BRIDGE_CONFIG: named }, () => assert.equal(loadConfig().c64_host, "from-env:81"));
    await withEnv({ ...clean, HOME: home, C64BRIDGE_CONFIG: path.join(base, "missing.json") }, () => {
      assert.throws(() => loadConfig(), /does not exist/);
    });
    // a named file that exists but does not parse is an error; the parser message is not quoted
    const broken = path.join(base, "broken.json");
    fs.writeFileSync(broken, "{ not json");
    await withEnv({ ...clean, HOME: home, C64BRIDGE_CONFIG: broken }, () => {
      assert.throws(() => loadConfig(), /cannot be parsed/);
    });
    // an unparseable candidate elsewhere is skipped and the next parseable one is used
    fs.writeFileSync(path.join(cwd, ".c64bridge.json"), "{ not json");
    await withEnv({ ...clean, HOME: home, C64BRIDGE_CONFIG: undefined }, () => assert.equal(loadConfig().c64_host, "from-home:81"));
    write(path.join(cwd, ".c64bridge.json"), "from-cwd");
    // fourth: a .c64bridge.json next to the package. Checked through the candidate list rather than by writing a file
    // into the repository root, which other test processes (cwd = repository root) would read as their ./ config.
    fs.rmSync(path.join(cwd, ".c64bridge.json"));
    fs.rmSync(path.join(home, ".c64bridge.json"));
    assert.deepEqual(configCandidatePaths({ env: "/n.json", cwd: "/w", home: "/h", packageDir: "/p" }),
      ["/n.json", path.join("/w", ".c64bridge.json"), path.join("/h", ".c64bridge.json"), path.join("/p", ".c64bridge.json")]);
    // defaults: host c64u, port 80
    await withEnv({ ...clean, HOME: home, C64BRIDGE_CONFIG: undefined }, () => {
      const c = loadConfig();
      assert.equal(c.c64_host, "c64u");
      assert.equal(c.c64_port, 80);
    });
  } finally {
    process.chdir(previousCwd);
    fs.rmSync(base, { recursive: true, force: true });
  }
  const order = oneLine(AGENTS, "TOOL-004");
  assert.ok(order.indexOf("C64BRIDGE_CONFIG") < order.indexOf("./.c64bridge.json") && order.indexOf("./.c64bridge.json") < order.indexOf("~/.c64bridge.json") && order.indexOf("~/.c64bridge.json") < order.indexOf("next to the package") && order.indexOf("next to the package") < order.indexOf("defaults"));
  assert.match(order, /host=c64u`, `port=80`/);
});

// ---------------------------------------------------------------------------------------------------------------
// HTTP transport
// ---------------------------------------------------------------------------------------------------------------

knowledgeTest(["TOOL-017"], "HTTP transport: loopback Host and Origin only, bearer token, --http [port]", () => {
  assert.deepEqual(parseCliOptions([]), { mode: "stdio" });
  assert.equal(parseCliOptions(["--http"]).mode, "http");
  assert.equal(parseCliOptions(["--http", "4123"]).port, 4123);
  const ok = { host: "127.0.0.1:3000" };
  assert.equal(checkHttpRequestAccess(ok, 3000), null);
  assert.equal(checkHttpRequestAccess({ host: "localhost:3000" }, 3000), null);
  assert.equal(checkHttpRequestAccess({ host: "example.com:3000" }, 3000)?.status, 403);
  assert.equal(checkHttpRequestAccess({ host: "127.0.0.1:3000", origin: "https://evil.example" }, 3000)?.status, 403);
  assert.equal(checkHttpRequestAccess({ ...ok, origin: "http://127.0.0.1:3000" }, 3000), null);
  assert.equal(checkHttpRequestAccess(ok, 3000, "s3cret")?.status, 401);
  assert.equal(checkHttpRequestAccess({ ...ok, authorization: "Bearer s3cret" }, 3000, "s3cret"), null);
  assert.equal(checkHttpRequestAccess({ ...ok, authorization: "Bearer wrong" }, 3000, "s3cret")?.status, 401);
  const row = AGENTS.split("\n").find((l) => l.startsWith("| `C64BRIDGE_HTTP_TOKEN`"));
  assert.match(row, /`--http \[port\]`, default port 3000, `POST \/mcp` only/);
  // the default port is the literal in the server start-up code
  assert.match(fs.readFileSync(path.join(root, "src/mcp-server.ts"), "utf8"), /cli\.port \?\? 3000/);
});

// ---------------------------------------------------------------------------------------------------------------
// Start-up probe and X-Password
// ---------------------------------------------------------------------------------------------------------------

async function withServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try { return await fn(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise((resolve) => server.close(resolve)); }
}

function fakeClient(backend, reads) {
  return { getBackendType: async () => backend, readMemory: async (address, length) => { reads.push([address, length]); return { success: true, data: "00" }; } };
}

knowledgeTest(["TOOL-001", "TOOL-002", "TOOL-003", "TOOL-010"], "start-up probe: GET /v1/info and a one-byte read of $0000 on Ultimate, failure tolerated, none on VICE, X-Password sent", async () => {
  const stderr = process.stderr.write;
  const origError = console.error;
  const logged = [];
  console.error = (...args) => { logged.push(args.join(" ")); };
  process.stderr.write = () => true;
  try {
    const seen = [];
    await withServer((req, res) => { seen.push({ url: req.url, password: req.headers["x-password"] }); res.setHeader("content-type", "application/json"); res.end("{}"); }, async (baseUrl) => {
      const reads = [];
      await logConnectivity(fakeClient("c64u", reads), baseUrl, "pw");
      assert.deepEqual(seen.map((s) => s.url), ["/v1/info"]);
      assert.equal(seen[0].password, "pw");
      assert.deepEqual(reads, [["$0000", "1"]]);
      // VICE: no REST probe and no read without prewarm
      const viceReads = [];
      seen.length = 0;
      await logConnectivity(fakeClient("vice", viceReads), baseUrl, undefined, {});
      assert.deepEqual([seen.length, viceReads.length], [0, 0]);
      // with prewarm the zero-page read happens
      await logConnectivity(fakeClient("vice", viceReads), baseUrl, undefined, { vicePrewarm: true });
      assert.deepEqual(viceReads, [["$0000", "1"]]);
    });
    // an unreachable device does not throw
    const reads = [];
    await logConnectivity(fakeClient("c64u", reads), "http://127.0.0.1:9", undefined);
    assert.deepEqual(reads, []);
    assert.ok(logged.some((l) => /Skipping direct REST connectivity probe/.test(l)), "unreachable device is logged");
    // a non-2xx answer is logged and no read follows
    logged.length = 0;
    await withServer((req, res) => { res.statusCode = 500; res.end("{}"); }, async (baseUrl) => {
      const reads500 = [];
      await logConnectivity(fakeClient("c64u", reads500), baseUrl, undefined);
      assert.deepEqual(reads500, []);
    });
    assert.ok(logged.some((l) => /answered HTTP 500/.test(l)), "non-2xx answer is logged");
    assert.equal(connectivityProbeUrl("http://h/"), "http://h/v1/info");
  } finally {
    process.stderr.write = stderr;
    console.error = origError;
  }
  assert.match(oneLine(AGENTS, "TOOL-001"), /`GET \/v1\/info` and a one-byte read of `\$0000`/);
});

// ---------------------------------------------------------------------------------------------------------------
// Capability bullets of AGENTS.md name real tools, operations and arguments
// ---------------------------------------------------------------------------------------------------------------

// Literal values and words in backticks that are neither operations nor argument names.
const LITERALS = new Set([
  "hex", "dump", "png", "host", "true", "false", "stream", "started", "hires", "multicolor", "none", "ordered", "diffusion", "char", "tile",
  "full", "no-destructive", "read", "write", "builtin", "64tass", "read-only", "c64u", "vice", "u2",
  "frame_0000.png", "sequence.json", "project.json", "c64project.json", "artifacts/sidwave/", ".bin", ".spd", ".spm", ".ctm", ".tmx", ".petmate", ".koa", ".art", ".upic",
  "Koala", "Art Studio", "$D000-$DFFF", "$D020", "$02A6", "$D400", "6502-toolkit", "239.0.1.64:11000", "$0000",
  "; @timed", "; @irq", "crash_record", "th_frame", "th_mode", "th_tape", "th_halt", "c64://gamedev/crash-record", "c64://gamedev/test-hook", "data/ultimate/converters.md",
  "ageMs", "source", "results", "truncated", "warnings", "suggestion", "pass", "changedPixels", "boundingBox", "approximate", "lostInStream", "programDuplicateFrames", "judderFrames", "vector", "tearing", "clashes",
  "frameHash" /* scenario assertion */, "key" /* scenario input kind */, "prgPath" /* result field */, "SIZE", "SEQUENCE", ".include", ".incbin", "imports" /* score key */, "windowFrames" /* scenario key */, "history", "sfx", "state", "pause", "resume",
]);

// Operations that a bullet of one tool mentions for another tool; each must be an operation of that tool.
const CROSS_TOOL_OPS = new Map([
  ["capture_samples", "c64_sound"], ["analyze", "c64_sound"], ["record_analyze", "c64_sound"],
  ["diagnose", "c64_debug"], ["profile_border", "c64_debug"],
]);

/** Problems found in Markdown text that follows the "- Label: `c64_tool` (`op`, ...)" bullet style. */
export function unknownCapabilityTokens(capabilities) {
  const tools = new Map(toolRegistry.list().map((t) => {
    const properties = t.inputSchema.properties ?? {};
    return [t.name, {
      ops: new Set(properties.op?.enum ?? []),
      props: new Set(Object.keys(properties)),
      enums: new Set(Object.values(properties).flatMap((p) => p.enum ?? [])),
    }];
  }));
  const problems = [];
  // The tools named since the start of the current "- " bullet; its continuation lines (indented) keep them.
  let bulletTools = [];
  for (const line of capabilities.split("\n")) {
    if (/^- /.test(line)) bulletTools = [];
    for (const token of ticks(line.replace(/<!--.*?-->/g, ""))) {
      if (/^c64_[a-z_]+$/.test(token)) {
        if (!tools.has(token)) problems.push(`unknown tool ${token}`);
        else bulletTools.push(token);
        continue;
      }
      if (LITERALS.has(token) || /^[$.;"'{(\[\/]|\s|:\/\/|^[0-9]/.test(token)) continue;
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(token)) continue;
      // An operation, argument or enum value must belong to a tool named in the same bullet.
      if (bulletTools.some((name) => { const t = tools.get(name); return t.ops.has(token) || t.props.has(token) || t.enums.has(token); })) continue;
      const owner = CROSS_TOOL_OPS.get(token);
      if (owner && tools.get(owner).ops.has(token)) continue;
      problems.push(`unknown token ${token}`);
    }
  }
  return problems;
}

knowledgeTest(["TOOL-031", "TOOL-036", "TOOL-041", "TOOL-042", "TOOL-043", "TOOL-044", "TOOL-047", "TOOL-048", "TOOL-054", "TOOL-057", "TOOL-058", "TOOL-060", "TOOL-070"], "tools, operations and arguments named in the Capabilities bullets exist", () => {
  const capabilities = AGENTS.split("## Capabilities")[1].split("### Configuration and menu navigation")[0];
  assert.deepEqual(unknownCapabilityTokens(capabilities), []);
  // negative control: a misspelt operation, a misspelt argument and an unknown tool are reported
  assert.deepEqual(unknownCapabilityTokens("- Screen: `c64_memory` (`wait_untill`, `include_io`)"), ["unknown token wait_untill", "unknown token include_io"]);
  assert.deepEqual(unknownCapabilityTokens("- X: `c64_memry` (`read`)"), ["unknown tool c64_memry"]);
  // an operation of another tool is not accepted: record belongs to c64_test and c64_graphics, wait_for_state to c64_debug
  assert.deepEqual(unknownCapabilityTokens("- Drives: `c64_disk` (`record`, `wait_for_state`)"), ["unknown token record", "unknown token wait_for_state"]);
  assert.deepEqual(unknownCapabilityTokens("- Memory: `c64_memory` (`wait_for_state`)"), ["unknown token wait_for_state"]);
});
