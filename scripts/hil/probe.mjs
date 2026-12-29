// Developer helper: node scripts/hil/probe.mjs <backend> '<tool>' '<json args>' [...more pairs]
// "$D" in the arguments is replaced by ~/.c64bridge/hil/work/probe, which holds s.yaml (a composed score) and B.sid.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REPO, Session } from "./session.mjs";

const [backend, ...rest] = process.argv.slice(2);
const s = await new Session(backend, { viceMonitorPort: 6591 }).start();
const dir = path.join(os.homedir(), ".c64bridge", "hil", "work", "probe");
try {
  if (JSON.stringify(rest).includes("$D")) {
    fs.mkdirSync(dir, { recursive: true });
    await s.call("c64_sidsource", { op: "compose", style: "chiptune", seed: 7, outputPath: path.join(dir, "s.yaml"), overwrite: true });
    fs.copyFileSync(path.join(REPO, "data/sound/examples/Biosphere.sid"), path.join(dir, "B.sid"));
  }
  for (let i = 0; i < rest.length; i += 2) {
    const args = rest[i + 1].replaceAll("$D", dir);
    const r = await s.call(rest[i], JSON.parse(args));
    const d = r.data !== undefined ? JSON.stringify(r.data) : r.text;
    console.log(`> ${rest[i]} ${args}\n  ok=${r.ok} ${r.ms}ms images=${r.images?.length ?? 0} ${String(d).slice(0, Number(process.env.PROBE_WIDTH ?? 1500))}`);
  }
} finally { await s.close(); }
