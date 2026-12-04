// Shared readers for the vic-io knowledge tests.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const fx = (name) => JSON.parse(fs.readFileSync(path.join(root, "test/fixtures/knowledge/vic-io", name), "utf8"));
export const md = (file) => fs.readFileSync(path.join(root, file), "utf8");
export const stripMarkers = (s) => s.replace(/\s*<!--[^]*?-->/g, "");
/** Table rows (cells without the markers) of every Markdown table line in the text; separator lines are dropped. */
export function tableRows(text) {
  return text.split("\n").filter((l) => l.startsWith("|") && !/^\|[\s:|-]+\|\s*(<!--.*-->)?\s*$/.test(l)).map((l) => stripMarkers(l).replace(/^\||\|\s*$/g, "").split("|").map((c) => c.trim()));
}
export const hex = (n, w = 2) => "$" + n.toString(16).padStart(w, "0");
