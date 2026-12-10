import fs from "node:fs"; import path from "node:path"; import os from "node:os";
import { loadModules } from "../lib/ultimateAudioStream.mjs";
const m = await loadModules(["sidwave","sidwaveCompiler","audio/sidwaveFidelity","audio/generateSidwave","audio/sidwaveReference","audio/sidwaveQuality"], {preferDist:false});
const dir = fs.mkdtempSync(path.join(os.tmpdir(),"w-"));
const f = path.join(dir,"sp.sh"); fs.writeFileSync(f, `#!/bin/sh\nexec sidplayfp --delay=0 "$@"\n`, {mode:0o755});
const g = m.generateSidwave({ root: "C3", preset: "classic", style: "chiptune", seed: m.DEFAULT_MUSIC_SEED, system: "PAL" });
const parsed = m.parseSidwave(g.score); const sch = m.expectedSchedule(parsed, {});
const rs=[0,1,2].map(()=>m.renderReference(parsed, { model: "8580", pan: {}, sampleRate: 48000, sidplayfp: f, workDir: dir }));
for (const r of rs.slice(1)) { let d=0,n=0,first=-1; for (let i=0;i<r.left.length;i++){ const x=Math.abs(r.left[i]-rs[0].left[i]); if(x>0){n++; if(first<0)first=i;} d=Math.max(d,x);} console.log("len",r.left.length,rs[0].left.length,"maxdiff",d,"ndiff",n,"first",first); }
for (const r of rs) { const q=m.analyseQuality({ signal: r, schedule: sch, doc: parsed, offsetSeconds: 0 }); console.log(q.checks.tonalBalance.metrics.medianCentroidHz, q.checks.dynamics.metrics.crestDb, q.checks.dynamics.metrics.loudnessRangeDb); }
fs.rmSync(dir,{recursive:true});
