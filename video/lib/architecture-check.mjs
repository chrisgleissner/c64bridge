// Check 23, architecture (ROUND2.md section 12): everything on the diagram has a source that matches the repository,
// and the tool names of its tool layer are those of the recorded tools/list.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ARCHITECTURE, STRUCTURAL } from "../web/lib/architecture-model.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const readRepository = (file) => fs.readFileSync(path.join(REPO_ROOT, file), "utf8");

function matches({ file, pattern }, readText) {
  try {
    return new RegExp(pattern).test(readText(file).replace(/\s+/g, " "));
  } catch {
    return false;
  }
}

/** Returns one failure per unsupported element and per difference of the tool names. */
export function checkArchitecture({ model = ARCHITECTURE, readText = readRepository, toolNames } = {}) {
  const failures = [];
  const elements = Object.values(model).flat();
  if (!elements.length) failures.push("the diagram has no elements");
  for (const element of elements) {
    if (element.source === "structure") {
      if (!STRUCTURAL.includes(element.id)) failures.push(`${element.id}: only ${STRUCTURAL.join(", ")} may be structure`);
      continue;
    }
    const sources = [element.source ?? []].flat();
    if (!sources.length) failures.push(`${element.id}: no source`);
    for (const source of sources) {
      if (!source.file || !source.pattern || !matches(source, readText)) failures.push(`${element.id}: ${source.file} does not match ${source.pattern}`);
    }
    // A file or directory named on the diagram is one that a source reads from.
    for (const label of element.files ?? []) {
      if (!sources.some((source) => source.file === label || (label.endsWith("/") && source.file?.startsWith(label)))) failures.push(`${element.id}: no source supports the file label ${label}`);
    }
  }
  const shown = model.layers?.find((layer) => layer.names)?.names;
  if (!toolNames?.length) failures.push("no recorded tools/list");
  else if (!shown) failures.push("the diagram names no tools");
  else {
    const missing = toolNames.filter((name) => !shown.includes(name));
    const extra = shown.filter((name, i) => !toolNames.includes(name) || shown.indexOf(name) !== i);
    if (missing.length || extra.length) failures.push(`tool names differ from tools/list: missing ${missing.join(", ") || "none"}; extra ${extra.join(", ") || "none"}`);
  }
  return failures;
}
