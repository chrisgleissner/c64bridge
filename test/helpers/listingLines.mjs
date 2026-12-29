/** The words of a tool description that stand for several arguments (LISTING_TEXT words). */
const WORDS = { SCORE: ["sidsource?", "inputPath?"] };

/** Splits "op(a, b?, ...) [vice]" or "op, op(a) [vice]" into its operations, arguments and marks. */
function readCall(text) {
  const [, names, list, marks] = /^([^(]*?)(?:\(([^)]*)\))?((?: \[[^\]]*\])*)$/.exec(text) ?? [];
  if (names === undefined) return [];
  const parameters = (list ?? "").split(", ").filter(Boolean).flatMap((word) => WORDS[word] ?? [word]);
  const members = names.split(", ");
  return members.map((name) => {
    const [op, ...own] = name.split(" [");
    return { op, parameters, marks: `${own.map((mark) => ` [${mark}`).join("")}${marks}`, text, shared: members.length };
  });
}

/**
 * The operations that a tool description of tools/list has: "- op(a, b?): what it does", or in the last line
 * several calls without a purpose, "- op(a); op2(b)". `parameters` has "..." when the help has more of them.
 */
export function listedOperations(description) {
  return description.split("\n").filter((line) => line.startsWith("- ")).flatMap((line) => {
    const body = line.slice(2);
    const [, call, purpose] = /^([^:(]*(?:\([^)]*\))?[^:]*?)(?:: ([^]*))?$/.exec(body) ?? [];
    if (purpose !== undefined) return readCall(call).map((entry) => ({ ...entry, purpose, line }));
    return body.split("; ").flatMap(readCall).map((entry) => ({ ...entry, line }));
  });
}

/** The names of the operations of a tool of tools/list. */
export const listedOperationNames = (tool) => listedOperations(tool.description ?? "").map(({ op }) => op);
