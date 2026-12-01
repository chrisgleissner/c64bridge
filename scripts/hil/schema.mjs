// Developer helper: node scripts/hil/schema.mjs tool.op [tool.op ...]  (needs dist/ built)
// Prints required and optional arguments of an operation from the built tool schemas.
import { Session } from "./session.mjs";
const s = await new Session("vice", { viceMonitorPort: 6592 }).start();
try {
  const ops = s.operations();
  for (const k of process.argv.slice(2)) {
    const o = ops.get(k);
    if (!o) { console.log(`## ${k}: unknown`); continue; }
    console.log(`## ${k} req=${o.required}`);
    for (const [n, p] of Object.entries(o.inputSchema?.properties ?? {})) {
      if (n === "op") continue;
      const ty = p.type ?? JSON.stringify(p.anyOf ?? p.oneOf ?? "").slice(0, 70);
      console.log(`  ${n}: ${ty}${p.enum ? " " + JSON.stringify(p.enum) : ""} - ${(p.description ?? "").slice(0, 120)}`);
    }
  }
} finally { await s.close(); }
