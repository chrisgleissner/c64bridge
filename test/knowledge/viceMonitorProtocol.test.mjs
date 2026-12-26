// VICE binary monitor protocol: data/vice/vice-binary-monitor-spec.md against
//  (1) test/fixtures/knowledge/vice/monitor-binary-3.11.json, an extract of VICE 3.10 src/monitor/monitor_binary.c
//      (revision, file hash and extractor: test/fixtures/knowledge/vice/viceMonitorSource.mjs), table-driven, always runs;
//  (2) experiments on x64sc over the binary monitor socket (gating, ROM images, lock: test/helpers/knowledgeVice.mjs; the VICE version
//      is written to the test output; assertions that need VICE 3.10 are skipped one by one on older versions).
// Run an experiment locally under `flock /tmp/c64bridge-knowledge-vice.lock` so that auditors do not start VICE together.
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { VICE_DRIVE_ARGS, viceAtLeast, viceKnowledgeTest, whenViceAtLeast, withViceLock } from "../helpers/knowledgeVice.mjs";
import { startViceProcess } from "../../src/vice/process.js";
import { C64Client } from "../../src/c64Client.js";
import { ViceBackend } from "../../src/device.js";
import { getPlatformStatus, setPlatform } from "../../src/platform.js";
import { toolRegistry } from "../../src/tools/registry/index.js";
import { extractMonitorDefinitions, sha256 } from "../fixtures/knowledge/vice/viceMonitorSource.mjs";
import { Monitor, SHORT_BODIES, delay, u16, u32, text, frameTypes, memGet } from "./viceMonitorClient.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const fixture = JSON.parse(fs.readFileSync(path.join(root, "test/fixtures/knowledge/vice/monitor-binary-3.11.json"), "utf8"));
// Values observed on x64sc 3.10 PAL; the live steps below reproduce the ones they name, so the recording can be repeated.
const recorded = JSON.parse(fs.readFileSync(path.join(root, "test/fixtures/knowledge/vice/monitor-recorded-x64sc-3.11.json"), "utf8"));
const docPath = "data/vice/vice-binary-monitor-spec.md";
const docLines = fs.readFileSync(path.join(root, docPath), "utf8").split("\n").map((l) => l.replace(/<!--.*?-->/g, "").trimEnd());

// ---------- document parsing ----------
const hex = (s) => parseInt(String(s).replace(/[`\s]/g, "").replace(/^0x/i, ""), 16);
const cell = (s) => s.replace(/`/g, "").trim();

/** Rows (cell arrays) of the first table after the first line that matches `heading`. */
export function tableAfter(lines, heading) {
  const start = lines.findIndex((l) => heading.test(l));
  if (start < 0) throw new Error(`heading not found: ${heading}`);
  let i = start + 1;
  while (i < lines.length && !lines[i].startsWith("|")) i += 1;
  const rows = [];
  for (; i < lines.length && lines[i].startsWith("|"); i += 1) {
    const cells = lines[i].split("|").slice(1, -1).map((c) => c.trim());
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    rows.push(cells);
  }
  return rows.slice(1); // without the header row
}

/** Lines of the section that starts at the first line matching `heading` and ends before the next line matching `stop`. */
export function section(lines, heading, stop) {
  const start = lines.findIndex((l) => heading.test(l));
  if (start < 0) throw new Error(`heading not found: ${heading}`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => stop.test(l));
  return end < 0 ? rest : rest.slice(0, end);
}

const CMD = (name) => fixture.commands[`e_MON_CMD_${name}`];
const RSP = (name) => fixture.responses[`e_MON_RESPONSE_${name}`];
const ERR = (name) => fixture.errors[`e_MON_ERR_${name}`];
const errCodeOf = (enumName) => fixture.errors[enumName];

/** Human name used by the document for a command enum such as MEM_GET. */
export function docCommandName(enumName) {
  const base = enumName.replace(/^e_MON_CMD_/, "");
  const special = { AUTOSTART: "Autostart / Autoload", CPUHISTORY_GET: "CPU History", VICE_INFO: "VICE Info" };
  if (special[base]) return special[base];
  return base.split("_").map((w) => (w === "MEM" ? "Memory" : w[0] + w.slice(1).toLowerCase())).join(" ");
}

const directResponses = (cmdEnum) => fixture.handlers[cmdEnum].responses.map((r) => fixture.responses[r]).sort((a, b) => a - b);

// ---------- table checks (pure, also used on corrupted copies) ----------
export function checkCommandTable(rows, fx) {
  const problems = [];
  const commands = Object.entries(fx.commands).filter(([, v]) => v !== 0);
  if (rows.length !== commands.length) problems.push(`${rows.length} rows, source has ${commands.length} commands`);
  for (const [name, value] of commands) {
    const row = rows.find((r) => hex(r[1]) === value);
    if (!row) { problems.push(`${name} (0x${value.toString(16)}) has no row`); continue; }
    if (cell(row[0]) !== docCommandName(name)) problems.push(`0x${value.toString(16)}: name "${cell(row[0])}", expected "${docCommandName(name)}"`);
    const direct = [...new Set([...row[2].matchAll(/0x([0-9a-fA-F]{2})/g)].map((m) => parseInt(m[1], 16)))].sort((a, b) => a - b);
    const expected = fx.handlers[name].responses.map((r) => fx.responses[r]).sort((a, b) => a - b);
    if (JSON.stringify(direct) !== JSON.stringify(expected)) problems.push(`${name}: direct response ${JSON.stringify(direct)}, source ${JSON.stringify(expected)}`);
  }
  return problems;
}

const ERROR_WORDS = {
  e_MON_ERR_OK: /^OK$/, e_MON_ERR_OBJECT_MISSING: /does not exist/i, e_MON_ERR_INVALID_MEMSPACE: /memspace/i,
  e_MON_ERR_CMD_INVALID_LENGTH: /command length/i, e_MON_ERR_INVALID_PARAMETER: /parameter/i,
  e_MON_ERR_CMD_INVALID_API_VERSION: /API version/i, e_MON_ERR_CMD_INVALID_TYPE: /unknown command/i, e_MON_ERR_CMD_FAILURE: /failure/i,
};
export function checkErrorTable(rows, fx) {
  const problems = [];
  const entries = Object.entries(fx.errors);
  if (rows.length !== entries.length) problems.push(`${rows.length} rows, source has ${entries.length} error codes`);
  for (const [name, value] of entries) {
    const row = rows.find((r) => hex(r[0]) === value);
    if (!row) { problems.push(`${name} (0x${value.toString(16)}) has no row`); continue; }
    if (!ERROR_WORDS[name].test(cell(row[1]))) problems.push(`0x${value.toString(16)}: meaning "${cell(row[1])}" does not fit ${name}`);
  }
  return problems;
}

const MEMSPACE_WORDS = { e_comp_space: /^Main machine memory$/, e_disk8_space: /^Drive 8$/, e_disk9_space: /^Drive 9$/, e_disk10_space: /^Drive 10$/, e_disk11_space: /^Drive 11$/ };
export function checkMemspaceTable(rows, fx) {
  const problems = [];
  const entries = Object.entries(fx.memspaces);
  if (rows.length !== entries.length) problems.push(`${rows.length} rows, source has ${entries.length} memspaces`);
  for (const [value, name] of entries) {
    const row = rows.find((r) => hex(r[0]) === Number(value));
    if (!row) problems.push(`memspace ${value} (${name}) has no row`);
    else if (!MEMSPACE_WORDS[name].test(cell(row[1]))) problems.push(`memspace ${value}: "${cell(row[1])}" does not fit ${name}`);
  }
  return problems;
}

export function checkErrorsByCommand(rows, fx) {
  const problems = [];
  for (const [name, value] of Object.entries(fx.commands).filter(([, v]) => v !== 0)) {
    const row = rows.find((r) => hex(r[0].split(/\s/)[0]) === value);
    if (!row) { problems.push(`${name} has no row`); continue; }
    const doc = row[1].includes("none") ? [] : [...row[1].matchAll(/0x([0-9a-fA-F]{2})/g)].map((m) => parseInt(m[1], 16)).sort((a, b) => a - b);
    const source = fx.handlers[name].errors.map((e) => fx.errors[e]).sort((a, b) => a - b);
    if (JSON.stringify(doc) !== JSON.stringify(source)) problems.push(`${name}: document ${JSON.stringify(doc)}, source ${JSON.stringify(source)}`);
  }
  return problems;
}

/** Command sections "## `0xNN` - Name" of "# Commands": heading byte and `rsp:` byte(s) against the source. */
export function checkCommandSections(lines, fx) {
  const problems = [];
  const body = section(lines, /^# Commands$/, /^# Shared and Event Responses$/);
  const sections = [];
  body.forEach((l, i) => { const m = /^## `0x([0-9a-f]{2})` - (.*)$/.exec(l); if (m) sections.push({ id: parseInt(m[1], 16), title: m[2], at: i }); });
  sections.forEach((s, n) => { s.lines = body.slice(s.at + 1, n + 1 < sections.length ? sections[n + 1].at : undefined); });
  for (const [name, value] of Object.entries(fx.commands).filter(([, v]) => v !== 0)) {
    const s = sections.find((x) => x.id === value);
    if (!s) { problems.push(`${name} (0x${value.toString(16)}) has no section`); continue; }
    const rspLine = s.lines.find((l) => l.startsWith("rsp:"));
    if (!rspLine) { problems.push(`${name}: no rsp: line`); continue; }
    const got = [...new Set([...rspLine.matchAll(/0x([0-9a-f]{2})/g)].map((m) => parseInt(m[1], 16)))].sort((a, b) => a - b);
    const expected = fx.handlers[name].responses.map((r) => fx.responses[r]).sort((a, b) => a - b);
    if (JSON.stringify(got) !== JSON.stringify(expected)) problems.push(`${name}: rsp ${JSON.stringify(got)}, source ${JSON.stringify(expected)}`);
  }
  if (sections.length !== Object.values(fx.commands).filter((v) => v !== 0).length) problems.push(`${sections.length} command sections`);
  return problems;
}

/** Fixed fields ("offset:width") up to the first variable-length field, and the offset of that field (-1 when none), from a `cmd:` or `item:` layout. */
export function parseLayout(layout) {
  const widths = { u8: 1, u16: 2, u32: 4 };
  const fields = [];
  let offset = 0;
  let tail = -1;
  if (layout.trim() === "empty") return { fields, tail };
  for (const f of layout.split("|").map((x) => x.trim())) {
    const m = /^[A-Z]+\??:(u8|u16|u32)$/.exec(f);
    if (!m) { tail = offset; break; } // str[..], bytes[..], ITEM[..]: the variable part starts here
    fields.push(`${offset}:${widths[m[1]]}`);
    offset += widths[m[1]];
  }
  return { fields, tail };
}

/** `cmd:` lines of "# Commands": field order and widths against the body offsets read by the handler (and `item:` of Registers Set). */
export function checkRequestLayouts(lines, fx) {
  const problems = [];
  const body = section(lines, /^# Commands$/, /^# Shared and Event Responses$/);
  for (const [name, value] of Object.entries(fx.commands).filter(([, v]) => v !== 0)) {
    const at = body.findIndex((l) => l.startsWith(`## \`0x${value.toString(16).padStart(2, "0")}\` - `));
    if (at < 0) { problems.push(`${name}: no section`); continue; }
    const rest = body.slice(at + 1);
    const sec = rest.slice(0, Math.max(0, rest.findIndex((l) => l.startsWith("## "))) || rest.length);
    const cmdLine = sec.find((l) => l.startsWith("cmd:"));
    if (!cmdLine) { problems.push(`${name}: no cmd: line`); continue; }
    const doc = parseLayout(cmdLine.slice(4));
    const src = fx.handlers[name].request;
    if (JSON.stringify(doc.fields) !== JSON.stringify(src.fields)) problems.push(`${name}: cmd fields ${JSON.stringify(doc.fields)}, source reads ${JSON.stringify(src.fields)}`);
    if (doc.tail !== src.tail) problems.push(`${name}: variable part at ${doc.tail}, source ${src.tail}`);
    if (src.item.length) {
      const itemLine = sec.find((l) => l.startsWith("item:"));
      const item = itemLine ? parseLayout(itemLine.slice(5)).fields : [];
      if (JSON.stringify(item) !== JSON.stringify(src.item)) problems.push(`${name}: item fields ${JSON.stringify(item)}, source reads ${JSON.stringify(src.item)}`);
    }
  }
  return problems;
}

// ---------- always-run tests ----------
test("fixture monitor-binary-3.11.json equals the extract of monitor_binary.c when the VICE 3.11 source is installed", (t) => {
  const candidates = [process.env.VICE_SOURCE_DIR, "/home/chris/dev/c64/vice-src/vice-3.11"].filter(Boolean).map((d) => path.join(d, "src/monitor/monitor_binary.c"));
  const file = candidates.find((f) => fs.existsSync(f));
  if (!file) { t.skip("VICE 3.11 source not installed (set VICE_SOURCE_DIR)"); return; }
  const text = fs.readFileSync(file, "utf8");
  assert.equal(sha256(text), fixture.sha256, "monitor_binary.c is not the revision recorded in the fixture");
  const { source, viceVersion, file: f, sha256: h, lines, note, ...definitions } = fixture;
  assert.deepEqual(extractMonitorDefinitions(text), definitions);
  void source; void viceVersion; void f; void h; void lines; void note;
});

knowledgeTest(["MON-128"], "command summary: every command byte and direct response matches VICE 3.10 monitor_binary.c", () => {
  const rows = tableAfter(docLines, /^# Command Summary$/);
  assert.deepEqual(checkCommandTable(rows, fixture), []);
  // negative cases: the checker must notice a wrong byte, a wrong response, a missing and an extra row
  const wrongByte = rows.map((r) => (cell(r[0]) === "Memory Get" ? [r[0], "`0x03`", r[2], r[3]] : r));
  assert.ok(checkCommandTable(wrongByte, fixture).length > 0);
  const wrongResponse = rows.map((r) => (cell(r[0]) === "Registers Set" ? [r[0], r[1], "`0x32`", r[3]] : r));
  assert.ok(checkCommandTable(wrongResponse, fixture).some((p) => /REGISTERS_SET/.test(p)));
  assert.ok(checkCommandTable(rows.slice(1), fixture).length > 0);
  assert.ok(checkCommandTable([...rows, ["Bogus", "`0x77`", "`0x77`", "x"]], fixture).length > 0);
});

knowledgeTest(["MON-034"], "generic error codes match the e_MON_ERR_* values of VICE 3.10", () => {
  const rows = tableAfter(docLines, /^### Generic Errors$/);
  assert.deepEqual(checkErrorTable(rows, fixture), []);
  assert.ok(checkErrorTable(rows.map((r) => (hex(r[0]) === 0x83 ? ["`0x84`", r[1]] : r)), fixture).length > 0);
});

knowledgeTest(["MON-032"], "memspace values match get_requested_memspace of VICE 3.10", () => {
  const rows = tableAfter(docLines, /^### Memspace$/);
  assert.deepEqual(checkMemspaceTable(rows, fixture), []);
  assert.ok(checkMemspaceTable(rows.map((r) => (hex(r[0]) === 1 ? ["`0x05`", r[1]] : r)), fixture).length > 0);
});

knowledgeTest(["MON-039"], "errors by command match the e_MON_ERR_* names used by each handler in VICE 3.10", () => {
  const rows = tableAfter(docLines, /^Errors by command/);
  assert.deepEqual(checkErrorsByCommand(rows, fixture), []);
  assert.ok(checkErrorsByCommand(rows.map((r) => (r[0].includes("0x01") ? [r[0], "`0x80`"] : r)), fixture).length > 0);
});

knowledgeTest([
  "MON-042", "MON-047", "MON-050", "MON-052", "MON-056", "MON-057", "MON-058", "MON-059", "MON-063", "MON-065", "MON-068", "MON-070",
  "MON-072", "MON-076", "MON-081", "MON-082", "MON-086", "MON-087", "MON-089", "MON-091", "MON-092", "MON-097", "MON-099", "MON-104",
  "MON-107", "MON-112", "MON-113", "MON-114", "MON-116", "MON-118",
], "command sections: heading byte, rsp: byte and cmd: layout match the command, the direct response and the request fields read by VICE 3.10", () => {
  assert.deepEqual(checkCommandSections(docLines, fixture), []);
  assert.deepEqual(checkRequestLayouts(docLines, fixture), []);
  // negative cases: swapped, resized, missing and extra request fields
  const mutate = (from, to) => docLines.map((l) => (l === from ? to : l));
  assert.ok(checkRequestLayouts(mutate("cmd: MS:u8 | RC:u16 | ITEM[RC]", "cmd: MS:u8 | RC:u32 | ITEM[RC]"), fixture).some((p) => /REGISTERS_SET/.test(p)));
  assert.ok(checkRequestLayouts(mutate("cmd: FX:u8 | SA:u16 | EA:u16 | MS:u8 | BI:u16", "cmd: FX:u8 | EA:u16 | SA:u16 | MS:u16 | BI:u8"), fixture).some((p) => /MEM_GET/.test(p)));
  assert.ok(checkRequestLayouts(mutate("cmd: SO:u8 | IC:u16", "cmd: IC:u16 | SO:u8"), fixture).some((p) => /ADVANCE/.test(p)));
  assert.ok(checkRequestLayouts(mutate("cmd: CN:u32 | EL:u8 | ES:str[EL]", "cmd: CN:u32 | EL:u8"), fixture).some((p) => /CONDITION_SET/.test(p)));
  assert.ok(checkRequestLayouts(mutate("cmd: empty", "cmd: MS:u8"), fixture).length > 0);
  assert.ok(checkRequestLayouts(mutate("item: IS:u8 | RI:u8 | RV:u16", "item: IS:u8 | RV:u16 | RI:u8"), fixture).some((p) => /REGISTERS_SET/.test(p)));
  const wrongHeading = docLines.map((l) => (l === "## `0x15` - Checkpoint Toggle" ? "## `0x16` - Checkpoint Toggle" : l));
  assert.ok(checkCommandSections(wrongHeading, fixture).length > 0);
  const wrongRsp = docLines.map((l) => (l === "rsp: 0x42 | PC:u16" ? "rsp: 0x43 | PC:u16" : l));
  assert.ok(checkCommandSections(wrongRsp, fixture).length > 0);
});

knowledgeTest(["MON-005", "MON-003", "MON-010", "MON-002", "MON-041", "MON-009"], "framing constants: API version, STX, event request ID, default address and header size match VICE 3.10", () => {
  const text = docLines.join("\n");
  assert.ok(/A command header carries API version `0x0(\d)` or `0x0(\d)`\. Every response header carries `0x0(\d)`\./.test(text));
  const [, lo, hi, rsp] = /A command header carries API version `0x0(\d)` or `0x0(\d)`\. Every response header carries `0x0(\d)`\./.exec(text);
  assert.deepEqual([Number(lo), Number(hi)], fixture.apiAccepted);
  assert.equal(Number(rsp), fixture.apiVersion);
  assert.equal(hex(/Every packet starts with `STX = (0x[0-9a-f]+)`/.exec(text)[1]), fixture.stx);
  assert.equal(hex(/Responses with `request_id = (0x[0-9a-f]+)` are asynchronous events/.exec(text)[1]), fixture.eventId);
  assert.equal(/the default is `([^`]+)`/.exec(text)[1], fixture.defaultAddress);
  // Response frame: the body starts at the offset that equals the header size; the command frame likewise.
  const frameBodyStart = (title) => {
    const s = section(docLines, new RegExp(`^## ${title}$`), /^---$/).join("\n");
    return Number(/^(\d+)\s+N\s+(?:Command|Response) body/m.exec(s)[1]);
  };
  assert.equal(frameBodyStart("Response Frame"), fixture.responseHeaderBytes);
  assert.equal(frameBodyStart("Command Frame"), fixture.commandHeaderBytes);
});

knowledgeTest(["MON-123", "MON-124", "MON-092", "MON-097"], "fixed layout sizes in the document match the buffers of VICE 3.10 (checkpoint info, register item, display info, VICE info)", () => {
  const sizeOf = { u8: 1, u16: 2, u32: 4, u64: 8 };
  const sum = (layout) => layout.split("|").map((f) => f.trim()).reduce((n, f) => n + sizeOf[/:(u\d+)$/.exec(f)[1]], 0);
  // Checkpoint Info: one line of CN:u32 | CH:u8 | ... after the heading
  const cp = section(docLines, /^## `0x11` - Checkpoint Info$/, /^---$/).find((l) => /^CN:u32 \|/.test(l));
  assert.equal(sum(cp), fixture.checkpointInfoBytes);
  assert.equal(sum("CN:u32 | CH:u8 | SA:u16 | EA:u16 | ST:u8 | EN:u8 | OP:u8 | TM:u8 | HC:u32 | IC:u32 | CE:u8 | MS:u8"), 23, "oracle self-check");
  // Register Info item: IS excludes itself, so the item body is RI:u8 | RV:u16
  const reg = section(docLines, /^## `0x31` - Register Info$/, /^---$/).find((l) => /^item: IS:u8 \| RI:u8 \| RV:u16$/.test(l));
  assert.equal(sum(reg.replace(/^item: IS:u8 \| /, "")), fixture.registerItemSize);
  // Display Get: FL counts the fields DW..BP
  const display = section(docLines, /^## `0x84` - Display Get$/, /^---$/).find((l) => /^rsp: 0x84/.test(l));
  const fields = display.replace(/^rsp: 0x84 \| /, "").split("|").map((f) => f.trim());
  const from = fields.findIndex((f) => f.startsWith("DW:"));
  const to = fields.findIndex((f) => f.startsWith("BP:"));
  assert.equal(sum(fields.slice(from, to + 1).join("|")), fixture.displayInfoLength);
  // VICE Info: ML:u8 | MV:bytes[ML] | SL:u8 | SV:bytes[SL] with MV 4 bytes and SV a u32
  const infoText = section(docLines, /^## `0x85` - VICE Info$/, /^---$/).join("\n");
  assert.ok(/`MV` is the 4 bytes/.test(infoText) && /`SV` is the SVN revision as `u32`/.test(infoText));
  assert.equal(1 + 4 + 1 + 4, fixture.viceInfoBytes);
  // Negative: a layout with a 2-byte count would not add up to the source's 23 bytes
  assert.notEqual(sum(cp.replace("HC:u32", "HC:u16")), fixture.checkpointInfoBytes);
});

// ---------- experiments on x64sc 3.11 ----------
async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

// startViceProcess starts Xvfb itself (visible: false); it takes the emulator's environment from process.env, so the
// environment that finds the ROM images (KNOWLEDGE_VICE_ROM_DIR) is applied for the duration of the experiment.
async function withVice(vice, fn) {
  return withViceLock(async () => {
    const saved = Object.fromEntries(Object.keys(vice.env).filter((k) => vice.env[k] !== process.env[k]).map((k) => [k, process.env[k]]));
    Object.assign(process.env, Object.fromEntries(Object.keys(saved).map((k) => [k, vice.env[k]])));
    try {
      const port = await freePort();
      const handle = await startViceProcess({ binary: vice.binary, host: "127.0.0.1", port, visible: false, extraArgs: [...VICE_DRIVE_ARGS] });
      try {
        return await fn(port);
      } finally {
        await handle.stop();
      }
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });
}


/** Register table of the document: name -> { id, bits }. */
function docRegisterTable() {
  const rows = tableAfter(docLines, /^### x64sc 3\.11 register and bank IDs$/);
  return Object.fromEntries(rows.map((r) => [cell(r[0]), { id: /^0x/i.test(cell(r[1])) ? hex(r[1]) : Number(cell(r[1])), bits: Number(cell(r[2])) }]));
}
function docBankTable() {
  const line = docLines.find((l) => l.startsWith("Bank IDs of `x64sc` 3.11"));
  return [...line.matchAll(/`([a-z]+)` (\d+)/g)].map((m) => ({ name: m[1], id: Number(m[2]) }));
}
const parseRegisterAvailable = (body) => {
  const count = body.readUInt16LE(0);
  const items = [];
  let at = 2;
  for (let i = 0; i < count; i += 1) {
    const size = body[at];
    items.push({ id: body[at + 1], bits: body[at + 2], name: body.subarray(at + 4, at + 4 + body[at + 3]).toString("latin1"), size });
    at += size + 1;
  }
  assert.equal(at, body.length, "register list fills the body exactly");
  return items;
};

// Each step names the assertion IDs it checks; a failure message carries them, and the test fails when a declared ID is attached to no step.
const attachedIds = new Set();
async function step(name, ids, fn) {
  for (const id of ids) attachedIds.add(id);
  try { await fn(); } catch (error) {
    const base = error instanceof Error ? error : new Error(String(error));
    base.message = `[${name}; ${ids.join(" ")}] ${base.message}`;
    throw base;
  }
}

viceKnowledgeTest([
  "MON-006", "MON-035", "MON-036", "MON-037", "MON-005", "MON-003", "MON-009", "MON-029", "MON-030", "MON-031", "MON-033",
  "MON-043", "MON-044", "MON-045", "MON-048", "MON-049", "MON-097", "MON-098", "MON-092", "MON-093", "MON-094", "MON-095", "MON-096",
  "MON-104", "MON-106", "MON-073", "MON-074", "MON-075", "MON-038", "MON-078", "MON-077", "MON-079", "MON-080",
  "MON-066", "MON-067", "MON-124", "MON-051", "MON-055", "MON-054", "MON-057", "MON-123", "MON-062", "MON-069", "MON-071",
  "MON-109", "MON-108", "MON-101", "MON-102", "MON-103", "MON-024", "MON-122", "MON-041",
  "MON-025", "MON-125", "MON-126", "MON-127", "MON-053", "MON-014", "MON-019", "MON-016", "MON-017", "MON-018", "MON-020", "MON-117", "MON-022", "MON-023", "MON-021", "MON-120", "MON-119",
  "MON-130", "MON-132", "MON-142", "MON-133", "MON-135", "MON-136", "MON-138", "MON-140", "MON-039", "MON-143", "MON-144",
], "x64sc experiment: framing, errors, tables, stop and resume behaviour as documented", { display: true, tools: ["Xvfb"] }, async (t, vice) => {
  attachedIds.clear();
  await withVice(vice, async (port) => {
    const m = await Monitor.connect(port);
    try {
      // ---- the first command stops the CPU: events come before the direct response
      await step("ping and events", ["MON-009", "MON-041", "MON-122", "MON-005", "MON-003"], async () => {
        const id = m.send(0x81);
        const ping = await m.waitFor((f) => f.id === id);
        assert.deepEqual(frameTypes(m, 0), [0x31, 0x62, 0x81], "events 0x31 and 0x62, then the ping response");
        assert.equal(m.frames[0].id, fixture.eventId);
        assert.equal(m.frames[1].id, fixture.eventId);
        assert.equal(m.frames[1].body.length, 2, "Stopped carries a u16 PC");
        assert.equal(ping.err, 0);
        for (const f of m.frames) assert.equal(f.api, fixture.apiVersion, "every response header carries API version 2");
      });
      await step("unknown command and error form", ["MON-035"], async () => {
        const r = await m.call(0x77);
        assert.equal(r.type, 0x00, "error response type");
        assert.equal(r.err, ERR("CMD_INVALID_TYPE"));
        assert.equal(r.body.length, 0);
        const bad = await m.call(0x01, [0, 0, 0, 0, 0, 0, 0]); // 7-byte body
        assert.equal(bad.type, 0x00);
        assert.equal(bad.err, ERR("CMD_INVALID_LENGTH"));
      });
      await step("API version of the command header", ["MON-006", "MON-135"], async () => {
        const mark = m.mark();
        m.send(0x81, [], { api: 3, id: 0x55 });
        await delay(600);
        assert.equal(m.frames.length, mark, "a command with API version 3 gets no response at all");
        const ok = await m.call(0x81, [], { api: 1 });
        assert.equal(ok.err, 0, "API version 1 is accepted");
        assert.equal((await m.call(0x72, [1, 0x41], { api: 1 })).err, ERR("CMD_INVALID_API_VERSION"));
        assert.equal((await m.call(0x84, [0, 0], { api: 1 })).err, ERR("CMD_INVALID_API_VERSION"));
        assert.equal((await m.call(0x72, [1, 0x41], { api: 2 })).err, 0);
        // MON-135: only STX, version and body length of the dropped command are consumed; a complete ping frame inside its "body" is parsed.
        const embedded = [0x02, 0x02, 0, 0, 0, 0, 0x77, 0, 0, 0, 0x81];
        const start = m.mark();
        m.socket.write(Buffer.from([0x02, 0x03, embedded.length, 0, 0, 0, 0x55, 0, 0, 0, 0x81, ...embedded]));
        await m.waitFor((f) => f.id === 0x77, 5000, start);
        assert.ok(!m.frames.slice(start).some((f) => f.id === 0x55), "the dropped command itself gets no answer");
      });
      await step("short bodies", ["MON-039"], async () => {
        // MON-039: every command named below answers CMD_INVALID_LENGTH for a body one byte too short
        for (const { command, body, check, exact } of SHORT_BODIES) {
          if (exact === false) continue;
          assert.equal((await m.call(command, body)).err, ERR("CMD_INVALID_LENGTH"), `0x${command.toString(16)} ${check}`);
        }
        assert.equal((await m.call(0x81)).err, 0, "the connection works after the short bodies");
      });
      await step("registers and banks", ["MON-029", "MON-030", "MON-033", "MON-124"], async () => {
        const avail = parseRegisterAvailable((await m.call(0x83, [0])).body);
        const doc = docRegisterTable();
        assert.deepEqual(Object.fromEntries(avail.map((r) => [r.name, { id: r.id, bits: r.bits }])), doc);
        const info = (await m.call(0x31, [0])).body;
        const count = info.readUInt16LE(0);
        assert.equal(count, avail.length);
        for (let i = 0; i < count; i += 1) {
          assert.equal(info[2 + i * 4], fixture.registerItemSize, "item size of Register Info");
          assert.equal(info[3 + i * 4], avail[i].id);
        }
        const banks = (await m.call(0x82)).body;
        const list = [];
        let at = 2;
        for (let i = 0; i < banks.readUInt16LE(0); i += 1) { list.push({ name: banks.subarray(at + 4, at + 4 + banks[at + 3]).toString(), id: banks.readUInt16LE(at + 1) }); at += banks[at] + 1; }
        assert.deepEqual(list, docBankTable());
        assert.equal((await m.call(0x01, memGet(0x0400, 0x0403, { bank: 99 }))).err, ERR("INVALID_PARAMETER"), "unknown bank on memspace 0");
        assert.equal((await m.call(0x01, memGet(0x0400, 0x0403, { bank: 99, memspace: 1 }))).err, 0, "drive memspace ignores the bank");
        for (const request of [[0x31, [5]], [0x83, [9]], [0x01, memGet(0, 3, { memspace: 5 })], [0x02, [...memGet(0, 0, { memspace: 5 }), 0]]]) {
          assert.equal((await m.call(...request)).err, ERR("INVALID_MEMSPACE"), `memspace 5 for 0x${request[0].toString(16)}`);
        }
      });
      await step("memory", ["MON-031", "MON-036", "MON-043", "MON-044", "MON-045", "MON-048", "MON-049"], async () => {
        const full = await m.call(0x01, memGet(0, 0xffff));
        assert.equal(full.body.readUInt16LE(0), 0, "ML is 0 for $0000..$ffff");
        assert.equal(full.body.length, 2 + 65536);
        assert.equal((await m.call(0x01, memGet(5, 3))).err, ERR("INVALID_PARAMETER"));
        const before = (await m.call(0x01, memGet(0x4000, 0x4003))).body.subarray(2);
        assert.equal((await m.call(0x02, [...memGet(0x4000, 0x4003), 1, 2])).err, ERR("CMD_INVALID_LENGTH"), "payload shorter than the range");
        assert.equal((await m.call(0x02, [...memGet(0x4000, 0x4001), 0xa1, 0xa2, 0xa3, 0xa4, 0xa5])).err, 0, "longer payload is accepted");
        const after = (await m.call(0x01, memGet(0x4000, 0x4003))).body.subarray(2);
        assert.deepEqual([...after], [0xa1, 0xa2, before[2], before[3]], "only the requested range is written");
        await m.call(0x02, [...memGet(0x4000, 0x4003), ...before]);
        assert.equal((await m.call(0x02, [...memGet(0x4000, 0x4000, { bank: 99 }), 1])).err, ERR("INVALID_PARAMETER"), "unknown bank on Memory Set");
        assert.equal((await m.call(0x02, [...memGet(0x4005, 0x4000, { memspace: 5 }), 1])).err, ERR("INVALID_PARAMETER"), "start after end is checked before the memspace");
        assert.equal((await m.call(0x01, memGet(0x4005, 0x4000, { memspace: 5 }))).err, ERR("INVALID_PARAMETER"), "start after end is checked before the memspace (Memory Get)");
        assert.equal((await m.call(0x02, [...memGet(0x4000, 0x4001, { memspace: 5 }), 1])).err, ERR("CMD_INVALID_LENGTH"), "the length is checked before the memspace");
        assert.equal((await m.call(0x02, [...memGet(0x4000, 0x4000, { memspace: 5, bank: 99 }), 1])).err, ERR("INVALID_MEMSPACE"), "the memspace is checked before the bank");
      });
      await step("info", ["MON-097", "MON-098"], async () => {
        const info = [...(await m.call(0x85)).body];
        const [major, minor] = vice.version.split(".").map(Number);
        assert.deepEqual(info.slice(0, 3), [4, major, minor], "main version bytes equal the version that --version reports");
        if (viceAtLeast(vice, "3.11")) assert.deepEqual(info, [4, 3, 11, 0, 0, 4, 0, 0, 0, 0]);
      });
      await step("palette", ["MON-104", "MON-106"], async () => {
        const body = (await m.call(0x91, [0])).body;
        assert.equal(body.readUInt16LE(0), 16);
        for (let i = 0; i < 16; i += 1) assert.equal(body[2 + i * 4], 3);
      });
      await step("resources", ["MON-038", "MON-073", "MON-074", "MON-075", "MON-077", "MON-078", "MON-079", "MON-080", "MON-130"], async () => {
        const name = (s) => [s.length, ...text(s)];
        const int = await m.call(0x51, name("JAMAction"));
        assert.deepEqual([...int.body.subarray(0, 2)], [1, 4]);
        assert.equal(int.body.readUInt32LE(2), 1, "JAMAction defaults to 1 (continue)");
        const str = (await m.call(0x51, name("SoundDeviceName"))).body;
        assert.equal(str[0], 0);
        assert.equal(str.length, 2 + str[1]);
        assert.equal((await m.call(0x51, name("NoSuchResource"))).err, ERR("OBJECT_MISSING"));
        const before = m.mark();
        const id = m.send(0x51, [0]);
        await m.waitFor((f) => f.id === id, 3000, before);
        await m.call(0x81);
        const answers = m.frames.slice(before).filter((f) => f.id === id).map((f) => f.err);
        assert.deepEqual(answers, [ERR("CMD_INVALID_LENGTH")], "empty name: one error response");
        assert.equal((await m.call(0x52, [7, ...name("JAMAction"), 1, 0x31])).err, ERR("INVALID_PARAMETER"), "unknown resource type");
        assert.equal((await m.call(0x52, [1, ...name("JAMAction"), 3, 1, 0, 0])).err, ERR("CMD_INVALID_LENGTH"), "3-byte integer");
        assert.equal((await m.call(0x52, [1, ...name("NoSuchResource"), 1, 1])).err, ERR("CMD_FAILURE"), "unknown integer resource through the integer path");
        assert.equal((await m.call(0x52, [0, ...name("NoSuchResource"), 1, 0x31])).err, ERR("OBJECT_MISSING"), "unknown resource through the string path");
        assert.equal((await m.call(0x52, [1, ...name("SoundDeviceName"), 1, 0x31])).err, ERR("CMD_FAILURE"), "an integer value for a string resource (resources.c:557-567)");
        assert.equal((await m.call(0x52, [0, ...name("JAMAction"), 1, 0x31])).err, 0, "string value for an integer resource");
        assert.equal((await m.call(0x51, name("JAMAction"))).body.readUInt32LE(2), 1);
        // MON-130: strtol with base 0, the whole text must be a number
        for (const value of ["0x1", "01", " 1"]) {
          assert.equal((await m.call(0x52, [0, ...name("JAMAction"), value.length, ...text(value)])).err, 0, `"${value}" is accepted`);
          assert.equal((await m.call(0x51, name("JAMAction"))).body.readUInt32LE(2), 1, `"${value}" is 1`);
        }
        for (const value of ["1x", "abc", "0xg"]) {
          assert.equal((await m.call(0x52, [0, ...name("JAMAction"), value.length, ...text(value)])).err, ERR("CMD_FAILURE"), `"${value}" is rejected`);
        }
      });
      await step("registers set", ["MON-066", "MON-067", "MON-132", "MON-142"], async () => {
        assert.equal((await m.call(0x32, [0, ...u16(1), 3, 0xee, 0, 0])).err, ERR("OBJECT_MISSING"), "unknown register id");
        // MON-142: the CPU port bytes are listed by 0x83 but refused by 0x32
        assert.equal((await m.call(0x32, [0, ...u16(1), 3, 0x37, 0, 0])).err, ERR("OBJECT_MISSING"), "register 00");
        assert.equal((await m.call(0x32, [0, ...u16(1), 3, 0x38, 0, 0])).err, ERR("OBJECT_MISSING"), "register 01");
        assert.equal((await m.call(0x32, [0, ...u16(2), 3, 0, 0, 0])).err, ERR("CMD_INVALID_LENGTH"), "count larger than the body");
        assert.equal((await m.call(0x32, [0, ...u16(1), 2, 0, 0, 0])).err, ERR("CMD_INVALID_LENGTH"), "item size below 3");
        const set = await m.call(0x32, [0, ...u16(1), 3, 0, 0x42, 0]);
        assert.equal(set.type, 0x31, "response is Register Info");
        const item = (id) => { for (let at = 2; at < set.body.length; at += 4) if (set.body[at + 1] === id) return set.body.readUInt16LE(at + 2); return undefined; };
        assert.equal(item(docRegisterTable().A.id), 0x42, "A holds 0x42 in the list after the write");
        // MON-132: items before a bad item stay applied
        assert.equal((await m.call(0x32, [0, ...u16(2), 3, 0, 0x43, 0, 3, 0xee, 0, 0])).err, ERR("OBJECT_MISSING"));
        const after = (await m.call(0x31, [0])).body;
        let a = 0;
        for (let at = 2; at < after.length; at += 4) if (after[at + 1] === docRegisterTable().A.id) a = after.readUInt16LE(at + 2);
        assert.equal(a, 0x43, "the first item was applied although the second one failed");
      });
      await step("checkpoints", ["MON-051", "MON-053", "MON-054", "MON-055", "MON-057", "MON-062", "MON-123"], async () => {
        assert.equal((await m.call(0x11, u32(99))).err, ERR("OBJECT_MISSING"));
        assert.equal((await m.call(0x13, u32(99))).err, ERR("OBJECT_MISSING"));
        assert.equal((await m.call(0x15, [...u32(99), 1])).err, ERR("OBJECT_MISSING"));
        assert.equal((await m.call(0x22, [...u32(99), 3, ...text("A==1")].slice(0, 8))).err, ERR("OBJECT_MISSING"));
        const created = await m.call(0x12, [...u16(0x1000), ...u16(0x1001), 1, 0, 4, 0]);
        assert.equal(created.type, 0x11);
        assert.equal(created.body.length, fixture.checkpointInfoBytes);
        assert.equal(created.body[10], 0, "EN = 0 creates it disabled");
        assert.equal(created.body[11], 4, "OP 0x04 = exec");
        assert.equal(created.body[22], 0, "8-byte body: memspace 0");
        const number = created.body.readUInt32LE(0);
        assert.equal((await m.call(0x12, [...u16(0x1000), ...u16(0x1001), 1, 1, 4, 0, 9])).err, ERR("INVALID_MEMSPACE"));
        assert.equal((await m.call(0x22, [...u32(number), 3, ...text("@@@")])).err, ERR("CMD_FAILURE"), "expression that does not parse");
        const mark = m.mark();
        const id = m.send(0x14);
        const done = await m.waitFor((f) => f.id === id && f.type === 0x14);
        const listed = m.frames.slice(mark).filter((f) => f.id === id);
        assert.deepEqual(listed.map((f) => f.type), [0x11, 0x14]);
        assert.equal(listed[0].body[4], 0, "CH = 0 in a list");
        assert.equal(done.body.readUInt32LE(0), 1);
        assert.equal((await m.call(0x13, u32(number))).err, 0);
      });
      await step("snapshots and joyport", ["MON-069", "MON-071", "MON-108", "MON-109"], async () => {
        const bad = "/nonexistent-dir-for-knowledge-test/x.vsf";
        assert.equal((await m.call(0x41, [0, 0, bad.length, ...text(bad)])).err, ERR("CMD_FAILURE"));
        assert.equal((await m.call(0x42, [bad.length, ...text(bad)])).err, ERR("CMD_FAILURE"));
        assert.equal((await m.call(0xa2, [...u16(9), ...u16(0)])).err, ERR("OBJECT_MISSING"), "unknown joyport");
        assert.equal((await m.call(0xa2, [...u16(2), ...u16(0)])).err, ERR("OBJECT_MISSING"), "ports are 0-based: 2 does not exist on a C64");
        assert.equal((await m.call(0xa2, [...u16(0), ...u16(0xffff)])).err, ERR("INVALID_PARAMETER"), "value above 0xff");
        assert.equal((await m.call(0xa2, [...u16(0), ...u16(0xff)])).err, 0, "port 0 (control port 1)");
        assert.equal((await m.call(0xa2, [...u16(1), ...u16(0xff)])).err, 0, "port 1 (control port 2)");
      });
      await step("CPU history", ["MON-101", "MON-102", "MON-103", "MON-138"], () => whenViceAtLeast(t, vice, "3.10", "CPU history (0x86) is a VICE 3.10 command", async () => {
        const body = (await m.call(0x86, [0, ...u32(2)])).body;
        assert.equal(body.readUInt32LE(0), 2, "HC is the number of items");
        const itemSize = body[4];
        assert.equal(itemSize, 2 + fixture.registersPerRow * (fixture.registerItemSize + 1) + 8 + 1 + fixture.cpuHistoryInstructionBytes);
        assert.equal(body.readUInt16LE(5), fixture.registersPerRow, "8 registers per item");
        const names = parseRegisterAvailable((await m.call(0x83, [0])).body);
        const lin = names.find((r) => r.name === "LIN").id;
        const cyc = names.find((r) => r.name === "CYC").id;
        let at = 7;
        const seen = {};
        for (let i = 0; i < fixture.registersPerRow; i += 1) { seen[body[at + 1]] = body.readUInt16LE(at + 2); at += body[at] + 1; }
        assert.equal(seen[lin], 0xffff);
        assert.equal(seen[cyc], 0xffff);
        at += 8;
        assert.equal(body[at], fixture.cpuHistoryInstructionBytes, "IL is 4");
        assert.equal(body[at + 4], 0xff, "the fourth instruction byte is the 0xff placeholder");
        assert.equal((await m.call(0x86, [0, ...u32(0)])).err, ERR("INVALID_PARAMETER"), "HC 0");
        assert.equal((await m.call(0x86, [0, ...u32(65536)])).err, ERR("INVALID_PARAMETER"), "MON-138: HC 65536 is truncated to 16 bits, which is 0");
        assert.equal(body.length, 4 + 2 * (itemSize + 1));
      }));
      await step("stopped CPU does not advance", ["MON-014", "MON-016", "MON-017", "MON-025", "MON-037", "MON-126", "MON-127"], async () => {
        const jiffy = async () => (await m.call(0x01, memGet(0xa0, 0xa2))).body.subarray(2).toString("hex");
        const first = await jiffy();
        const mark = m.mark();
        await delay(700);
        assert.equal(await jiffy(), first, "jiffy clock stands still while the monitor holds the CPU");
        assert.deepEqual(m.frames.slice(mark).map((f) => f.id === fixture.eventId), [false], "no events while stopped (only the direct response)");
        // ---- exit: response first, then Resumed. The machine may still be booting (other processes can slow it
        // down), so run it for up to ~10 s in slices until the jiffy clock has moved.
        let later = first;
        let reread = 0;
        for (let attempt = 0; attempt < 20 && later === first; attempt += 1) {
          const exitMark = m.mark();
          const exitId = m.send(0xaa);
          await m.waitFor((f) => f.type === 0x63, 5000, exitMark);
          if (attempt === 0) {
            const order = m.frames.slice(exitMark);
            assert.deepEqual(order.map((f) => f.type), [0xaa, 0x63]);
            assert.equal(order[0].id, exitId);
            assert.equal(order[1].id, fixture.eventId);
            assert.equal(order[1].body.length, 2, "Resumed carries a u16 PC");
          }
          await delay(500);
          reread = m.mark();
          later = await jiffy();
        }
        assert.notEqual(later, first, "the jiffy clock advanced after Exit");
        assert.deepEqual(frameTypes(m, reread), [0x31, 0x62, 0x01], "the next command enters the monitor again");
      });
      await step("advance instructions", ["MON-019"], async () => {
        const mark = m.mark();
        const id = m.send(0x71, [0, ...u16(3)]);
        await m.waitFor((f) => f.type === 0x62, 8000, mark);
        const types = frameTypes(m, mark);
        assert.deepEqual(types, [0x71, 0x63, 0x31, 0x62], "response, Resumed, then Register Info and Stopped without a client command");
        assert.equal(m.frames[mark].id, id);
      });
      await step("execute until return", ["MON-018"], async () => {
        // NOP; RTS at $C000: from the NOP, the request runs until the RTS has executed.
        const avail = parseRegisterAvailable((await m.call(0x83, [0])).body);
        const pcId = avail.find((r) => r.name === "PC").id;
        await m.call(0x02, [...memGet(0xc000, 0xc001), 0xea, 0x60]);
        await m.call(0x32, [0, ...u16(1), 3, pcId, ...u16(0xc000)]);
        const mark = m.mark();
        await m.call(0x73);
        await m.waitFor((f) => f.type === 0x62, 8000, mark);
        assert.deepEqual(frameTypes(m, mark), [0x73, 0x63, 0x31, 0x62], "response, Resumed, then Register Info and Stopped without a command");
      });
      await step("reset", ["MON-020", "MON-117"], async () => {
        const drive = m.mark();
        await m.call(0xcc, [8]);
        await delay(700);
        assert.deepEqual(frameTypes(m, drive), [0xcc], "a drive reset does not resume the CPU");
        const soft = m.mark();
        await m.call(0xcc, [5]);
        await m.waitFor((f) => f.type === 0x63, 5000, soft);
        assert.deepEqual(frameTypes(m, soft), [0xcc, 0x63], "type 5 is a system reset and resumes");
        await m.call(0x81);
        const power = m.mark();
        await m.call(0xcc, [0]);
        await m.waitFor((f) => f.type === 0x63, 5000, power);
        await m.call(0x81);
      });
      await step("checkpoint hit and trace point", ["MON-022", "MON-023"], async () => {
        const irq = 0xea31; // KERNAL IRQ entry: runs 50 or 60 times a second
        const made = await m.call(0x12, [...u16(irq), ...u16(irq), 1, 1, 4, 1]);
        const cp = made.body.readUInt32LE(0);
        await m.call(0x81); // settle: late events of the reset steps arrive before this response
        const mark = m.mark();
        await m.call(0xaa);
        const stopped = await m.waitFor((f) => f.type === 0x62, 8000, mark);
        assert.deepEqual(frameTypes(m, mark), [0xaa, 0x63, 0x11, 0x31, 0x62]);
        const hit = m.frames.slice(mark).find((f) => f.type === 0x11);
        assert.equal(hit.id, fixture.eventId);
        assert.equal(hit.body.readUInt32LE(0), cp);
        assert.equal(hit.body[4], 1, "CH = 1");
        assert.equal(stopped.body.readUInt16LE(0), irq);
        const list = m.mark();
        const lid = m.send(0x14);
        const count = await m.waitFor((f) => f.id === lid && f.type === 0x14, 5000, list);
        assert.equal(count.body.readUInt32LE(0), 0, "the temporary checkpoint is gone after its first hit");
        // a checkpoint without the stop flag
        const trace = (await m.call(0x12, [...u16(irq), ...u16(irq), 0, 1, 4, 0])).body.readUInt32LE(0);
        const run = m.mark();
        await m.call(0xaa);
        await m.waitFor((f) => f.type === 0x11 && f.body[4] === 1, 8000, run);
        await delay(500);
        const hits = m.frames.slice(run).filter((f) => f.type === 0x11 && f.id === fixture.eventId);
        assert.ok(hits.length >= 3, `trace point fired ${hits.length} times in 0.5 s`);
        assert.ok(!m.frames.slice(run).some((f) => f.type === 0x62), "no Stopped event: the CPU keeps running");
        await m.call(0x13, u32(trace));
      });
      await step("JAM event", ["MON-024", "MON-125", "MON-133"], async () => {
        const avail = parseRegisterAvailable((await m.call(0x83, [0])).body);
        const pcId = avail.find((r) => r.name === "PC").id;
        const name = text("JAMAction");
        const setAction = async (value) => assert.equal((await m.call(0x52, [1, name.length, ...name, 4, value, 0, 0, 0])).err, 0);
        const jamAtC000 = async () => {
          await m.call(0x02, [...memGet(0xc000, 0xc000), 0x02]); // JAM opcode
          await m.call(0x32, [0, ...u16(1), 3, pcId, ...u16(0xc000)]);
        };
        await setAction(0);
        await jamAtC000();
        let mark = m.mark();
        await m.call(0xaa);
        const jam = await m.waitFor((f) => f.type === 0x61, 8000, mark);
        assert.equal(jam.id, fixture.eventId);
        assert.equal(jam.body.length, 0, "JAM carries no body in VICE 3.10");
        await m.waitFor((f) => f.type === 0x62, 5000, mark);
        const types = frameTypes(m, mark);
        assert.deepEqual(types.slice(types.indexOf(0x61)), [0x61, 0x31, 0x62]);
        assert.equal(m.frames.slice(mark).find((f) => f.type === 0x62).body.readUInt16LE(0), 0xc000);
        // MON-133: the latch is set; the same JAM again, with JAMAction 0, sends no event
        mark = m.mark();
        await m.call(0xaa);
        await delay(1000);
        assert.ok(!frameTypes(m, mark).includes(0x61), "no second JAM event without a reset");
        // a reset clears the latch; with JAMAction 1 the first JAM sets it, so setting JAMAction 0 afterwards sends no event either
        await m.call(0xcc, [0]);
        await m.call(0x81);
        await setAction(1);
        await jamAtC000();
        await m.call(0xaa);
        await delay(1000);
        await m.call(0x81);
        await setAction(0);
        mark = m.mark();
        await m.call(0xaa);
        await delay(1000);
        assert.ok(!frameTypes(m, mark).includes(0x61), "JAMAction 0 after a JAM with action 1 sends no event until a reset");
        await setAction(1);
        await m.call(0xcc, [0]);
        await m.call(0x81);
      });
      await step("autostart", ["MON-021", "MON-119", "MON-120", "MON-140"], async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mon-autostart-"));
        const prg = path.join(dir, "t.prg");
        // 10 POKE 53280,5
        fs.writeFileSync(prg, Buffer.from([0x01, 0x08, 0x0f, 0x08, 0x0a, 0x00, 0x97, ...text("53280,5"), 0, 0, 0]));
        try {
          await m.call(0x81); // settle: the CPU is stopped and earlier events have arrived
          const marker = [0x5a, 0xa5, 0x5a, 0xa5];
          await m.call(0x02, [...memGet(0xc100, 0xc103), ...marker]);
          const mark = m.mark();
          const response = await m.call(0xdd, [1, ...u16(0), prg.length, ...text(prg)]);
          assert.equal(response.err, 0);
          await m.waitFor((f) => f.type === 0x63, 5000, mark);
          assert.deepEqual(frameTypes(m, mark).slice(0, 2), [0xdd, 0x63]);
          // A read of the border stops the CPU for a moment, so it comes after a quiet period in which no event may arrive.
          // How many periods the autostart takes depends on the speed of the host.
          let border;
          let quiet = mark + 2;
          for (const deadline = Date.now() + 90_000; (border & 0x0f) !== 5 && Date.now() < deadline;) {
            await delay(5000);
            const events = m.frames.slice(quiet).map((f) => `${f.type.toString(16)}/${f.id.toString(16)}/${f.body.toString("hex").slice(0, 8)}`).join(" ");
            assert.ok(!frameTypes(m, quiet).includes(0x62), `no Stopped event after a PRG autostart: the monitor is not entered by itself (frames in the quiet period: ${events})`);
            border = (await m.call(0x01, memGet(0xd020, 0xd020))).body[2];
            await m.call(0xaa); // the read left the CPU stopped
            await delay(200);
            quiet = m.mark();
          }
          assert.equal(border & 0x0f, 5, "the program ran and set the border colour");
          assert.notEqual(JSON.stringify([...(await m.call(0x01, memGet(0xc100, 0xc103))).body.subarray(2)]), JSON.stringify(marker), "MON-140: the autostart power-cycled the machine, so RAM is not as it was");
          assert.equal((await m.call(0xdd, [1, ...u16(0), 4, ...text("/nop")])).err, ERR("CMD_FAILURE"), "a file that cannot be autostarted");
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      });
      await step("display", ["MON-092", "MON-093", "MON-094", "MON-095", "MON-096", "MON-136"], async () => {
        await m.call(0xaa);
        await delay(1500);
        const reply = await m.call(0x84, [0, 0], { timeoutMs: 30000 });
        const b = reply.body;
        assert.equal(b.readUInt32LE(0), fixture.displayInfoLength, "FL");
        const [dw, dh, xo, yo, iw, ih] = [4, 6, 8, 10, 12, 14].map((o) => b.readUInt16LE(o));
        assert.deepEqual([dw, dh, xo, yo, iw, ih, b[16]], [504, 312, 136, 51, 320, 200, 8]);
        const bl = b.readUInt32LE(17);
        assert.equal(bl, dw * dh);
        assert.equal(b.length, 4 + fixture.displayInfoLength + 4 + bl, "FL, the fields, BL and BL pixel bytes");
        const px = (x, y) => b[21 + y * dw + x] ?? 0;
        assert.equal(px(0, 0), 0, "outside the displayed area");
        assert.notEqual(px(xo - 10, yo + 50), 0, "border colour inside the displayed area");
        // MON-136 and MON-096: the rectangles of the recording. The READY screen has the background colour around its text.
        const d = recorded.display;
        const box = (test) => {
          let x0 = dw, y0 = dh, x1 = -1, y1 = -1;
          for (let y = 0; y < dh; y += 1) for (let x = 0; x < dw; x += 1) if (test(px(x, y))) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
          return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
        };
        assert.deepEqual(box((c) => c === d.backgroundColor), d.backgroundRect, "the background rectangle");
        assert.equal(d.backgroundRect.y, yo - 1, "the inner area starts one row above YO");
        assert.equal(d.backgroundRect.x, xo);
        const shown = box((c) => c !== 0);
        assert.deepEqual([shown.x, shown.y, shown.w], [d.displayedArea.x, d.displayedArea.y, d.displayedArea.w], "left, top and width of the displayed area");
        assert.ok([d.displayedArea.h, d.displayedArea.h + 1].includes(shown.h), `the displayed area has 272 rows, one more may show (row 287): ${shown.h}`);
        assert.equal(px(d.displayedArea.x + d.displayedArea.w, yo + 50), 0, "column 488 is outside the displayed area");
        assert.equal((await m.call(0x84, [0, 1])).err, ERR("INVALID_PARAMETER"), "format 1");
      });
      await step("keyboard matrix and joystick set", ["MON-143", "MON-144"], () => whenViceAtLeast(t, vice, "3.11", "0x74 and 0xa3 are VICE 3.11 commands", async () => {
        // the byte once it is the expected one; between the reads the CPU runs, and a read stops it
        const after = async (address, expected, mask = 0xff) => {
          let value;
          for (const deadline = Date.now() + 30_000; value !== expected && Date.now() < deadline;) {
            await m.call(0xaa);
            await delay(500);
            value = (await m.call(0x01, memGet(address, address))).body[2] & mask;
          }
          return value;
        };
        await m.call(0xcc, [0]);
        assert.equal(await after(0xcb, 64), 64, "the power cycle ends in the KERNAL keyboard scan");
        assert.equal((await m.call(0x74, [8, 0, 1, ...u16(0)])).err, ERR("INVALID_PARAMETER"), "row 8");
        assert.equal((await m.call(0x74, [0, 0, 2, ...u16(0)])).err, ERR("INVALID_PARAMETER"), "state 2");
        assert.equal((await m.call(0xa3, [9, ...u16(0), ...u16(0)])).err, ERR("INVALID_PARAMETER"), "unknown port");
        assert.equal((await m.call(0xa3, [2, ...u16(0x1000), ...u16(0)])).err, ERR("INVALID_PARAMETER"), "value above 0x0fff");
        assert.equal((await m.call(0x74, [1, 2, 1, ...u16(0)])).err, 0, "press A (row 1, column 2)");
        assert.equal(await after(0xcb, 10), 10, "$CB holds the matrix code of A");
        assert.equal((await m.call(0x74, [1, 2, 0, ...u16(0)])).err, 0);
        assert.equal(await after(0xcb, 64), 64, "no key");
        assert.equal((await m.call(0x74, [0xff, 0, 0, ...u16(0)])).err, 0, "RESTORE released");
        assert.equal((await m.call(0xa3, [2, ...u16(0x10), ...u16(0)])).err, 0, "fire in port 2");
        assert.equal(await after(0xdc00, 0x0f, 0x1f), 0x0f, "$DC00 bit 4 low");
        assert.equal((await m.call(0xa3, [2, ...u16(0), ...u16(0)])).err, 0);
        assert.equal(await after(0xdc00, 0x1f, 0x1f), 0x1f);
      }));
      // The declared IDs are the A:<ID> tokens of the test name that the knowledge harness builds from the first argument.
      const declared = typeof t?.name === "string" ? [...t.name.matchAll(/A:(MON-\d{3})/g)].map((x) => x[1]) : [];
      if (declared.length > 0) {
        assert.deepEqual(declared.filter((id) => !attachedIds.has(id)), [], "every declared ID is attached to a step");
        assert.deepEqual([...attachedIds].filter((id) => !declared.includes(id)), [], "every step ID is declared");
      }
    } finally {
      m.close();
    }
  });
});

viceKnowledgeTest(["MON-027", "MON-026"], "x64sc experiment: one client at a time; closing the connection lets the CPU run", { display: true, tools: ["Xvfb"] }, async (t, vice) => {
  await withVice(vice, async (port) => {
    const a = await Monitor.connect(port);
    const b = await Monitor.connect(port);
    try {
      await a.call(0x81);
      const idB = b.send(0x81);
      await delay(1000);
      assert.equal(b.frames.length, 0, "the second connection gets no answer while the first is open");
      assert.equal((await a.call(0x01, memGet(0x0400, 0x0400))).err, 0, "the first client still works");
      a.close();
      const answer = await b.waitFor((f) => f.id === idB, 8000);
      assert.equal(answer.err, 0);
      assert.deepEqual(frameTypes(b, 0).slice(0, 3), [0x31, 0x62, 0x81], "the monitor was entered again for the second client, so the CPU had resumed");
    } finally {
      a.close();
      b.close();
    }
  });
});

viceKnowledgeTest([], "real VICE: a checkpoint can interrupt step over, and continue then runs without the stop of the interrupted step", {
  display: true, tools: ["Xvfb"],
}, async (_t, vice) => {
  await withVice(vice, async (port) => {
    const env = { C64_MODE: "vice", VICE_HOST: "127.0.0.1", VICE_PORT: String(port), VICE_TEST_TARGET: "" };
    const saved = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
    const platform = getPlatformStatus().id;
    Object.assign(process.env, env);
    setPlatform("vice");
    try {
      const client = new C64Client("http://unused.local", { forceC64uFacade: false });
      const logger = { debug() {}, info() {}, warn() {}, error() {} };
      const ctx = { client, rag: {}, logger, platform: getPlatformStatus(), setPlatform };
      const debug = async (op, args = {}) => {
        const result = await toolRegistry.invoke("c64_debug", { op, ...args }, ctx);
        assert.equal(result.isError, undefined, JSON.stringify(result.content));
        return result.structuredContent.data;
      };
      await client.info();
      await client.explicitPause();
      // SEI; JSR $C007; JMP $C004; LDA #$01; RTS.
      await client.viceMemSet(0xc000, Uint8Array.of(0x78, 0x20, 0x07, 0xc0, 0x4c, 0x04, 0xc0, 0xa9, 0x01, 0x60));
      await debug("set_registers", { writes: [{ name: "PC", value: 0xc000 }] });
      assert.equal((await debug("step")).pc, "$C001");
      const { checkpoint } = await debug("create_checkpoint", { address: "$C007" });
      const interrupted = await debug("step", { mode: "over" });
      assert.equal(interrupted.success, false);
      assert.equal(interrupted.stoppedEarly, true);
      assert.equal(interrupted.pc, "$C007");
      assert.deepEqual(interrupted.checkpointIds, [checkpoint.id]);

      await debug("continue_execution");
      const stopped = await debug("wait_for_state", { expectedPC: "$C004", timeoutMs: 1_000 });
      assert.equal(stopped.matched, false, JSON.stringify(stopped));
      assert.equal(stopped.cpu, "running", JSON.stringify(stopped));
      assert.equal(stopped.pc, "$C004", JSON.stringify(stopped));
      await debug("delete_checkpoint", { id: checkpoint.id });
      await debug("continue_execution");
    } finally {
      await ViceBackend.endAllSessions();
      setPlatform(platform);
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});
