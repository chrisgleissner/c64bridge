// Stress check for c64_vice snapshot_save/snapshot_restore on VICE alone:
//   node scripts/hil/stress-snapshot.mjs [same|fresh] [iterations]
// "same" reuses one server and VICE instance, "fresh" starts a new server per iteration.
import fs from "node:fs";
import path from "node:path";
import { Session, WORK_ROOT } from "./session.mjs";

const mode = process.argv[2] ?? "same";
const N = Number(process.argv[3] ?? 30);
const fails = [];
let s = await new Session("vice", { viceMonitorPort: 6620 }).start();
fs.mkdirSync(WORK_ROOT, { recursive: true });
const f = path.join(WORK_ROOT, "stress.vsf");
const prep = async () => {
  // As in the full harness run: a machine profile with an REU was applied and restored earlier in the session, and every case starts from a reset.
  const snap = path.join(WORK_ROOT, "stress-cfg.json");
  await s.call("c64_config", { op: "snapshot", path: snap, overwrite: true });
  const p = await s.call("c64_config", { op: "apply_profile", machine: { videoStandard: "PAL", reu: { sizeMb: 2 } } });
  await s.call("c64_config", { op: "restore", path: p.data?.snapshotPath ?? snap });
  await s.call("c64_vice", { op: "resource_set", name: "SoundVolume", value: 55 });
};
if (process.env.PROFILE) await prep();
for (let i = 1; i <= N; i++) {
  if (process.env.RESET) await s.call("c64_system", { op: "reset", waitForReady: true, readyTimeoutMs: 20000 });
  if (mode === "fresh" && i > 1) { await s.close(); s = await new Session("vice", { viceMonitorPort: 6620 }).start(); }
  const w = (a, b) => s.call("c64_memory", { op: "write", address: a, bytes: b });
  await w("$C000", "12 34 56");
  const sv = await s.call("c64_vice", { op: "snapshot_save", path: f }, { timeoutMs: 60000 });
  await w("$C000", "FF FF FF");
  const r = await s.call("c64_vice", { op: "snapshot_restore", path: f }, { timeoutMs: 60000 });
  const rd = await s.call("c64_memory", { op: "read", address: "$C000", length: 3 });
  const ok = sv.ok && r.ok && /123456/.test(rd.text);
  if (!ok) fails.push({ i, save: sv.ok ? "ok" : sv.text.slice(0, 200), restore: r.ok ? "ok" : r.text.slice(0, 250), read: rd.text.slice(0, 100), size: fs.existsSync(f) ? fs.statSync(f).size : null, stderr: s.stderrTail.slice(-3).join("").slice(-400) });
  process.stdout.write(ok ? "." : "F");
}
await s.close();
console.log(`\n${mode}: ${N - fails.length}/${N} ok`);
for (const x of fails) console.log(JSON.stringify(x));
process.exit(fails.length ? 1 : 0);
