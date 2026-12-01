import fs from "node:fs";
import path from "node:path";
import { HIL_HOME } from "./session.mjs";

export function writeReport(report) {
  const runNo = report.runNo;
  const dir = path.join(HIL_HOME, "reports");
  fs.mkdirSync(dir, { recursive: true });
  const stamp = report.startedAt.replace(/[:.]/g, "-");
  const base = path.join(dir, `hil-run${runNo}-${stamp}`);
  fs.writeFileSync(`${base}.json`, JSON.stringify(report, null, 1));
  const keys = [...new Set(Object.values(report.backends).flatMap((b) => Object.keys(b.results)))].sort();
  const bs = Object.keys(report.backends);
  const sym = { pass: "PASS", fail: "FAIL", skip: "skip", blocked: "BLOCKED" };
  let md = `# HIL run ${runNo}  ${report.startedAt}\n\ncommit ${report.commit}\n\n`;
  md += `| backend | pass | fail | blocked | skip | uncovered |\n|---|---|---|---|---|---|\n`;
  for (const b of bs) {
    const r = Object.values(report.backends[b].results);
    md += `| ${b} | ${r.filter((x) => x.status === "pass").length} | ${r.filter((x) => x.status === "fail").length} | ${r.filter((x) => x.status === "blocked").length} | ${r.filter((x) => x.status === "skip").length} | ${r.filter((x) => x.kind === "uncovered").length} |\n`;
  }
  md += `\n## Matrix\n\n| op | ${bs.join(" | ")} |\n|---|${bs.map(() => "---").join("|")}|\n`;
  for (const k of keys) md += `| ${k} | ${bs.map((b) => { const x = report.backends[b].results[k]; return x ? sym[x.status] + (x.flaky ? "(flaky)" : "") + (x.ms ? ` ${x.ms}ms` : "") : "-"; }).join(" | ")} |\n`;
  if (report.argCoverage) md += `\n## Argument coverage\n\n${report.argCoverage.total} arguments, ${report.argCoverage.unexercised} not passed by any case (baseline), ${report.argCoverage.newlyUnexercised.length} new without a case${report.argCoverage.newlyUnexercised.length ? ": " + report.argCoverage.newlyUnexercised.join(", ") : ""}.\n`;
  md += `\n## Flaky (failed once, passed on retry)\n`;
  for (const b of bs) for (const [k, x] of Object.entries(report.backends[b].results)) if (x.flaky) md += `\n### ${b} ${k}\n\n\`\`\`\n${x.firstFailure}\n\`\`\`\n`;
  md += `\n## Passed with a weak assertion\n\n`;
  for (const b of bs) for (const [k, x] of Object.entries(report.backends[b].results)) if (x.weak) md += `- ${b} ${k}: ${x.weak}\n`;
  md += `\n## Failures\n`;
  for (const b of bs) for (const [k, x] of Object.entries(report.backends[b].results)) if (x.status === "fail") md += `\n### ${b} ${k} (${x.kind})\n\n\`\`\`\n${x.detail}\n\`\`\`\n`;
  md += `\n## Blocked (cannot run because of the device, count as failures in the gate unless --allow-blocked is given)\n\n`;
  for (const b of bs) for (const [k, x] of Object.entries(report.backends[b].results)) if (x.status === "blocked") md += `- ${b} ${k}: ${x.reason}\n`;
  md += `\n## Skips\n\n`;
  for (const b of bs) for (const [k, x] of Object.entries(report.backends[b].results)) if (x.status === "skip") md += `- ${b} ${k}: ${x.reason}\n`;
  for (const b of bs) for (const n of report.backends[b].notes ?? []) md += `\nNote (${b}): ${n}\n`;
  fs.writeFileSync(`${base}.md`, md);
  return base;
}

