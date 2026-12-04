// Helpers for the knowledge tests of the Ultimate documents: read a Markdown file without its assertion markers.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const readRepo = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8");
export const readJson = (rel) => JSON.parse(readRepo(rel));
export const stripMarkers = (text) => text.replace(/\s*<!--\s*(?:A:[A-Za-z]+-\d+[a-z]?\s*)+-->/g, "");
export const readDoc = (rel) => stripMarkers(readRepo(rel));

/** Text of the section whose heading line starts with `heading` (up to the next heading of the same or higher level). */
export function section(text, heading) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.startsWith(heading));
  if (start < 0) throw new Error(`section "${heading}" not found`);
  const level = /^#+/.exec(lines[start])[0].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^(#+) /.exec(lines[i]);
    if (m && m[1].length <= level) { end = i; break; }
  }
  return lines.slice(start, end).join("\n");
}

/**
 * Cells of the Markdown table rows (lines starting with `|`) in `text`, without the separator rows and without the header
 * row of each table (the row directly above a separator row).
 */
export function tableRows(text) {
  const lines = text.split("\n");
  const separator = (l) => /^\|\s*:?-/.test(l ?? "");
  return lines.filter((l, i) => l.startsWith("|") && !separator(l) && !separator(lines[i + 1]))
    .map((l) => l.replace(/^\||\|\s*$/g, "").split("|").map((c) => c.trim()));
}
