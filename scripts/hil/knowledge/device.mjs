// Device access for knowledge cases: REST on an Ultimate, binary monitor on VICE. Used by run.mjs.
// Every wait is bounded; nothing here powers off, reboots through the outlet or saves to flash.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO } from "../session.mjs";
import { productTarget } from "../../knowledge.mjs";
import { idsOf } from "./verdicts.mjs";

/**
 * Address per target. Defaults are the bench devices of the maintainer; run.mjs replaces them with --host or the C64 Bridge
 * configuration before any request, and ultimateBackend refuses a device whose product is not the target.
 */
export const HOSTS = { u64: "192.168.1.13", c64u: "192.168.1.146", u2: "192.168.1.97" };

/** Empty when GET /v1/info describes a device of `target`; otherwise the reason to stop before any write. */
export function targetProductProblem(info, target) {
  const t = productTarget(info?.product);
  return t === target ? "" : `the device answers as "${info?.product ?? "no product"}" (${t ?? "unknown family"}), not ${target}; nothing was written`;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (n, w = 4) => n.toString(16).toUpperCase().padStart(w, "0");

let assemblerModule;
/**
 * The server's assembler, always from src/ (never dist/, which can be older than the source): run.mjs records the blob
 * ids of src/tools/translation/assembler.ts and its imports in every ledger row (review cycle 3, M6).
 */
async function assembler() {
  if (assemblerModule) return assemblerModule;
  const { tsImport } = await import("tsx/esm/api");
  assemblerModule = await tsImport(pathToFileURL(path.join(REPO, "src/tools/translation/assembler.ts")).href, import.meta.url);
  return assemblerModule;
}

/** Assemble with the server's assembler. A program assembled at $0801 gets a `SYS start` BASIC line when it defines `start`. */
export async function assemble(src) {
  const m = await assembler();
  const r = m.assemblyToPrgDetailed(src, { fileName: "case.asm" });
  return { prg: Buffer.from(r.prg), symbols: new Map(r.symbols) };
}

/** BASIC stub `10 SYS 2061` followed by code at $080D; prepend to a case program. */
export const BASIC_STUB = `* = $0801\n.word $080b, 10\n.byte $9e\n.text "2061"\n.byte 0, 0, 0\n`;

/** REST client of one Ultimate. Returns { status, contentType, text, json, bytes }. */
export function restClient(host, { password } = {}) {
  return async function rest(method, p, { body, headers = {}, timeoutMs = 10000 } = {}) {
    const h = { ...headers };
    if (password) h["X-Password"] = password;
    const res = await fetch(`http://${host}${p}`, { method, headers: h, body, signal: AbortSignal.timeout(timeoutMs) });
    const bytes = Buffer.from(await res.arrayBuffer());
    const contentType = res.headers.get("content-type") ?? "";
    const text = bytes.toString("latin1");
    let json;
    if (/json/.test(contentType) || /^\s*[{[]/.test(text)) { try { json = JSON.parse(text); } catch { /* not JSON */ } }
    return { status: res.status, contentType, text, json, bytes };
  };
}

/** Device backend for an Ultimate (u64, c64u, u2). */
export async function ultimateBackend(target, { host = HOSTS[target], password } = {}) {
  HOSTS[target] = host;
  const rest = restClient(host, { password });
  const info = (await rest("GET", "/v1/info")).json;
  const problem = targetProductProblem(info, target);
  if (problem) throw new Error(`${host}: ${problem}`);
  const ok = async (method, p, opts) => {
    const r = await rest(method, p, opts);
    if (r.status >= 300 || (r.json?.errors ?? []).length) throw new Error(`${method} ${p}: HTTP ${r.status} ${r.text.slice(0, 200)}`);
    return r;
  };
  const enc = encodeURIComponent;
  return {
    host, info, rest,
    async readmem(addr, len) {
      const r = await ok("GET", `/v1/machine:readmem?address=${hex(addr)}&length=${len}`, { headers: { Accept: "application/octet-stream" } });
      return r.json?.data ? Buffer.from(r.json.data, "base64") : r.bytes;
    },
    async writemem(addr, bytes) {
      await ok("POST", `/v1/machine:writemem?address=${hex(addr)}`, { body: Buffer.from(bytes), headers: { "Content-Type": "application/octet-stream" } });
    },
    async runPrg(prg) { await ok("POST", "/v1/runners:run_prg", { body: Buffer.from(prg), headers: { "Content-Type": "application/octet-stream" }, timeoutMs: 20000 }); },
    async reset() { await ok("PUT", "/v1/machine:reset"); },
    async configGet(cat, item) {
      const r = await ok("GET", `/v1/configs/${enc(cat)}/${enc(item)}`);
      const v = r.json[cat]?.[item];
      return v && typeof v === "object" ? v.current : v;
    },
    async configPut(cat, item, value) { await ok("PUT", `/v1/configs/${enc(cat)}/${enc(item)}?value=${enc(value)}`); },
    async snapshot() {
      const cats = (await ok("GET", "/v1/configs")).json.categories;
      const out = {};
      for (const c of cats) out[c] = (await ok("GET", `/v1/configs/${enc(c)}`)).json[c];
      return out;
    },
    async close() {},
  };
}

/** VICE x64sc with the binary monitor; programs are autostarted from a host file. */
export async function viceBackend({ workDir, port = 6595 }) {
  const { tsImport } = await import("tsx/esm/api");
  const proc = await tsImport(pathToFileURL(path.join(REPO, "src/vice/process.ts")).href, import.meta.url);
  const { ViceClient } = await tsImport(pathToFileURL(path.join(REPO, "src/vice/viceClient.ts")).href, import.meta.url);
  const handle = await proc.startViceProcess({ binary: process.env.VICE_BINARY ?? "/usr/local/bin/x64sc", host: "127.0.0.1", port, visible: false, warp: false, extraArgs: [] });
  const client = new ViceClient();
  await client.connect(port, "127.0.0.1");
  const ver = await client.versionInfo();
  await client.exitMonitor();
  let n = 0;
  return {
    host: "vice", info: { product: "VICE x64sc", firmware_version: ver.version, core_version: "", fpga_version: "" },
    async readmem(addr, len) { const b = await client.memGet(addr, addr + len - 1); await client.exitMonitor(); return Buffer.from(b); },
    async writemem(addr, bytes) { await client.memSet(addr, Buffer.from(bytes)); await client.exitMonitor(); },
    async runPrg(prg) {
      const f = path.join(workDir, `vice-${process.pid}-${n++}.prg`);
      fs.writeFileSync(f, prg);
      await client.autostart(f, { run: true });
      await client.exitMonitor();
    },
    async reset() { await client.reset(0); await client.exitMonitor(); },
    async configGet() { throw new Error("no configuration on VICE"); },
    async configPut() { throw new Error("no configuration on VICE"); },
    async snapshot() { return {}; },
    async close() { try { await client.quit(); } catch { /* exits */ } client.close(); await handle.stop(); },
  };
}

/** Case context: backend helpers plus observation recording and restore bookkeeping. */
export function makeContext(target, be, { workDir, artifactDir }) {
  const observed = {}, expected = {}, failures = [], changed = [], checks = [], notApplicable = [];
  // After abort() (case timeout) every device call of the case fails, so a case that keeps running cannot touch the
  // device while the runner restores and resets it or runs the next case (review cycle 2, finding 9).
  const controller = new AbortController();
  const guard = (fn) => (...a) => {
    if (controller.signal.aborted) return Promise.reject(new Error(`device access after the case ended: ${controller.signal.reason}`));
    return fn(...a);
  };
  const dev = Object.fromEntries(["readmem", "writemem", "reset", "configGet", "configPut", "runPrg", "rest"].map((k) => [k, be[k] ? guard(be[k]) : be[k]]));
  const ctx = {
    target, hw: target !== "vice", info: be.info, rest: dev.rest, sleep, workDir, artifactDir, signal: controller.signal,
    readmem: dev.readmem, writemem: dev.writemem, reset: dev.reset, configGet: dev.configGet,
    assemble,
    async runPrg(src) { const { prg } = typeof src === "string" ? await assemble(src) : { prg: src }; await dev.runPrg(prg); },
    /** Set a configuration item; the runner restores the first-seen value after the case. */
    async configSet(cat, item, value) {
      if (!changed.some((c) => c.cat === cat && c.item === item)) changed.push({ cat, item, value: await dev.configGet(cat, item) });
      await dev.configPut(cat, item, value);
    },
    /** Poll `addr` until pred(byte) holds; first poll after firstDelayMs (no bus traffic while a measurement runs). */
    async waitByte(addr, pred, { timeoutMs = 20000, firstDelayMs = 300, intervalMs = 250 } = {}) {
      const end = Date.now() + timeoutMs;
      await sleep(firstDelayMs);
      for (;;) {
        const b = (await dev.readmem(addr, 1))[0];
        if (pred(b)) return b;
        if (Date.now() > end) throw new Error(`timeout after ${timeoutMs} ms waiting at $${hex(addr)} (last $${hex(b, 2)})`);
        await sleep(intervalMs);
      }
    },
    observe(k, v) { observed[k] = v; },
    expect(k, v) { expected[k] = v; },
    /**
     * Record a documented claim against an observation; a mismatch fails the case. `ids` (string or array) names the
     * assertion IDs the check verifies; IDs written in the key ("... (REU-044)") count too. A check without an ID is a
     * precondition or cleanup check: it fails the case but gives no assertion a verdict (verdicts.mjs).
     */
    check(k, ok, detail, ids) {
      checks.push({ key: k, ids: idsOf(k, ids), ok: Boolean(ok) });
      if (!ok) failures.push(`${k}: ${detail ?? "mismatch"}`);
    },
    /** Record that assertion IDs of the case do not apply to this target, with the reason (verdict "not-applicable"). */
    notApplicable(ids, reason) { notApplicable.push({ ids: idsOf("", ids), reason }); },
    artifact(name, data) {
      fs.mkdirSync(artifactDir, { recursive: true });
      const f = path.join(artifactDir, name);
      fs.writeFileSync(f, typeof data === "string" || Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 2));
      return f;
    },
  };
  return {
    ctx, observed, expected, failures, checks, notApplicable,
    abort(reason) { controller.abort(reason); },
    async restore() {
      for (const c of changed.reverse()) await be.configPut(c.cat, c.item, c.value);
      return changed.map((c) => `${c.cat}/${c.item}=${c.value}`);
    },
  };
}
