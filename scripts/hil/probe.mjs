// Developer helper: node scripts/hil/probe.mjs <backend> '<tool>' '<json args>' [...more pairs]
import { Session } from "./session.mjs";
const [backend, ...rest] = process.argv.slice(2);
const s = await new Session(backend, { viceMonitorPort: 6591 }).start();
try {
  for (let i = 0; i < rest.length; i += 2) {
    const r = await s.call(rest[i], JSON.parse(rest[i + 1]));
    const d = r.data !== undefined ? JSON.stringify(r.data) : r.text;
    console.log(`> ${rest[i]} ${rest[i + 1]}\n  ok=${r.ok} ${r.ms}ms images=${r.images?.length ?? 0} ${String(d).slice(0, 1500)}`);
  }
} finally { await s.close(); }
