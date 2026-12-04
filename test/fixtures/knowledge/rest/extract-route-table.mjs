#!/usr/bin/env node
// Regenerates route-table-<rev>.json: the REST route table of GideonZ/1541ultimate as declared by the
// API_CALL(...) macros in software/api/. Needs a local clone of the firmware repository.
// Usage: node extract-route-table.mjs <repo-dir> <revision> <label> > route-table-<label>.json
import { execFileSync } from "node:child_process";

const [repo, rev, label] = process.argv.slice(2);
if (!repo || !rev || !label) {
  console.error("usage: extract-route-table.mjs <repo-dir> <revision> <label>");
  process.exit(2);
}
const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", maxBuffer: 1 << 26 });
const files = git("ls-tree", "-r", "--name-only", rev, "software/api")
  .split("\n").filter((f) => /\/(routes|route_[a-z_]+)\.cc$/.test(f));
const routes = [];
for (const file of files) {
  const text = git("show", `${rev}:${file}`);
  const re = /^API_CALL\(\s*(GET|PUT|POST),\s*(\w+),\s*(\w+),\s*(NULL|&\w+),\s*ARRAY\s*\(\s*\{([\s\S]*?)\}\s*\)\s*\)[ \t]*$/gm;
  for (let m; (m = re.exec(text)); ) {
    const params = [...m[5].matchAll(/\{\s*"(\w+)"\s*,\s*(P_REQUIRED|P_OPTIONAL)\s*\}/g)]
      .map((p) => ({ name: p[1], required: p[2] === "P_REQUIRED" }));
    routes.push({
      method: m[1],
      route: m[2],
      command: m[3] === "none" ? "" : m[3],
      body: m[4] === "NULL" ? "" : m[4].slice(1),
      params,
      file: file.replace(/^software\/api\//, ""),
    });
  }
}
routes.sort((a, b) => `${a.route}:${a.command}${a.method}`.localeCompare(`${b.route}:${b.command}${b.method}`));
process.stdout.write(JSON.stringify({ source: "GideonZ/1541ultimate", revision: git("rev-parse", `${rev}^{commit}`).trim(), label, routes }, null, 1) + "\n");
