// Per-assertion verdicts of a knowledge case (doc/knowledge/conventions.md section 6). Pure functions, used by run.mjs,
// device.mjs and test/knowledgeConformance.test.mjs.
//
// A case names the assertion IDs it verifies in `assertions`. Each ID must be backed by a named check:
// ctx.check(key, ok, detail, ids) or ctx.notApplicable(ids, reason) in the case source. The runner writes one ledger row
// per case run with `verdicts: { <ID>: "pass" | "fail" | "not-checked" | "not-applicable" }`:
//   pass            every check tagged with the ID on this target held
//   fail            at least one check tagged with the ID failed
//   not-checked     no check tagged with the ID ran on this target, a check without an ID (a precondition) failed, or the
//                   case ended with an error or its restore failed (settleVerdicts: a check that held before the error
//                   proves nothing about the state the case left)
//   not-applicable  the case recorded that the ID does not apply to this target (ctx.notApplicable)
// knowledge:check accepts a `ledger:` citation only when the row's verdict for the ID is "pass".

export const VERDICTS = Object.freeze(["pass", "fail", "not-checked", "not-applicable"]);
const ID_RE = /\b[A-Z]+-\d{3}[a-z]?\b/g;

/** IDs named in a check key or an explicit `ids` argument (string or array). */
export function idsOf(key, ids) {
  const out = new Set();
  for (const x of [].concat(ids ?? [])) for (const m of String(x).replace(/^A:/, "").matchAll(ID_RE)) out.add(m[0]);
  for (const m of String(key ?? "").matchAll(ID_RE)) out.add(m[0]);
  return [...out];
}

/**
 * IDs of `assertions` that the case code never names outside its `assertions` array and outside comments, i.e. IDs
 * without a check key, a check `ids` argument, a table that feeds checks, or a notApplicable record. The runner refuses a
 * case that lists such an ID. (Static; the runtime verdict "not-checked" covers an ID whose check does not run.)
 */
export function idsWithoutCheck(source, assertions) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  const rest = code.replace(/\bassertions\s*:\s*\[[^\]]*\]/, "");
  const named = new Set([...rest.matchAll(ID_RE)].map((m) => m[0]));
  return assertions.map((id) => id.replace(/^A:/, "")).filter((id) => !named.has(id));
}

/**
 * Verdict per case ID. checks: [{ ids, ok }]; notApplicable: [{ ids }].
 * Returns { verdicts, unknown, conflicting } where unknown lists IDs used by checks but absent from `assertions`, and
 * conflicting lists IDs that have both a check and a notApplicable record in this run: the case says the ID does not apply
 * to the target and still checks it, so neither verdict can be trusted; such an ID is "not-checked" and the runner
 * records the run as an error (review cycle 4, ultimate finding 2).
 * A failed check without an ID is a precondition of the whole case (the device state, a loaded program): when one fails,
 * no ID can pass, so a "pass" becomes "not-checked" (review cycle 4, finding 9).
 */
export function computeVerdicts(assertions, { checks = [], notApplicable = [] } = {}) {
  const ids = assertions.map((id) => id.replace(/^A:/, ""));
  const known = new Set(ids);
  const unknown = new Set();
  const verdicts = {};
  const conflicting = [];
  const preconditionFailed = checks.some((c) => !c.ids.length && !c.ok);
  for (const id of ids) {
    const mine = checks.filter((c) => c.ids.includes(id));
    const notApplies = notApplicable.some((n) => n.ids.includes(id));
    if (mine.length && notApplies) { conflicting.push(id); verdicts[id] = "not-checked"; }
    else if (mine.some((c) => !c.ok)) verdicts[id] = "fail";
    else if (mine.length) verdicts[id] = preconditionFailed ? "not-checked" : "pass";
    else if (notApplies) verdicts[id] = "not-applicable";
    else verdicts[id] = "not-checked";
  }
  for (const c of [...checks, ...notApplicable]) for (const id of c.ids) if (!known.has(id)) unknown.add(id);
  return { verdicts, unknown: [...unknown], conflicting };
}

/**
 * Verdicts of a finished case run: when the run ended with result "error" (the case threw, timed out, named unknown IDs
 * or its restore failed), every "pass" becomes "not-checked", so no ledger row of an errored run can be cited (review
 * cycle 3, M5). "fail" and "not-applicable" stay.
 */
export function settleVerdicts(verdicts, result) {
  if (result !== "error") return verdicts;
  return Object.fromEntries(Object.entries(verdicts).map(([id, v]) => [id, v === "pass" ? "not-checked" : v]));
}
