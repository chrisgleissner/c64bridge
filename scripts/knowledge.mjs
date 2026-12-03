#!/usr/bin/env node
// Knowledge conformance tooling: check, status, trace, fixtures. Spec: doc/knowledge/conventions.md.
// Pure functions are exported so tests can run them on in-memory fixtures.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DOMAINS = ["CPU", "MEM", "VIC", "SID", "CIA", "IO", "KRN", "BAS", "PET", "DRV", "PRN", "FMT", "ULT", "UCI", "REU", "SMP", "MSID", "NET", "STRM", "UPIC", "REST", "VICE", "MON", "TOOL", "GDEV", "TCH", "SWV"];
export const METHODS = ["test", "physical", "emulator", "rom", "source", "calc", "reference", "design", "unverified", "retired"];
export const TARGETS = ["c64", "c64u", "u64", "u64e2", "u2", "vice", "bridge", "any"];
export const REGISTRY_COLUMNS = ["id", "method", "targets", "evidence", "checked", "note"];
/** audited: assertions marked and verified; historical: dated record, not active guidance; rules: process text without device facts; pending: not yet reviewed (listed by status). */
export const DISPOSITIONS = ["audited", "historical", "rules", "pending"];
export const INVENTORY_COLUMNS = ["path", "category", "served", "disposition", "note"];
const ID_RE = /^([A-Z]+)-(\d{3})([a-z])?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ROM_FILES = { BASIC: "basic-901226-01.bin", "KERNAL-03": "kernal-901227-03.bin", "KERNAL-02": "kernal-901227-02.bin", CHARGEN: "chargen-901225-01.bin" };

// Link bases that differ from the file's directory (the file is copied elsewhere) and build outputs that are not tracked.
const LINK_BASE = { "scripts/sidwave-spec-mcp.md": "data/sound" };
const UNTRACKED_OUTPUT = /^(dist|external)(\/|$)/;
// Tests whose sources contain made-up A:<ID> tokens as input for the checker and the marker stripper.
const CHECKER_FIXTURE_TESTS = new Set(["test/knowledgeConformance.test.mjs", "test/assertionMarkers.test.mjs"]);
const err = (file, line, message) => ({ file, line, message });
const validDate = (s) => DATE_RE.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z")) && new Date(s + "T00:00:00Z").toISOString().startsWith(s);

// ---------- parsing ----------
export function parseTsv(text) {
  const rows = [];
  const lines = text.split(/\r?\n/);
  let header = null;
  lines.forEach((l, i) => {
    if (l.trim() === "" || l.startsWith("#")) return;
    const cells = l.split("\t");
    if (!header) { header = cells; return; }
    const row = { _line: i + 1 };
    header.forEach((h, j) => { row[h] = (cells[j] ?? "").trim(); });
    row._cells = cells.length;
    rows.push(row);
  });
  return { header: header ?? [], rows };
}

/** Parses the three code tables of doc/knowledge/sources.md into { src, rom, ref } sets. */
export function parseSources(text) {
  const out = { src: new Set(), rom: new Set(), ref: new Set() };
  let kind = null;
  for (const l of text.split(/\r?\n/)) {
    const h = /^##\s+(.*)/.exec(l);
    if (h) { kind = /source code/i.test(h[1]) ? "src" : /rom/i.test(h[1]) ? "rom" : /publication/i.test(h[1]) ? "ref" : null; continue; }
    const m = kind && /^\|\s*`([^`]+)`\s*\|/.exec(l);
    if (m) out[kind].add(m[1]);
  }
  return out;
}

/** Splits text into per-line info: which lines are inside fenced code blocks. */
function fenceMap(lines) {
  let fence = null;
  return lines.map((l) => {
    const m = /^\s*(```+|~~~+)/.exec(l);
    if (m) { fence = fence ? (l.trim().startsWith(fence) ? null : fence) : m[1][0].repeat(3); return true; }
    return fence !== null;
  });
}
const blankInlineCode = (l) => l.replace(/`[^`]*`/g, (m) => " ".repeat(m.length));

/** Finds assertion markers in one Markdown text. Returns { markers: [{id,line}], errors: [{line,message}] }. */
export function scanMarkdown(text) {
  const lines = text.split(/\r?\n/);
  const inFence = fenceMap(lines);
  const markers = [];
  const errors = [];
  lines.forEach((raw, i) => {
    if (inFence[i]) return;
    const l = blankInlineCode(raw);
    if (/<!--\s*a:/i.test(l) && !/<!--\s*a:[^]*?-->/i.test(l)) errors.push({ line: i + 1, message: "unterminated assertion marker comment" });
    for (const m of l.matchAll(/<!--([^]*?)-->/g)) {
      const inner = m[1].trim();
      if (!/^a:/i.test(inner)) continue;
      for (const tok of inner.split(/\s+/)) {
        const t = /^A:(.+)$/.exec(tok);
        const idm = t && ID_RE.exec(t[1]);
        if (!idm) errors.push({ line: i + 1, message: `malformed assertion marker token "${tok}" (expected A:<DOMAIN>-<nnn>[a-z])` });
        else if (!DOMAINS.includes(idm[1])) errors.push({ line: i + 1, message: `unknown assertion domain "${idm[1]}" in ${tok}` });
        else markers.push({ id: t[1], line: i + 1 });
      }
    }
  });
  return { markers, errors };
}

/** Text of the table row or paragraph that contains 1-based `line`. */
export function contextOf(text, line) {
  const lines = text.split(/\r?\n/);
  const at = lines[line - 1] ?? "";
  if (/^\s*\|/.test(at)) return at;
  let a = line - 1, b = line - 1;
  while (a > 0 && lines[a - 1].trim() !== "") a--;
  while (b < lines.length - 1 && lines[b + 1].trim() !== "") b++;
  return lines.slice(a, b + 1).join("\n");
}

/** `c64://` URIs in Markdown text: [{uri,line}] with trailing punctuation removed; bare `c64://` is ignored. */
export function findUris(text) {
  const out = [];
  text.split(/\r?\n/).forEach((l, i) => {
    for (const m of l.matchAll(/c64:\/\/[A-Za-z0-9_\-./<>{}*]*/g)) {
      let uri = m[0].replace(/[.,;:]+$/, "");
      while (uri.endsWith(">") && !uri.includes("<")) uri = uri.slice(0, -1);
      if (uri.length > "c64://".length && !/^c64:\/\/\.+$/.test(uri)) out.push({ uri, line: i + 1 });
    }
  });
  return out;
}

/** Relative links `[x](path)` outside code: [{target,line}] (http, mailto, other schemes and pure anchors dropped). */
export function findRelativeLinks(text) {
  const lines = text.split(/\r?\n/);
  const inFence = fenceMap(lines);
  const out = [];
  lines.forEach((raw, i) => {
    if (inFence[i]) return;
    for (const m of blankInlineCode(raw).matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const t = m[1].replace(/^<|>$/g, "");
      if (t.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith("//")) continue;
      out.push({ target: t.split("#")[0].split("?")[0], line: i + 1 });
    }
  });
  return out.filter((x) => x.target !== "");
}

/** `A:<ID>` tokens and `knowledgeTest(<ids>, ...)` first arguments in a test source: [{id,line,title}]. */
export function scanTestSource(text) {
  const out = [];
  const lines = text.split(/\r?\n/);
  const title = (i) => lines[i].trim().slice(0, 120);
  lines.forEach((l, i) => {
    for (const m of l.matchAll(/\bA:([A-Z]+-\d{3}[a-z]?)\b/g)) out.push({ id: m[1], line: i + 1, title: title(i) });
  });
  for (const m of text.matchAll(/\b(?:knowledgeTest|viceKnowledgeTest)\(\s*(\[[^\]]*\]|"[^"]*"|'[^']*')/g)) {
    const line = text.slice(0, m.index).split("\n").length;
    for (const idm of m[1].matchAll(/[A-Z]+-\d{3}[a-z]?/g)) out.push({ id: idm[0], line, title: title(line - 1) });
  }
  return out;
}

// ---------- registry and evidence validation ----------
/** Maps the product string of GET /v1/info to a registry target. */
export function productTarget(product = "") {
  const p = String(product).toLowerCase();
  if (p.includes("c64 ultimate")) return "c64u";
  if (p.includes("64-ii") || p.includes("elite ii")) return "u64e2";
  if (p.includes("ultimate 64")) return "u64";
  if (p.includes("ultimate")) return "u2";
  return undefined;
}

export function checkEvidenceCode(code, ctx) {
  const { sources, ledgerTs, hilCases, fileExists } = ctx;
  const kind = code.split(":")[0];
  switch (kind) {
    case "src": {
      const m = /^src:([^:]+):([^:]+):(\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*)$/.exec(code);
      if (!m) return "src: code must be src:<SOURCE>:<path>:<lines>";
      return sources.src.has(m[1]) ? null : `source "${m[1]}" is not in doc/knowledge/sources.md`;
    }
    case "rom": {
      const m = /^rom:([^:]+):(\$[0-9A-Fa-f]{1,4}(?:-\$[0-9A-Fa-f]{1,4})?)$/.exec(code);
      if (!m) return "rom: code must be rom:<ROM>:$<addr>[-$<addr>]";
      return sources.rom.has(m[1]) ? null : `ROM "${m[1]}" is not in doc/knowledge/sources.md`;
    }
    case "ref": {
      const m = /^ref:([^:]+):(.+)$/.exec(code);
      if (!m) return "ref: code must be ref:<DOC>:<locator>";
      return sources.ref.has(m[1]) ? null : `publication "${m[1]}" is not in doc/knowledge/sources.md`;
    }
    case "ledger": {
      const ts = code.slice("ledger:".length);
      return ts && ledgerTs.has(ts) ? null : `no row with ts "${ts}" in evidence/ledger.jsonl`;
    }
    case "hil": {
      const name = code.slice(4).replace(/^knowledge\//, "");
      return name && hilCases.has(name) ? null : `no HIL case "${name}" under scripts/hil/knowledge/cases/`;
    }
    case "test": {
      const f = code.slice(5);
      return f && fileExists(f) ? null : `test file "${f}" does not exist`;
    }
    case "issue":
      return /^issue:\d+$/.test(code) ? null : "issue: code must be issue:<number>";
    case "git": {
      const m = /^git:([^:]+):([0-9a-f]{7,40})(?:\.\.([^\s:]+))?$/.exec(code);
      if (!m) return "git: code must be git:<SOURCE>:<commit>[..<tag or commit>]";
      return sources.src.has(m[1]) ? null : `source "${m[1]}" is not in doc/knowledge/sources.md`;
    }
    case "calc":
      return /^calc:[A-Z]+-\d+[a-z]?(?:,[A-Z]+-\d+[a-z]?)*$/.test(code) ? null : "calc: code must be calc:<ID>[,<ID>...]";
    case "legacy":
      return /^legacy:\d{4}-\d{2}-\d{2}$/.test(code) && validDate(code.slice(7)) ? null : "legacy: code must be legacy:YYYY-MM-DD";
    default:
      return `unknown evidence code "${code}"`;
  }
}

export function checkRegistryRow(row, file, ctx) {
  const errors = [];
  const e = (m) => errors.push(err(file, row._line, `${row.id || "(no id)"}: ${m}`));
  const idm = ID_RE.exec(row.id);
  if (!idm) { e("invalid ID (expected <DOMAIN>-<nnn>[a-z] without A:)"); return errors; }
  if (!DOMAINS.includes(idm[1])) e(`unknown domain ${idm[1]}`);
  else if (path.basename(file, ".tsv") !== idm[1].toLowerCase()) e(`ID domain ${idm[1]} does not match registry file ${path.basename(file)}`);
  if (!METHODS.includes(row.method)) { e(`invalid method "${row.method}" (one of ${METHODS.join(", ")})`); return errors; }
  if (row.method === "retired") return errors;
  const targets = row.targets.split(",").map((t) => t.trim().split("@")[0]);
  if (!row.targets || targets.some((t) => !TARGETS.includes(t))) e(`invalid targets "${row.targets}" (comma-separated from ${TARGETS.join(", ")}, optionally <target>@<firmware>)`);
  const codes = row.evidence ? row.evidence.split(" ; ").map((c) => c.trim()).filter(Boolean) : [];
  if (["source", "rom", "reference", "physical"].includes(row.method) && codes.length === 0) e(`method ${row.method} needs evidence`);
  for (const c of codes) { const m = checkEvidenceCode(c, ctx); if (m) e(`evidence "${c}": ${m}`); }
  if (row.method === "unverified" && row.checked === "") return errors;
  if (row.method === "physical") {
    const m = /^(\d{4}-\d{2}-\d{2}) (\S+) (\S+)$/.exec(row.checked);
    if (!m || !validDate(m[1]) || !TARGETS.includes(m[2])) e(`physical rows need checked "YYYY-MM-DD <target> <firmware>", got "${row.checked}"`);
  } else if (!validDate(row.checked)) e(`checked must be YYYY-MM-DD, got "${row.checked}"`);
  return errors;
}

// ---------- the check ----------
/**
 * ctx: { mdFiles: {path: text}, inventory: {path,text}|null, registry: [{file,text}], sourcesText,
 *        ledgerTs: Set, hilCases: Set, testFiles: {path: text}, servedUris: Set, fileExists(path) }
 * Returns { errors: [{file,line,message}], model } where model feeds status and trace.
 */
export function runCheck(ctx) {
  const errors = [];
  const sources = parseSources(ctx.sourcesText ?? "");
  const full = { ...ctx, sources };
  const inv = ctx.inventory ? parseTsv(ctx.inventory.text) : { header: [], rows: [] };
  const invFile = ctx.inventory?.path ?? "doc/knowledge/inventory.tsv";
  const invByPath = new Map();
  if (ctx.inventory && inv.header.join(",") !== INVENTORY_COLUMNS.join(",")) errors.push(err(invFile, 1, `header must be ${INVENTORY_COLUMNS.join("\\t")}`));
  for (const r of inv.rows) {
    if (invByPath.has(r.path)) errors.push(err(invFile, r._line, `duplicate inventory row for ${r.path}`));
    invByPath.set(r.path, r);
    if (!DISPOSITIONS.includes(r.disposition)) errors.push(err(invFile, r._line, `${r.path}: invalid disposition "${r.disposition}" (one of ${DISPOSITIONS.join(", ")})`));
    if (!r.category) errors.push(err(invFile, r._line, `${r.path}: empty category`));
  }
  const mdPaths = Object.keys(ctx.mdFiles).sort();
  for (const p of mdPaths) if (!invByPath.has(p)) errors.push(err(invFile, 1, `inventory is missing tracked file ${p}`));
  for (const p of invByPath.keys()) if (!(p in ctx.mdFiles)) errors.push(err(invFile, invByPath.get(p)._line, `inventory lists ${p}, which is not a tracked Markdown file`));
  const active = mdPaths.filter((p) => invByPath.get(p)?.disposition !== "historical");

  // registry
  const registry = new Map();
  const rows = [];
  for (const f of ctx.registry) {
    const t = parseTsv(f.text);
    if (t.header.join(",") !== REGISTRY_COLUMNS.join(",")) errors.push(err(f.path, 1, `header must be ${REGISTRY_COLUMNS.join("\\t")}`));
    for (const r of t.rows) {
      if (r._cells > REGISTRY_COLUMNS.length) errors.push(err(f.path, r._line, `${r.id}: more than ${REGISTRY_COLUMNS.length} columns`));
      if (registry.has(r.id)) { const o = registry.get(r.id); errors.push(err(f.path, r._line, `duplicate ID ${r.id} (also ${o.file}:${o.row._line})`)); continue; }
      registry.set(r.id, { file: f.path, row: r });
      rows.push({ file: f.path, row: r });
      errors.push(...checkRegistryRow(r, f.path, full));
    }
  }

  // Markdown occurrences
  const occ = new Map();
  for (const p of active) {
    const text = ctx.mdFiles[p];
    const { markers, errors: bad } = scanMarkdown(text);
    for (const b of bad) errors.push(err(p, b.line, b.message));
    for (const m of markers) {
      (occ.get(m.id) ?? occ.set(m.id, []).get(m.id)).push({ file: p, line: m.line });
      const reg = registry.get(m.id);
      if (!reg) errors.push(err(p, m.line, `unregistered assertion ID A:${m.id}`));
      else if (reg.row.method === "retired") errors.push(err(p, m.line, `retired assertion ID A:${m.id} must not appear in Markdown`));
    }
  }
  for (const { file, row } of rows) {
    if (row.method === "retired" || !ID_RE.test(row.id)) continue;
    const o = occ.get(row.id);
    if (!o) errors.push(err(file, row._line, `${row.id}: registered but no marker in any Markdown file`));
    else if (row.method === "unverified" && !o.some((x) => /not verified/i.test(contextOf(ctx.mdFiles[x.file], x.line))))
      errors.push(err(file, row._line, `${row.id}: unverified, but no occurrence says "not verified" (${o.map((x) => `${x.file}:${x.line}`).join(", ")})`));
  }

  // tests
  const testRefs = new Map();
  for (const [p, text] of Object.entries(ctx.testFiles)) {
    for (const t of scanTestSource(text)) {
      (testRefs.get(t.id) ?? testRefs.set(t.id, []).get(t.id)).push({ file: p, line: t.line, title: t.title });
      const reg = registry.get(t.id);
      if (!reg) errors.push(err(p, t.line, `test references unregistered assertion ID A:${t.id}`));
      else if (reg.row.method === "retired") errors.push(err(p, t.line, `test references retired assertion ID A:${t.id}`));
    }
  }
  for (const { file, row } of rows) if (row.method === "test" && !testRefs.has(row.id)) errors.push(err(file, row._line, `${row.id}: method test, but no test references A:${row.id}`));

  // served Markdown: resource URIs and relative links
  const known = [...ctx.servedUris];
  const resolves = (uri) => {
    const cut = uri.search(/[<{*]/);
    if (cut >= 0) { const prefix = uri.slice(0, cut); return known.some((k) => k.startsWith(prefix) || prefix.startsWith(k + "/")); }
    return ctx.servedUris.has(uri) || ctx.servedUris.has(uri.replace(/\/$/, "")) || known.some((k) => uri.startsWith(k + "/") && /exemplar$/.test(k));
  };
  for (const p of active) {
    const text = ctx.mdFiles[p];
    if ((invByPath.get(p)?.served ?? "no") !== "no") for (const u of findUris(text)) if (!resolves(u.uri)) errors.push(err(p, u.line, `unresolved resource URI ${u.uri}`));
    for (const l of findRelativeLinks(text)) {
      const target = l.target.startsWith("/") ? l.target.slice(1) : path.posix.join(LINK_BASE[p] ?? path.posix.dirname(p), decodeURI(l.target));
      if (!UNTRACKED_OUTPUT.test(target) && !ctx.fileExists(target)) errors.push(err(p, l.line, `broken relative link ${l.target}`));
    }
  }
  errors.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  return { errors, model: { registry, rows, occ, testRefs, inventory: inv.rows, active } };
}

// ---------- status ----------
const parseDay = (s) => Date.parse(`${s.slice(0, 10)}T00:00:00Z`);

export function computeStatus(ctx, model, opts = {}) {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const staleDays = opts.staleDays ?? Number(process.env.KNOWLEDGE_STALE_DAYS ?? 180);
  const ledger = ctx.ledgerRows ?? [];
  const perDomain = {};
  const unverified = [], stale = [], unprotected = [];
  for (const { row } of model.rows) {
    const dom = row.id.split("-")[0];
    const d = (perDomain[dom] ??= {});
    d[row.method] = (d[row.method] ?? 0) + 1;
    if (row.method === "unverified") unverified.push(row.id);
    if (row.method !== "retired" && !model.testRefs.has(row.id)) unprotected.push({ id: row.id, method: row.method });
    if (row.method !== "physical") continue;
    const [date, target, fw] = row.checked.split(" ");
    const lrow = [...ledger].reverse().find((r) => (r.assertions ?? []).includes(row.id));
    const day = lrow?.ts ?? date;
    const reasons = [];
    if (!lrow && !/\b(ledger|hil|issue):/.test(row.evidence)) reasons.push("measurement has no retained evidence (legacy); re-measure and record a ledger row");
    if (day && (parseDay(today) - parseDay(day)) / 86400000 > staleDays) reasons.push(`checked ${day}, older than ${staleDays} days`);
    if (opts.deviceInfo && productTarget(opts.deviceInfo.product) === target) {
      const dev = opts.deviceInfo;
      const [fwLabel, corev] = (fw ?? "").split("/");
      // A firmware label is a version (3.15a), a version the device reported without a recorded build
      // (3.15a-reported), or a build commit (ea0ec543); see doc/knowledge/sources.md, "Firmware builds".
      const commitLabel = /^[0-9a-f]{7,40}$/.test(fwLabel ?? "") ? fwLabel : undefined;
      const fwv = commitLabel ? undefined : fwLabel?.replace(/-reported$/, "");
      const ref = { product: lrow?.product, firmware: lrow?.firmware ?? fwv, core: lrow?.core ?? corev, fpga: lrow?.fpga };
      const pairs = [["product", dev.product], ["firmware", dev.firmware_version], ["core", dev.core_version], ["fpga", dev.fpga_version]];
      for (const [k, v] of pairs) if (ref[k] && v !== undefined && String(ref[k]).trim().toLowerCase() !== String(v).trim().toLowerCase()) reasons.push(`${k} evidence ${ref[k]} vs device ${v}`);
      // The same version string can name different builds; compare the commits when both are known (prefix match).
      const refCommit = String(lrow?.git_commit_hash || commitLabel || "").toLowerCase();
      const devCommit = String(dev.git_commit_hash ?? "").toLowerCase();
      if (refCommit && devCommit && !refCommit.startsWith(devCommit) && !devCommit.startsWith(refCommit)) reasons.push(`build evidence ${refCommit} vs device ${devCommit}`);
    }
    if (reasons.length) stale.push({ id: row.id, target, reasons });
  }
  const pendingInventory = model.inventory.filter((r) => r.disposition === "pending").map((r) => r.path);
  return { perDomain, unverified, stale, unprotected, pendingInventory };
}

export async function fetchDeviceInfo(host, password) {
  const res = await fetch(`http://${host}/v1/info`, { headers: password ? { "X-Password": password } : {}, signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`GET /v1/info on ${host}: HTTP ${res.status}`);
  return res.json();
}

function configuredPassword() {
  const candidates = [process.env.C64BRIDGE_CONFIG, path.join(process.cwd(), ".c64bridge.json"), path.join(os.homedir(), ".c64bridge.json")];
  for (const c of candidates) {
    try { const j = JSON.parse(fs.readFileSync(c, "utf8")); return j.c64u?.networkPassword ?? j.u2?.networkPassword ?? j.networkPassword; } catch { /* next */ }
  }
  return undefined;
}

// ---------- trace ----------
export function traceIds(ids, ctx, model) {
  return ids.map((raw) => {
    const id = raw.replace(/^A:/, "");
    return {
      id,
      row: model.registry.get(id)?.row ?? null,
      markdown: model.occ.get(id) ?? [],
      tests: model.testRefs.get(id) ?? [],
      ledger: (ctx.ledgerRows ?? []).filter((r) => (r.assertions ?? []).includes(id) || JSON.stringify(r).includes(`A:${id}`)),
    };
  });
}

// ---------- ROM facts ----------
const sha = (b) => createHash("sha256").update(b).digest("hex");
const hex = (n, w = 4) => "$" + n.toString(16).toUpperCase().padStart(w, "0");
const word = (b, o) => b[o] | (b[o + 1] << 8);

export function extractKernalFacts(k) {
  const at = (a) => a - 0xe000;
  const jumpTable = [];
  for (let a = 0xff81; a <= 0xfff3; a += 3) {
    const op = k[at(a)];
    jumpTable.push({ addr: hex(a), opcode: hex(op, 2), kind: op === 0x4c ? "JMP" : op === 0x6c ? "JMP (ind)" : "other", target: hex(word(k, at(a) + 1)) });
  }
  const hardwareVectors = { nmi: hex(word(k, at(0xfffa))), reset: hex(word(k, at(0xfffc))), irq: hex(word(k, at(0xfffe))) };
  // RESTOR ($FF8A jump table entry) starts with LDX #<table, LDY #>table, CLC.
  const restor = jumpTable.find((e) => e.addr === "$FF8A");
  const r = at(parseInt(restor.target.slice(1), 16));
  let ramVectors = { found: false, method: `RESTOR (${restor.target}, via jump table $FF8A) does not start with A2 xx A0 yy 18` };
  if (k[r] === 0xa2 && k[r + 2] === 0xa0 && k[r + 4] === 0x18) {
    const tbl = k[r + 3] * 256 + k[r + 1];
    ramVectors = {
      found: true, method: `RESTOR at ${restor.target}: LDX #<t / LDY #>t / CLC, then VECTOR copies 32 bytes from t to $0314`, tableAddr: hex(tbl),
      entries: Array.from({ length: 16 }, (_, i) => ({ ram: hex(0x314 + i * 2), value: hex(word(k, at(tbl) + i * 2)) })),
    };
  }
  // The KERNAL error returns ($F6FB, $F6FE, ... $F713) are LDA #n; BIT abs, one per code 1-9.
  const errorCodes = Array.from({ length: 9 }, (_, i) => ({ entry: hex(0xf6fb + i * 3), code: k[at(0xf6fb + i * 3)] === 0xa9 ? k[at(0xf6fb + i * 3) + 1] : null }));
  // BASIC RAM vector defaults: INIT copies 12 bytes from $E447 to $0300 ($0300 IERROR, $0302 IMAIN, $0304 ICRNCH, $0306 IQPLOP, $0308 IGONE, $030A IEVAL).
  const basicVectors = Array.from({ length: 6 }, (_, i) => ({ ram: hex(0x300 + i * 2), value: hex(word(k, at(0xe447) + i * 2)) }));
  return { versionByte: hex(k[at(0xff80)], 2), jumpTable, hardwareVectors, ramVectors, basicVectors, errorCodes };
}

/** Byte ranges in which two 8 KiB KERNAL images differ, as [first, last] addresses (differences up to 4 bytes apart are merged). */
export function kernalDifferences(a, b) {
  const ranges = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    const last = ranges[ranges.length - 1];
    if (last && i - last[1] <= 4) last[1] = i; else ranges.push([i, i]);
  }
  return ranges.map(([x, y]) => [hex(0xe000 + x), hex(0xe000 + y)]);
}

export function extractBasicFacts(b) {
  const at = (a) => a - 0xa000;
  const keywords = [];
  let p = at(0xa09e), cur = "", first = p;
  while (keywords.length < 76 && p < b.length) {
    const c = b[p++];
    cur += String.fromCharCode(c & 0x7f);
    if (c & 0x80) { keywords.push({ token: hex(0x80 + keywords.length, 2), name: cur, addr: hex(0xa000 + first) }); cur = ""; first = p; }
  }
  // Statements are entered by RTS, so the table holds routine-1. Functions are entered by JMP, so the table holds the routine address itself.
  const table = (start, count, firstToken, offset) => {
    const entries = [];
    for (let i = 0; i < count; i++) {
      const w = word(b, at(start) + i * 2);
      const tok = firstToken + i;
      entries.push({ token: hex(tok, 2), name: keywords[tok - 0x80]?.name ?? null, tableValue: hex(w), routine: hex(w + offset) });
    }
    return entries;
  };
  const stm = table(0xa00c, 35, 0x80, 1), fun = table(0xa052, 23, 0xb4, 0);
  const ok = keywords[0]?.name === "END" && keywords[75]?.name === "GO" && stm[0].routine === "$A831" && fun[0].name === "SGN" && fun[0].routine === "$BC39" &&
    [...stm, ...fun].every((e) => (parseInt(e.routine.slice(1), 16) >= 0xa000 || e.routine === "$0310"));
  return {
    keywords,
    keywordTable: { addr: "$A09E", method: "high-bit-terminated strings, 76 tokens $80-$CB" },
    dispatchVerified: ok,
    dispatchMethod: "fixed ROM layout of 901226-01: STMDSP $A00C (35 words, tokens $80-$A2, stored value is routine-1 because statements are entered by RTS), FUNDSP $A052 (23 words, tokens $B4-$CA, stored value is the routine address because functions are entered by JMP); verified by END = $A831, SGN = $BC39, all routines in ROM ($A000-$FFFF; USR is the JMP at RAM $0310) and the two tables abutting at $A052/$A080",
    statementDispatch: stm,
    functionDispatch: fun,
  };
}

// ---------- BASIC and KERNAL code structure ----------
// Opcode length and flow of the documented NMOS 6502 opcodes (aaabbbcc layout); undocumented opcodes end a trace.
function opInfo(op) {
  const cc = op & 3, bbb = (op >> 2) & 7, aaa = op >> 5;
  const imp = { 0x08: 1, 0x28: 1, 0x48: 1, 0x68: 1, 0x88: 1, 0xa8: 1, 0xc8: 1, 0xe8: 1, 0x18: 1, 0x38: 1, 0x58: 1, 0x78: 1, 0x98: 1, 0xb8: 1, 0xd8: 1, 0xf8: 1, 0x8a: 1, 0x9a: 1, 0xaa: 1, 0xba: 1, 0xca: 1, 0xea: 1 };
  if (op === 0x00) return { len: 1, flow: "stop" };
  if (op === 0x40 || op === 0x60) return { len: 1, flow: "stop" };
  if (op === 0x20) return { len: 3, flow: "jsr" };
  if (op === 0x4c) return { len: 3, flow: "jmp" };
  if (op === 0x6c) return { len: 3, flow: "stop" };
  if (imp[op]) return { len: 1, flow: "next" };
  if (cc === 0 && bbb === 4) return { len: 2, flow: "branch" };
  const len = (m) => ({ len: m, flow: "next" });
  if (cc === 1) return op === 0x89 ? null : len([2, 2, 2, 3, 2, 2, 3, 3][bbb]);
  if (cc === 2) {
    const ok = aaa <= 3 ? [1, 2, 3, 5, 7] : aaa === 4 ? [1, 3, 5] : aaa === 5 ? [0, 1, 3, 5, 7] : [1, 3, 5, 7];
    return ok.includes(bbb) ? len([2, 2, 1, 3, 0, 2, 0, 3][bbb]) : null;
  }
  if (cc === 0) {
    const ok = aaa === 1 ? [1, 3] : aaa === 4 ? [1, 3, 5] : aaa === 5 ? [0, 1, 3, 5, 7] : aaa >= 6 ? [0, 1, 3] : [];
    return ok.includes(bbb) ? len([2, 2, 0, 3, 0, 2, 0, 3][bbb]) : null;
  }
  return null;
}

/**
 * Recursive-descent trace of BASIC (at $A000) and KERNAL (at $E000) from the vectors and dispatch tables.
 * Returns `entries` (targets of JSR, JMP, branches and the roots) and `ranges` (merged byte ranges of traced instructions).
 */
export function extractCodeFacts(basic, kernal) {
  const mem = new Uint8Array(0x10000);
  mem.set(basic, 0xa000);
  mem.set(kernal, 0xe000);
  const inRom = (a) => (a >= 0xa000 && a < 0xc000) || a >= 0xe000;
  const roots = new Set();
  const addRoot = (a) => { if (inRom(a)) roots.add(a); };
  for (let a = 0xff81; a <= 0xfff3; a += 3) { addRoot(a); if (mem[a] === 0x4c) addRoot(word(mem, a + 1)); }
  for (const v of [0xfffa, 0xfffc, 0xfffe]) addRoot(word(mem, v));
  for (let i = 0; i < 16; i++) addRoot(word(mem, 0xfd30 + i * 2)); // RAM vector defaults copied to $0314
  for (let i = 0; i < 4; i++) addRoot(word(mem, 0xfd9b + i * 2)); // IRQ routines for tape and the standard IRQ
  for (let i = 0; i < 12; i++) addRoot(word(mem, 0xe447 + i * 2)); // BASIC RAM vector defaults copied to $0300
  addRoot(word(mem, 0xa000)); addRoot(word(mem, 0xa002));
  // RAM vectors written by INIT/CINT whose targets no JSR/JMP in ROM reaches: $0003 (FAC to integer), $0005 (integer to FAC), $028F (keyboard decode).
  for (const a of [0xb1aa, 0xb391, 0xeb48]) addRoot(a);
  for (let i = 0; i < 35; i++) addRoot(word(mem, 0xa00c + i * 2) + 1); // statement dispatch (routine-1, entered by RTS)
  for (let i = 0; i < 23; i++) addRoot(word(mem, 0xa052 + i * 2)); // function dispatch (routine address, entered by JMP)
  for (let i = 0; i < 10; i++) addRoot(word(mem, 0xa080 + i * 3 + 1) + 1); // operator dispatch (routine-1)
  const entries = new Set(roots), starts = new Set(), queue = [...roots];
  while (queue.length) {
    let a = queue.pop();
    for (;;) {
      if (!inRom(a) || starts.has(a)) break;
      const info = opInfo(mem[a]);
      if (!info) break;
      starts.add(a);
      const target = info.len === 3 ? word(mem, a + 1) : 0;
      const push = (t) => { if (inRom(t)) { entries.add(t); queue.push(t); } };
      if (info.flow === "jsr") push(target);
      else if (info.flow === "jmp") { push(target); break; }
      else if (info.flow === "branch") push((a + 2 + ((mem[a + 1] << 24) >> 24)) & 0xffff);
      else if (info.flow === "stop") break;
      a += info.len;
    }
  }
  const ranges = [];
  for (const s of [...starts].sort((x, y) => x - y)) {
    const end = s + opInfo(mem[s]).len;
    const last = ranges[ranges.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], end); else ranges.push([s, end]);
  }
  return {
    method: "recursive descent over the documented NMOS opcodes from the KERNAL jump table targets, hardware vectors, RAM vector defaults ($FD30, $E447), IRQ routine table ($FD9B), BASIC cold/warm vectors, statement, function and operator dispatch tables; JSR/JMP/branch targets are entries; indirect jumps end a trace",
    entries: [...entries].sort((x, y) => x - y).map((a) => hex(a)),
    ranges: ranges.map(([s, e]) => [hex(s), hex(e)]),
  };
}

const ERROR_TABLE = 0xa328, MISC_MESSAGES = 0xa364;
const readHighBitString = (b, base, p) => {
  let text = "";
  for (;;) { const c = b[p - base]; text += String.fromCharCode(c & 0x7f); p++; if (c & 0x80) return text; }
};
/** BASIC messages: the 30 error texts (pointer table $A328), the operator table and the fixed texts from $A364. */
export function extractBasicMessages(b) {
  const errors = [];
  const zeroString = (p) => { let t = ""; while (b[p - 0xa000] !== 0) t += String.fromCharCode(b[p++ - 0xa000]); return t; };
  // Entries 1-29 end with a character that has bit 7 set. Entry 30 (BREAK) points at "BREAK", which has no such character.
  for (let i = 0; i < 30; i++) {
    const pointer = word(b, ERROR_TABLE - 0xa000 + i * 2);
    errors.push({ number: i + 1, pointer: hex(pointer), text: i < 29 ? readHighBitString(b, 0xa000, pointer) : zeroString(pointer) });
  }
  const misc = [0xa364, 0xa369, 0xa371, 0xa376, 0xa383].map((a) => ({ addr: hex(a), text: zeroString(a) }));
  const operators = Array.from({ length: 10 }, (_, i) => {
    const a = 0xa080 - 0xa000 + i * 3;
    return { index: i, precedence: hex(b[a], 2), routine: hex(word(b, a + 1) + 1) };
  });
  const landmarks = { coldVector: hex(word(b, 0)), warmVector: hex(word(b, 2)), signatureAt: "$A004", signatureBytes: Array.from(b.subarray(4, 12), (c) => hex(c, 2)).join(" "), signatureText: String.fromCharCode(...b.subarray(4, 12).map((c) => c & 0x7f)) };
  return { errors, miscMessages: misc, operators, landmarks };
}

export function extractChargenFacts(c) {
  const set = (o) => Array.from({ length: 256 }, (_, i) => sha(c.subarray(o + i * 8, o + i * 8 + 8)));
  return { note: "SHA-256 of each 8-byte glyph by screen code; set1 = uppercase/graphics (offset 0), set2 = lowercase/uppercase (offset $800); codes 128-255 are the reversed glyphs", set1: set(0), set2: set(0x800) };
}

export function findRomDir(env = process.env, exists = fs.existsSync) {
  const dirs = [env.KNOWLEDGE_ROM_DIR, "/usr/local/share/vice/C64", "/usr/share/vice/C64", "/usr/lib/vice/C64"].filter(Boolean);
  return dirs.find((d) => exists(path.join(d, ROM_FILES.BASIC)));
}

export function buildRomFacts(read, expected) {
  const sources = {}, images = {};
  for (const [code, file] of Object.entries(ROM_FILES)) {
    const buf = read(file);
    const h = sha(buf);
    if (h !== expected[code]) throw new Error(`${file}: SHA-256 ${h} does not match ${code} ${expected[code]} in doc/knowledge/sources.md; refusing to extract`);
    sources[code] = { file, size: buf.length, sha256: h };
    images[code] = buf;
  }
  return {
    schema: 1, generator: "scripts/knowledge.mjs fixtures", sources,
    kernal: { "KERNAL-03": extractKernalFacts(images["KERNAL-03"]), "KERNAL-02": extractKernalFacts(images["KERNAL-02"]), differences03vs02: kernalDifferences(images["KERNAL-03"], images["KERNAL-02"]) },
    basic: { ...extractBasicFacts(images.BASIC), ...extractBasicMessages(images.BASIC) },
    code: extractCodeFacts(images.BASIC, images["KERNAL-03"]),
    chargen: extractChargenFacts(images.CHARGEN),
  };
}

export function romHashesFromSources(text) {
  const out = {};
  let inRom = false;
  for (const l of text.split(/\r?\n/)) {
    if (/^##\s/.test(l)) inRom = /ROM images/i.test(l);
    const m = inRom && /^\|\s*`([^`]+)`\s*\|.*`([0-9a-f]{64})`/.exec(l);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

// ---------- repository loading ----------
const git = (args) => execFileSync("git", args, { cwd: REPO, encoding: "utf8" }).split("\n").filter(Boolean);
const rd = (p) => fs.readFileSync(path.join(REPO, p), "utf8");
function walk(dir) {
  const abs = path.join(REPO, dir);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.posix.join(dir, d.name)) : [path.posix.join(dir, d.name)]));
}

export async function loadServedUris() {
  let mod;
  try {
    const { tsImport } = await import("tsx/esm/api");
    mod = { idx: await tsImport("../src/rag/knowledgeIndex.ts", import.meta.url), uris: await tsImport("../src/rag/resourceUris.ts", import.meta.url) };
  } catch {
    mod = { idx: await import("../src/rag/knowledgeIndex.ts"), uris: await import("../src/rag/resourceUris.ts") };
  }
  const set = new Set([...mod.uris.CANONICAL_KNOWLEDGE_RESOURCE_URIS, mod.uris.PLATFORM_RESOURCE_URI, ...mod.idx.listKnowledgeResources().map((r) => r.uri)]);
  for (const f of Object.keys(mod.idx.EXEMPLAR_FILES)) set.add(`${mod.uris.RESOURCE_URIS.gamedev.exemplar}/${f}`);
  for (const d of fs.existsSync(path.join(REPO, ".github/skills")) ? fs.readdirSync(path.join(REPO, ".github/skills")) : []) {
    if (d !== "pr-converge" && fs.existsSync(path.join(REPO, ".github/skills", d, "SKILL.md"))) set.add(`c64://skills/${d}`);
  }
  return set;
}

export async function loadContext({ withUris = true } = {}) {
  const md = [...new Set([...git(["ls-files", "*.md"]), ...git(["ls-files", "--others", "--exclude-standard", "*.md"])])].filter((p) => fs.existsSync(path.join(REPO, p)));
  const regDir = "doc/knowledge/assertions";
  const ledgerRows = fs.existsSync(path.join(REPO, "evidence/ledger.jsonl")) ? rd("evidence/ledger.jsonl").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const tracked = [...git(["ls-files", "test", "scripts/hil/knowledge"]), ...git(["ls-files", "--others", "--exclude-standard", "test", "scripts/hil/knowledge"])];
  const testPaths = [...new Set(tracked)].filter((p) => (/^test\/.*\.test\.[a-z]+$/.test(p) || p.startsWith("scripts/hil/knowledge/")) && !CHECKER_FIXTURE_TESTS.has(p) && fs.existsSync(path.join(REPO, p)));
  return {
    mdFiles: Object.fromEntries(md.map((p) => [p, rd(p)])),
    inventory: fs.existsSync(path.join(REPO, "doc/knowledge/inventory.tsv")) ? { path: "doc/knowledge/inventory.tsv", text: rd("doc/knowledge/inventory.tsv") } : null,
    registry: walk(regDir).filter((p) => p.endsWith(".tsv")).sort().map((p) => ({ path: p, text: rd(p) })),
    sourcesText: rd("doc/knowledge/sources.md"),
    ledgerRows, ledgerTs: new Set(ledgerRows.map((r) => r.ts)),
    hilCases: new Set(walk("scripts/hil/knowledge/cases").map((p) => path.basename(p).replace(/\.[^.]+$/, ""))),
    testFiles: Object.fromEntries(testPaths.map((p) => [p, rd(p)])),
    servedUris: withUris ? await loadServedUris() : new Set(),
    fileExists: (p) => fs.existsSync(path.join(REPO, p)),
  };
}

// ---------- CLI ----------
const FIXTURE = "test/fixtures/knowledge/rom-facts.json";

async function cmdFixtures(args) {
  const dir = findRomDir();
  if (!dir) { console.log("ROM images not found (set KNOWLEDGE_ROM_DIR or install VICE); the fixture cannot be regenerated and is left unchanged."); return 0; }
  const expected = romHashesFromSources(rd("doc/knowledge/sources.md"));
  let facts;
  try { facts = buildRomFacts((f) => fs.readFileSync(path.join(dir, f)), expected); } catch (e) { console.error(e.message); return 1; }
  const out = JSON.stringify(facts, null, 1) + "\n";
  const file = path.join(REPO, FIXTURE);
  if (args.includes("--verify")) {
    const cur = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    if (cur !== out) { console.error(`${FIXTURE} differs from the ROM images in ${dir}; run npm run knowledge:fixtures`); return 1; }
    console.log(`${FIXTURE} matches the ROM images in ${dir}`);
    return 0;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, out);
  console.log(`wrote ${FIXTURE} from ${dir}`);
  return 0;
}

function printStatus(s) {
  console.log("Assertions per domain and method:");
  for (const [d, m] of Object.entries(s.perDomain).sort()) console.log(`  ${d}: ${Object.entries(m).map(([k, v]) => `${k}=${v}`).join(" ")}`);
  const list = (title, items) => { console.log(`\n${title}: ${items.length}`); for (const i of items) console.log(`  ${i}`); };
  list("Unverified", s.unverified);
  list("Stale physical evidence", s.stale.map((x) => `${x.id} (${x.target}): ${x.reasons.join("; ")}`));
  list("Not protected by a test", s.unprotected.map((x) => `${x.id} [${x.method}]`));
  list("Inventory rows pending review", s.pendingInventory);
}

export async function main(argv) {
  const [cmd, ...args] = argv;
  if (cmd === "fixtures") return cmdFixtures(args);
  if (!["check", "status", "trace"].includes(cmd)) { console.error("usage: knowledge.mjs check | status [--json] [--device <host>] | trace <ID...> | fixtures [--verify]"); return 2; }
  const ctx = await loadContext();
  const { errors, model } = runCheck(ctx);
  if (cmd === "check") {
    for (const e of errors) console.error(`${e.file}:${e.line}: ${e.message}`);
    console.log(errors.length ? `knowledge:check found ${errors.length} problem(s)` : `knowledge:check ok (${model.registry.size} assertions, ${model.active.length} Markdown files scanned)`);
    return errors.length ? 1 : 0;
  }
  if (cmd === "status") {
    const di = args.indexOf("--device");
    let deviceInfo;
    if (di >= 0) {
      try { deviceInfo = await fetchDeviceInfo(args[di + 1], configuredPassword()); } catch (e) { console.error(`device probe failed: ${e.message}`); }
    }
    const s = computeStatus(ctx, model, { deviceInfo });
    if (args.includes("--json")) console.log(JSON.stringify(s, null, 2)); else printStatus(s);
    return 0;
  }
  const ids = args.filter((a) => !a.startsWith("--"));
  if (!ids.length) { console.error("trace needs at least one ID"); return 2; }
  const traces = traceIds(ids, ctx, model);
  if (args.includes("--json")) { console.log(JSON.stringify(traces, null, 2)); return 0; }
  for (const t of traces) {
    console.log(`== ${t.id}`);
    console.log(t.row ? `registry: ${REGISTRY_COLUMNS.map((c) => t.row[c]).join(" | ")}` : "registry: not registered");
    for (const o of t.markdown) console.log(`markdown: ${o.file}:${o.line}`);
    for (const x of t.tests) console.log(`test: ${x.file}:${x.line}  ${x.title}`);
    for (const l of t.ledger) console.log(`ledger: ${l.ts} ${l.claim ?? ""} ${l.result ?? ""}`.trim());
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e); process.exit(2); });
}
