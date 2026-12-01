#!/usr/bin/env node
// Release gate driver: N consecutive full runs (default 3). Each run starts one harness process per device
// group in parallel (VICE; U64; C64U then U2, which share one machine and must not run concurrently),
// merges the partial reports, writes one JSON and markdown report per run and stops at the first failing run.
//
//   node scripts/hil/gate.mjs [--runs 3] [--backends vice,u64,c64u,u2] [--keep-going] [--allow-blocked]
// Blocked cases (the device cannot run them) count as failures unless --allow-blocked is given.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HIL_HOME } from "./session.mjs";
import { writeReport } from "./report.mjs";

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const runs = Number(opt("runs", "3"));
const wanted = opt("backends", "vice,u64,c64u,u2").split(",");
const keepGoing = argv.includes("--keep-going");
const here = path.dirname(fileURLToPath(import.meta.url));

// c64u and u2 share one machine: one process, sequential.
const groups = [["vice"], ["u64"], ["c64u", "u2"]].map((g) => g.filter((b) => wanted.includes(b))).filter((g) => g.length);

function runGroup(group, runNo, file, vicePort) {
  return new Promise((resolve) => {
    const p = spawn("node", [path.join(here, "run.mjs"), "--backends", group.join(","), "--run", String(runNo), "--partial", file, "--vice-port", String(vicePort)], { stdio: ["ignore", "inherit", "pipe"] });
    const log = fs.createWriteStream(path.join(HIL_HOME, "reports", `run${runNo}-${group.join("+")}.log`));
    p.stderr.on("data", (d) => log.write(d));
    p.on("exit", (code) => { log.end(); resolve(code); });
  });
}

let allOk = true;
for (let n = 1; n <= runs; n++) {
  fs.mkdirSync(path.join(HIL_HOME, "reports"), { recursive: true });
  const parts = groups.map((g, i) => ({ g, file: path.join(HIL_HOME, "reports", `.partial-${n}-${i}.json`), port: 6590 + i * 10 }));
  await Promise.all(parts.map((p) => runGroup(p.g, n, p.file, p.port)));
  const merged = { startedAt: new Date().toISOString(), runNo: n, commit: "", backends: {} };
  for (const p of parts) {
    try {
      const r = JSON.parse(fs.readFileSync(p.file, "utf8"));
      merged.commit = r.commit;
      Object.assign(merged.backends, r.backends);
      fs.rmSync(p.file);
    } catch (e) { merged.backends[p.g.join("+")] = { results: {}, notes: [`no partial report: ${e.message}`], aborted: true }; }
  }
  const base = writeReport(merged);
  let fail = 0, pass = 0, skip = 0, flaky = 0, blocked = 0;
  for (const b of Object.values(merged.backends)) { if (b.aborted) fail++; for (const r of Object.values(b.results)) { if (r.flaky) flaky++; r.status === "fail" ? fail++ : r.status === "pass" ? pass++ : r.status === "blocked" ? blocked++ : skip++; } }
  console.log(`run ${n}/${runs}: pass=${pass} fail=${fail} skip=${skip} flaky=${flaky} blocked=${blocked}  ${base}.md`);
  if (blocked && !argv.includes("--allow-blocked")) fail += blocked;
  if (fail) { allOk = false; if (!keepGoing) break; }
}
console.log(allOk ? `GATE PASSED: ${runs} consecutive clean runs` : "GATE FAILED");
process.exit(allOk ? 0 : 1);
