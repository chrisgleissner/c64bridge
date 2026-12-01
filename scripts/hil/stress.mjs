// Measurement helper for intermittent failures:
//   node scripts/hil/stress.mjs border <vice|u64|c64u> [n]      profile_border framesSeen distribution
//   node scripts/hil/stress.mjs crt <c64u|u64> [n]              run_crt then a detach run_prg, with timings
//   node scripts/hil/stress.mjs findpaths <u2|c64u|u64> [n]     find_paths timings on the harness folder
//   node scripts/hil/stress.mjs multi [n]                       VICE write/read after select in a c64u+vice session
import fs from "node:fs";
import path from "node:path";
import { Session, WORK_ROOT } from "./session.mjs";
import { makeCrt } from "./cases/02-program.mjs";

const [kind, a1, a2] = process.argv.slice(2);
const hist = (arr) => Object.entries(arr.reduce((m, v) => ((m[v] = (m[v] ?? 0) + 1), m), {})).map(([k, n]) => `${k}x${n}`).join(" ");
const stats = (xs) => { const s = [...xs].sort((a, b) => a - b); return `min ${s[0]} median ${s[Math.floor(s.length / 2)]} p90 ${s[Math.floor(s.length * 0.9)]} max ${s.at(-1)}`; };
fs.mkdirSync(WORK_ROOT, { recursive: true });

if (kind === "border") {
  const n = Number(a2 ?? 25);
  const s = await new Session(a1, { viceMonitorPort: 6650 }).start();
  const prog = `*=$C000\nloop: lda $D012\n cmp #$80\n bne loop\n lda #2\n sta $D020\n ldx #40\nw1: dex\n bne w1\n lda #5\n sta $D020\n ldx #20\nw2: dex\n bne w2\n lda #0\n sta $D020\n jmp loop\n`;
  await s.call("c64_system", { op: "reset", waitForReady: true });
  const r0 = await s.call("c64_program", { op: "upload_run_asm", program: prog });
  console.log("upload", r0.ok);
  await new Promise((r) => setTimeout(r, 500));
  const seen = [], cap = [], lost = [], split = [];
  for (let i = 0; i < n; i++) {
    const r = await s.call("c64_debug", { op: "profile_border", markers: [{ name: "long", color: 2 }, { name: "short", color: 5 }], idleColor: 0, frames: 20 }, { timeoutMs: 120000 });
    if (!r.ok) { console.log("call failed", r.text.slice(0, 200)); continue; }
    seen.push(r.data.markers[0].framesSeen); cap.push(r.data.framesCaptured); lost.push(r.data.framesLost); split.push(r.data.markers[0].splitFrames);
  }
  console.log(`${a1}: long.framesSeen ${hist(seen)} | framesCaptured ${hist(cap)} | framesLost ${hist(lost)} | splitFrames ${hist(split)}`);
  await s.close();
} else if (kind === "crt") {
  const n = Number(a2 ?? 10);
  const s = await new Session(a1).start();
  const crt = path.join(WORK_ROOT, "stress.crt"); fs.writeFileSync(crt, makeCrt());
  const tiny = path.join(WORK_ROOT, "stress.prg"); fs.writeFileSync(tiny, Buffer.from([1, 8, 11, 8, 10, 0, 0x9e, 0x32, 0x30, 0x36, 0x31, 0, 0, 0, 0x60]));
  const tCrt = [], tDet = [], fails = [];
  for (let i = 0; i < n; i++) {
    await s.call("c64_system", { op: "reset", waitForReady: true, readyTimeoutMs: 30000 });
    const a = await s.call("c64_program", { op: "run_crt", path: crt, location: "host" }, { timeoutMs: 90000 });
    tCrt.push(a.ms);
    await new Promise((r) => setTimeout(r, 2500));
    const b = await s.call("c64_program", { op: "run_prg", path: tiny, location: "host" }, { timeoutMs: 90000 });
    tDet.push(b.ms);
    if (!a.ok || !b.ok) fails.push(`${i}: crt ${a.ok ? "ok" : a.text.slice(0, 80)} | detach ${b.ok ? "ok" : b.text.slice(0, 80)}`);
  }
  console.log(`${a1}: run_crt ms ${stats(tCrt)} | detach run_prg ms ${stats(tDet)} | failures ${fails.length}`);
  fails.forEach((f) => console.log("  ", f));
  await s.close();
} else if (kind === "findpaths") {
  const n = Number(a2 ?? 20);
  const s = await new Session(a1).start();
  const dir = a1 === "u2" ? "/USB0/_hil-c64bridge" : "/USB2/_hil-c64bridge";
  const f = path.join(WORK_ROOT, "keep.txt"); fs.writeFileSync(f, "x\n");
  await s.call("c64_disk", { op: "upload", inputPath: f, path: dir, overwrite: true });
  const t = [], fails = [];
  for (const root of [dir, dir.split("/").slice(0, 2).join("/")]) {
    const ts = [];
    for (let i = 0; i < n; i++) {
      const r = await s.call("c64_disk", { op: "find_paths", root, nameContains: "keep", maxResults: 5 }, { timeoutMs: 60000 });
      ts.push(r.ms); if (!r.ok) fails.push(`${root} ${i}: ${r.text.slice(0, 100)}`);
    }
    console.log(`${a1} find_paths root ${root}: ms ${stats(ts)} (>=8000ms: ${ts.filter((x) => x >= 8000).length})`);
  }
  fails.forEach((x) => console.log("  fail", x));
  await s.close();
} else if (kind === "multi") {
  const n = Number(a1 ?? 10);
  const res = [];
  for (let i = 0; i < n; i++) {
    const s = await new Session("multi", { viceMonitorPort: 6660 }).start();
    await s.call("c64_select_backend", { op: "select", backend: "vice" }, { timeoutMs: 90000 });
    const w = await s.call("c64_memory", { op: "write", address: "$C7F0", bytes: "AB CD" });
    const r1 = await s.call("c64_memory", { op: "read", address: "$C7F0", length: 2 });
    await new Promise((r) => setTimeout(r, 1500));
    const r2 = await s.call("c64_memory", { op: "read", address: "$C7F0", length: 2 });
    res.push(`${w.ok ? "w" : "W!"}:${r1.data?.hexData}/${r2.data?.hexData}`);
    await s.close();
  }
  console.log("write ok : read right after / 1.5 s later ->", hist(res));
}
