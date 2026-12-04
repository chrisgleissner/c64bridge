#!/usr/bin/env node
// Hardware-in-the-loop release gate for c64bridge.
//
//   node scripts/hil/run.mjs [--backends vice,u64,c64u,u2] [--only tool.op,...] [--run N] [--coverage-only]
//
// Starts the built server (dist/) over stdio once per backend, enumerates tools/list with per-operation
// schemas (C64BRIDGE_VERBOSE_SCHEMA=1) and requires that every tool.op has a case in scripts/hil/cases/
// for each backend, or a reasoned skip. An operation without a case fails the run. Operations that
// c64://platform/status lists as unsupported on a backend are skipped automatically.
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { BACKENDS, HIL_HOME, REPO, Session, USED_ARGS, WORK_ROOT, parseCompat } from "./session.mjs";
import * as lib from "./lib.mjs";
import { writeReport } from "./report.mjs";
import { checkU2Rig, enterU2Rig, leaveU2Rig } from "./u2rig.mjs";
import { ultimateBackend } from "./knowledge/device.mjs";

const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : def; };
const backends = opt("backends", "vice,u64,c64u,u2").split(",");
const only = opt("only", "")?.split(",").filter(Boolean);
const runNo = opt("run", "1");
const coverageOnly = argv.includes("--coverage-only");
const noRetry = argv.includes("--no-retry");
const VICE_PORT = Number(opt("vice-port", "6590"));
const HW = new Set(["u64", "c64u", "u2"]);

async function loadCases() {
  const dir = path.join(path.dirname(new URL(import.meta.url).pathname), "cases");
  const all = {};
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".mjs")).sort()) {
    const mod = await import(pathToFileURL(path.join(dir, f)).href);
    for (const [k, v] of Object.entries(mod.default)) {
      if (all[k]) throw new Error(`duplicate case ${k} in ${f}`);
      all[k] = { ...v, file: f };
    }
  }
  return all;
}

/** A case may declare weak: "reason" (all backends) or weak: { hw|u2|vice|...: "reason" }. */
const weakReason = (c, backend) => (typeof c.weak === "string" ? c.weak : c.weak ? skipReason({ skip: c.weak }, backend) : undefined);
const isViceBackend = (b) => b === "vice";

function skipReason(c, backend) {
  const s = c.skip;
  if (!s) return undefined;
  return s[backend] ?? (HW.has(backend) ? s.hw : undefined) ?? s["*"];
}

function withTimeout(p, ms, label) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`case timeout after ${ms} ms (${label})`)), ms); })]).finally(() => clearTimeout(t));
}

async function runBackend(backend, cases, report) {
  const res = (report.backends[backend] = { label: BACKENDS[backend].label, results: {}, notes: [] });
  const started = Date.now();
  const session = await new Session(backend, { viceMonitorPort: VICE_PORT }).start();
  // Rig prerequisite for the U2 (it sits in the C64U's cartridge port): with "Cartridge Preference" = Auto the C64U is reported
  // to keep the internal bus, so that the U2's DMA load fails (TOOL-009, reported in PR 261, not verified: this harness has no
  // run with Auto). u2rig.mjs sets it to External at runtime (not saved to flash) and puts it back afterwards.
  let rig;
  try {
    if (backend === "u2") {
      const host = await new Session("c64u", { viceMonitorPort: VICE_PORT + 5 }).start();
      const snap = path.join(HIL_HOME, "snapshots", `c64u-run${runNo}-u2rig.json`);
      fs.mkdirSync(path.dirname(snap), { recursive: true });
      const must = async (args) => { const r = await host.call("c64_config", args); if (!r.ok) throw new Error(r.text.slice(0, 200)); return r; };
      const adapter = {
        async get(category, item) { const g = await must({ op: "get", category, item }); return g.data?.value?.[category]?.[item]?.current ?? g.data?.value?.[item]?.current; },
        async set(category, item, value) { await must({ op: "set", category, item, value }); },
        async snapshot() { await must({ op: "snapshot", path: snap }); return snap; },
        async diff(p) {
          const d = await must({ op: "diff", path: p });
          if (!d.data?.diff || typeof d.data.diff !== "object") throw new Error(`no diff in ${JSON.stringify(d.data ?? d.text).slice(0, 200)}`);
          return [...Object.entries(d.data.diff).map(([k, v]) => `${k}: ${JSON.stringify(v)}`), ...(d.data.unreadableCategories ?? []).map((c) => `${c}: unreadable`)];
        },
      };
      try {
        const state = await enterU2Rig(adapter);
        rig = { host, adapter, state };
        if (state.setError) throw new Error(`U2 rig: could not set Cartridge Preference to External on the C64U: ${state.setError}`);
        const cartridge = await ultimateBackend("u2", { host: BACKENDS.u2.host, password: process.env.U2_PASSWORD });
        try { await checkU2Rig(cartridge, { workDir: WORK_ROOT, artifactDir: HIL_HOME }); }
        finally { await cartridge.close(); }
        res.notes.push(`U2 rig: C64U Cartridge Preference External for this run (was ${state.original}); restored at the end`);
      } catch (e) {
        res.notes.push(`U2 rig: ${e.message}`);
        res.results["(harness).u2-rig-preflight"] = { status: "fail", kind: "case", detail: `U2 rig not set up: ${e.message}`.slice(0, 400) };
        if (!rig) await host.close();
        return;
      }
    }
    const ops = session.operations();
    // Every argument of every operation this backend supports, for the argument coverage check of the gate.
    res.allArgs = [];
    const status = await session.resource("c64://platform/status");
    const compat = parseCompat(status);
    const prof = BACKENDS[backend].profile;
    const unsupported = compat[prof] ?? { tools: [], ops: [] };
    res.platformStatus = status.split("\n").filter((l) => l.startsWith("Current platform") || l.startsWith("Access mode")).join(" ");

    const work = path.join(WORK_ROOT, backend);
    fs.rmSync(work, { recursive: true, force: true });
    fs.mkdirSync(work, { recursive: true });

    const queue = [];
    for (const [key, op] of ops) {
      if (only?.length && !only.some((o) => key === o || key.startsWith(o + "."))) continue;
      const c = cases[key];
      const unsup = unsupported.tools.includes(op.tool) ? `tool ${op.tool} unsupported on ${prof} per c64://platform/status` : unsupported.ops.includes(key) ? `unsupported on ${prof} per c64://platform/status` : undefined;
      if (!unsup) for (const a of Object.keys(op.inputSchema?.properties ?? {})) if (a !== "op") res.allArgs.push(`${key}.${a}`);
      if (!c) {
        if (unsup) res.results[key] = { status: "skip", reason: unsup, auto: true };
        else res.results[key] = { status: "fail", kind: "uncovered", detail: "no HIL case or skip for this operation" };
        continue;
      }
      const sr = skipReason(c, backend);
      if (sr) { res.results[key] = { status: "skip", reason: sr }; continue; }
      if (unsup && !c.runUnsupported) { res.results[key] = { status: "skip", reason: unsup, auto: true }; continue; }
      queue.push([key, c]);
    }
    // Extra cases ("(group) name") are not tied to an operation; they run on the backends they name.
    for (const [key, c] of Object.entries(cases)) {
      if (!key.startsWith("(") || (only?.length && !only.some((o) => key === o || key.startsWith(o)))) continue;
      const sr = skipReason(c, backend);
      if (sr) res.results[key] = { status: "skip", reason: sr }; else queue.push([key, c]);
    }
    for (const key of Object.keys(cases)) if (!key.startsWith("(") && !ops.has(key) && !only?.length) res.notes.push(`stale case ${key}: operation no longer exists`);
    if (coverageOnly) return;

    const shared = {};
    const ctx = makeCtx(session, backend, work, shared);
    await ctx.setup();
    const startSnap = path.join(HIL_HOME, "snapshots", `${backend}-run${runNo}-start.json`);
    fs.mkdirSync(path.dirname(startSnap), { recursive: true });
    const snapRes = await session.call("c64_config", { op: "snapshot", path: startSnap });
    if (!snapRes.ok) res.notes.push(`start snapshot failed: ${snapRes.text.slice(0, 200)}`);
    // Preflight: can the device REST API start a PRG at all? Cases that need it are reported as blocked, with the evidence, when it cannot.
    if (!isViceBackend(backend) && queue.some(([, c]) => c.needsRunner)) {
      const tiny = path.join(work, "preflight.prg");
      fs.writeFileSync(tiny, Buffer.from([1, 8, 11, 8, 10, 0, 0x9e, 0x32, 0x30, 0x36, 0x31, 0, 0, 0, 0x60]));
      const pr = await session.call("c64_program", { op: "run_prg", path: tiny, location: "host" }, { timeoutMs: 60000 });
      if (!pr.ok) {
        ctx.runnerBroken = pr.text.slice(0, 300);
        res.notes.push(`PRG runner preflight failed (direct REST POST /v1/runners:run_prg also fails when tried with curl): ${ctx.runnerBroken}`);
      }
    }
    queue.sort((a, b) => Number(!!a[1].last) - Number(!!b[1].last));
    for (const [key, c] of queue) {
      const t0 = Date.now();
      process.stderr.write(`[${backend}] ${key} ... `);
      if (c.needsRunner && ctx.runnerBroken) {
        res.results[key] = { status: "blocked", reason: `the device REST API cannot start a PRG: ${ctx.runnerBroken}` };
        process.stderr.write("blocked (PRG runner unavailable)\n");
        continue;
      }
      let firstFailure;
      for (let attempt = 1; attempt <= (noRetry ? 1 : 2); attempt++) {
        try {
          ctx.key = key;
          if (!c.noReset) await ctx.fresh();
          await withTimeout(c.run(ctx), c.timeoutMs ?? 120000, key);
          res.results[key] = { status: "pass", ms: Date.now() - t0, ...(weakReason(c, backend) ? { weak: weakReason(c, backend) } : {}), ...(firstFailure ? { flaky: true, firstFailure } : {}) };
          process.stderr.write(`${firstFailure ? "pass on retry (FLAKY)" : "pass"} (${Date.now() - t0} ms)\n`);
          break;
        } catch (e) {
          const detail = String(e?.stack ?? e).split("\n").slice(0, 8).join("\n").slice(0, 1800) + `\n--- server stderr tail ---\n${session.stderrTail?.slice(-4).join("").slice(-500)}`;
          process.stderr.write(`FAIL${attempt === 1 && !noRetry ? " (retrying)" : ""} ${String(e?.message ?? e).split("\n")[0].slice(0, 200)}\n`);
          firstFailure ??= detail;
          if (backend !== "vice" && /timeout of \d+ms exceeded|unreachable/i.test(String(e?.message))) ctx.notes.push(`${key}: REST stall during the case (${String(e.message).slice(0, 80)}); ${stallDiagnosis(BACKENDS[backend].host)}`);
          if (attempt === (noRetry ? 1 : 2)) res.results[key] = { status: "fail", kind: e?.productBug ? "product" : "case", ms: Date.now() - t0, detail };
          await ctx.recover().catch(() => {});
        }
      }
    }
    res.notes.push(...ctx.notes);
    if (snapRes.ok && !only?.length) {
      // Restore the configuration taken before the run and require an empty diff.
      const t0 = Date.now();
      try {
        await ctx.fresh().catch(() => {});
        await ctx.must("c64_config", { op: "restore", path: startSnap });
        const d = await ctx.must("c64_config", { op: "diff", path: startSnap });
        lib.assert.deepEqual(d.val.diff, {}, "configuration differs after restore");
        res.results["(harness).config-restore"] = { status: "pass", ms: Date.now() - t0 };
      } catch (e) { res.results["(harness).config-restore"] = { status: "fail", kind: "case", detail: String(e.message).slice(0, 800) }; }
    }
    await ctx.teardown().catch((e) => res.notes.push(`teardown: ${e.message}`));
  } finally {
    if (rig) {
      const left = await leaveU2Rig(rig.adapter, rig.state);
      res.results["(harness).u2-rig-restore"] = left.clean ? { status: "pass" } : { status: "fail", kind: "case", detail: `C64U Cartridge Preference not restored to ${rig.state.original}: ${[...left.problems, ...left.diff].join("; ").slice(0, 400)}` };
      await rig.host.close();
    }
    res.usedArgs = [...USED_ARGS];
    res.ms = Date.now() - started;
    res.serverStderrTail = session.stderrTail?.slice(-5).join("").slice(-800);
    await session.close();
  }
}

/** Remove a harness-owned device folder (only paths containing "_hil-c64bridge") through FTP, recursively. */
function ftpRemoveTree(host, dir) {
  if (!dir || !dir.includes("_hil-c64bridge")) throw new Error(`refusing to remove ${dir}`);
  const curl = (args) => { try { return execFileSync("curl", ["-s", "-m", "15", ...args], { encoding: "utf8" }); } catch { return ""; } };
  const walk = (d) => {
    const listing = curl([`ftp://${host}${d}/`]);
    for (const line of listing.split("\n").map((l) => l.trim()).filter(Boolean)) {
      const m = line.match(/^(\S)\S+\s+\d+\s+\S+\s+\S+\s+\d+\s+\w+\s+\d+\s+\S+\s+(.+)$/);
      if (!m) continue;
      const [, kind, name] = m;
      if (name === "." || name === "..") continue;
      if (kind === "d") { walk(`${d}/${name}`); curl([`ftp://${host}${d}/`, "-Q", `RMD ${d}/${name}`]); } else curl([`ftp://${host}${d}/`, "-Q", `DELE ${d}/${name}`]);
    }
  };
  walk(dir);
  const parent = dir.slice(0, dir.lastIndexOf("/")) || "/";
  curl([`ftp://${host}${parent}/`, "-Q", `RMD ${dir}`]);
}

/** State at a stall: is the host reachable by ping, and how long until the REST API answers again. */
function stallDiagnosis(host) {
  const t0 = Date.now();
  let ping = "?";
  try { execFileSync("ping", ["-c", "1", "-W", "1", host], { stdio: "ignore" }); ping = "ping ok"; } catch { ping = "ping lost"; }
  let back = null;
  for (let k = 0; k < 60 && back === null; k++) {
    try { execFileSync("curl", ["-s", "-m", "3", "-o", "/dev/null", "--fail", `http://${host}/v1/version`], { stdio: "ignore" }); back = Date.now() - t0; } catch { /* still down */ }
  }
  return `${ping}; REST answered again after ${back === null ? ">60 s" : back + " ms"}`;
}

function makeCtx(session, backend, work, shared) {
  const isVice = backend === "vice";
  const ctx = {
    backend, isVice, isHw: !isVice, isU2: backend === "u2", session, Session, work, shared, lib, ...lib,
    key: "",
    notes: [],
    call: (tool, args, o) => session.call(tool, args, o),
    /** Call and require success; returns the unwrapped data (or text). */
    async must(tool, args, o) {
      const r = await session.call(tool, args, o);
      if (!r.ok) throw new Error(`${tool}.${args.op} failed: ${String(r.error).slice(0, 500)}  [args ${JSON.stringify(args).slice(0, 160)}]`);
      r.val = r.data ?? r.text;
      return r;
    },
    /** Call and require an error whose text matches. */
    async mustFail(tool, args, pattern) {
      const r = await session.call(tool, args);
      lib.assert.ok(!r.ok, `${tool} ${JSON.stringify(args).slice(0, 120)} was expected to fail but succeeded: ${r.text.slice(0, 200)}`);
      if (pattern) lib.assert.match(r.text, pattern);
      return r;
    },
    product(msg) { const e = new Error(msg); e.productBug = true; return e; },
    async fresh() {
      await session.call("c64_system", { op: "resume" }).catch(() => {});
      let r = await session.call("c64_system", { op: "reset", waitForReady: true, readyTimeoutMs: 30000 });
      // The client stops sending for a few seconds after a request got no answer; wait and try again before giving up.
      for (let k = 0; k < 4 && !r.ok && /unreachable|no response|monitor socket is not connected/i.test(r.text); k++) {
        ctx.notes.push(`${ctx.key}: device unreachable before the case (attempt ${k + 1}): ${r.text.slice(0, 120)}; ${BACKENDS[backend].host ? stallDiagnosis(BACKENDS[backend].host) : ""}`);
        await new Promise((res) => setTimeout(res, 8000));
        r = await session.call("c64_system", { op: "reset", waitForReady: true, readyTimeoutMs: 30000 });
      }
      if (!r.ok) throw new Error(`fresh(): reset failed: ${r.text.slice(0, 300)}`);
      const w = await session.call("c64_memory", { op: "wait_for_text", pattern: "READY.", timeoutMs: 20000 });
      if (!w.ok) {
        // A cartridge started earlier can survive a soft reset (and, on the C64U 1.2.1, a reboot); starting a PRG detaches it.
        const rb = await session.call("c64_system", { op: "reboot", waitForReady: true, readyTimeoutMs: 30000 }, { timeoutMs: 90000 });
        let w2 = await session.call("c64_memory", { op: "wait_for_text", pattern: "READY.", timeoutMs: 10000 });
        if ((!rb.ok || !w2.ok) && !isVice) {
          const tiny = path.join(work, "recover.prg");
          fs.writeFileSync(tiny, Buffer.from([1, 8, 11, 8, 10, 0, 0x9e, 0x32, 0x30, 0x36, 0x31, 0, 0, 0, 0x60]));
          await session.call("c64_program", { op: "run_prg", path: tiny, location: "host" }, { timeoutMs: 60000 });
          w2 = await session.call("c64_memory", { op: "wait_for_text", pattern: "READY.", timeoutMs: 10000 });
          if (w2.ok) ctx.notes.push(`${ctx.key}: reset and reboot left no READY. prompt; starting a PRG recovered it`);
        }
        if (!w2.ok) throw new Error(`fresh(): no READY. after reset, reboot or PRG start: ${w.text.slice(0, 200)}`);
        ctx.notes.push(`${ctx.key}: reset left no READY. prompt, reboot recovered`);
      }
    },
    /** Device folder owned by the harness (hardware only); removed again at teardown. */
    deviceDir: backend === "u2" ? "/USB0/_hil-c64bridge" : backend === "vice" ? undefined : "/USB2/_hil-c64bridge",
    deviceHost: BACKENDS[backend].host,
    /** Put a PRG where run_prg/load_prg find it with the default location: a host file on VICE, an uploaded file on hardware. */
    async deploy(name, buf) {
      const host = path.join(work, name);
      fs.writeFileSync(host, buf);
      if (isVice) return host;
      await ctx.must("c64_disk", { op: "upload", inputPath: host, path: ctx.deviceDir, overwrite: true });
      return `${ctx.deviceDir}/${name}`;
    },
    /** Start a trivial PRG: brings BASIC back after a cartridge or an Ultimate player runner (they survive reset and, on the C64U 1.2.1, reboot). */
    async detach() {
      const tiny = path.join(work, "detach.prg");
      fs.writeFileSync(tiny, Buffer.from([1, 8, 11, 8, 10, 0, 0x9e, 0x32, 0x30, 0x36, 0x31, 0, 0, 0, 0x60]));
      await ctx.must("c64_program", { op: "run_prg", path: tiny, location: "host" }, { timeoutMs: 60000 });
      await ctx.must("c64_memory", { op: "wait_for_text", pattern: "READY.", timeoutMs: 15000 });
    },
    async setup() { if (!isVice) ftpRemoveTree(ctx.deviceHost, ctx.deviceDir); },
    async recover() {
      await session.call("c64_system", { op: "stop_all_tasks" }).catch(() => {});
      await session.call("c64_system", { op: "resume" }).catch(() => {});
    },
    async teardown() {
      await session.call("c64_system", { op: "stop_all_tasks" }).catch(() => {});
      if (!isVice) ftpRemoveTree(ctx.deviceHost, ctx.deviceDir);
    },
  };
  return ctx;
}

async function main() {
  const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO }).toString().trim();
  const report = { startedAt: new Date().toISOString(), commit, runNo, backends: {} };
  const cases = await loadCases();
  for (const b of backends) {
    if (!BACKENDS[b]) throw new Error(`unknown backend ${b}`);
    try { await runBackend(b, cases, report); } catch (e) {
      report.backends[b] ??= { results: {}, notes: [] };
      report.backends[b].notes.push(`backend run aborted: ${e.stack}`);
      report.backends[b].aborted = true;
    }
  }
  const partial = opt("partial", "");
  if (partial) fs.writeFileSync(partial, JSON.stringify(report));
  const base = partial ? partial : writeReport(report);
  let fail = 0, pass = 0, skip = 0;
  for (const b of Object.values(report.backends)) {
    if (b.aborted) fail++;
    for (const r of Object.values(b.results)) { if (r.status === "fail") fail++; else if (r.status === "pass") pass++; else skip++; }
  }
  console.log(`HIL run ${runNo}: pass=${pass} fail=${fail} skip=${skip}  report=${base}.md`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
