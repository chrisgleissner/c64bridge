// Limits and semantics stated in doc/hardening-behavior.md, checked against src/.
// Oracle: the documentation is the specification here (it states the values that C64 Bridge is meant to
// enforce, reviewed once against src/ on 2026-12-03). The implementation is the object under test, so a change
// of a limit in src/ fails the test until the document and the registry (doc/knowledge/assertions/tool.tsv)
// are updated on purpose. Tests that read the document text fail when the document drifts from the value.
import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { DEFAULT_MAX_READ_BYTES, DISK_IMAGE_MAX_READ_BYTES } from "../../src/hostPaths.js";
import { listAllowlistKeys, lookupAllowlist } from "../../src/tasks/allowlist.js";
import {
  DEFAULT_INLINE_MS, DEFAULT_TASK_TTL_MS, INLINE_ENV_VAR, MAX_FINISHED_CALL_TASKS, MAX_INLINE_MS, MAX_WORKING_TASKS,
} from "../../src/tasks/engine.js";
import { acquireLease, assertForegroundAllowed, classifyOperation, releaseLease, __resetLeasesForTests } from "../../src/tasks/resources.js";
import { TASK_TTL_ENV } from "../../src/mcp/tasksAdapter.js";
import { getAccessMode, isEffectAllowed, configWriteEffect } from "../../src/tools/access.js";
import { DEFAULT_MAX_ITERATIONS, DEFAULT_POLL_INTERVAL_MS, MAX_MAX_ITERATIONS, MAX_POLL_INTERVAL_MS, MAX_TIMEOUT_MS, MIN_POLL_INTERVAL_MS } from "../../src/monitor/waitUntil.js";
import { MAX_BLOCKS, MAX_FINDINGS } from "../../src/testing/lint/index.js";
import { RETURN_TRAP, TOTAL_CYCLE_BUDGET } from "../../src/testing/unit.js";
import { MAX_MANIFEST_BYTES, MAX_SEGMENTS, MAX_SOURCES } from "../../src/project/manifest.js";
import { MAX_ASSERTS_PER_STEP, MAX_CAPTURES, MAX_FRAMES_LIMIT, MAX_KEY_LENGTH, MAX_WINDOW_FRAMES } from "../../src/testing/scenario.js";
import { DEFAULT_IDLE_TIMEOUT_MS, DEFAULT_MAX_WRITE_BUFFER, MAX_CONNECTIONS, MAX_LOG_ENTRIES, MAX_PAIRED_PLAYERS, MAX_SCORES } from "../../src/testing/leaderboardServer.js";
import { MAX_FUZZ_FRAMES, MAX_FUZZ_RUNS, MAX_FUZZ_TOTAL_FRAMES, MAX_SCRIPT_SEGMENTS, MAX_STATE_RANGES, MAX_STATE_RANGE_LENGTH } from "../../src/testing/fuzz.js";
import { MAX_MATRIX_CONFIGURATIONS } from "../../src/testing/matrix.js";
import { HISTORY_LINES } from "../../src/testing/frameProfileVice.js";
import { HISTORY_RESOURCE, SAFE_HISTORY_LINES } from "../../src/vice/cpuHistory.js";
import { ACTIVE_RMS } from "../../src/audio/audioAssertion.js";
import { SKILL_LIMITS, DEFAULT_SKILL_PAGE_SIZE } from "../../src/mcp/skills.js";
import { PROGRESS_HEARTBEAT_MS } from "../../src/mcp/progress.js";
import { STRUCTURED_CONTENT_ENV_VAR, toCallToolResult } from "../../src/mcp/callToolResult.js";
import { jsonResult } from "../../src/tools/responses.js";
import { REST_MAX_RESPONSE_BYTES, REST_TOTAL_DEADLINE_MS } from "../../src/loggingHttpClient.js";
import { VIDEO_MAX_HEIGHT, VIDEO_MAX_WIDTH } from "../../src/streamCapture.js";
import { VICE_MAX_FRAME_BODY_BYTES } from "../../src/vice/viceClient.js";
import { MAX_SPRITES } from "../../src/assets/sprites.js";
import { MAX_GLYPHS } from "../../src/assets/font.js";
import { MAX_CHARS } from "../../src/assets/tiles.js";
import { MAX_LED_FRAMES } from "../../src/assets/led.js";
import { UPIC_HEIGHT, UPIC_WIDTH } from "../../src/assets/upic.js";
import { SEQUENCE_MAX_FRAMES } from "../../src/assets/sequence.js";
import { MAX_CAPTURE_PAYLOAD_BYTES, MAX_PNG_FRAMES, RECORD_MAX_DURATION_MS, RECORD_MAX_FPS, RECORD_MAX_FRAMES } from "../../src/tools/registry/graphics.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const MiB = 1024 * 1024;
const doc = fs.readFileSync(path.join(root, "doc", "hardening-behavior.md"), "utf8");
const srcText = (file) => fs.readFileSync(path.join(root, "src", file), "utf8");

/** Value of a non-exported numeric constant `const NAME = <expr>;` in a source file (simple arithmetic only). */
function srcNumber(file, name) {
  const m = new RegExp(`\\bconst ${name}(?::[^=]+)?\\s*=\\s*([0-9_xXa-fA-F*+ ./()-]+?);`).exec(srcText(file));
  assert.ok(m, `const ${name} not found in src/${file}`);
  const expr = m[1].replace(/_/g, "");
  assert.ok(/^[0-9xXa-fA-F*+ ./()-]+$/.test(expr));
  return Function(`"use strict"; return (${expr});`)();
}
/** True when `text` of src/<file> matches the regular expression. */
const srcHas = (file, re) => re.test(srcText(file));

// ---------- numeric limits: [IDs, title, [actual, documented]...] ----------
const limits = [
  [["TOOL-509"], "host reads: 16 MiB, disk images 64 MiB", [[DEFAULT_MAX_READ_BYTES, 16 * MiB], [DISK_IMAGE_MAX_READ_BYTES, 64 * MiB]]],  // A:TOOL-509
  [["TOOL-510"], "bitmap input: 4096 pixels per side", [[srcNumber("vicBitmap.ts", "MAX_IMPORT_IMAGE_DIMENSION"), 4096]]],  // A:TOOL-510
  [["TOOL-518"], "run directories: 200 kept, 30 days", [[srcNumber("runArtifacts.ts", "MAX_RUNS"), 200], [srcNumber("runArtifacts.ts", "MAX_AGE_MS"), 30 * 24 * 3600 * 1000]]],  // A:TOOL-518
  [["TOOL-541"], "inline window: default 1000 ms, at most 600000 ms, variable C64BRIDGE_TASK_INLINE_MS", [[DEFAULT_INLINE_MS, 1000], [MAX_INLINE_MS, 600000], [INLINE_ENV_VAR, "C64BRIDGE_TASK_INLINE_MS"]]],  // A:TOOL-541
  [["TOOL-544"], "at most 16 working tasks", [[MAX_WORKING_TASKS, 16]]],  // A:TOOL-544
  [["TOOL-545"], "call task retention: TTL 600000 ms (0 to 86400000), 64 finished tasks, variable C64BRIDGE_TASK_TTL_MS", [  // A:TOOL-545
    [DEFAULT_TASK_TTL_MS, 600000], [MAX_FINISHED_CALL_TASKS, 64], [TASK_TTL_ENV, "C64BRIDGE_TASK_TTL_MS"],
    [srcHas("tasks/engine.ts", /"ttlMs", 0, 86_400_000\)/), true], [srcHas("tasks/engine.ts", /value >= 0 && value <= 86_400_000/), true],
  ]],
  [["TOOL-552"], "task_result waitMs at most 60000", [[srcNumber("tools/meta/background.ts", "MAX_TASK_RESULT_WAIT_MS"), 60000]]],  // A:TOOL-552
  [["TOOL-561"], "wait_until bounds", [  // A:TOOL-561
    [MAX_TIMEOUT_MS, 3600000], [MIN_POLL_INTERVAL_MS, 50], [MAX_POLL_INTERVAL_MS, 60000], [DEFAULT_POLL_INTERVAL_MS, 250], [MAX_MAX_ITERATIONS, 100000], [DEFAULT_MAX_ITERATIONS, 10000],
  ]],
  [["TOOL-568"], "lint input: 400,000 characters, 1 MiB file", [[srcNumber("tools/registry/programLint.ts", "MAX_LINT_SOURCE_CHARS"), 400000], [srcNumber("tools/registry/programLint.ts", "MAX_LINT_FILE_BYTES"), MiB]]],  // A:TOOL-568
  [["TOOL-573"], "lint result: 500 findings, 500 blocks, 16 rules", [[MAX_FINDINGS, 500], [MAX_BLOCKS, 500], [srcHas("tools/registry/programLint.ts", /maxItems: 16/), true]]],  // A:TOOL-573
  [["TOOL-575"], "unit harness return trap $FFF0", [[RETURN_TRAP, 0xfff0]]],  // A:TOOL-575
  [["TOOL-576"], "unit cases 20,000 and cycle limit 10,000,000, default 100,000", [  // A:TOOL-576
    [srcNumber("tools/registry/test.ts", "MAX_UNIT_CASES"), 20000], [srcNumber("tools/registry/test.ts", "MAX_CYCLE_LIMIT"), 10000000], [srcHas("tools/registry/test.ts", /defaultMaxCycles \?\? 100_000/), true],
  ]],
  [["TOOL-577"], "unit total budget 200,000,000 cycles", [[TOTAL_CYCLE_BUDGET, 200000000]]],  // A:TOOL-577
  [["TOOL-581"], "project manifest limits", [[MAX_MANIFEST_BYTES, 256 * 1024], [MAX_SOURCES, 256], [MAX_SEGMENTS, 64]]],  // A:TOOL-581
  [["TOOL-585b"], "external tool: 60 s and 8 s, 8 MiB output", [[srcNumber("project/toolchain.ts", "TOOL_TIMEOUT_MS"), 60000], [srcNumber("project/adapters/tassAttempts.ts", "SOURCE_TIMEOUT_MS"), 8000], [srcNumber("project/toolchain.ts", "TOOL_MAX_BUFFER"), 8 * MiB]]],  // A:TOOL-585b
  [["TOOL-589", "TOOL-590"], "scenario bounds", [  // A:TOOL-589 A:TOOL-590
    [MAX_FRAMES_LIMIT, 200000], [MAX_ASSERTS_PER_STEP, 64], [MAX_WINDOW_FRAMES, 600], [MAX_KEY_LENGTH, 80], [MAX_CAPTURES, 64],
    [srcHas("tools/registry/test.ts", /arraySchema\(objectSchema\(\{ properties: \{\}, additionalProperties: true \}\), \{ maxItems: 10_000 \}\)/), true],
    [srcNumber("tools/registry/test.ts", "MAX_TIMELINE_FILE_BYTES"), 4 * MiB],
  ]],
  [["TOOL-592"], "scenario file limits: PRG 65538 bytes, symbols 4 MiB", [[srcNumber("tools/registry/test.ts", "MAX_PRG_BYTES"), 65538], [srcNumber("tools/registry/test.ts", "MAX_SYMBOL_FILE_BYTES"), 4 * MiB]]],  // A:TOOL-592
  [["TOOL-595", "TOOL-601"], "frame clock time-outs: first stop 20 s, later 5 s (VICE and hardware)", [  // A:TOOL-595 A:TOOL-601
    [srcNumber("testing/scenarioRunnerVice.ts", "DEFAULT_FIRST_FRAME_TIMEOUT_MS"), 20000], [srcNumber("testing/scenarioRunnerVice.ts", "DEFAULT_FRAME_TIMEOUT_MS"), 5000],
    [srcNumber("testing/scenarioRunnerHardware.ts", "DEFAULT_FIRST_FRAME_TIMEOUT_MS"), 20000], [srcNumber("testing/scenarioRunnerHardware.ts", "DEFAULT_FRAME_TIMEOUT_MS"), 5000],
  ]],
  [["TOOL-599", "TOOL-600", "TOOL-602"], "hardware exact mode: 15 s prompt wait, 5 ms poll, 40 ms settle, 50.125 Hz", [  // A:TOOL-599 A:TOOL-600 A:TOOL-602
    [srcNumber("testing/scenarioRunnerHardware.ts", "DEFAULT_READY_TIMEOUT_MS"), 15000], [srcNumber("testing/scenarioRunnerHardware.ts", "DEFAULT_POLL_MS"), 5],
    [Math.ceil(2 * srcNumber("testing/scenarioRunnerHardware.ts", "PAL_FRAME_MS")), 40], [srcHas("testing/scenarioRunnerHardware.ts", /PAL_FRAME_MS = 1000 \/ 50\.125;/), true],
  ]],
  [["TOOL-606"], "test server: 1000 scores, 256 players, 16 connections, 1000 log entries, 10 s idle, 4 KiB write buffer", [  // A:TOOL-606
    [MAX_SCORES, 1000], [MAX_PAIRED_PLAYERS, 256], [MAX_CONNECTIONS, 16], [MAX_LOG_ENTRIES, 1000], [DEFAULT_IDLE_TIMEOUT_MS, 10000], [DEFAULT_MAX_WRITE_BUFFER, 4096],
  ]],
  [["TOOL-612"], "audio assertion: rms 0.005, 12000 sample pairs", [[ACTIVE_RMS, 0.005], [srcHas("tools/registry/test.ts", /captureSamples\(\{ count: 12_000/), true]]],  // A:TOOL-612
  [["TOOL-615", "TOOL-616"], "matrix: 16 configurations, 400,000 frames, diffEvery 1..1000, 2000 samples", [  // A:TOOL-615 A:TOOL-616
    [MAX_MATRIX_CONFIGURATIONS, 16], [srcNumber("tools/registry/test.ts", "MAX_MATRIX_TOTAL_FRAMES"), 400000], [srcNumber("tools/registry/test.ts", "MAX_TRACE_SAMPLES"), 2000],
    [srcHas("tools/registry/test.ts", /diffEvery: listed\(optionalSchema\(numberSchema\(\{ integer: true, minimum: 1, maximum: 1000 \}\)\)/), true],
  ]],
  [["TOOL-634"], "profile_frame: frames 1..600 default 60, 16 routines, 64 characters", [  // A:TOOL-634
    [srcHas("tools/debug.ts", /frames: optionalInteger\(1, 600, 60\)/), true], [srcHas("tools/debug.ts", /\{ maxItems: 16 \}\)\), \{ type: "array", items: \{ properties: \{ entry/), true],
    [srcHas("tools/debug.ts", /entry: addressSchema\(\{ maxLength: 64 \}\)/), true],
  ]],
  [["TOOL-637"], "profile_frame raises MonitorChisLines to 200000 and reads 16384 instructions", [[HISTORY_RESOURCE, "MonitorChisLines"], [SAFE_HISTORY_LINES, 200000], [HISTORY_LINES, 16384]]],  // A:TOOL-637
  [["TOOL-643"], "fuzz bounds", [  // A:TOOL-643
    [MAX_FUZZ_RUNS, 1000], [MAX_FUZZ_FRAMES, 100000], [MAX_FUZZ_TOTAL_FRAMES, 2000000], [MAX_STATE_RANGES, 16], [MAX_STATE_RANGE_LENGTH, 4096], [MAX_SCRIPT_SEGMENTS, 1000],
    [srcHas("tools/registry/test.ts", /maxFailures: listed\(optionalSchema\(numberSchema\(\{ integer: true, minimum: 1, maximum: 200 \}\)/), true],
    [srcHas("tools/registry/test.ts", /frameTimeoutMs: listed\(optionalSchema\(numberSchema\(\{ integer: true, minimum: 100, maximum: 60_000 \}\)/), true],
    [srcNumber("tools/registry/test.ts", "FUZZ_FRAME_TIMEOUT_MS"), 2000], [srcHas("tools/registry/test.ts", /minimum: 0, maximum: 0xffffffff/), true],
  ]],
  [["TOOL-656", "TOOL-657", "TOOL-659"], "skills: 512 files, 16 MiB, page size 100, description 1024, name 64", [  // A:TOOL-656 A:TOOL-657 A:TOOL-659
    [SKILL_LIMITS.maxFiles, 512], [SKILL_LIMITS.maxBytes, 16 * MiB], [DEFAULT_SKILL_PAGE_SIZE, 100],
    [srcHas("mcp/skills.ts", /length < 1 \|\| length > 1024/), true], [srcHas("mcp/skills.ts", /name\.length > 64/), true], [srcHas("mcp/skills.ts", /EXCLUDED_SKILLS = new Set\(\["pr-converge"\]\)/), true],
    [srcHas("mcp/skills.ts", /SAFE_SEGMENT = \/\^\[A-Za-z0-9_\]\[A-Za-z0-9\._-\]\*\$\//), true],
  ]],
  [["TOOL-666"], "progress notification every 10 s", [[PROGRESS_HEARTBEAT_MS, 10000]]],  // A:TOOL-666
  [["TOOL-673b"], "result data is in the text; structuredContent only with the variable", [  // A:TOOL-673b
    [STRUCTURED_CONTENT_ENV_VAR, "C64BRIDGE_STRUCTURED_CONTENT"],
    [toCallToolResult(jsonResult({ border: 6, rows: ["A", "B"] }), {}).content[0].text === "border: 6\nrows: A, B", true],
    ["structuredContent" in toCallToolResult(jsonResult({ border: 6 }), {}), false],
    [toCallToolResult(jsonResult({ border: 6 }), { C64BRIDGE_STRUCTURED_CONTENT: "1" }).structuredContent?.data?.border === 6, true],
  ]],
  [["TOOL-727"], "REST: 16 MiB body, 120 s total deadline, 1 MiB probe body", [[REST_MAX_RESPONSE_BYTES, 16 * MiB], [REST_TOTAL_DEADLINE_MS, 120000], [srcHas("device.ts", /maxContentLength: 1024 \* 1024/), true]]],  // A:TOOL-727
  [["TOOL-728"], "video packets: width and lines up to 512, 4096 retained packets", [[VIDEO_MAX_WIDTH, 512], [VIDEO_MAX_HEIGHT, 512], [srcNumber("videoListener.ts", "MAX_RETAINED_PACKETS"), 4096]]],  // A:TOOL-728
  [["TOOL-729"], "VICE monitor frame body up to 4 MiB", [[VICE_MAX_FRAME_BODY_BYTES, 4 * MiB]]],  // A:TOOL-729
  [["TOOL-691", "TOOL-690"], "converters: 256 sprites, 256 glyphs, cell 192x210, name 32 characters", [  // A:TOOL-691 A:TOOL-690
    [MAX_SPRITES, 256], [MAX_GLYPHS, 256], [srcHas("tools/graphicsConvert.ts", /MAX_FIGURE = \{ width: 8 \* SPRITE_WIDTH, height: 10 \* SPRITE_HEIGHT \}/), true], [srcHas("tools/graphicsConvert.ts", /cellLimit\(args\.cellWidth, "cellWidth", MAX_FIGURE\.width\)/), true],
    [srcHas("tools/graphicsConvert.ts", /cellLimit\(args\.cellHeight, "cellHeight", MAX_FIGURE\.height\)/), true], [srcHas("assets/output.ts", /\^\[A-Za-z\]\[A-Za-z0-9_\]\{0,31\}\$/), true],
  ]],
  [["TOOL-682"], "convert_tiles: 256 characters, tile size up to 64", [[MAX_CHARS, 256], [srcHas("tools/graphicsConvert.ts", /cellLimit\(args\.tileWidth, "tileWidth", 64\)/), true]]],  // A:TOOL-682
  [["TOOL-693"], "capture_sequence: 1 to 2000 frames", [[SEQUENCE_MAX_FRAMES, 2000]]],  // A:TOOL-693
  [["TOOL-697", "TOOL-699", "TOOL-700"], "analyze_motion: 2000 files, 1024x1024, 32 rectangles, lists of 100", [  // A:TOOL-697 A:TOOL-699 A:TOOL-700
    [srcNumber("tools/graphicsMotion.ts", "MAX_FILES"), 2000], [srcNumber("tools/graphicsMotion.ts", "MAX_DIMENSION"), 1024], [srcNumber("tools/graphicsMotion.ts", "MAX_SPRITES"), 32], [srcNumber("tools/graphicsMotion.ts", "LIST_LIMIT"), 100],
  ]],
  [["TOOL-702"], "convert_upic 384x256, convert_led 1..256 frames", [[UPIC_WIDTH, 384], [UPIC_HEIGHT, 256], [MAX_LED_FRAMES, 256]]],  // A:TOOL-702
  [["TOOL-717"], "BASIC line numbers up to 63999", [[srcNumber("tools/programRunners.ts", "BASIC_MAX_LINE"), 63999]]],  // A:TOOL-717
  [["TOOL-769"], "record: 1..25 fps, 200..30000 ms, 300 frames", [[RECORD_MAX_FPS, 25], [RECORD_MAX_DURATION_MS, 30000], [RECORD_MAX_FRAMES, 300], [srcHas("tools/registry/graphics.ts", /minimum: 200, maximum: RECORD_MAX_DURATION_MS/), true]]],  // A:TOOL-769
  [["TOOL-771"], "stream status: 100..2000 ms, default 500", [[srcHas("tools/registry/stream.ts", /minimum: 100, maximum: 2000, default: 500/), true]]],  // A:TOOL-771
  [["TOOL-772"], "captures: 2 MiB payload, 4 PNG frames", [[MAX_CAPTURE_PAYLOAD_BYTES, 2 * MiB], [MAX_PNG_FRAMES, 4]]],  // A:TOOL-772
  [["TOOL-774"], "knowledge queries: 32 terms", [[srcHas("rag/retriever.ts", /rawTerms\.slice\(0, 32\)/), true]]],  // A:TOOL-774
];

/** Numbers that a document line states, with thousands separators removed and units converted (KiB, MiB, s, days; `$` hex). */
export function documentNumbers(text) {
  const out = new Set();
  const t = text.replace(/<!--.*?-->/g, "").replace(/(?<=\d),(?=\d{3}\b)/g, "");
  const words = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
  for (const m of t.matchAll(/\b(one|two|three|four|five|six|seven|eight|nine|ten)\b/gi)) out.add(words.indexOf(m[1].toLowerCase()) + 1);
  for (const m of t.matchAll(/\$([0-9A-Fa-f]{2,4})\b/g)) out.add(parseInt(m[1], 16));
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)(?: (KiB|MiB|s|days|ms))?\b/g)) {
    const n = Number(m[1]);
    out.add(n);
    if (m[2] === "KiB") out.add(n * 1024);
    if (m[2] === "MiB") out.add(n * MiB);
    if (m[2] === "s") out.add(n * 1000);
    if (m[2] === "days") out.add(n * 24 * 3600 * 1000);
  }
  return out;
}
/** Document lines that carry any of the IDs. */
const documentLines = (ids) => doc.split("\n").filter((l) => ids.some((id) => l.includes(`A:${id}`)));
/** Differences between the documented values of a limits row and the numbers or names in the document lines of its IDs. */
export function limitDocumentProblems(ids, pairs, lines) {
  const problems = [];
  const text = lines.join("\n");
  if (lines.length === 0) return [`no document line carries ${ids.join(", ")}`];
  const numbers = documentNumbers(text);
  for (const [, documented] of pairs) {
    if (typeof documented === "number" && !numbers.has(documented)) problems.push(`${documented} is not stated in the document line of ${ids.join(", ")}`);
    if (typeof documented === "string" && !text.includes(documented)) problems.push(`"${documented}" is not stated in the document line of ${ids.join(", ")}`);
  }
  return problems;
}

for (const [ids, title, pairs] of limits) {
  knowledgeTest(ids, `hardening limit: ${title}`, () => {
    // The second member of each pair is the value the document is meant to state; the source constant must equal it
    // and the document line carrying the ID must state it too.
    for (const [actual, documented] of pairs) assert.deepEqual(actual, documented);
    assert.deepEqual(limitDocumentProblems(ids, pairs, documentLines(ids)), []);
  });
}

knowledgeTest(["TOOL-561", "TOOL-509"], "the limit check detects a document line that states another value (negative case)", () => {
  const line = documentLines(["TOOL-509"])[0];
  assert.deepEqual(limitDocumentProblems(["TOOL-509"], [[0, 16 * MiB], [0, 64 * MiB]], [line]), []);
  assert.equal(limitDocumentProblems(["TOOL-509"], [[0, 16 * MiB]], [line.replace("16 MiB", "32 MiB")]).length, 1);
  assert.equal(limitDocumentProblems(["TOOL-509"], [[0, 16 * MiB]], []).length, 1);
  assert.throws(() => srcNumber("tasks/engine.ts", "NO_SUCH_CONSTANT"));
});

// ---------- documented values that the Markdown itself carries ----------
knowledgeTest(["TOOL-622"], "machine profile: turbo speeds and REU sizes match the document line", () => {
  const line = doc.split("\n").find((l) => l.includes("A:TOOL-622"));
  assert.ok(line, "document line for TOOL-622");
  const speeds = /MHz out of ([0-9, ]+) \(1 = off\)/.exec(line)[1].split(",").map((s) => Number(s.trim()));
  const sizes = /`reu\.sizeMb` is one of ([0-9., ]+)\./.exec(line)[1].split(",").map((s) => Number(s.trim()));
  const src = srcText("machineProfile.ts");
  assert.deepEqual(speeds, JSON.parse(/const TURBO_MHZ = (\[[^\]]+\])/.exec(src)[1]));
  assert.deepEqual(sizes, JSON.parse(/const REU_SIZES_MB = (\[[^\]]+\])/.exec(src)[1]));
  assert.deepEqual([speeds.length, sizes.length], [17, 8]);
});

// ---------- allowlist table ----------
function parseAllowlistTable(text) {
  const rows = [];
  for (const line of text.split("\n")) {
    const m = /^\| (`[^|]+`) \| (read|write|destructive) \| (observe|exclusive|none) \| (honoured|bounded) \| <!-- A:(TOOL-\d+) -->/.exec(line);
    if (!m) continue;
    const names = [...m[1].matchAll(/`([^`]+)`/g)].map((x) => x[1]);
    const tool = names[0].split(".")[0];
    const keys = names.map((n, i) => (i === 0 || n.includes(".") ? n : `${tool}.${n}`));
    rows.push({ keys, effect: m[2], lease: m[3], cancellation: m[4], id: m[5] });
  }
  return rows;
}
/** Differences between documented rows and the allowlist entries; empty when they agree. */
function allowlistDifferences(rows) {
  const problems = [];
  const seen = new Set();
  for (const row of rows) {
    for (const key of row.keys) {
      seen.add(key);
      const entry = lookupAllowlist(key);
      if (!entry) { problems.push(`${key}: documented but not in the allowlist`); continue; }
      for (const field of ["effect", "lease", "cancellation"]) if (entry[field] !== row[field]) problems.push(`${key}: ${field} is ${entry[field]}, documented ${row[field]}`);
    }
  }
  for (const key of listAllowlistKeys()) if (!seen.has(key)) problems.push(`${key}: in the allowlist but not documented`);
  return problems;
}
// Row tests below carry the IDs of the table rows through row.id: A:TOOL-521 A:TOOL-522 A:TOOL-523 A:TOOL-524 A:TOOL-525 A:TOOL-526 A:TOOL-527 A:TOOL-528 A:TOOL-529 A:TOOL-530 A:TOOL-531 A:TOOL-532 A:TOOL-533 A:TOOL-534 A:TOOL-535 A:TOOL-536
const tableRows = parseAllowlistTable(doc);
knowledgeTest(["TOOL-520"], "every allowlisted operation is documented with its effect, lease and cancellation, and nothing else", () => {
  assert.equal(tableRows.length, 16);
  assert.deepEqual(allowlistDifferences(tableRows), []);
  assert.equal(listAllowlistKeys().length, 23);
});
for (const row of tableRows) {
  knowledgeTest([row.id], `allowlist row ${row.keys.join(", ")}`, () => {
    assert.deepEqual(allowlistDifferences(tableRows).filter((p) => row.keys.some((k) => p.startsWith(`${k}:`))), []);
  });
}
knowledgeTest(["TOOL-520", "TOOL-524"], "the allowlist comparison fails for a wrong or missing row (negative case)", () => {
  const wrong = tableRows.map((r) => (r.keys.includes("c64_debug.profile_frame") ? { ...r, lease: "observe" } : r));
  assert.ok(allowlistDifferences(wrong).some((p) => p.startsWith("c64_debug.profile_frame: lease")));
  assert.ok(allowlistDifferences(tableRows.slice(1)).some((p) => p.includes("in the allowlist but not documented")));
});
knowledgeTest(["TOOL-548"], "capture_frame and bundle_run are the only operations that ignore the abort signal", () => {
  const bounded = listAllowlistKeys().filter((k) => lookupAllowlist(k).cancellation === "bounded").sort();
  assert.deepEqual(bounded, ["c64_graphics.capture_frame", "c64_program.bundle_run"]);
});
knowledgeTest(["TOOL-537"], "host-only SIDSource operations hold no lease and are never blocked by an exclusive lease", () => {
  __resetLeasesForTests();
  const lease = acquireLease({ taskId: "t1", backendId: "c64u", mode: "exclusive", tool: "c64_graphics", op: "capture_sequence", pinned: false });
  try {
    for (const op of ["formats", "inspect", "convert", "validate", "lint", "format", "transform", "complete", "reconstruct", "render", "extract_instruments", "analyze_music", "compare", "sid_info", "sid_edit", "preserve"]) {
      assert.equal(classifyOperation("c64_sidsource", op, "read", "c64u"), "host-only", op);
      assertForegroundAllowed({ tool: "c64_sidsource", op, effect: "read", backendId: "c64u" });
    }
    for (const op of ["compose", "compile", "retarget"]) assert.notEqual(classifyOperation("c64_sidsource", op, "read", "c64u"), "host-only", op);
  } finally { releaseLease(lease); __resetLeasesForTests(); }
});

// ---------- leases and classes ----------
knowledgeTest(["TOOL-554"], "unclassified operations follow their effect", () => {
  assert.equal(classifyOperation("c64_memory", "read", "read", "c64u"), "passive-read");
  assert.equal(classifyOperation("c64_memory", "read", "read", "vice"), "interrupting-read");
  assert.equal(classifyOperation("c64_memory", "write", "write", "c64u"), "memory-write");
  assert.equal(classifyOperation("c64_system", "reset", "destructive", "c64u"), "reset-power");
  assert.equal(classifyOperation("c64_select_backend", "select", "write", "c64u"), "backend-switch");
});
knowledgeTest(["TOOL-557", "TOOL-558", "TOOL-559", "TOOL-555"], "exclusive and observe leases block exactly the documented classes", () => {
  __resetLeasesForTests();
  const exclusive = acquireLease({ taskId: "ex", backendId: "c64u", mode: "exclusive", tool: "c64_sound", op: "capture_samples", pinned: false });
  try {
    const blocked = [["c64_memory", "write", "write"], ["c64_program", "run_prg", "write"], ["c64_system", "reset", "destructive"], ["c64_input", "key", "write"], ["c64_graphics", "capture_frame", "read"], ["c64_config", "set", "write"], ["c64_select_backend", "select", "write"]];
    for (const [tool, op, effect] of blocked) {
      assert.throws(() => assertForegroundAllowed({ tool, op, effect, backendId: "c64u" }), /resource_conflict|blocked by task ex/, `${tool}.${op}`);
    }
    assertForegroundAllowed({ tool: "c64_memory", op: "write", effect: "write", backendId: "vice" }); // a lease holds only its own backend
    assertForegroundAllowed({ tool: "c64_memory", op: "read", effect: "read", backendId: "c64u" });
    assertForegroundAllowed({ tool: "c64_rag", op: "docs", effect: "read", backendId: "c64u" });
    assert.throws(() => acquireLease({ taskId: "ex2", backendId: "c64u", mode: "exclusive", tool: "c64_test", op: "fuzz", pinned: false }), /already holds the exclusive lease/);
    assertForegroundAllowed({ tool: "c64_memory", op: "write", effect: "write", backendId: "c64u" }, "ex"); // the task's own calls bypass its own lease
    // interval starts are classified by their operation
    assert.throws(() => assertForegroundAllowed({ tool: "c64_system", op: "start_task", taskOperation: "write", backendId: "c64u" }), /blocked by task ex/);
    assertForegroundAllowed({ tool: "c64_system", op: "start_task", taskOperation: "read_screen", backendId: "c64u" });
  } finally { releaseLease(exclusive); __resetLeasesForTests(); }
  const observe = acquireLease({ taskId: "ob", backendId: "c64u", mode: "observe", tool: "c64_memory", op: "wait_for_text", pinned: false });
  const pinned = acquireLease({ taskId: "ob2", backendId: "c64u", mode: "observe", tool: "c64_memory", op: "wait_until", pinned: true });
  try {
    assertForegroundAllowed({ tool: "c64_memory", op: "write", effect: "write", backendId: "c64u" });
    assert.throws(() => assertForegroundAllowed({ tool: "c64_select_backend", op: "select", effect: "write", backendId: "c64u" }), /blocked by task ob /);
  } finally { releaseLease(observe); releaseLease(pinned); __resetLeasesForTests(); }
  const onlyPinned = acquireLease({ taskId: "ob3", backendId: "c64u", mode: "observe", tool: "c64_memory", op: "wait_until", pinned: true });
  try { assertForegroundAllowed({ tool: "c64_select_backend", op: "select", effect: "write", backendId: "c64u" }); } finally { releaseLease(onlyPinned); __resetLeasesForTests(); }
});

// ---------- access mode ----------
knowledgeTest(["TOOL-512"], "access mode: default full, case-insensitive values, unknown value fails closed to read-only", () => {
  assert.equal(getAccessMode({}), "full");
  assert.equal(getAccessMode({ C64BRIDGE_ACCESS: "  " }), "full");
  assert.equal(getAccessMode({ C64BRIDGE_ACCESS: "No-Destructive" }), "no-destructive");
  assert.equal(getAccessMode({ C64BRIDGE_ACCESS: "READ-ONLY" }), "read-only");
  const written = [];
  const original = process.stderr.write;
  process.stderr.write = (chunk) => { written.push(String(chunk)); return true; };
  try {
    assert.equal(getAccessMode({ C64BRIDGE_ACCESS: "knowledge-test-value" }), "read-only");
    assert.equal(getAccessMode({ C64BRIDGE_ACCESS: "knowledge-test-value" }), "read-only");
  } finally { process.stderr.write = original; }
  assert.equal(written.filter((w) => w.includes("knowledge-test-value")).length, 1, "one warning per value");
  assert.equal(isEffectAllowed("read-only", "write"), false);
  assert.equal(isEffectAllowed("no-destructive", "destructive"), false);
  assert.equal(isEffectAllowed("no-destructive", "write"), true);
});
knowledgeTest(["TOOL-515"], "c64_config writes to network categories (or wildcard categories) are destructive", () => {
  for (const category of ["Network Settings", "WiFi settings", "Wi-Fi", "Ethernet", "Modem Settings", "NETWORK", "U64*", "Net?ork"]) {
    assert.equal(configWriteEffect("set", { category }), "destructive", category);
  }
  for (const category of ["U64 Specific Settings", "Audio Mixer", "Clock Settings"]) assert.equal(configWriteEffect("set", { category }), undefined, category);
  assert.equal(configWriteEffect("batch_update", { updates: { "Network Settings": { x: 1 } } }), "destructive");
  assert.equal(configWriteEffect("batch_update", { "Audio Mixer": { x: 1 } }), undefined);
  assert.equal(configWriteEffect("get", { category: "Network Settings" }), undefined);
});
