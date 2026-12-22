// Checks that the text a client gets states every fact of a tool result.

/** Data that names no fact an agent can act on, or that the text states under another name. Every entry needs a reason. */
const NOT_STATED = {
  success: "isError and the message state it",
  kind: "names the operation that was called",
  format: "file type of the operation that was called",
  resources: "documents listed in resources/list, not a result",
};

const same = (value) => String(value).replace(/^\$/, "").toUpperCase();
const inText = (text, value) => text.includes(String(value)) || text.includes(JSON.stringify(String(value))) || text.toUpperCase().includes(same(value));

/**
 * Leaves of the structured data that `text` does not hold, as "path=value". A boolean or null counts as stated when
 * its key is in the text. `ignore` names further keys, with the reason at the call.
 */
export function missingFacts(data, text, ignore = []) {
  const missing = [];
  const walk = (value, path, key) => {
    if (key !== undefined && (key in NOT_STATED || ignore.includes(key))) return;
    if (value === undefined || value === "") return;
    if (Array.isArray(value)) return value.forEach((entry, index) => walk(entry, `${path}[${index}]`, undefined));
    if (value !== null && typeof value === "object") {
      return Object.entries(value).forEach(([name, entry]) => walk(entry, path ? `${path}.${name}` : name, name));
    }
    if (value === null || typeof value === "boolean") {
      if (key !== undefined && !text.includes(key)) missing.push(`${path}=${value}`);
    } else if (key === "screen" && String(value).includes("\n")) {
      // A screen is stated without blank rows and trailing blanks.
      for (const row of value.split("\n")) if (!text.includes(row.trimEnd())) missing.push(`${path}=${row}`);
    } else if (!inText(text, value)) missing.push(`${path}=${value}`);
  };
  walk(data, "", undefined);
  return missing;
}

export const textOf = (result) => result.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
