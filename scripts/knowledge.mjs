#!/usr/bin/env node
// Knowledge conformance tooling: check, status, trace, fixtures. Spec: doc/knowledge/conventions.md.
// Pure functions are exported so tests can run them on in-memory fixtures.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DOMAINS = ["CPU", "MEM", "VIC", "SID", "CIA", "IO", "KRN", "BAS", "PET", "DRV", "PRN", "FMT", "ULT", "UCI", "REU", "SMP", "MSID", "NET", "STRM", "UPIC", "REST", "VICE", "MON", "TOOL", "GDEV", "TCH", "SWV"];
export const METHODS = ["test", "physical", "manual", "emulator", "rom", "source", "calc", "reference", "design", "unverified", "retired"];
export const TARGETS = ["c64", "c64u", "u64", "u64e2", "u2", "vice", "bridge", "any"];
export const REGISTRY_COLUMNS = ["id", "method", "targets", "evidence", "checked", "note"];
/** audited: assertions marked and verified; historical: dated record, not active guidance; rules: process text without device facts; pending: not yet reviewed (listed by status). */
export const DISPOSITIONS = ["audited", "historical", "rules", "pending"];
export const INVENTORY_COLUMNS = ["path", "category", "served", "disposition", "note"];
/**
 * Values of the inventory `served` column (doc/knowledge/README.md): resource (a c64:// resource), skill-resource (a skill),
 * packaged (in the npm package, not a resource), rag (not packaged as a file, but indexed for c64_rag), no (none of these).
 */
export const SERVED = ["resource", "skill-resource", "packaged", "rag", "no"];
/**
 * Targets whose firmware or emulator a registered source builds. A src: or git: code covers a target of a physical row
 * only when its source builds that target (review cycle 2, finding 8a); BRIDGE, toolchains and file formats build none.
 * The C64U firmware is not public: 1541U is its base, not its source, so it does not cover c64u.
 */
/** The concrete targets that `any` stands for (review cycle 5, M3). */
export const ANY_TARGETS = ["c64", "c64u", "u64", "u64e2", "u2", "vice"];
export const SOURCE_BUILDS = { "1541U": ["u2", "u64", "u64e2"], "1541U-700C": ["u2", "u64", "u64e2"], "1541U-3.15a": ["u2", "u64", "u64e2"], "1541U-ea0ec543": ["u2", "u64", "u64e2"], "1541U-125B": ["u2", "u64", "u64e2"], "1541U-1223": ["u2", "u64", "u64e2"], "1541U-3.11": ["u2", "u64"], "1541U-3.12": ["u2", "u64"], "1541U-3.12a": ["u2", "u64"], VICE: ["vice"] };
const ID_RE = /^([A-Z]+)-(\d{3})([a-z])?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ROM_FILES = { BASIC: "basic-901226-01.bin", "KERNAL-03": "kernal-901227-03.bin", "KERNAL-02": "kernal-901227-02.bin", CHARGEN: "chargen-901225-01.bin" };

// Link bases that differ from the file's directory (the file is copied elsewhere) and build outputs that are not tracked.
const LINK_BASE = { "scripts/sidsource-spec-mcp.md": "data/sound" };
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

/** Parses the code tables of doc/knowledge/sources.md into { src, rom, ref, fw } sets (fw: firmware labels such as u64@ea0ec543). */
export function parseSources(text) {
  // fwCommit: the build commit that the meaning of a firmware label names ("`git_commit_hash` `3811a3e2`"), if any.
  const out = { src: new Set(), rom: new Set(), ref: new Set(), fw: new Set(), fwCommit: new Map() };
  let kind = null;
  for (const l of text.split(/\r?\n/)) {
    const h = /^##\s+(.*)/.exec(l);
    if (h) { kind = /firmware builds/i.test(h[1]) ? "fw" : /source code/i.test(h[1]) ? "src" : /rom/i.test(h[1]) ? "rom" : /publication/i.test(h[1]) ? "ref" : null; continue; }
    const m = kind && /^\|\s*`([^`]+)`\s*\|/.exec(l);
    if (m) out[kind].add(m[1]);
    const c = m && kind === "fw" && /`git_commit_hash`(?:\s+is)?\s+`([0-9a-f]{7,40})`/.exec(l);
    if (c) out.fwCommit.set(m[1], c[1]);
    // The VICE release that the `VICE` source row names ("VICE 3.10 release source"): vice evidence is of that release.
    const v = m && kind === "src" && m[1] === "VICE" && /\bVICE (\d+\.\d+)(?:\.\d+)? release\b/.exec(l);
    if (v) out.viceVersion = v[1];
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

/**
 * JavaScript source with comments replaced by spaces (newlines kept), so offsets and line numbers stay the same. Strings,
 * template literals and regular expression literals are kept; a regular expression is recognised after an operator or
 * an opening bracket, which is enough for the test sources.
 */
export function blankComments(text) {
  let out = "", i = 0, prev = "";
  const n = text.length;
  while (i < n) {
    const c = text[i], d = text[i + 1];
    if (c === "/" && d === "/") { while (i < n && text[i] !== "\n") { out += " "; i++; } continue; }
    if (c === "/" && d === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? n : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
      continue;
    }
    if (c === '"' || c === "'" || c === "`" || (c === "/" && /^$|[(,=:[!&|?{};+\-*%<>~^]$/.test(prev))) {
      let j = i + 1, inClass = false;
      while (j < n) {
        const x = text[j];
        if (x === "\\") { j += 2; continue; }
        if (c === "/" && x === "[") inClass = true;
        else if (c === "/" && x === "]") inClass = false;
        else if (x === c && !inClass) break;
        else if (x === "\n" && c !== "`") break;
        j++;
      }
      out += text.slice(i, j + 1);
      i = j + 1;
      prev = c;
      continue;
    }
    out += c;
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return out;
}

// Load the parser only for coverage scans. The ledger append-only check runs before CI installs packages.
const require = createRequire(import.meta.url);

function testOracleScan(ts, source) {
  const bindings = new WeakMap();
  const bind = (scope, name, initializer) => {
    if (!bindings.has(scope)) bindings.set(scope, new Map());
    bindings.get(scope).set(name.text, initializer);
  };
  const index = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && ts.isVariableDeclarationList(node.parent)) {
      const blockScoped = node.parent.flags & ts.NodeFlags.BlockScoped;
      let scope = node.parent;
      while (!ts.isSourceFile(scope) && !ts.isFunctionLike(scope) &&
        !(blockScoped && (ts.isBlock(scope) || ts.isForStatement(scope) || ts.isForOfStatement(scope) || ts.isForInStatement(scope)))) scope = scope.parent;
      bind(scope, node.name, node.initializer);
    }
    if (ts.isParameter(node) && ts.isIdentifier(node.name)) bind(node.parent, node.name);
    ts.forEachChild(node, index);
  };
  index(source);

  const callName = (node) => {
    if (!node || !ts.isCallExpression(node)) return "";
    const fn = node.expression;
    if (ts.isIdentifier(fn)) return fn.text;
    return ts.isPropertyAccessExpression(fn) ? fn.name.text : "";
  };
  const isGate = (node) => /^(?:gateVice|gateRom|skipOrFail\w*)$/.test(callName(node));
  const unwrap = (node) => {
    while (node && (ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node))) node = node.expression;
    return node;
  };
  const leftOfAnd = (node) => {
    node = unwrap(node);
    while (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) node = unwrap(node.left);
    return node;
  };
  const missing = (node) => node.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(node) && node.text === "undefined");
  const oracle = (node, seen = new Set()) => {
    node = unwrap(node);
    if (!node || seen.has(node)) return;
    seen.add(node);
    if (isGate(node)) return "gated";
    if (/^(?:findRomDir|existsSync)$/.test(callName(node))) return "optional";
    if (ts.isConditionalExpression(node) && missing(unwrap(node.whenFalse))) return oracle(leftOfAnd(node.condition), seen);
    if (!ts.isIdentifier(node)) return;
    for (let scope = node.parent; scope; scope = scope.parent) {
      const vars = bindings.get(scope);
      if (vars?.has(node.text)) return oracle(vars.get(node.text), seen);
    }
  };
  const missingOperand = (node) => {
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return unwrap(node.operand);
    if (!ts.isBinaryExpression(node) || ![ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken].includes(node.operatorToken.kind)) return;
    const left = unwrap(node.left), right = unwrap(node.right);
    if (missing(right)) return left;
    if (missing(left)) return right;
    if (ts.isTypeOfExpression(left) && ts.isStringLiteral(right) && right.text === "undefined") return unwrap(left.expression);
  };
  const firstStatement = (node) => ts.isBlock(node) ? node.statements[0] : node;
  return (callback) => {
    let skips = false, gated = false;
    const visit = (node) => {
      if (isGate(node)) gated = true;
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "skip" && ts.isIdentifier(node.expression.expression) &&
        !["test", "it", "describe"].includes(node.expression.expression.text)) skips = true;
      if (ts.isIfStatement(node)) {
        const condition = unwrap(node.expression);
        const then = firstStatement(node.thenStatement);
        const operand = missingOperand(condition);
        if (operand && then && ts.isReturnStatement(then) && !then.expression) {
          if (oracle(operand) === "gated") gated = true;
          else skips = true;
        }
        const kind = oracle(leftOfAnd(condition));
        if (kind === "optional") skips = true;
        if (kind === "gated") gated = true;
      }
      ts.forEachChild(node, visit);
    };
    if (callback && ts.isFunctionLike(callback) && callback.body) visit(callback.body);
    return { skips, gated };
  };
}

/**
 * Assertion IDs in executable test titles and knowledgeTest ID arguments: [{id,line,title,skips?,gated?,vice?}].
 * Skip/todo calls, their suites and tests with unknown options do not count. A callback that can skip its oracle is
 * marked separately so the checker can explain why it does not count.
 */
export function scanTestSource(text) {
  const ts = require("typescript");
  const source = ts.createSourceFile("tests.mjs", text, ts.ScriptTarget.Latest, true);
  const scanOracle = testOracleScan(ts, source);
  const out = [], loopCalls = [];
  const lines = text.split(/\r?\n/);
  const lineAt = (pos) => source.getLineAndCharacterOfPosition(pos).line;
  const literal = (node) => node && (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node));
  const push = (id, line, extra) => out.push({ id, line: line + 1, title: lines[line].trim().slice(0, 120), ...extra });
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const fn = node.expression;
      const member = ts.isPropertyAccessExpression(fn) ? fn.name.text : "";
      const base = ts.isPropertyAccessExpression(fn) ? fn.expression : fn;
      const name = ts.isIdentifier(base) ? base.text : "";
      if (/^(?:test|it|describe|knowledgeTest|viceKnowledgeTest)$/.test(name) && (!member || /^(?:only|skip|todo)$/.test(member))) {
        const knowledge = name.endsWith("KnowledgeTest") || name === "knowledgeTest";
        const [title, options, callback] = node.arguments.slice(knowledge ? 1 : 0);
        const opts = ts.isObjectLiteralExpression(options ?? title ?? node) ? options.properties : undefined;
        const skipped = member === "skip" || member === "todo" || opts?.some((p) =>
          /^(?:skip|todo)$/.test(p.name?.text ?? "") && p.initializer?.kind !== ts.SyntaxKind.FalseKeyword);
        if (skipped && name === "describe") return;
        if (!skipped && name !== "describe" && (!callback || opts)) {
          const { skips, gated } = scanOracle(callback ?? options);
          const extra = { ...(name === "viceKnowledgeTest" ? { vice: true } : {}), ...(skips ? { skips: true } : {}), ...(gated ? { gated: true } : {}) };
          const line = lineAt(node.getStart(source));
          if (literal(title)) for (const m of title.getText(source).matchAll(/\bA:([A-Z]+-\d{3}[a-z]?)\b/g)) push(m[1], line, extra);
          if (knowledge && node.arguments[0]) {
            const ids = node.arguments[0];
            if (ts.isIdentifier(ids)) loopCalls.push(extra);
            const values = ts.isArrayLiteralExpression(ids) ? ids.elements : [ids];
            for (const value of values) if (ts.isStringLiteralLike(value) && ID_RE.test(value.text)) push(value.text, line, extra);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  // A table row that feeds a knowledgeTest loop names its IDs as strings and repeats them in a trailing comment.
  if (loopCalls.length) {
    const codeLines = blankComments(text).split(/\r?\n/);
    const extra = {
      ...(loopCalls.some((c) => c.vice) ? { vice: true } : {}),
      ...(loopCalls.every((c) => c.skips) ? { skips: true } : {}),
      ...(loopCalls.some((c) => c.gated) ? { gated: true } : {}),
    };
    lines.forEach((l, i) => {
      const c = l.indexOf("//");
      if (c < 0 || !/^\s*\[/.test(codeLines[i])) return;
      for (const m of l.slice(c).matchAll(/\bA:([A-Z]+-\d{3}[a-z]?)\b/g)) if (codeLines[i].slice(0, c).includes(`"${m[1]}"`)) push(m[1], i, extra);
    });
  }
  return out;
}

/** Every `A:<ID>` token of a test source, comments included: [{id,line}] (for the unregistered and retired ID checks). */
export function scanTestMentions(text) {
  const out = [];
  text.split(/\r?\n/).forEach((l, i) => { for (const m of l.matchAll(/\bA:([A-Z]+-\d{3}[a-z]?)\b/g)) out.push({ id: m[1], line: i + 1 }); });
  return out;
}

/** IDs in the `assertions: [...]` array of a HIL case source (scripts/hil/knowledge/cases/<name>.mjs). */
export function caseAssertionIds(text) {
  const m = /\bassertions\s*:\s*\[([^\]]*)\]/.exec(text);
  return m ? [...m[1].matchAll(/[A-Z]+-\d{3}[a-z]?/g)].map((x) => x[0]) : [];
}

/** Read words and && boundaries in the simple shell command lists used by the VICE workflow. */
function shellCommands(run) {
  const piece = /'[^']*'|"(?:\\[\s\S]|[^"\\`$]|\$(?![({]))*"|\\[^\n]|(?:[^\s'"\\`$&|;()<>{}]|\$(?![({]))+/y;
  const commands = [[]];
  for (let i = 0; i < run.length;) {
    const c = run[i];
    if (/[ \t\r]/.test(c) || (c === "\n" && !commands.at(-1).length)) { i++; continue; }
    if (c === "#") { i = run.indexOf("\n", i); if (i < 0) break; continue; }
    if (run.startsWith("&&", i) && commands.at(-1).length) { commands.push([]); i += 2; continue; }
    const start = i;
    let value = "", dynamic = false;
    while (i < run.length) {
      piece.lastIndex = i;
      const part = piece.exec(run)?.[0];
      if (!part) break;
      if (part.startsWith("'")) value += part.slice(1, -1);
      else if (part.startsWith('"')) {
        const content = part.slice(1, -1);
        dynamic ||= /(^|[^\\])(?:\\\\)*\$/.test(content);
        value += content.replace(/\\([\\`"$\n])/g, (_, ch) => ch === "\n" ? "" : ch);
      } else if (part.startsWith("\\")) value += part[1];
      else { value += part; dynamic ||= part.includes("$"); }
      i = piece.lastIndex;
    }
    if (i === start) return []; // Unsupported syntax, including pipelines and lists that can mask a test failure.
    const assignment = /^([A-Za-z_][\w]*)=/.exec(run.slice(start, i))?.[1];
    commands.at(-1).push({ value, dynamic, assignment });
  }
  return commands.at(-1).length ? commands : [];
}

const VICE_GATE = "KNOWLEDGE_VICE";
const gateAssignment = (word) => word.dynamic ? undefined : word.value.slice(VICE_GATE.length + 1);

function dockerTests(words, gate) {
  let innerGate;
  let i = 0;
  while (words[i]?.value.startsWith("-")) {
    const [option] = words[i].value.split("=", 1);
    if (option === "--rm") { i++; continue; }
    if (!["-e", "--env", "-v", "--volume", "-w", "--workdir"].includes(option)) return [];
    const inline = words[i].value.startsWith(option + "=");
    const arg = inline ? { ...words[i], value: words[i].value.slice(option.length + 1) } : words[++i];
    if (!arg) return [];
    if (option === "-e" || option === "--env") {
      if (arg.dynamic) return [];
      if (arg.value === VICE_GATE) innerGate = gate;
      else if (arg.value.startsWith(VICE_GATE + "=")) innerGate = gateAssignment(arg);
    }
    i++;
  }
  if (!words[i]) return [];
  return commandTests(words.slice(i + 1), innerGate);
}

function commandTests(words, gate) {
  const [exe, script, ...args] = words;
  if (!exe || exe.dynamic || !script || script.dynamic) return [];
  if (exe.value === "docker" && script.value === "run") return dockerTests(args, gate);
  if (["sh", "bash"].includes(exe.value) && script.value === "-c" && args[0] && !args[0].dynamic) {
    return runTestsArguments(args[0].value, gate);
  }
  if (gate !== "1" || exe.value !== "node" || !/^(?:\S*\/)?scripts\/run-tests\.mjs$/.test(script.value)) return [];
  return args.filter((arg) => !arg.dynamic && /^test\/[\w./-]+\.test\.mjs$/.test(arg.value)).map((arg) => arg.value);
}

export function runTestsArguments(run, gate = "1") {
  const tests = [];
  let exportedGate = gate, shellGate = gate, exported = gate !== undefined;
  for (const words of shellCommands(String(run).trim().replace(/\\\r?\n/g, ""))) {
    const first = words.findIndex((word) => !word.assignment);
    const assignments = first < 0 ? words : words.slice(0, first);
    const override = assignments.findLast((word) => word.assignment === VICE_GATE);
    if (first < 0) {
      if (override) {
        shellGate = gateAssignment(override);
        if (exported) exportedGate = shellGate;
      }
      continue;
    }
    const command = words.slice(first);
    const [exe, ...args] = command;
    if (exe.value === "export") {
      for (const arg of args) {
        if (arg.value.startsWith(VICE_GATE + "=")) shellGate = gateAssignment(arg);
        else if (arg.value !== VICE_GATE) continue;
        exported = true;
        exportedGate = shellGate;
      }
    } else if (exe.value === "unset" && args.some((arg) => arg.value === VICE_GATE || arg.dynamic)) {
      exported = false;
      exportedGate = shellGate = undefined;
    } else {
      tests.push(...commandTests(command, override ? gateAssignment(override) : exportedGate));
    }
  }
  return tests;
}

export function ciViceTestsFromWorkflow(yaml) {
  const doc = require("yaml").parseDocument(yaml);
  const out = new Set();
  if (doc.errors.length) return out;
  const workflow = doc.toJS();
  // Synthetic workflows can supply just the step list.
  const jobs = Array.isArray(workflow) ? [{ steps: workflow }] : Object.values(workflow?.jobs ?? {});
  const required = (item) => (item["continue-on-error"] === undefined || item["continue-on-error"] === false) &&
    (item.if === undefined || /^(?:\$\{\{\s*)?(?:always\(\)|success\(\)|true)(?:\s*\}\})?$/.test(String(item.if).trim()));
  for (const job of jobs) {
    if (!required(job)) continue;
    for (const step of job.steps ?? []) {
      if (!required(step) || String(step.env?.[VICE_GATE]) !== "1" || typeof step.run !== "string") continue;
      for (const file of runTestsArguments(step.run)) out.add(file);
    }
  }
  return out;
}

const COMMIT_RE = /^[0-9a-f]{7,40}$/;
const sameCommit = (a, b) => { a = String(a ?? "").toLowerCase(); b = String(b ?? "").toLowerCase(); return Boolean(a && b && (a.startsWith(b) || b.startsWith(a))); };

/**
 * Compares the committed RAG index with a fresh chunking of the current Markdown sources.
 * rag: { records: [{ index, sourcePath, text }], read(path) -> text | null, chunk(text, path) -> [{ text, origin }], strip(text) -> text }.
 * A Markdown source is indexed either as marker-stripped sections (served documents) or as one whole-file record
 * (context and prompt files); a group of records matches when its texts equal either form. Other sources are not compared.
 * With rag.selects(path) (the indexer's selection) and rag.files (the tracked Markdown paths), the set of indexed
 * documents is compared with the selection too.
 */
export function checkRagIndex(rag) {
  const errors = [];
  // The selection of src/rag/indexer.ts against the index (review cycle 3, m6): a document that the build would index
  // but the index lacks, and an indexed document that the build no longer selects.
  if (rag.selects && rag.files) {
    const indexed = new Set(rag.records.map((r) => r.sourcePath));
    for (const p of [...rag.files].sort()) if (/\.md$/.test(p) && rag.selects(p) && !indexed.has(p)) errors.push(err(p, 1, `${p} is selected by src/rag/indexer.ts, but the RAG index has no chunk of it; run npm run rag:rebuild`));
    for (const p of [...indexed].filter((x) => /\.md$/.test(x ?? "")).sort()) if (!rag.selects(p) && rag.read(p) !== null) errors.push(err(p, 1, `the RAG index holds ${p}, which src/rag/indexer.ts no longer selects; run npm run rag:rebuild`));
  }
  const groups = new Map();
  for (const r of rag.records) if (/\.md$/.test(r.sourcePath ?? "")) (groups.get(r.sourcePath) ?? groups.set(r.sourcePath, []).get(r.sourcePath)).push(r);
  const withOrigin = (text, origin) => (origin ? `<!-- Source: ${origin} -->\n${text}` : text);
  const sorted = (a) => [...a].sort();
  for (const [p, recs] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    const file = `data/embeddings_${recs[0].index}.json`;
    const text = rag.read(p);
    if (text === null) { errors.push(err(file, 1, `RAG index holds ${recs.length} chunk(s) of ${p}, which no longer exists; run npm run rag:rebuild`)); continue; }
    const have = sorted(recs.map((r) => r.text));
    const sections = sorted(rag.chunk(rag.strip(text), p).map((c) => withOrigin(c.text, c.origin)));
    const whole = [withOrigin(rag.strip(text), p)];
    const raw = [rag.strip(text)];
    if ([sections, whole, raw].some((want) => JSON.stringify(have) === JSON.stringify(want))) continue;
    const fresh = new Set([...sections, ...whole, ...raw]);
    const stale = have.filter((t) => !fresh.has(t)).length;
    errors.push(err(file, 1, `RAG index is out of date for ${p}: ${stale} of ${have.length} indexed chunk(s) differ from the current file (${sections.length} chunk(s) now); run npm run rag:rebuild`));
  }
  return errors;
}

/** Revision per source code from the "Source code" table of sources.md: the first 40-hex value of the row, or null. */
export function sourceRevisions(text) {
  const out = new Map();
  let inSrc = false;
  for (const l of text.split(/\r?\n/)) {
    if (/^##\s/.test(l)) inSrc = /source code/i.test(l);
    const m = inSrc && /^\|\s*`([^`]+)`\s*\|/.exec(l);
    if (m) out.set(m[1], /`([0-9a-f]{40})`/.exec(l)?.[1] ?? null);
  }
  return out;
}

/**
 * Path and line range of every src: code against the pinned source (review cycle 3, m2). readSource(code, path) returns
 * the file text, null when the file does not exist at that revision, or undefined when the source is not available here
 * (then the code is not checked; CI does not fetch the sources).
 */
export function checkSourceRanges(rows, readSource) {
  const errors = [];
  for (const { file, row } of rows) {
    if (row.method === "retired") continue;
    for (const c of (row.evidence ?? "").split(" ; ").map((x) => x.trim())) {
      const m = /^src:([^:]+):([^:]+):(\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*)$/.exec(c);
      if (!m) continue;
      const text = readSource(m[1], m[2]);
      if (text === undefined) continue;
      if (text === null) { errors.push(err(file, row._line, `${row.id}: evidence "${c}": ${m[2]} does not exist in ${m[1]}`)); continue; }
      const count = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
      for (const part of m[3].split(",")) {
        const [a, b = a] = part.split("-").map(Number);
        if (a < 1 || b < a || b > count) errors.push(err(file, row._line, `${row.id}: evidence "${c}": lines ${part} are not a range inside ${m[2]} (${count} lines in ${m[1]})`));
      }
    }
  }
  return errors;
}

/**
 * Every git: code against the local clone (review cycle 6, m9): the commit exists, and with `..<ref>` it is contained in
 * that tag or commit. gitContains(source, commit, ref) returns true or false, a string naming what is missing, or
 * undefined when the source is not available here (then the code is not checked; CI does not fetch the sources).
 */
export function checkGitCodes(rows, gitContains) {
  const errors = [];
  for (const { file, row } of rows) {
    if (row.method === "retired") continue;
    for (const c of (row.evidence ?? "").split(" ; ").map((x) => x.trim())) {
      const m = /^git:([^:]+):([0-9a-f]{7,40})(?:\.\.([^\s:]+))?$/.exec(c);
      if (!m) continue;
      const r = gitContains(m[1], m[2], m[3]);
      if (r === undefined || r === true) continue;
      errors.push(err(file, row._line, `${row.id}: evidence "${c}": ${typeof r === "string" ? r : `commit ${m[2]} is not contained in ${m[3]} (${m[1]})`}`));
    }
  }
  return errors;
}

/** gitContains for checkGitCodes: 1541U* sources in the local 1541ultimate clone (FIRMWARE_REPO, else ~/dev/c64/1541ultimate). */
export function localGitContains({ fw = process.env.FIRMWARE_REPO ?? path.join(os.homedir(), "dev/c64/1541ultimate") } = {}) {
  if (process.env.KNOWLEDGE_SOURCES === "0" || !fs.existsSync(path.join(fw, ".git"))) return undefined;
  const ok = (args) => { try { execFileSync("git", ["-C", fw, ...args], { stdio: "ignore" }); return true; } catch { return false; } };
  return (source, commit, ref) => {
    if (!/^1541U/.test(source)) return undefined;
    if (!ok(["cat-file", "-e", `${commit}^{commit}`])) return `commit ${commit} does not exist in ${source}`;
    if (!ref) return true;
    if (!ok(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])) return `${ref} does not exist in ${source}`;
    return ok(["merge-base", "--is-ancestor", commit, ref]);
  };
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

/** The target label of a ledger row: the Ultimate product family, or vice for a VICE run. */
export function ledgerTarget(r) {
  return productTarget(r?.product) ?? (/vice/i.test(String(r?.product ?? "")) || r?.target === "vice" ? "vice" : undefined);
}

/** Parts of a legacy: code: { date, ts, key } (ts and key undefined when absent), or null when it is not one. */
export function legacyRef(code) {
  const m = /^legacy:(\d{4}-\d{2}-\d{2})(?:@([^#\s]+)(?:#([A-Za-z0-9_$.-]+))?)?$/.exec(code);
  return m ? { date: m[1], ts: m[2], key: m[3] } : null;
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
    case "test":
    case "see": {
      const f = code.slice(kind.length + 1);
      return f && fileExists(f) ? null : `${kind === "test" ? "test " : ""}file "${f}" does not exist`;
    }
    case "issue": {
      // issue:<n>@<target>: the issue holds a measurement of that target (review cycle 3, M3); plain issue:<n> is a report.
      const m = /^issue:\d+(?:@([a-z0-9]+))?$/.exec(code);
      if (!m) return "issue: code must be issue:<number> or issue:<number>@<target>";
      return !m[1] || TARGETS.includes(m[1]) ? null : `issue target "${m[1]}" is not one of ${TARGETS.join(", ")}`;
    }
    case "git": {
      const m = /^git:([^:]+):([0-9a-f]{7,40})(?:\.\.([^\s:]+))?$/.exec(code);
      if (!m) return "git: code must be git:<SOURCE>:<commit>[..<tag or commit>]";
      return sources.src.has(m[1]) ? null : `source "${m[1]}" is not in doc/knowledge/sources.md`;
    }
    case "calc":
      return /^calc:[A-Z]+-\d+[a-z]?(?:,[A-Z]+-\d+[a-z]?)*$/.test(code) ? null : "calc: code must be calc:<ID>[,<ID>...]";
    case "legacy":
      // legacy:YYYY-MM-DD, or legacy:YYYY-MM-DD@<ledger timestamp>[#<observed key>] for an observation that a ledger row
      // recorded before per-ID verdicts existed: the row identifies device and build, but is not evidence of a verdict for
      // the ID. checkRegistryRow ties the row to the ID (review cycle 4, finding 6).
      {
        const l = legacyRef(code);
        if (!l || !validDate(l.date)) return "legacy: code must be legacy:YYYY-MM-DD or legacy:YYYY-MM-DD@<ledger timestamp>[#<observed key>]";
        if (l.ts && ctx?.ledgerByTs && !ctx.ledgerByTs.has(l.ts)) return `no ledger row with timestamp ${l.ts}`;
        return null;
      }
    default:
      return `unknown evidence code "${code}"`;
  }
}

/** Files the code provenance of a runner row must name: the case of the row, the runner and the verdict code. */
export const RUNNER_FILES = ["scripts/hil/knowledge/run.mjs", "scripts/hil/knowledge/verdicts.mjs"];
const caseFile = (lrow) => { const m = /^hil:knowledge\/([\w.-]+)$/.exec(String(lrow?.case ?? "")); return m ? `scripts/hil/knowledge/cases/${m[1]}.mjs` : null; };

/**
 * Why the code provenance of a ledger row does not show which case and runner measured (review cycle 5, M4), or "".
 * facts (from ledgerCodeFacts, absent without git): { mismatch: [files whose blob differs from `revision`], caseIds: the
 * assertions of the case file at its recorded blob, or null when git cannot read it }.
 */
export function codeProvenanceProblem(lrow, facts) {
  const cf = caseFile(lrow);
  if (!cf) return `that ledger row names no case (case "${lrow.case ?? ""}")`;
  const missing = [cf, ...RUNNER_FILES].filter((f) => !(f in lrow.code));
  if (missing.length) return `the code of that ledger row does not name ${missing.join(", ")}`;
  if (!facts) return "";
  if (lrow.dirty === false && facts.mismatch?.length) return `that ledger row says dirty false, but its blob of ${facts.mismatch.slice(0, 3).join(", ")} is not the one at revision ${lrow.revision}`;
  const sorted = (a) => JSON.stringify([...new Set(a ?? [])].sort());
  if (facts.caseIds && sorted(facts.caseIds) !== sorted(lrow.assertions)) return `the assertions of that ledger row differ from those of ${cf} at its recorded blob (${facts.caseIds.join(" ") || "none"})`;
  return "";
}

/** Ledger timestamps that a registry note names. */
const noteTimestamps = (note) => new Set(String(note ?? "").match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g) ?? []);
const sameCode = (a, b) => {
  const norm = (c) => JSON.stringify(Object.entries(c ?? {}).sort(([x], [y]) => x.localeCompare(y)));
  return Boolean(a && b) && norm(a) === norm(b);
};

/**
 * Runs that failed for `id` with the same case, target, build (git_commit_hash) and code blobs as one of the cited pass
 * rows, whatever their timestamp, and that the note does not name (review cycle 6, M2). Identical code on the identical
 * build gave a different verdict, so a reader must learn why; otherwise a case could be rerun until it passes.
 */
export function unexplainedFlips(id, passRows, ledgerRows, note, { includeNamed = false } = {}) {
  const named = noteTimestamps(note);
  const out = [];
  for (const r of ledgerRows ?? []) {
    if (r.verdicts?.[id] !== "fail" || (named.has(r.ts) && !includeNamed)) continue;
    const p = passRows.find((x) => x && x.case === r.case && ledgerTarget(x) === ledgerTarget(r) && sameCommit(x.git_commit_hash, r.git_commit_hash) && sameCode(x.code, r.code));
    if (p) out.push({ fail: r, pass: p, named: named.has(r.ts) });
  }
  return out;
}

function wholeCaseProblem(lrow) {
  if (lrow.configDiffers?.length) return `the configuration differed after that run (${lrow.configDiffers[0]}); rerun the case`;
  // A case that ended with an error, or whose restore failed, proves nothing for the IDs whose checks ran before the
  // error (review cycle 3, M5).
  if (lrow.result === "error" || /restore failed/.test(String(lrow.error ?? ""))) return `that run ended with an error (${String(lrow.error ?? "result error").trim().split("\n")[0].slice(0, 120)}); rerun the case`;
  // A failed run in which no ID failed failed in a check without an ID, a precondition of the whole case; the runner
  // now records no pass then, and older rows are refused here (review cycle 4, finding 9).
  if (lrow.verdicts && lrow.result && lrow.result !== "pass" && !Object.values(lrow.verdicts).includes("fail")) return `that run has result "${lrow.result}" although no ID failed, so a check without an ID (a precondition) failed; rerun the case`;
  return "";
}

/** Why a ledger row cannot be cited as ledger:<ts> for this ID, or "". */
export function ledgerCitationProblem(lrow, id, ctx) {
  const legacyForm = `legacy:${String(lrow.ts).slice(0, 10)}@${lrow.ts}`;
  if (!(lrow.assertions ?? []).includes(id)) return `that ledger row does not list ${id} in its assertions`;
  // A row without per-ID verdicts identifies device and build, but holds no verdict for the ID (review cycle 2, finding 1).
  if (!lrow.verdicts) return `that ledger row has no per-ID verdicts; cite it as ${legacyForm} and rerun the case`;
  if (lrow.verdicts[id] !== "pass") return `the verdict of that ledger row for ${id} is "${lrow.verdicts[id] ?? "absent"}", not "pass"`;
  const wholeCase = wholeCaseProblem(lrow);
  if (wholeCase) return wholeCase;
  // Code provenance (review cycle 4, finding 7): a row that names no code, or code that git does not hold, does not say
  // which case and runner measured; cite it as legacy:DATE@ts.
  if (!lrow.code || typeof lrow.code !== "object" || !Object.keys(lrow.code).length) return `that ledger row records no code provenance (code); cite it as ${legacyForm} or rerun the case`;
  if (ctx.missingBlobs && Object.entries(lrow.code).some(([, b]) => ctx.missingBlobs.has(b))) return `the code of that ledger row is not reachable from HEAD (${Object.entries(lrow.code).filter(([, b]) => ctx.missingBlobs.has(b)).map(([f, b]) => `${f} ${b.slice(0, 8)}`).join(", ")}); fetch the full history, merge the branch that recorded it with a merge commit (a squash merge drops it), or rerun the case`;
  // Review cycle 5, M4: the code names the case of the row and the runner, the blobs are those of `revision` when the
  // run was not dirty, and the IDs of the row are the IDs that the case listed at that blob.
  const prov = codeProvenanceProblem(lrow, ctx.ledgerCode?.get(lrow.ts));
  if (prov) return `${prov}; cite it as ${legacyForm} or rerun the case`;
  return "";
}

/**
 * Why a legacy:<date>@<ts> code cannot name ledger row `lrow` for `id`, or "" (review cycle 7, finding 2). The form is for an
 * observation that the row recorded without a citable verdict: a row whose verdict for the ID (or its base ID) is not
 * pass, whose configuration differed or that ended with an error is no observation, and a row with a citable pass
 * verdict is cited as ledger:<ts>.
 */
export function legacyCitationProblem(lrow, id, ctx) {
  const base = id.replace(/[a-z]$/, "");
  const bad = [id, base].find((x) => lrow.verdicts?.[x] !== undefined && lrow.verdicts[x] !== "pass");
  if (bad) return `the verdict of that ledger row for ${bad} is "${lrow.verdicts[bad]}", so it records no observation that supports ${id}`;
  const wholeCase = wholeCaseProblem(lrow);
  if (wholeCase) return wholeCase;
  if (lrow.verdicts?.[id] === "pass" && !ledgerCitationProblem(lrow, id, ctx)) return `that ledger row has a citable pass verdict for ${id}; cite it as ledger:${lrow.ts}`;
  return "";
}

/**
 * The statement of each marker in the active Markdown (#272): the marked line and the unmarked lines of its paragraph or
 * list item above and below it (up to a blank line, a heading, a table row, a line with a marker of its own, or the line
 * that starts the list item; below, the next list item); for a marker on a heading, the heading and the block below it up to the next blank line. Comments
 * are removed and each line is trimmed at its end.
 */
export function markedStatements(mdFiles, paths) {
  const out = new Map();
  const clean = (l) => l.replace(/<!--[\s\S]*?-->/g, "").trimEnd();
  for (const p of paths) {
    const lines = mdFiles[p].split(/\r?\n/);
    const marked = new Set(scanMarkdown(mdFiles[p]).markers.map((m) => m.line - 1));
    for (const m of scanMarkdown(mdFiles[p]).markers) {
      const i = m.line - 1;
      const block = [clean(lines[i])];
      if (/^#{1,6}\s/.test(lines[i])) {
        let j = i + 1;
        while (j < lines.length && lines[j].trim() === "") j++;
        for (; j < lines.length && lines[j].trim() !== ""; j++) block.push(clean(lines[j]));
      } else if (!/^\s*\|/.test(lines[i])) {
        for (let j = i - 1; j >= 0; j--) {
          const l = lines[j];
          if (l.trim() === "" || /^#{1,6}\s/.test(l) || /^\s*\|/.test(l) || marked.has(j)) break;
          block.unshift(clean(l));
          if (/^\s*(?:[-*+]|\d+\.)\s/.test(l)) break;
        }
        // and the unmarked lines below it, up to a blank line, a heading, a table row, a marked line or the next list item
        for (let j = i + 1; j < lines.length; j++) {
          const l = lines[j];
          if (l.trim() === "" || /^#{1,6}\s/.test(l) || /^\s*\|/.test(l) || marked.has(j) || /^\s*(?:[-*+]|\d+\.)\s/.test(l)) break;
          block.push(clean(l));
        }
      }
      (out.get(m.id) ?? out.set(m.id, []).get(m.id)).push(block.join("\n").trim());
    }
  }
  return out;
}

/** The commit that fixes the physical evidence backlog (#272): release 1.7.0. */
export const PHYSICAL_BASELINE_COMMIT = "f0904457";

/**
 * The physical rows of PHYSICAL_BASELINE_COMMIT whose evidence has no ledger: code, with their targets, evidence and checked
 * fields and their marked statements at that commit: { ids: Map(id -> { row, statements }) }, or { error } when git cannot
 * read the commit (a shallow clone).
 */
export function physicalBaseline(rev = PHYSICAL_BASELINE_COMMIT, cwd = REPO) {
  const run = (args, input) => execFileSync("git", args, { cwd, input, maxBuffer: 1 << 28, stdio: ["pipe", "pipe", "pipe"] });
  try {
    const files = run(["ls-tree", "-r", "--name-only", rev]).toString("utf8").split("\n").filter(Boolean);
    const read = (paths) => {
      const blobs = gitBlobs(paths.map((f) => `${rev}:${f}`), cwd);
      return Object.fromEntries(paths.map((f) => {
        const text = blobs.get(`${rev}:${f}`);
        if (text === undefined) throw new Error(`git cat-file: ${rev}:${f} missing`);
        return [f, text];
      }));
    };
    const tsv = files.filter((x) => x.startsWith("doc/knowledge/assertions/") && x.endsWith(".tsv"));
    const inventory = "doc/knowledge/inventory.tsv";
    const meta = read([...tsv, inventory]);
    const ids = new Map();
    for (const f of tsv) {
      for (const r of parseTsv(meta[f]).rows) {
        if (r.method === "physical" && !/\bledger:/.test(r.evidence ?? "")) ids.set(r.id, { row: { targets: r.targets, evidence: r.evidence, checked: r.checked }, statements: [] });
      }
    }
    const historical = new Set(parseTsv(meta[inventory]).rows.filter((r) => r.disposition === "historical").map((r) => r.path));
    const md = read(files.filter((x) => x.endsWith(".md") && !historical.has(x)));
    for (const [id, st] of markedStatements(md, Object.keys(md).sort())) if (ids.has(id)) ids.get(id).statements = st;
    return { ids };
  } catch (e) {
    return { error: String(e?.stderr || e?.message || e).trim().split("\n")[0] };
  }
}

const collapse = (t) => t.replace(/\s+/g, " ").trim();
/**
 * Words that limit a claim: device and model names, a firmware version, a date, a video standard, a clock, a count of runs
 * and "only", "not measured", "not verified". A remark removal that would also remove one of them widens the claim (#272).
 */
export const SCOPE_TERM = /\b(?:Ultimate|Elite|U64|U2|U2\+L?|C64U|C64|C128|VICE|x64sc|1541|1571|1581|SuperCPU|stock|firmware|core|FPGA|PAL|NTSC|MHz|once|twice|only|not measured|not verified|unverified|measured|checked|tested)\b|\b\d{4}-\d{2}-\d{2}\b|\b\d+\.\d+[a-z]?\b|\b[0-9a-f]{7,40}\b/i;
/**
 * Forms of a statement with remarks about a missing record removed: a parenthesis, a ;-clause, a ,-clause to the end of the
 * sentence or a sentence that holds one. A unit is removed only when nothing in it but the remark limits the claim
 * (SCOPE_TERM), so a removal cannot drop a device, a firmware, a date or a "not measured".
 */
export function remarkRemovals(text) {
  const R = PROVENANCE_REMARK.source;
  const NP = String.raw`(?:[^;|()\n]|\([^()\n]*\))*?`;
  const safe = (unit) => !SCOPE_TERM.test(unit.replace(new RegExp(R, "gi"), " "));
  const drop = (re) => (t) => t.replace(re, (unit) => (safe(unit) ? "" : unit));
  const units = [
    drop(new RegExp(String.raw`\s*\((?:[^()]|\([^()]*\))*?(?:${R})(?:[^()]|\([^()]*\))*\)`, "gi")),
    drop(new RegExp(String.raw`\s*;${NP}(?:${R})${NP}(?=\.?\s*(?:[;|)]|$))`, "gim")),
    drop(new RegExp(String.raw`,[^,;.!?()|\n]*?(?:${R})[^,;.!?()|\n]*(?=[.!?;)|]|$)`, "gim")),
    (t) => t.split(/(?<=[.!?])[ \t]+(?=[A-Z`$(\[])/).filter((x) => !(PROVENANCE_REMARK.test(x) && safe(x))).join(" "),
    // The remark phrase alone, with its verb, a separator before it and a following "and" before a verb; then an
    // empty parenthesis.
    (t) => t.replace(new RegExp(String.raw`\s*[,;:]?\s*(?:\b(?:has|have|had|is|are|was|were)\s+)?(?:${R})(?:\s+and(?=\s+(?:is|are|was|were)\b))?`, "gi"), "").replace(/\s*\(\s*[;,]?\s*\)/g, "").replace(/\(\s*[;,]?\s*/g, "("),
  ];
  const out = new Set();
  const orders = (ks) => (ks.length < 2 ? [ks] : ks.flatMap((k, i) => orders([...ks.slice(0, i), ...ks.slice(i + 1)]).map((o) => [k, ...o])));
  for (const order of orders(units.map((_, k) => k))) {
    let t = text;
    for (const k of order) { t = units[k](t); out.add(collapse(t)); }
  }
  return out;
}

/** Whether a backlogged row is as it was at the baseline, except for removed remarks about a missing record. */
export function backlogRowUnchanged(row, base, statements) {
  if (row.targets !== base.row.targets || row.evidence !== base.row.evidence || row.checked !== base.row.checked) return false;
  if (statements.length !== base.statements.length) return false;
  const left = [...base.statements];
  for (const st of statements) {
    const now = collapse(st);
    const k = left.findIndex((b) => collapse(b) === now || remarkRemovals(b).has(now));
    if (k < 0) return false;
    left.splice(k, 1);
  }
  return true;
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
  if (["source", "rom", "reference", "physical", "emulator"].includes(row.method) && codes.length === 0) e(`method ${row.method} needs evidence`);
  // The method names the kind of evidence used (review cycle 6, m5): a publication for reference, source code or a commit
  // for source, ROM bytes for rom.
  else if (row.method === "reference" && !codes.some((c) => c.startsWith("ref:"))) e("method reference needs a ref:<DOC>:<locator> code of a registered publication");
  else if (row.method === "source" && !codes.some((c) => /^(src|git):/.test(c))) e("method source needs a src: or git: code of a registered source");
  else if (row.method === "rom" && !codes.some((c) => c.startsWith("rom:"))) e("method rom needs a rom:<ROM>:<addr> code");
  // A hil: code names the case; the observation is in a ledger row, which the registry cites (review cycle 2, finding 8c).
  if (row.method === "physical" && codes.length && codes.every((c) => /^(hil|test|see):/.test(c))) e("a hil: case is not a measurement; cite its ledger row (ledger:<ts>, or legacy:DATE@<ts> for a row without verdicts)");
  const cited = [];
  for (const c of codes) {
    const m = checkEvidenceCode(c, ctx);
    if (m) { e(`evidence "${c}": ${m}`); continue; }
    const citedTs = c.startsWith("ledger:") ? c.slice(7) : legacyRef(c)?.ts;
    if (citedTs && ctx.duplicateTs?.has(citedTs)) e(`evidence "${c}": several ledger rows have ts ${citedTs}, so the code does not name one row`);
    if (c.startsWith("ledger:") && ctx.ledgerByTs) {
      const lrow = ctx.ledgerByTs.get(c.slice(7));
      cited.push(lrow);
      const problem = ledgerCitationProblem(lrow, row.id, ctx);
      if (problem) e(`evidence "${c}": ${problem}`);
    }
    // A legacy code naming a ledger row: that row identifies the device and build for the target and label rules only.
    const legacy = legacyRef(c);
    if (legacy?.ts && ctx.ledgerByTs?.has(legacy.ts)) {
      const lrow = ctx.ledgerByTs.get(legacy.ts);
      cited.push(lrow);
      // Review cycle 4, finding 6: the row holds the observation of this ID. It lists the ID or its base ID (UCI-054 for
      // UCI-054b), or the code names the key of the row's observed object that holds it; the date is the date of the row.
      const base = row.id.replace(/[a-z]$/, "");
      if (legacy.date !== String(lrow.ts).slice(0, 10)) e(`evidence "${c}": the date ${legacy.date} is not the date of that ledger row (${String(lrow.ts).slice(0, 10)})`);
      const lp = legacyCitationProblem(lrow, row.id, ctx);
      if (lp) e(`evidence "${c}": ${lp}`);
      if (legacy.key) { if (!lrow.observed || !(legacy.key in lrow.observed)) e(`evidence "${c}": that ledger row has no observed key "${legacy.key}"`); }
      else if (![row.id, base].some((x) => (lrow.assertions ?? []).includes(x))) e(`evidence "${c}": that ledger row does not list ${row.id}${base !== row.id ? ` or ${base}` : ""}; name the key of its observed object that holds the observation (legacy:DATE@ts#<key>)`);
    }
    if (c.startsWith("hil:") && ctx.hilCaseAssertions) {
      const name = c.slice(4).replace(/^knowledge\//, "");
      if (!(ctx.hilCaseAssertions.get(name) ?? []).includes(row.id)) e(`evidence "${c}": case ${name} does not list ${row.id} in its assertions`);
    }
  }
  if (row.method === "physical" && ctx.physicalEvidenceBacklog) {
    const passing = codes.filter((c) => c.startsWith("ledger:")).map((c) => ctx.ledgerByTs?.get(c.slice(7)))
      .filter((observation) => observation && codes.includes(observation.case) && !ledgerCitationProblem(observation, row.id, ctx));
    const checked = passing.length > 0;
    if (checked) {
      // B2 (#272): each target is measured by a cited passing ledger row of that target; a row of another device or of
      // VICE does not cover it. Narrow the targets to the measured ones and say in the text which device was not measured.
      const measured = new Set(passing.map(ledgerTarget));
      const wanted = [...new Set(targets.flatMap((t) => (t === "any" ? ANY_TARGETS : [t])))];
      for (const t of wanted) if (!measured.has(t)) e(`no cited passing ledger row of ${t}; narrow targets to the measured devices (${[...measured].sort().join(", ")}) and say in the text that ${t} was not measured`);
    }
    if (!checked) {
      const base = ctx.physicalBaseline?.ids?.get(row.id);
      // Without the reference commit (a shallow clone) a backlogged row cannot be compared; runCheck reports that once.
      if (ctx.physicalEvidenceBacklog.has(row.id) && ctx.physicalBaseline?.error) ctx.remainingPhysicalBacklog?.delete(row.id);
      else if (ctx.physicalEvidenceBacklog.has(row.id) && base && backlogRowUnchanged(row, base, ctx.statementsById?.get(row.id) ?? [])) ctx.remainingPhysicalBacklog?.delete(row.id);
      else e("a physical row needs a passing ledger citation and its matching knowledge case");
    }
  }
  // Review cycle 7, finding 7: a cited vice row is evidence of the VICE release that sources.md registers only when its
  // emulator reported that major.minor version (the test path enforces the same under KNOWLEDGE_VICE=1).
  const viceWant = ctx.sources?.viceVersion;
  for (const r of cited) {
    if (!viceWant || !r || ledgerTarget(r) !== "vice") continue;
    const got = /^(\d+\.\d+)/.exec(String(r.firmware ?? ""))?.[1];
    if (got !== viceWant) e(`the cited vice ledger row ${r.ts} ran VICE ${r.firmware ?? "(version not recorded)"}, not the VICE ${viceWant} that sources.md registers; rerun the case on VICE ${viceWant}`);
  }
  // Firmware labels that are build commits: the label must be registered in sources.md ("Firmware builds"), and a
  // measurement may carry it only when a cited ledger row of that target recorded the same git_commit_hash.
  const labels = row.targets.split(",").map((t) => t.trim().split("@")).filter((x) => x.length === 2).map(([t, l]) => ({ t, l, where: "targets" }));
  const chk = /^(\d{4}-\d{2}-\d{2}) (\S+) (\S+)$/.exec(row.checked);
  if (row.method === "physical" && chk) labels.push({ t: chk[2], l: chk[3].split("/")[0], core: chk[3].split("/")[1], where: "checked" });
  for (const { t, l, core, where } of labels) {
    // Every firmware label is registered (review cycle 2, finding 10); a commit label also needs a ledger row of that build.
    if (ctx.sources?.fw && !ctx.sources.fw.has(`${t}@${l}`)) e(`firmware label ${t}@${l} in ${where} is not in doc/knowledge/sources.md, "Firmware builds"`);
    // Review cycle 5, m2: when the row cites ledger rows of that target, a version label names the firmware_version of one
    // of them, and the core in `checked` the core of that row.
    const ofTarget = cited.filter((r) => r && ledgerTarget(r) === t);
    // Version labels only: `master` names a line of development, not a reported version.
    const version = COMMIT_RE.test(l) ? null : /^\d+\.\d+[0-9a-z.]*/.exec(l)?.[0] ?? null;
    const sameBuild = (r) => (COMMIT_RE.test(l) ? sameCommit(r.git_commit_hash, l) : String(r.firmware ?? "") === version) && (!core || String(r.core ?? "") === core);
    if (ofTarget.length && version && !ofTarget.some(sameBuild)) e(`${where} names ${t} firmware ${l}${core ? ` core ${core}` : ""}, but no cited ledger row of ${t} recorded that firmware${core ? " and core" : ""} (${[...new Set(ofTarget.map((r) => `${r.firmware}/${r.core}`))].join(", ")})`);
    // Review cycle 7, finding 3: a version string does not identify a build (sources.md, "Firmware builds"). When a cited
    // row of the target recorded its build commit, `checked` names that build: a commit label, or a release label whose
    // registered commit is the recorded one.
    const commits = [...new Set(ofTarget.map((r) => String(r.git_commit_hash ?? "")).filter(Boolean))];
    if (where === "checked" && version && commits.length) {
      const releaseCommit = ctx.sources?.fwCommit?.get(`${t}@${l}`);
      if (!commits.some((h) => sameCommit(h, releaseCommit))) e(`checked names ${t} firmware ${l}, a version string, but the cited ledger row(s) of ${t} recorded build ${commits.join(", ")}; write the build label (${t}@${commits[0].slice(0, 8)}) or a release label whose commit in sources.md is that build`);
      else if (ofTarget.some(sameBuild) && !ofTarget.some((r) => sameBuild(r) && sameCommit(r.git_commit_hash, releaseCommit))) e(`checked names ${t} firmware ${l}${core ? ` core ${core}` : ""}, but no cited ledger row matches the firmware, release commit ${releaseCommit}${core ? " and core" : ""}`);
    }
    if (ofTarget.length && COMMIT_RE.test(l) && core && ofTarget.some((r) => sameCommit(r.git_commit_hash, l)) && !ofTarget.some(sameBuild)) e(`${where} names core ${core} of ${t}@${l}, but no cited ledger row of that build recorded core ${core}`);
    if (!COMMIT_RE.test(l)) continue;
    if (row.method === "physical" && ctx.ledgerByTs && !cited.some((r) => productTarget(r.product) === t && sameCommit(r.git_commit_hash, l)))
      e(`${where} names build ${t}@${l}, but no cited ledger row of ${t} recorded git_commit_hash ${l}; use the label of the build that was measured (sources.md, "Firmware builds")`);
  }
  // Review cycle 5, m4: a note that names a ledger row by its timestamp names a row the evidence cites, or marks the
  // older row as history ("not cited"), so that a reader who follows the note reaches the evidence.
  if (ctx.ledgerByTs) {
    const citedTs = new Set(codes.map((c) => (c.startsWith("ledger:") ? c.slice(7) : legacyRef(c)?.ts)).filter(Boolean));
    const uncited = [...new Set((row.note ?? "").match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g) ?? [])].filter((ts) => ctx.ledgerByTs.has(ts) && !citedTs.has(ts));
    if (uncited.length && !/\bnot cited\b/i.test(row.note)) e(`the note names ledger row(s) ${uncited.join(", ")}, which the evidence does not cite; name the cited row, or mark the older row as history with "not cited"`);
  }
  // Review cycle 6, M2: a failed run with the same code and build as a cited pass row is named in the note with its cause.
  if (ctx.ledgerRows) {
    const passRows = codes.filter((c) => c.startsWith("ledger:")).map((c) => ctx.ledgerByTs?.get(c.slice(7))).filter((r) => r?.verdicts?.[row.id] === "pass");
    for (const { fail, pass } of unexplainedFlips(row.id, passRows, ctx.ledgerRows, row.note)) e(`ledger row ${fail.ts} (${ledgerTarget(fail)}, ${fail.case}) failed for ${row.id} with the same code and build as the cited pass row ${pass.ts}; name the failed run and its cause in the note ("<ts> (not cited): <cause>")`);
  }
  // Review cycle 6, m11: `checked` is the date of the last check, so it is not older than a cited ledger row (of the checked
  // target for a physical row).
  if (ctx.ledgerByTs) {
    const day = chk ? chk[1] : row.checked;
    const newer = cited.filter((r) => r && (!chk || ledgerTarget(r) === chk[2]) && String(r.ts).slice(0, 10) > day).map((r) => r.ts).sort();
    if (validDate(day ?? "") && newer.length) e(`checked ${day} is older than the cited ledger row ${newer.pop()}${chk ? ` of ${chk[2]}` : ""}; set the date of the last check`);
  }
  // A `calc` row gives its formula in the note (conventions.md section 2).
  if (row.method === "calc" && !row.note?.trim()) e("method calc needs the formula in the note");
  // A measurement kept only as `legacy:` is not protected by a test; under method `test` knowledge:status would never
  // list it for re-measurement (review cycle 1, finding 8).
  if (row.method === "test" && codes.length && codes.every((c) => c.startsWith("legacy:")))
    e("method test with only legacy: evidence; record the measurement as physical so knowledge:status lists it");
  // Each target of a measurement needs evidence of that target: a cited ledger row of it, the target in `checked` with a
  // record of the same date (checkedRecorded), or
  // a code that is not a measurement (source, ROM, publication, commit). A measurement is not generalised (section 4).
  // rom: and ref: codes are not tied to one device; src: and git: cover only the targets their source builds; issue:N@t
  // covers t.
  const general = codes.some((c) => /^(rom|ref):/.test(c));
  const built = new Set(codes.flatMap((c) => { const m = /^(?:src|git):([^:]+):/.exec(c); return m ? SOURCE_BUILDS[m[1]] ?? [] : []; }));
  // The target in `checked` counts only when a cited ledger row of it, or a plain legacy:<date> code, carries the date of
  // `checked` (review cycle 4, finding 5): the label alone is not a record of a measurement.
  // A legacy: code records a measurement of target t only with a record of t from that date (review cycle 5, m6): the
  // ledger row it names, a ledger row of t of that date, or a recorded result file of t (ctx.deviceRecords, "<t>@<date>"
  // from data/ultimate/bench/results/*.json, which record product and firmware).
  const recordOf = (t, date) => (ctx.ledgerRows ?? []).some((r) => ledgerTarget(r) === t && String(r.ts).slice(0, 10) === date) || Boolean(ctx.deviceRecords?.has(`${t}@${date}`));
  const legacyRecorded = (t) => codes.some((c) => {
    const l = legacyRef(c);
    if (!l) return false;
    if (l.ts) { const r = ctx.ledgerByTs?.get(l.ts); return Boolean(r) && ledgerTarget(r) === t; }
    return recordOf(t, l.date);
  });
  // A plain legacy:<date> code with the date of `checked` counts only for a target of which a record exists (a ledger row
  // or a result file of any date; review cycle 6, m6): both values are in the row itself, so for a device that was never
  // recorded (u64e2) the label alone would be the evidence. Legacy measurements have no retained raw data by definition,
  // so a record of the same date is not required; knowledge:status lists every legacy row until a ledger row exists.
  const everRecorded = (t) => (ctx.ledgerRows ?? []).some((r) => ledgerTarget(r) === t) || [...(ctx.deviceRecords ?? [])].some((k) => k.startsWith(`${t}@`));
  const checkedRecorded = Boolean(chk) && (cited.some((r) => r && ledgerTarget(r) === chk[2] && String(r.ts).slice(0, 10) === chk[1])
    || codes.some((c) => { const l = legacyRef(c); return l && !l.ts && l.date === chk[1] && everRecorded(chk[2]); }));
  const observed = (t) => (chk && chk[2] === t && checkedRecorded) || cited.some((r) => r && ledgerTarget(r) === t) || codes.some((c) => c.startsWith("issue:") && c.endsWith(`@${t}`));
  // A measurement names its record: a ledger: row, a legacy: date or an issue that holds a measurement of a target.
  if (row.method === "physical" && codes.length && !codes.some((c) => /^(ledger|legacy):/.test(c) || /^issue:\d+@/.test(c)))
    e("a physical row needs a measurement code (ledger:<ts>, legacy:<date>[@<ts>] or issue:<n>@<target>); source, ROM and publication codes are not measurements");
  const inferred = (t) => new RegExp(`\\b${t} inferred\\b`, "i").test(row.note ?? "");
  // `any` stands for every concrete target (ANY_TARGETS; review cycle 5, M3): it is covered by a rom: or ref: code, by the
  // note "any inferred from <basis>, not measured", or by evidence (or an inference note) for each concrete target.
  const anyCovered = () => general || inferred("any") || ANY_TARGETS.every((x) => built.has(x) || observed(x) || inferred(x));
  // Review cycle 7, finding 11: as in source and test rows, a ROM or a publication about the C64 or the U64 does not show
  // what the C64U does, so in physical and emulator rows too c64u (and `any`, which includes it) needs a C64U observation
  // or the note "c64u inferred" (or "any inferred").
  const c64uCovered = () => observed("c64u") || built.has("c64u") || inferred("c64u") || inferred("any");
  const c64uGeneral = "a rom: or ref: code does not show what the C64U does; cite a C64U observation (ledger row, issue:<n>@c64u, checked c64u with a record of that date), narrow the targets, or say \"c64u inferred from <basis>, not measured\" in the note";
  if (row.method === "physical" && ctx.ledgerByTs) {
    for (const t of new Set(targets)) {
      if (t === "any") {
        if (!anyCovered()) e(`target any has no evidence: any stands for ${ANY_TARGETS.join(", ")}; cite a rom: or ref: code, evidence of each of them, or say "any inferred from <basis>, not measured" in the note, or narrow the targets`);
        else if (!c64uCovered()) e(`target any includes c64u, which has no evidence: ${c64uGeneral}`);
        continue;
      }
      if (t === "c64u") {
        if (!c64uCovered()) e(`target c64u has no evidence: ${c64uGeneral}`);
        continue;
      }
      if (general || built.has(t) || t === "bridge" || observed(t) || inferred(t)) continue;
      e(`target ${t} has no evidence: cite a ledger row, a measurement in an issue, a ROM, a publication, or a source that builds ${t}; narrow the targets or say "${t} inferred from <basis>, not measured" in the note`);
    }
  }
  // An emulator row observes VICE (review cycle 4, finding 12): another target, `any` included, needs evidence of its own
  // (a ROM, a publication, a source that builds it, an observation of it) or the note "<target> inferred from <basis>,
  // not measured", as for a physical row.
  if (row.method === "emulator" && ctx.ledgerByTs) {
    for (const t of new Set(targets)) {
      if (t === "vice" || t === "bridge" || inferred(t)) continue;
      if (t === "c64u") {
        if (!c64uCovered()) e(`target c64u of an emulator row has no evidence: ${c64uGeneral}`);
        continue;
      }
      if (t === "any" && !c64uCovered()) { e(`target any of an emulator row includes c64u, which has no evidence: ${c64uGeneral}`); continue; }
      if (general || built.has(t) || observed(t)) continue;
      e(`target ${t} of an emulator row has no evidence: VICE observes vice; cite a rom:, ref: or src: code or an observation of ${t}, narrow the targets, or say "${t} inferred from <basis>, not measured" in the note`);
    }
  }
  // Review cycle 3, M2: no public source builds the C64U firmware, so a source row, or a test row (whose oracle is a
  // source extract, a ROM or a calculation), covers c64u only with an observation of c64u or with the note "c64u inferred"
  // (from the 1541U base or the C64 hardware, not measured); knowledge:status lists the inferred rows. The other targets
  // of a source row need a source that builds them, a ROM or a publication.
  if (["source", "test"].includes(row.method) && ctx.ledgerByTs) {
    // A test row whose oracle is a recorded measurement without a ledger row names the measured firmware in its target
    // label and carries legacy:<date> of a C64U record; knowledge:status lists it until a ledger row exists.
    const recorded = (t) => row.method === "test" && legacyRecorded(t) && row.targets.split(",").some((x) => x.trim().startsWith(`${t}@`));
    const c64uMissing = `no public source builds the C64U firmware, and there is no cited ledger row of c64u, no issue:<n>@c64u code and (test rows) no legacy:<date> of a C64U record with a c64u@<firmware> target; narrow the targets, cite a C64U observation, or say "c64u inferred from <basis>, not measured" in the note`;
    for (const t of new Set(targets)) {
      if (inferred(t)) continue;
      if (t === "c64u") {
        if (!observed(t) && !recorded(t)) e(`target c64u has no evidence: ${c64uMissing}`);
        continue;
      }
      // `any` includes c64u (review cycle 5, M3; review cycle 6, M3): in a test or source row, `any` is treated as the
      // explicit list, so c64u needs an observation or an inference note whatever rom: or ref: codes are present, and the
      // other targets need evidence of their own.
      if (t === "any") {
        if (!inferred("any") && !observed("c64u") && !recorded("c64u") && !inferred("c64u")) e(`target any includes c64u, which has no evidence: ${c64uMissing.replace("c64u inferred", "c64u inferred (or any inferred)")}`);
        if (row.method === "source" && !anyCovered()) e(`target any has no evidence: any stands for ${ANY_TARGETS.join(", ")}, and there is no rom: or ref: code and no evidence of each of them (a src: code covers only the targets its source builds); narrow the targets, or say "any inferred from <basis>, not measured" in the note`);
        continue;
      }
      if (row.method === "test" || general || built.has(t) || t === "bridge" || observed(t)) continue;
      e(`target ${t} has no evidence: no src: or git: code of a source that builds ${t}, no rom: or ref: code and no observation of ${t}; narrow the targets, cite evidence of ${t}, or say "${t} inferred from <basis>, not measured" in the note`);
    }
  }
  // Review cycle 3, M4: the label @3.15a names what tag v3.15a does, so it needs source read in that tag (src:1541U-3.15a)
  // or a commit contained in it (git:1541U:<commit>..v3.15a); master source (src:1541U) does not show what 3.15a does.
  if (!["unverified", "calc", "design"].includes(row.method) && labels.some(({ l, where }) => where === "targets" && l === "3.15a") && !codes.some((c) => /^src:1541U-3\.15a:/.test(c) || /^git:1541U[^:]*:[0-9a-f]+\.\.v3\.15a$/.test(c)))
    e("a target labelled @3.15a needs a src:1541U-3.15a code or a git:1541U:<commit>..v3.15a code (tag v3.15a, sources.md)");
  if (row.method === "manual" && (!/(?:^|;)\s*legacy:\d{4}-\d{2}-\d{2}/.test(row.evidence) || row.note.trim() === ""))
    e("manual needs a legacy:<date> code and a note");
  if (row.method === "unverified" && row.checked === "") return errors;
  if (row.method === "physical") {
    if (!chk || !validDate(chk[1]) || !TARGETS.includes(chk[2])) e(`physical rows need checked "YYYY-MM-DD <target> <firmware>", got "${row.checked}"`);
  } else if (!validDate(row.checked)) e(`checked must be YYYY-MM-DD, got "${row.checked}"`);
  return errors;
}

/**
 * Whether npm packs `file` under the package.json `files` patterns (globs with * and **, a later !pattern excludes).
 * Checked against npm pack --dry-run for every inventory file.
 */
export function packageMatches(patterns, file) {
  const rx = (p) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*\/?/g, "\0").replace(/\*/g, "[^/]*").replace(/\0/g, ".*")}(/.*)?$`);
  // npm also packs a README of a directory that holds packed files (observed: examples/README.md with examples/starfall/**).
  const readmeDir = /^(?:(.*)\/)?readme(\.[^/]*)?$/i.exec(file);
  let hit = Boolean(readmeDir && (!readmeDir[1] || patterns.some((p) => !p.startsWith("!") && p.startsWith(`${readmeDir[1]}/`))));
  for (const p of patterns) {
    if (p.startsWith("!")) { if (rx(p.slice(1)).test(file)) hit = false; } else if (rx(p).test(file)) hit = true;
  }
  return hit;
}

export const HISTORICAL_DATING_LINES = 6;
export function hasDatingLine(text) {
  return text.split("\n").slice(0, HISTORICAL_DATING_LINES).some((l) => /historical|\d{4}-\d{2}-\d{2}/i.test(l));
}

// ---------- the check ----------
/**
 * ctx: { mdFiles: {path: text}, inventory: {path,text}|null, registry: [{file,text}], sourcesText,
 *        ledgerTs: Set, hilCases: Set, testFiles: {path: text}, servedUris: Set, fileExists(path) }
 * Returns { errors: [{file,line,message}], model } where model feeds status and trace.
 */
/** Provenance remarks about a missing record of a measurement (#272), which served Markdown must not carry. */
export const PROVENANCE_REMARK = /\b(?:no retained (?:record|raw data)|without a retained record|no raw data (?:retained|kept)|raw data (?:was|were) not (?:kept|retained)|not kept as registered evidence|method not kept|not registered(?: for (?:that|this) (?:target|device))?|\bregistered:|\bregistered for the\b|, legacy\b)/i;
/** The served Markdown that must carry no provenance remark: data/, the README and the skills. */
const servedProse = (p) => p.startsWith("data/") || p === "README.md" || /^\.github\/skills\//.test(p);

export function runCheck(ctx) {
  const errors = [];
  const sources = parseSources(ctx.sourcesText ?? "");
  const ledgerByTs = ctx.ledgerRows ? new Map(ctx.ledgerRows.map((r) => [r.ts, r])) : undefined;
  const remainingPhysicalBacklog = new Set(ctx.physicalEvidenceBacklog?.keys());
  const full = { ...ctx, sources, ledgerByTs, remainingPhysicalBacklog };
  if (ctx.physicalEvidenceBacklog) {
    const invRows = ctx.inventory ? parseTsv(ctx.inventory.text).rows : [];
    const historical = new Set(invRows.filter((r) => r.disposition === "historical").map((r) => r.path));
    full.statementsById = markedStatements(ctx.mdFiles, Object.keys(ctx.mdFiles).filter((p) => !historical.has(p)).sort());
  }
  for (const m of ctx.gitErrors ?? []) errors.push(err("evidence/ledger.jsonl", 1, m));
  for (const p of ctx.untrackedMd ?? []) errors.push(err(p, 1, "not tracked by git, so CI does not check it; git add it (and list it in the inventory) or remove it"));
  const inv = ctx.inventory ? parseTsv(ctx.inventory.text) : { header: [], rows: [] };
  const invFile = ctx.inventory?.path ?? "doc/knowledge/inventory.tsv";
  const invByPath = new Map();
  if (ctx.inventory && inv.header.join(",") !== INVENTORY_COLUMNS.join(",")) errors.push(err(invFile, 1, `header must be ${INVENTORY_COLUMNS.join("\\t")}`));
  for (const r of inv.rows) {
    if (invByPath.has(r.path)) errors.push(err(invFile, r._line, `duplicate inventory row for ${r.path}`));
    invByPath.set(r.path, r);
    if (!DISPOSITIONS.includes(r.disposition)) errors.push(err(invFile, r._line, `${r.path}: invalid disposition "${r.disposition}" (one of ${DISPOSITIONS.join(", ")})`));
    if (!r.category) errors.push(err(invFile, r._line, `${r.path}: empty category`));
    if (!SERVED.includes(r.served)) errors.push(err(invFile, r._line, `${r.path}: invalid served value "${r.served}" (one of ${SERVED.join(", ")})`));
    // A historical record is not active guidance, so it is neither served, packaged nor indexed (README.md; review cycle 4,
    // finding 11). Whether npm really packs it is checked against package.json below.
    else if (r.disposition === "historical" && r.served !== "no") errors.push(err(invFile, r._line, `${r.path}: disposition historical, but served "${r.served}"; a historical file must have served "no" (exclude it from the package, the resources and the RAG index)`));
  }
  // The served column against what is actually served (sweep 4 M1, review cycle 2 finding 5): a RAG source must be an
  // active file that the inventory marks as served; a file marked "no" must not be packaged; "rag" must be indexed.
  if (ctx.ragSources) {
    for (const p of [...ctx.ragSources].filter((x) => /\.md$/.test(x)).sort()) {
      const r = invByPath.get(p);
      if (!r) continue;
      if (r.disposition === "historical") errors.push(err(invFile, r._line, `${p} is indexed for RAG (c64_rag returns it), but its disposition is historical; exclude it in src/rag/indexer.ts and run npm run rag:rebuild`));
      else if (r.served === "no") errors.push(err(invFile, r._line, `${p} is indexed for RAG, but its inventory row says served "no"`));
    }
    for (const r of inv.rows) if (r.served === "rag" && !ctx.ragSources.has(r.path)) errors.push(err(invFile, r._line, `${r.path}: served "rag", but the RAG index has no chunk of it`));
  }
  // resource and skill-resource against what the server serves (review cycle 3, m5): ctx.servedFiles = { resources: Set of
  // the relativePath of listKnowledgeResources(), skills: Set of the served skill directory names }.
  if (ctx.servedFiles) {
    const skillOf = (p) => /^\.github\/skills\/([^/]+)\//.exec(p)?.[1];
    for (const r of inv.rows) {
      const isResource = ctx.servedFiles.resources.has(r.path);
      const isSkill = Boolean(skillOf(r.path) && ctx.servedFiles.skills.has(skillOf(r.path)));
      if (r.served === "resource" && !isResource) errors.push(err(invFile, r._line, `${r.path}: served "resource", but no c64:// resource serves it (listKnowledgeResources)`));
      else if (r.served === "skill-resource" && !isSkill) errors.push(err(invFile, r._line, `${r.path}: served "skill-resource", but it is not in a served skill (src/mcp/skills.ts)`));
      else if (isResource && r.served !== "resource") errors.push(err(invFile, r._line, `${r.path} is served as a c64:// resource, but its inventory row says served "${r.served}"`));
      else if (isSkill && !isResource && r.served !== "skill-resource") errors.push(err(invFile, r._line, `${r.path} is part of a served skill, but its inventory row says served "${r.served}"`));
    }
  }
  // A historical file opens with a line that dates it (conventions.md intro; review cycle 3, m4): "historical" or an ISO
  // date in its first HISTORICAL_DATING_LINES lines. CHANGELOG.md is exempt because every entry carries version and date.
  for (const r of inv.rows) {
    if (r.disposition !== "historical" || !/\.md$/.test(r.path) || r.path === "CHANGELOG.md" || !(r.path in ctx.mdFiles)) continue;
    if (!hasDatingLine(ctx.mdFiles[r.path])) errors.push(err(invFile, r._line, `${r.path}: disposition historical, but its first ${HISTORICAL_DATING_LINES} lines have neither "historical" nor a YYYY-MM-DD date; add a line such as "> Historical record (YYYY-MM-DD); not active guidance."`));
  }
  if (ctx.packageFiles) {
    for (const r of inv.rows) if (r.served === "no" && packageMatches(ctx.packageFiles, r.path)) errors.push(err(invFile, r._line, `${r.path} is in the npm package (package.json files), but its inventory row says served "no"${r.disposition === "historical" ? "; a historical file must not be packaged" : ""}`));
  }
  if (ctx.ledgerRows) {
    const byTs = new Map();
    for (const r of ctx.ledgerRows) byTs.set(r.ts, (byTs.get(r.ts) ?? 0) + 1);
    // Rows from before the knowledge runner carry a date only; those may share it, but no evidence code can cite such a ts.
    for (const [ts, n] of byTs) if (n > 1 && ts.includes("T")) errors.push(err("evidence/ledger.jsonl", 1, `evidence/ledger.jsonl: ${n} rows share ts "${ts}"; a ledger: or legacy:@ code cannot name one of them`));
    full.duplicateTs = new Set([...byTs].filter(([, n]) => n > 1).map(([ts]) => ts));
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
  if (ctx.physicalEvidenceBacklog && ctx.physicalBaseline) {
    const where = "doc/knowledge/physical-evidence-backlog.tsv";
    if (ctx.physicalBaseline.error) errors.push(err(where, 1, `cannot read the reference commit ${PHYSICAL_BASELINE_COMMIT} (${ctx.physicalBaseline.error}); the backlog is checked against it, so fetch the full history (git fetch --unshallow, or actions/checkout with fetch-depth: 0)`));
    else for (const id of ctx.physicalEvidenceBacklog) if (!ctx.physicalBaseline.ids.has(id)) errors.push(err(where, 1, `${id} was not a physical row without ledger evidence at ${PHYSICAL_BASELINE_COMMIT}; the backlog may only lose IDs, so a new physical row needs a passing ledger row`));
  }
  for (const id of remainingPhysicalBacklog) {
    errors.push(err("doc/knowledge/physical-evidence-backlog.tsv", 1, `${id}: remove the stale physical evidence exception`));
  }
  // calc: inputs resolve against the registry; a retired or unverified input cannot support a derived value.
  for (const { file, row } of rows) {
    if (row.method === "retired") continue;
    for (const c of (row.evidence ?? "").split(" ; ").map((x) => x.trim()).filter((x) => /^calc:/.test(x))) {
      for (const id of c.slice(5).split(",")) {
        const input = registry.get(id)?.row;
        if (!input) errors.push(err(file, row._line, `${row.id}: calc input ${id} is not registered`));
        else if (input.method === "retired" || input.method === "unverified") errors.push(err(file, row._line, `${row.id}: calc input ${id} is ${input.method}`));
      }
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
    else if (row.method === "manual" && !o.some((x) => /\b(?:camera|by eye)\b/i.test(contextOf(ctx.mdFiles[x.file], x.line))))
      errors.push(err(file, row._line, `${row.id}: manual, but no occurrence says how it was observed ("camera" or "by eye") (${o.map((x) => `${x.file}:${x.line}`).join(", ")})`));
    else if (row.method === "unverified" && !o.some((x) => /not verified/i.test(contextOf(ctx.mdFiles[x.file], x.line))))
      errors.push(err(file, row._line, `${row.id}: unverified, but no occurrence says "not verified" (${o.map((x) => `${x.file}:${x.line}`).join(", ")})`));
  }

  // tests
  // A reference protects an assertion only when CI runs it: not a HIL case (run by hand), and not a VICE experiment
  // (viceKnowledgeTest, or a file that calls gateVice) outside the CI VICE step (ctx.ciViceTests).
  const testRefs = new Map();
  for (const [p, text] of Object.entries(ctx.testFiles)) {
    const fileGated = /\bgateVice\(/.test(text);
    const hilRefs = p.startsWith("scripts/hil/") ? caseAssertionIds(text).map((id) => ({ id, line: 1, title: "HIL case assertions" })) : [];
    for (const t of [...scanTestSource(text), ...hilRefs]) {
      const notCi = p.startsWith("scripts/hil/") ? "HIL case, run by hand"
        // A bare t.skip() passes by skipping in every CI step, the VICE step included (review cycle 4, finding 1).
        : t.skips ? "the test calls a bare t.skip() or returns early by `if (!x) return;` without a gate helper, so it can pass without its oracle (use skipOrFail or gateRom)"
        : ctx.ciViceTests && (t.vice || fileGated) && !ctx.ciViceTests.has(p) ? "VICE experiment that the CI VICE step does not run"
        // Review cycle 7, finding 4: gateRom and skipOrFail skip outside KNOWLEDGE_VICE=1, so a test that calls one is
        // protected only when the CI VICE step runs its file.
        : ctx.ciViceTests && t.gated && !ctx.ciViceTests.has(p) ? "the test calls gateRom or skipOrFail, which skip outside KNOWLEDGE_VICE=1, and the CI VICE step does not run its file" : "";
      (testRefs.get(t.id) ?? testRefs.set(t.id, []).get(t.id)).push({ file: p, line: t.line, title: t.title, ci: !notCi, ...(notCi ? { notCi } : {}) });
    }
    const seen = new Set();
    for (const t of [...scanTestSource(text), ...scanTestMentions(text)]) {
      if (seen.has(`${t.id}:${t.line}`)) continue;
      seen.add(`${t.id}:${t.line}`);
      const reg = registry.get(t.id);
      if (!reg) errors.push(err(p, t.line, `test references unregistered assertion ID A:${t.id}`));
      else if (reg.row.method === "retired") errors.push(err(p, t.line, `test references retired assertion ID A:${t.id}`));
    }
  }
  // A test: code is read as coverage, so it must name a file with a test tagged with the ID that CI runs; a file that only
  // exercises the behaviour, or whose tagged tests CI does not run, is cited as see:<file> (review cycle 4, infra finding 12).
  for (const { file, row } of rows) {
    if (row.method === "retired") continue;
    for (const c of (row.evidence ?? "").split(" ; ").map((x) => x.trim()).filter((x) => x.startsWith("test:"))) {
      const f = c.slice(5);
      const inFile = (testRefs.get(row.id) ?? []).filter((r) => r.file === f);
      if (!inFile.length) errors.push(err(file, row._line, `${row.id}: ${c} names a file without a test tagged with A:${row.id}; tag a test there or cite see:${f}`));
      else if (!inFile.some((r) => r.ci)) errors.push(err(file, row._line, `${row.id}: ${c} names a file whose tests tagged with A:${row.id} CI does not run (${[...new Set(inFile.map((r) => r.notCi))].join("; ")}); cite see:${f}`));
    }
  }
  for (const { file, row } of rows) {
    if (row.method !== "test") continue;
    const refs = testRefs.get(row.id);
    if (!refs) errors.push(err(file, row._line, `${row.id}: method test, but no test references A:${row.id}`));
    else if (!refs.some((r) => r.ci)) errors.push(err(file, row._line, `${row.id}: method test, but every reference is outside CI (${[...new Set(refs.map((r) => `${r.file}: ${r.notCi}`))].join("; ")})`));
  }

  if (ctx.rag) errors.push(...checkRagIndex({ files: Object.keys(ctx.mdFiles), ...ctx.rag }));
  if (ctx.readSource) errors.push(...checkSourceRanges(rows, ctx.readSource));
  if (ctx.gitContains) errors.push(...checkGitCodes(rows, ctx.gitContains));

  // #272: served text gives the fact, the device and the firmware; whether a record of a measurement exists belongs in the
  // registry row, not in the served Markdown under data/, the README or the skills.
  for (const p of active) {
    if (!servedProse(p)) continue;
    ctx.mdFiles[p].split("\n").forEach((l, i) => {
      const m = PROVENANCE_REMARK.exec(l);
      if (m) errors.push(err(p, i + 1, `provenance remark "${m[0]}" in served text; keep the evidence details in the registry row and state the fact, the device and the firmware`));
    });
  }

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

// ---------- ledger integrity ----------
/**
 * Fields of an existing ledger row that a later commit may correct with a <field>_source annotation (review cycle 4,
 * finding 3): identity recorded after the run, never the observation or the verdict. `git_commit_hash` may be added to a
 * row that has none (an empty or absent value; a hash recorded at run time is never rewritten, review cycle 5, m1);
 * `assertions` only to a row without `verdicts`, which no ledger: code can cite. Any other correction is a new
 * row that names the old one.
 */
export const LEDGER_CORRECTABLE = { git_commit_hash: (b) => !b.git_commit_hash, assertions: (b, h) => !b.verdicts && !h.verdicts };

/**
 * evidence/ledger.jsonl only grows (review cycle 3, m3): every row of the base version is still there, in the same
 * position and with the same content, except a field of LEDGER_CORRECTABLE that the new row annotates with F_source (a
 * disclosed correction, conventions.md section 6). Returns error strings.
 */
export function ledgerAppendOnly(baseRows, headRows) {
  const errors = [];
  if (headRows.length < baseRows.length) errors.push(`the ledger has ${headRows.length} rows, the base has ${baseRows.length}: rows were removed`);
  baseRows.forEach((b, i) => {
    const h = headRows[i];
    if (!h) return;
    for (const k of new Set([...Object.keys(b), ...Object.keys(h)])) {
      if (JSON.stringify(b[k]) === JSON.stringify(h[k])) continue;
      const field = k.endsWith("_source") ? k.slice(0, -"_source".length) : k;
      const correctable = LEDGER_CORRECTABLE[field]?.(b, h);
      if (k.endsWith("_source") && !(k in b) && correctable) continue;
      if (`${k}_source` in h && !(`${k}_source` in b) && correctable) continue;
      if (k.endsWith("_source") && !(k in b)) errors.push(`row ${i + 1} (ts ${b.ts}): field ${field} cannot be corrected in place (only an empty git_commit_hash, and assertions on a row without verdicts); append a new row that names this one`);
      else if (`${k}_source` in h && !(`${k}_source` in b)) continue;
      else errors.push(`row ${i + 1} (ts ${b.ts}): field ${k} differs from the base${correctable ? ` without a ${k}_source annotation` : "; it cannot be corrected in place, append a new row that names this one"}`);
    }
  });
  return errors;
}

/**
 * Rows that head adds to the base whose code blobs are not in the head tree (review cycle 7, finding 10): after a squash
 * merge only that tree reaches main, so their ledger: citations would fail there. headBlobs: the blob ids of
 * `git ls-tree -r HEAD`. Returns [{ ts, files }].
 */
export function squashUnsafeRows(baseRows, headRows, headBlobs) {
  return headRows.slice(baseRows.length).map((r) => ({ ts: r.ts, files: Object.entries(r.code && typeof r.code === "object" ? r.code : {}).filter(([, b]) => !headBlobs.has(b)).map(([f]) => f) }))
    .filter((x) => x.files.length);
}

// ---------- status ----------
const parseDay = (s) => Date.parse(`${s.slice(0, 10)}T00:00:00Z`);

/**
 * Whether ledger row r ran on a build that the registry targets name (review cycle 6, m10): its target is listed without a
 * label (or `any` is), or with a label that names its build: a commit label the git_commit_hash, `master` the pinned
 * `1541U` revision, a version label (3.15a, 1.2.1, 3.15a-reported) the reported firmware.
 */
export function runOfRowTargets(targets, r, pinned1541U) {
  const t = ledgerTarget(r);
  const entries = String(targets).split(",").map((x) => x.trim().split("@"));
  if (entries.some(([x]) => x === "any")) return true;
  const labels = entries.filter(([x]) => x === t).map(([, l]) => l);
  if (!labels.length) return false;
  return labels.some((l) => l === undefined
    || (COMMIT_RE.test(l) ? sameCommit(r.git_commit_hash, l)
      : l === "master" ? sameCommit(r.git_commit_hash, pinned1541U)
        : String(r.firmware ?? "") === l.replace(/-reported$/, "")));
}

/**
 * Outstanding obligations. With opts.deviceInfo (GET /v1/info of a device), every physical row that names the device's
 * target (productTarget of its product) is compared only with evidence of that target: the newest cited ledger row of the
 * same product family with verdict pass, or, when there is none, the firmware label in `checked` if it names that target.
 * Uncited ledger rows, rows of other devices and of VICE are never compared with the device; a failing run of a target
 * of the row that is newer than its cited pass row is listed for every method.
 */
export function computeStatus(ctx, model, opts = {}) {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const staleDays = opts.staleDays ?? Number(process.env.KNOWLEDGE_STALE_DAYS ?? 180);
  const ledger = ctx.ledgerRows ?? [];
  const byTs = new Map(ledger.map((r) => [r.ts, r]));
  const perDomain = {};
  const unverified = [], stale = [], unprotected = [], inferred = [];
  const dev = opts.deviceInfo;
  const devTarget = dev ? productTarget(dev.product) : undefined;
  const pinned1541U = sourceRevisions(ctx.sourcesText ?? "").get("1541U") ?? undefined;
  for (const { row } of model.rows) {
    const dom = row.id.split("-")[0];
    const d = (perDomain[dom] ??= {});
    d[row.method] = (d[row.method] ?? 0) + 1;
    if (row.method === "unverified") unverified.push(row.id);
    if (row.method !== "retired" && !(model.testRefs.get(row.id) ?? []).some((r) => r.ci !== false)) unprotected.push({ id: row.id, method: row.method });
    if (row.method === "retired") continue;
    // Targets that a row claims without an observation (review cycle 3, M2): "<target> inferred ..." in the note.
    const inf = [...new Set(row.targets.split(",").map((t) => t.trim().split("@")[0]))].filter((t) => new RegExp(`\\b${t} inferred\\b`, "i").test(row.note ?? ""));
    if (inf.length) inferred.push({ id: row.id, targets: inf });
    const codes = (row.evidence ?? "").split(" ; ").map((c) => c.trim()).filter(Boolean);
    // Retained evidence of a target: a cited ledger row of that target with verdict pass for the ID (review cycle 2,
    // finding 2). An uncited row, a row without verdicts and a legacy:DATE@ts row are not.
    const citedPass = codes.filter((c) => c.startsWith("ledger:")).map((c) => byTs.get(c.slice(7)))
      .filter((r) => r?.verdicts?.[row.id] === "pass" && !r.configDiffers?.length && r.result !== "error");
    const passTargets = new Set(citedPass.map((r) => ledgerTarget(r)));
    const rowTargets = row.targets.split(",").map((t) => t.trim().split("@")[0]);
    const open = rowTargets.filter((t) => !["any", "bridge"].includes(t) && !passTargets.has(t));
    const legacyReason = codes.some((c) => c.startsWith("legacy:")) && (open.length || !passTargets.size)
      ? `legacy evidence without a cited ledger row of verdict pass${open.length ? ` for ${open.join(", ")}` : ""}; re-measure and cite the ledger row` : "";
    const newestOf = (t) => citedPass.filter((r) => ledgerTarget(r) === t).sort((x, y) => Date.parse(x.ts) - Date.parse(y.ts)).pop();
    // Review cycle 4, finding 2: a run that fails for the ID on a target of the row, newer than the newest cited pass row
    // of that target (or on a target without one), contradicts the document, whatever the method of the row.
    // Review cycle 6, m10: a failing run counts only on a build that the row's label of that target names (a target without
    // a label names every build), and not when the note names the run (it then gives the run's cause or marks it as history).
    const named = noteTimestamps(row.note);
    const contradictions = ledger.filter((r) => r.verdicts?.[row.id] === "fail" && !named.has(r.ts) && runOfRowTargets(row.targets, r, pinned1541U))
      .filter((r) => { const p = newestOf(ledgerTarget(r)); return !p || Date.parse(r.ts) > Date.parse(p.ts); })
      .map((r) => `newer run fails: ${r.ts} (${ledgerTarget(r)}${r.case ? `, ${r.case}` : ""}); find out whether the document, the firmware or the case is wrong`);
    // Review cycle 6, M2: a failed run with the same code and build as a cited pass row, whatever its time. Review cycle 7,
    // finding 1: a note that names the run explains it for knowledge:check, but the cited pass still ran the code that
    // failed, so the row stays listed until a pass of other code (a fixed case) is cited.
    for (const { fail, pass, named: n } of unexplainedFlips(row.id, citedPass, ledger, row.note, { includeNamed: true })) {
      contradictions.push(n ? `run ${fail.ts} (${ledgerTarget(fail)}, ${fail.case}) failed with the same code and build as the cited pass ${pass.ts}; the note names it, but the cited pass ran the code that failed, so rerun with the cause removed and cite that row`
        : `run ${fail.ts} (${ledgerTarget(fail)}, ${fail.case}) failed with the same code and build as the cited pass ${pass.ts}; name it and its cause in the note`);
    }
    // Review cycle 7, finding 1: a cited pass that ran a case file other than the one at HEAD measured with code that has
    // since changed (ctx.hilCaseBlobs: case file -> blob at HEAD).
    if (ctx.hilCaseBlobs) {
      for (const r of citedPass) {
        const cf = caseFile(r);
        const head = cf ? ctx.hilCaseBlobs.get(cf) : undefined;
        if (head && r.code?.[cf] && r.code[cf] !== head) contradictions.push(`cited pass ${r.ts} (${ledgerTarget(r)}, ${r.case}) ran ${cf} at blob ${String(r.code[cf]).slice(0, 8)}, HEAD has ${head.slice(0, 8)}; rerun the case and cite the new row`);
      }
    }
    // Review cycle 7, finding 2: in a source or test row, a target observed only through an issue report has no ledger row.
    if (row.method !== "physical") {
      for (const t of new Set(rowTargets)) {
        if (["any", "bridge"].includes(t) || passTargets.has(t) || new RegExp(`\\b${t} inferred\\b`, "i").test(row.note ?? "")) continue;
        if (codes.some((c) => c.startsWith("issue:") && c.endsWith(`@${t}`)) && !codes.some((c) => legacyRef(c)?.ts && ledgerTarget(byTs.get(legacyRef(c).ts)) === t))
          contradictions.push(`${t} is observed only in an issue report (an issue report is not a ledger row); re-measure and record a ledger row`);
      }
    }
    if (row.method !== "physical") {
      const reasons = [legacyReason, ...contradictions].filter(Boolean);
      if (reasons.length) stale.push({ id: row.id, target: row.targets, reasons });
      continue;
    }
    const [date, target, fw] = row.checked.split(" ");
    const reasons = [];
    if (legacyReason) reasons.push(legacyReason);
    // An issue holds a report, not a ledger row: a target observed only in an issue is listed too (review cycle 3, M3).
    else if (open.length) reasons.push(`no cited ledger row with verdict pass for ${open.join(", ")}${codes.some((c) => c.startsWith("issue:")) ? " (an issue report is not a ledger row)" : ""}; re-measure and record a ledger row`);
    reasons.push(...contradictions);
    // The age of the evidence, per target (review cycle 4, finding 10): the newest cited pass row of that target, so a rerun
    // on one device does not refresh the evidence of another; without a cited pass row, the date in `checked`. An uncited
    // run neither dates the evidence nor stands for it in a device comparison (review cycle 3, m9).
    const ages = passTargets.size ? [...passTargets].map((t) => [t, newestOf(t).ts]) : [[undefined, date]];
    for (const [t, day] of ages) if (day && (parseDay(today) - parseDay(day)) / 86400000 > staleDays) reasons.push(`checked ${day}${t && passTargets.size > 1 ? ` (${t})` : ""}, older than ${staleDays} days`);
    if (devTarget && (rowTargets.includes(devTarget) || target === devTarget)) {
      const lrow = citedPass.filter((r) => productTarget(r.product) === devTarget).sort((x, y) => Date.parse(x.ts) - Date.parse(y.ts)).pop();
      const [fwLabel, corev] = target === devTarget ? (fw ?? "").split("/") : [];
      // A firmware label is a version (3.15a), a version the device reported without a recorded build
      // (3.15a-reported), or a build commit (ea0ec543); see doc/knowledge/sources.md, "Firmware builds".
      const commitLabel = COMMIT_RE.test(fwLabel ?? "") ? fwLabel : undefined;
      const fwv = commitLabel ? undefined : fwLabel?.replace(/-reported$/, "");
      if (!lrow && !fwLabel) {
        if (!/\b(src|ref):/.test(row.evidence)) reasons.push(`targets name ${devTarget}, but no evidence of ${devTarget} is recorded (no ledger row, checked names ${target})`);
      } else {
        const ref = lrow ? { product: lrow.product, firmware: lrow.firmware, core: lrow.core, fpga: lrow.fpga, commit: lrow.git_commit_hash }
          : { firmware: fwv, core: corev, commit: commitLabel };
        const pairs = [["product", dev.product], ["firmware", dev.firmware_version], ["core", dev.core_version], ["fpga", dev.fpga_version]];
        for (const [k, v] of pairs) if (ref[k] && v !== undefined && String(ref[k]).trim().toLowerCase() !== String(v).trim().toLowerCase()) reasons.push(`${k} evidence ${ref[k]} vs device ${v}`);
        // The same version string can name different builds; compare the commits when both are known (prefix match).
        if (ref.commit && dev.git_commit_hash && !sameCommit(ref.commit, dev.git_commit_hash)) reasons.push(`build evidence ${String(ref.commit).toLowerCase()} vs device ${String(dev.git_commit_hash).toLowerCase()}`);
      }
    }
    if (reasons.length) stale.push({ id: row.id, target, reasons });
  }
  const pendingInventory = model.inventory.filter((r) => r.disposition === "pending").map((r) => r.path);
  return { perDomain, unverified, stale, unprotected, inferred, pendingInventory };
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

/**
 * Object ids that are not reachable from HEAD (`git rev-list --objects HEAD`), or undefined without git. Presence in the
 * object store is not enough (review cycle 5, M1): a shallow clone lacks older blobs, and after a squash merge the blobs of
 * the branch are no longer reachable from main, so a clone of main loses them.
 */
export function gitMissingObjects(ids, cwd = REPO) {
  const unique = [...new Set(ids.filter((x) => /^[0-9a-f]{40}$/.test(String(x))))];
  if (!unique.length) return new Set();
  try {
    const reachable = new Set(execFileSync("git", ["rev-list", "--objects", "HEAD"], { cwd, encoding: "utf8", maxBuffer: 256 << 20, stdio: ["ignore", "pipe", "ignore"] }).split("\n").map((l) => l.slice(0, 40)));
    return new Set(unique.filter((id) => !reachable.has(id)));
  } catch { return undefined; }
}

/** The texts of git blobs by object name (an id or <revision>:<path>), read in one process. A missing one has no entry. */
export function gitBlobs(names, cwd = REPO) {
  const unique = [...new Set(names)];
  const texts = new Map();
  if (!unique.length) return texts;
  const out = execFileSync("git", ["cat-file", "--batch"], { cwd, input: `${unique.join("\n")}\n`, maxBuffer: 1 << 28, stdio: ["pipe", "pipe", "pipe"] });
  let at = 0;
  for (const name of unique) {
    // "<id> <type> <size>", the content and a newline; or "<name> missing" alone.
    const end = out.indexOf(10, at);
    const head = / (\w+) (\d+)$/.exec(out.subarray(at, end).toString("utf8"));
    at = end + 1;
    if (!head) continue;
    if (head[1] === "blob") texts.set(name, out.subarray(at, at + Number(head[2])).toString("utf8"));
    at += Number(head[2]) + 1;
  }
  return texts;
}

/**
 * Per ledger row with code provenance (review cycle 5, M4): { mismatch, caseIds } for codeProvenanceProblem, from one
 * `git cat-file --batch-check` of <revision>:<file> and one `git cat-file --batch` of the case blobs. Undefined without git.
 */
export function ledgerCodeFacts(rows) {
  const withCode = rows.filter((r) => r.code && typeof r.code === "object" && Object.keys(r.code).length);
  if (!withCode.length) return new Map();
  try {
    const checks = withCode.filter((r) => r.dirty === false && /^[0-9a-f]{7,40}$/.test(String(r.revision ?? ""))).flatMap((r) => Object.keys(r.code).map((f) => ({ r, f, spec: `${r.revision}:${f}` })));
    // Many rows name the same file of the same revision; git resolves each only once.
    const specs = [...new Set(checks.map((x) => x.spec))];
    const out = specs.length ? execFileSync("git", ["cat-file", "--batch-check=%(objectname)"], { cwd: REPO, input: specs.join("\n") + "\n", encoding: "utf8", maxBuffer: 64 << 20 }).split("\n") : [];
    const objects = new Map(specs.map((spec, i) => [spec, out[i]]));
    const facts = new Map(withCode.map((r) => [r.ts, { mismatch: [], caseIds: null }]));
    checks.forEach((x) => { if (objects.get(x.spec) !== x.r.code[x.f]) facts.get(x.r.ts).mismatch.push(x.f); });
    const caseBlobs = [...new Set(withCode.map((r) => r.code[caseFile(r)]).filter((b) => /^[0-9a-f]{40}$/.test(String(b))))];
    const texts = gitBlobs(caseBlobs); // a missing one is reported by missingBlobs
    for (const r of withCode) { const t = texts.get(r.code[caseFile(r)]); if (t !== undefined) facts.get(r.ts).caseIds = caseAssertionIds(t); }
    return facts;
  } catch { return undefined; }
}

/** Case file -> blob id at HEAD for scripts/hil/knowledge/cases (review cycle 7, finding 1), or undefined without git. */
export function headCaseBlobs(cwd = REPO) {
  try {
    const out = execFileSync("git", ["ls-tree", "HEAD", "scripts/hil/knowledge/cases/"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return new Map(out.split("\n").filter(Boolean).map((l) => { const [meta, f] = l.split("\t"); return [f, meta.split(" ")[2]]; }));
  } catch { return undefined; }
}

/** "<target>@<date>" of every recorded bench result file (data/ultimate/bench/results/*.json: date and firmware.product). */
export function benchRecords(dir = path.join(REPO, "data/ultimate/bench/results")) {
  const out = new Set();
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => x.endsWith(".json")) : []) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      const t = productTarget(j.firmware?.product);
      if (t && validDate(j.date)) out.add(`${t}@${j.date}`);
    } catch { /* not a result file */ }
  }
  return out;
}

let servedFilesCache;
export async function loadServedUris() {
  let mod;
  try {
    const { tsImport } = await import("tsx/esm/api");
    mod = { idx: await tsImport("../src/rag/knowledgeIndex.ts", import.meta.url), uris: await tsImport("../src/rag/resourceUris.ts", import.meta.url) };
  } catch {
    mod = { idx: await import("../src/rag/knowledgeIndex.ts"), uris: await import("../src/rag/resourceUris.ts") };
  }
  servedFilesCache = {
    resources: new Set(mod.idx.listKnowledgeResources().map((r) => r.relativePath).filter(Boolean)),
    skills: new Set((fs.existsSync(path.join(REPO, ".github/skills")) ? fs.readdirSync(path.join(REPO, ".github/skills")) : []).filter((d) => d !== "pr-converge" && fs.existsSync(path.join(REPO, ".github/skills", d, "SKILL.md")))),
  };
  const set = new Set([...mod.uris.CANONICAL_KNOWLEDGE_RESOURCE_URIS, mod.uris.PLATFORM_RESOURCE_URI, ...mod.idx.listKnowledgeResources().map((r) => r.uri)]);
  set.add("c64://skills"); // the index of the recipes, which src/mcp-server.ts generates
  for (const f of Object.keys(mod.idx.EXEMPLAR_FILES)) set.add(`${mod.uris.RESOURCE_URIS.gamedev.exemplar}/${f}`);
  for (const d of fs.existsSync(path.join(REPO, ".github/skills")) ? fs.readdirSync(path.join(REPO, ".github/skills")) : []) {
    if (d !== "pr-converge" && fs.existsSync(path.join(REPO, ".github/skills", d, "SKILL.md"))) set.add(`c64://skills/${d}`);
  }
  // c64://help/<tool>, which src/tools/toolHelp.ts generates and which resources/list leaves out
  for (const { name } of JSON.parse(fs.readFileSync(path.join(REPO, "mcp/tools.json"), "utf8")).tools) set.add(`c64://help/${name}`);
  return set;
}

const RAG_INDEXES = ["basic", "asm", "mixed", "hardware", "other"];

/** The committed RAG index and the chunker the build uses (src/rag/indexer.ts), for checkRagIndex. Null without an index. */
export async function loadRagIndex() {
  const files = RAG_INDEXES.map((i) => ({ index: i, file: path.join(REPO, "data", `embeddings_${i}.json`) })).filter((f) => fs.existsSync(f.file));
  if (!files.length) return null;
  let ix, am;
  try {
    const { tsImport } = await import("tsx/esm/api");
    ix = await tsImport("../src/rag/indexer.ts", import.meta.url);
    am = await tsImport("../src/assertionMarkers.ts", import.meta.url);
  } catch {
    ix = await import("../src/rag/indexer.ts");
    am = await import("../src/assertionMarkers.ts");
  }
  const records = files.flatMap(({ index, file }) => JSON.parse(fs.readFileSync(file, "utf8")).records.map((r) => ({ index, sourcePath: r.sourcePath, text: r.text })));
  return {
    records,
    read: (p) => (fs.existsSync(path.join(REPO, p)) ? fs.readFileSync(path.join(REPO, p), "utf8") : null),
    chunk: (text, p) => ix.chunkMarkdownSections(text, p),
    selects: (p) => ix.isIndexedMarkdownFile(p),
    strip: (text) => am.stripAssertionMarkers(text),
  };
}

/** The version pinned in the SIDSOURCE row of the "Source code" table of sources.md (for example 0.11.0), or null. */
export function pinnedSidSourceVersion(text) {
  const row = text.split(/\r?\n/).find((l) => l.startsWith("| `SIDSOURCE` |")) ?? "";
  return /\|\s*(\d+\.\d+\.\d+)\s*\|\s*$/.exec(row)?.[1] ?? null;
}

/**
 * readSource for checkSourceRanges: 1541U* codes from a local clone of 1541ultimate (FIRMWARE_REPO, else
 * ~/dev/c64/1541ultimate) at the pinned revision, VICE from the extracted 3.11 release (VICE_SOURCE_DIR, else
 * ~/dev/c64/vice-src/vice-3.11), SIDSOURCE from the installed package node_modules/sidsource when its version is the pinned
 * one (review cycle 4, finding 4: a src:SIDSOURCE code names the package file, not the generated copy in data/sound, which
 * holds the C64 Bridge addendum and has other line numbers), BRIDGE from the working tree of this repository. Other
 * sources, and these when absent, are not checked.
 * KNOWLEDGE_SOURCES=0 disables it.
 */
export function localSourceReader(sourcesText, { sidsourceDir = path.join(REPO, "node_modules/sidsource") } = {}) {
  if (process.env.KNOWLEDGE_SOURCES === "0") return undefined;
  const revs = sourceRevisions(sourcesText);
  let sidsourceVersion;
  try { sidsourceVersion = JSON.parse(fs.readFileSync(path.join(sidsourceDir, "package.json"), "utf8")).version; } catch { sidsourceVersion = undefined; }
  const sidsourcePinned = Boolean(sidsourceVersion) && sidsourceVersion === pinnedSidSourceVersion(sourcesText);
  const fw = process.env.FIRMWARE_REPO ?? path.join(os.homedir(), "dev/c64/1541ultimate");
  const vice = process.env.VICE_SOURCE_DIR ?? path.join(os.homedir(), "dev/c64/vice-src/vice-3.11");
  const haveRev = new Map();
  const cache = new Map();
  const hasRev = (rev) => {
    if (!haveRev.has(rev)) {
      try { execFileSync("git", ["-C", fw, "cat-file", "-e", `${rev}^{commit}`], { stdio: "ignore" }); haveRev.set(rev, true); } catch { haveRev.set(rev, false); }
    }
    return haveRev.get(rev);
  };
  return (code, p) => {
    const key = `${code}:${p}`;
    if (cache.has(key)) return cache.get(key);
    let out;
    if (/^1541U/.test(code) && revs.get(code) && fs.existsSync(path.join(fw, ".git")) && hasRev(revs.get(code))) {
      try { out = execFileSync("git", ["-C", fw, "show", `${revs.get(code)}:${p}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 << 20 }); } catch { out = null; }
    } else if (code === "VICE" && fs.existsSync(path.join(vice, "src"))) {
      out = fs.existsSync(path.join(vice, p)) ? fs.readFileSync(path.join(vice, p), "utf8") : null;
    } else if (code === "BRIDGE") {
      // This repository: always present, so the ranges are checked in CI too (review cycle 5, M6).
      out = fs.existsSync(path.join(REPO, p)) && fs.statSync(path.join(REPO, p)).isFile() ? fs.readFileSync(path.join(REPO, p), "utf8") : null;
    } else if (code === "SIDSOURCE" && sidsourcePinned) {
      out = fs.existsSync(path.join(sidsourceDir, p)) ? fs.readFileSync(path.join(sidsourceDir, p), "utf8") : null;
    }
    cache.set(key, out);
    return out;
  };
}

export async function loadContext({ withUris = true, withRag = true } = {}) {
  const ragFiles = RAG_INDEXES.map((i) => path.join(REPO, "data", `embeddings_${i}.json`)).filter((f) => fs.existsSync(f));
  const ragSources = new Set(ragFiles.flatMap((f) => JSON.parse(fs.readFileSync(f, "utf8")).records.map((r) => r.sourcePath)));
  // Review cycle 7, finding 12: only tracked files are what CI checks. An untracked Markdown file is reported, not scanned,
  // and an untracked test is not counted as CI protection.
  const md = git(["ls-files", "*.md"]).filter((p) => fs.existsSync(path.join(REPO, p)));
  const untrackedMd = git(["ls-files", "--others", "--exclude-standard", "*.md"]);
  const regDir = "doc/knowledge/assertions";
  const ledgerRows = fs.existsSync(path.join(REPO, "evidence/ledger.jsonl")) ? rd("evidence/ledger.jsonl").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const missingBlobs = gitMissingObjects(ledgerRows.flatMap((r) => (r.code && typeof r.code === "object" ? Object.values(r.code) : [])));
  const ledgerCode = ledgerCodeFacts(ledgerRows);
  // Review cycle 7, finding 8: without these facts the reachability and revision checks would be skipped silently.
  const withCode = ledgerRows.some((r) => r.code && typeof r.code === "object" && Object.keys(r.code).length);
  const gitErrors = withCode ? [
    ...(missingBlobs === undefined ? ["git rev-list --objects HEAD failed, so the reachability of the ledger code blobs is not checked; run the check in a full clone with git available"] : []),
    ...(ledgerCode === undefined ? ["git cat-file failed, so the revision and case IDs of the ledger code are not checked; run the check in a full clone with git available"] : []),
  ] : [];
  const tracked = git(["ls-files", "test", "scripts/hil/knowledge"]);
  const testPaths = [...new Set(tracked)].filter((p) => (/^test\/.*\.test\.[a-z]+$/.test(p) || p.startsWith("scripts/hil/knowledge/")) && !CHECKER_FIXTURE_TESTS.has(p) && fs.existsSync(path.join(REPO, p)));
  return {
    mdFiles: Object.fromEntries(md.map((p) => [p, rd(p)])), untrackedMd,
    inventory: fs.existsSync(path.join(REPO, "doc/knowledge/inventory.tsv")) ? { path: "doc/knowledge/inventory.tsv", text: rd("doc/knowledge/inventory.tsv") } : null,
    registry: walk(regDir).filter((p) => p.endsWith(".tsv")).sort().map((p) => ({ path: p, text: rd(p) })),
    sourcesText: rd("doc/knowledge/sources.md"),
    physicalEvidenceBacklog: new Set(parseTsv(rd("doc/knowledge/physical-evidence-backlog.tsv")).rows.map(({ id }) => id)),
    physicalBaseline: physicalBaseline(),
    ledgerRows, ledgerTs: new Set(ledgerRows.map((r) => r.ts)), missingBlobs, ledgerCode, gitErrors, deviceRecords: benchRecords(), hilCaseBlobs: headCaseBlobs(),
    hilCases: new Set(walk("scripts/hil/knowledge/cases").map((p) => path.basename(p).replace(/\.[^.]+$/, ""))),
    hilCaseAssertions: new Map(walk("scripts/hil/knowledge/cases").filter((p) => p.endsWith(".mjs")).map((p) => [path.basename(p, ".mjs"), caseAssertionIds(rd(p))])),
    ciViceTests: fs.existsSync(path.join(REPO, ".github/workflows/build-and-test.yaml")) ? ciViceTestsFromWorkflow(rd(".github/workflows/build-and-test.yaml")) : undefined,
    rag: withRag ? await loadRagIndex() : null,
    packageFiles: JSON.parse(rd("package.json")).files ?? [],
    ragSources: ragFiles.length ? ragSources : undefined,
    testFiles: Object.fromEntries(testPaths.map((p) => [p, rd(p)])),
    servedUris: withUris ? await loadServedUris() : new Set(),
    servedFiles: withUris ? servedFilesCache : undefined,
    fileExists: (p) => fs.existsSync(path.join(REPO, p)),
    readSource: localSourceReader(rd("doc/knowledge/sources.md")),
    gitContains: localGitContains(),
  };
}

// ---------- CLI ----------
const FIXTURE = "test/fixtures/knowledge/rom-facts.json";

async function cmdFixtures(args) {
  const dir = findRomDir();
  if (!dir) {
    // Under KNOWLEDGE_VICE=1 (CI) the ROM images must be present, so --verify cannot pass by finding nothing.
    if (process.env.KNOWLEDGE_VICE === "1") { console.error("KNOWLEDGE_VICE=1 but the ROM images were not found (set KNOWLEDGE_ROM_DIR or run node scripts/fetch-vice-roms.mjs)"); return 1; }
    console.log("ROM images not found (set KNOWLEDGE_ROM_DIR or install VICE); the fixture cannot be regenerated and is left unchanged.");
    return 0;
  }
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
  list("Targets inferred, not observed", s.inferred.map((x) => `${x.id} (${x.targets.join(", ")})`));
  list("Inventory rows pending review", s.pendingInventory);
}

/** Contents of `file` at revision `rev`; `git show` output is not limited to execFileSync's default 1 MiB buffer. */
export function readGitFile(rev, file, cwd = REPO) {
  return execFileSync("git", ["show", `${rev}:${file}`], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 << 20 });
}

export async function main(argv) {
  const [cmd, ...args] = argv;
  if (cmd === "fixtures") return cmdFixtures(args);
  if (cmd === "ledger") {
    const bi = args.indexOf("--base");
    const base = bi >= 0 ? args[bi + 1] : "origin/main";
    const parse = (t) => t.split("\n").filter(Boolean).map((l) => JSON.parse(l));
    let baseText;
    try { baseText = readGitFile(base, "evidence/ledger.jsonl"); }
    catch (e) { console.error(`cannot read evidence/ledger.jsonl at ${base}: ${String(e.stderr ?? e.message).trim()}`); return 1; }
    const headRows = parse(rd("evidence/ledger.jsonl"));
    const errs = ledgerAppendOnly(parse(baseText), headRows);
    for (const e of errs) console.error(`evidence/ledger.jsonl: ${e}`);
    // Rows whose code a squash merge would drop: a warning on the pull request, since the remedy is the merge method.
    const headBlobs = new Set(git(["ls-tree", "-r", "HEAD"]).map((l) => l.split(/\s+/)[2]));
    const unsafe = squashUnsafeRows(parse(baseText), headRows, headBlobs);
    if (unsafe.length) {
      const msg = `${unsafe.length} new ledger row(s) ran code that is not in the head tree (first: ${unsafe[0].ts}, ${unsafe[0].files.join(", ")}); merge this pull request with a merge commit, not a squash merge, or the ledger: citations of these rows fail on main`;
      console.log(process.env.GITHUB_ACTIONS ? `::warning file=evidence/ledger.jsonl::${msg}` : `warning: ${msg}`);
    }
    console.log(errs.length ? `ledger check found ${errs.length} problem(s) against ${base}` : `evidence/ledger.jsonl only appends to ${base}`);
    return errs.length ? 1 : 0;
  }
  if (!["check", "status", "trace"].includes(cmd)) { console.error("usage: knowledge.mjs check | status [--json] [--device <host>] | trace <ID...> | fixtures [--verify] | ledger [--base <ref>]"); return 2; }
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
  // exitCode, not exit(): exit() cut a piped `status --json` at 64 KiB before stdout was flushed.
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(e); process.exitCode = 2; });
}
