// Every fact in the structured data of a tool result is in the text the client gets: MCP clients pass
// only one of the two to the model, so data that is missing from the text never reaches an agent.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toCallToolResult } from "../src/mcp/callToolResult.js";
import { unknownErrorResult } from "../src/tools/errors.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { context, withMocks } from "./helpers/gd2Mocks.mjs";
import { missingFacts, textOf } from "./helpers/wireText.mjs";

const ASM = `* = $0810
start: inc $0400
 lda #1
loop: jmp loop
`;
const SCORE_FILE = fileURLToPath(new URL("../data/sound/examples/chiptune_drive.yaml", import.meta.url));

/** The message says that the start was not observed; a drained keyboard buffer is the normal case. */
const START = { ignore: ["execution", "keyboard"] };

/** Calls that run on a backend, in order; `ignore` names data keys the text states in another form, with the reason. */
const CALLS = {
  vice: [
    ["c64_program", { op: "upload_run_basic", program: '10 PRINT "HI"\n20 PRINT "HI"' }, { ignore: ["entryAddress"] }], // decimal form of the load address
    ["c64_program", { op: "upload_run_asm", program: ASM }, START],
    ["c64_program", { op: "upload_run_asm", program: ASM, listing: true }, { ignore: [...START.ignore, "labels", "listing"] }], // the text gives the path once with the three extensions
    ["c64_program", { op: "lint", source: ASM, cycles: true }],
    ["c64_memory", { op: "read_screen" }, { ignore: ["length"] }], // length of the screen text that is shown
    ["c64_memory", { op: "read", address: "start", length: 16 }],
    ["c64_memory", { op: "read", address: "$0810", length: 32, format: "dump" }, { ignore: ["hexData"] }], // the dump shows the bytes
    ["c64_memory", { op: "write", address: "$C000", bytes: "$A9004C" }],
    ["c64_memory", { op: "fill_memory", address: "$C000", length: 8, pattern: "AA" }],
    ["c64_memory", { op: "disassemble", address: "start", instructionCount: 5 }, { ignore: ["undocumented"] }], // marked with * when true
    ["c64_memory", { op: "search_memory", startAddress: "$0800", endAddress: "$08FF", pattern: "EE" }],
    ["c64_memory", { op: "compare_memory", address1: "$0800", address2: "$C000", length: 16 }],
    ["c64_memory", { op: "find_variable", test: "start" }],
    ["c64_debug", { op: "create_checkpoint", address: "start" }],
    ["c64_debug", { op: "list_checkpoints" }],
    ["c64_debug", { op: "get_registers" }, { ignore: ["value"] }], // decimal form of hex
    ["c64_graphics", { op: "get_display_state" }],
    ["c64_graphics", { op: "capture_frame", format: "png" }],
    ["c64_input", { op: "write_text", text: "A" }],
    ["c64_vice", { op: "version" }],
    ["c64_disk", { op: "list_drives" }],
    ["c64_select_backend", { op: "select", backend: "vice" }],
    ["c64_config", { op: "info" }],
    // The place in the task folder and the owner are bookkeeping of the server.
    ["c64_system", { op: "list_tasks" }, { ignore: ["ownerPid", "ownerSession", "id", "type", "folder", "maxIterations", "nextRunAt", "startedAt", "updatedAt", "stoppedAt", "lastResult"] }],
    ["c64_test", { op: "unit", source: "* = $1000\nf: lda #1\n rts\n", entry: "f", cases: [{ in: {}, expect: { a: 2 } }] }],
    ["c64_sidsource", { op: "formats" }, { ignore: ["losses", "approximateNote"] }], // the text says that formats with from states them
    ["c64_sidsource", { op: "validate", inputPath: "tune.yaml" }],
    ["c64_sidsource", { op: "lint", inputPath: "tune.yaml" }],
    ["c64_sidsource", { op: "inspect", inputPath: "tune.yaml" }],
    ["c64_sidsource", { op: "analyze_music", inputPath: "tune.yaml", durationSeconds: 5 }, { ignore: ["method", "runs", "barLabels", "occurrences", "summary"] }], // completeFile names the file that holds them
    ["c64_sidsource", { op: "compile", inputPath: "tune.yaml", output: "sid", outputPath: "tune.sid" }],
    ["c64_sidsource", { op: "sid_info", inputPath: "tune.sid" }],
    ["c64_sidsource", { op: "compose", style: "ambient", seed: 1, outputPath: "new.yaml", includeScore: true }],
    ["c64_project", { op: "init", dir: "game", name: "game", toolchain: "builtin" }],
    ["c64_project", { op: "build", dir: "game" }],
    ["c64_project", { op: "status", dir: "game" }],
  ],
  c64u: [
    ["c64_system", { op: "pause" }],
    ["c64_system", { op: "resume" }],
    ["c64_config", { op: "info" }],
    ["c64_config", { op: "list" }],
    ["c64_config", { op: "get", category: "Audio" }],
    ["c64_drive", { op: "power_on", drive: "drive8" }],
    ["c64_disk", { op: "list_drives" }],
    ["c64_disk", { op: "mount", drive: "drive8", image: "/tmp/demo.d64" }],
    ["c64_printer", { op: "print_text", text: "HELLO" }],
    ["c64_stream", { op: "status" }],
    ["c64_sound", { op: "set_volume", volume: 7 }],
    ["c64_sound", { op: "note_on", voice: 1, note: "C4" }],
    ["c64_extract", { op: "sprites", address: "$2000", length: 64 }],
  ],
};

/** Facts the client would not see, or structured data that was sent as JSON. */
function problemsOf(label, result, ignore) {
  const wire = toCallToolResult(result, { C64BRIDGE_MAX_RESULT_CHARS: "0" }); // the text that a file holds when it is long
  const text = textOf(wire);
  const problems = missingFacts(result.structuredContent?.data, text, result.wire?.text === undefined ? ignore : [...(ignore ?? []), "message"]).map((fact) => `${label}: ${fact} is not in the text`);
  if ("structuredContent" in wire) problems.push(`${label}: structuredContent is sent`);
  if (/(^|\n)[[{]"/.test(text)) problems.push(`${label}: JSON is sent: ${text.slice(0, 200)}`);
  if (process.env.SHOW_WIRE_TEXT) console.log(`## ${label}\n${text.slice(0, 1500)}\n`);
  return problems;
}

async function runCalls(client, backend) {
  const seen = new Set();
  const problems = [];
  for (const [tool, args, { ignore = [] } = {}] of CALLS[backend]) {
    const label = `${tool} ${args.op} on ${backend}`;
    let result;
    try { result = await toolRegistry.invoke(tool, args, context(client, backend)); }
    catch (error) { result = unknownErrorResult(error); }
    if (result.isError) problems.push(`${label} failed: ${textOf(result)}`);
    else problems.push(...problemsOf(label, result, ignore));
    seen.add(tool);
  }
  return { seen, problems };
}

test("the text of a result of every tool states all structured data and holds no JSON", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-wire-"));
  const previous = process.cwd();
  const previousState = process.env.C64_TASK_STATE_FILE;
  process.chdir(directory);
  fs.copyFileSync(SCORE_FILE, "tune.yaml");
  // One finished task of a known kind, whatever tasks other tests have left.
  const at = "2026-01-02T03:04:05.000Z";
  process.env.C64_TASK_STATE_FILE = path.join(directory, "tasks.json");
  fs.writeFileSync("tasks.json", JSON.stringify({ tasks: [{
    id: "1_screen_poll", name: "screen_poll", type: "background", operation: "read_screen", args: {}, backendId: "vice", intervalMs: 750, maxIterations: null, iterations: 3,
    status: "error", startedAt: at, updatedAt: at, stoppedAt: at, nextRunAt: null, lastError: "the emulator has ended", lastResult: null, folder: "tasks/background/1_screen_poll", ownerPid: 1, ownerSession: "other",
  }] }));
  try {
    const seen = new Set();
    const problems = [];
    for (const backend of ["vice", "c64u"]) {
      await withMocks(backend, async (client) => {
        const outcome = await runCalls(client, backend);
        outcome.seen.forEach((tool) => seen.add(tool));
        problems.push(...outcome.problems);
      });
    }
    // c64_rag and c64_batch have tests of their own below.
    const untested = toolRegistry.list().map(({ name }) => name).filter((name) => !seen.has(name) && !["c64_rag", "c64_batch"].includes(name));
    assert.deepEqual(untested, [], "add a representative call for a new tool");
    assert.deepEqual(problems, []);
  } finally {
    process.chdir(previous);
    if (previousState === undefined) delete process.env.C64_TASK_STATE_FILE; else process.env.C64_TASK_STATE_FILE = previousState;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

const invoke = (tool, args, ctx) => toolRegistry.invoke(tool, args, ctx).catch((error) => unknownErrorResult(error));

test("a batch and a finished task state the text that each call would have returned alone", async () => {
  await withMocks("vice", async (client) => {
    const ctx = context(client, "vice");
    const read = ["c64_memory", { op: "read", address: "$0400", length: 4 }];
    const alone = textOf(toCallToolResult(await invoke(...read, ctx)));
    const shot = { tool: "c64_graphics", args: { op: "capture_frame", format: "png" }, description: "after" };
    const batch = toCallToolResult(await invoke("c64_batch", { stopOnError: false, commands: [{ tool: read[0], args: read[1] }, { tool: "c64_memory", args: { op: "read" } }, shot] }, ctx));
    const text = textOf(batch).replace(/\d+ ms/g, "N ms");
    assert.ok(text.startsWith(`2 of 3 commands succeeded, 1 failed (N ms).\n\n[0] c64_memory read (N ms):\n${alone}\n\n[1] c64_memory read (N ms) FAILED:\n`), text);
    assert.match(text, /\n\[2\] c64_graphics capture_frame \(after, N ms, 1 image\(s\) follow\):\nbackend: vice\n/);
    assert.deepEqual(batch.content.map(({ type }) => type), ["text", "image"]);
    assert.equal(batch.isError, true);

    const stopped = textOf(toCallToolResult(await invoke("c64_batch", { commands: [{ tool: "c64_nope", args: {} }, { tool: read[0], args: read[1] }] }, ctx)));
    assert.match(stopped, /^0 of 2 commands succeeded, 1 failed, 1 not run/);

    await invoke("c64_system", { op: "start_task", name: "wire", operation: "c64_memory.wait_for_text", arguments: { pattern: "READY." } }, ctx);
    const task = textOf(toCallToolResult(await invoke("c64_system", { op: "task_result", name: "wire", waitMs: 5000 }, ctx)));
    assert.match(task, /^Task wire: completed\.\nmatched: true\nmatch: index=\d+ length=6 text=READY\.\nelapsedMs: \d+\nid: /);
    assert.equal(task.match(/READY\./g).length, 1, "the result is stated once");
  });
});

test("a documentation search states its passages once, with the link that can be read", async () => {
  const rag = { retrieve: async () => [{ snippet: "LDA #1\nSTA $D020", score: 0.9, origin: "data/x.md#Border", uri: "c64://x#Border", licenseSpdxId: "MIT" }] };
  const text = textOf(toCallToolResult(await invoke("c64_rag", { op: "asm", q: "border colour" }, { ...context({}, "vice"), rag })));
  assert.match(text, /^1\. c64:\/\/x#Border \| license: MIT \(score=0\.900\)\n   LDA #1\n   STA \$D020$/);
});

test("a failed assembly reports every error, alone and in a batch", async () => {
  const program = "* = $0810\n lda 100,q\n sta nolabel\n bne $9999\n foo #1\n rts";
  const ctx = context({}, "vice");
  const text = textOf(toCallToolResult(await invoke("c64_program", { op: "upload_run_asm", program }, ctx)));
  assert.match(text, /^Assembly failed with 4 errors:\n/);
  const lines = text.split("\n").slice(1, 5);
  assert.match(text.split("\n")[5], /^\(input\):4: warning: /, "warnings follow the errors");
  assert.deepEqual(lines.map((line) => /^\(input\):(\d+): .+: (.+)$/.exec(line)?.slice(1)), [["2", "lda 100,q"], ["3", "sta nolabel"], ["4", "bne $9999"], ["5", "foo #1"]]);
  const batch = await invoke("c64_batch", { commands: [{ tool: "c64_program", args: { op: "upload_run_asm", program } }] }, ctx);
  assert.equal(batch.structuredContent.data.results[0].error, text);
  assert.ok(textOf(toCallToolResult(batch)).endsWith(text));

  const many = textOf(toCallToolResult(await invoke("c64_program", { op: "upload_run_asm", program: ` * = $0810\n${Array.from({ length: 30 }, (_, index) => ` lda gone${index}\n`).join("")}` }, ctx))).split("\n");
  assert.equal(many[0], "Assembly failed with 30 errors:");
  assert.equal(many.length, 22);
  assert.equal(many[21], "10 more not shown.");
  const unit = textOf(toCallToolResult(await invoke("c64_test", { op: "unit", source: "f: ldq #1\n rts\n g", entry: "f", cases: [{ in: {}, expect: {} }] }, ctx)));
  assert.match(unit, /^Assembly failed with \d errors?:\n\(input\):1: /);
});
