import test from "#test/runner";

const bareId = (s) => String(s).replace(/^A:/, "");

/** Markdown occurrences (file:line) of assertion IDs, found by the same scan as `npm run knowledge:check`. */
let modelPromise; // the scan takes seconds and more on a loaded computer: one per process, however many tests fail
export async function markdownOccurrences(ids) {
  modelPromise ??= (async () => {
    const { loadContext, runCheck } = await import("../../scripts/knowledge.mjs");
    return runCheck(await loadContext({ withUris: false })).model;
  })();
  const model = await modelPromise;
  return ids.map((id) => ({ id, where: (model.occ.get(id) ?? []).map((o) => `${o.file}:${o.line}`) }));
}

/**
 * Registers a test titled `[A:ID1 A:ID2] title`. When `fn` throws, the error message gets the Markdown
 * occurrences of the IDs appended, so the failing documentation text can be found directly.
 * `ids` is an array of IDs (with or without `A:`) or a single ID.
 */
export function knowledgeTest(ids, title, fn) {
  const list = (Array.isArray(ids) ? ids : [ids]).map(bareId);
  const full = `[${list.map((i) => `A:${i}`).join(" ")}] ${title}`;
  return test(full, async (...args) => {
    try {
      return await fn(...args);
    } catch (error) {
      if (error?.name === "SkipSignal") throw error; // t.skip under Bun (test/helpers/test.js), not a failure
      let suffix;
      try {
        suffix = (await markdownOccurrences(list)).map((o) => `  A:${o.id}: ${o.where.join(", ") || "no Markdown occurrence"}`).join("\n");
      } catch (e) {
        suffix = `  (occurrences unavailable: ${e instanceof Error ? e.message : e})`;
      }
      const base = error instanceof Error ? error : new Error(String(error));
      base.message = `${base.message}\nMarkdown occurrences:\n${suffix}`;
      throw base;
    }
  });
}
