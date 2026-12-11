// Helpers shared by the rest-api-* knowledge cases: response shapes, the paths of the device's own OpenAPI document and
// restoring a configuration category after a case changed it.
export const json = (r) => r?.json ?? {};
export const errorsOf = (r) => json(r).errors ?? [];
export const enc = encodeURIComponent;

/** Paths of the `paths:` section of a device's /openapi.yaml (keys at two spaces of indent, optionally single-quoted). */
export function openapiPaths(yaml) {
  const out = [];
  let inPaths = false;
  for (const line of String(yaml ?? "").split(/\r?\n/)) {
    if (/^paths:\s*$/.test(line)) { inPaths = true; continue; }
    if (inPaths && /^\S/.test(line)) break;
    const m = inPaths && /^ {2}'?(\/[^']*?)'?:\s*$/.exec(line);
    if (m) out.push(m[1]);
  }
  return out;
}

/** Route names (the part after /v1/ up to and including :command) that the BM-VICE comparison says REST lacks. */
export const ABSENT_ROUTE_WORDS = /register|breakpoint|checkpoint|step|snapshot|palette|userport|bank/i;

/** A request is registered when the device answers it with JSON errors or a non-404 status (an unknown route answers 404 without a body). */
export const registered = (r) => r.status !== 404 || errorsOf(r).length > 0;

/** Items of a category as { name: current } from GET /v1/configs/<category>. */
export async function categoryValues(ctx, category) {
  const r = await ctx.rest("GET", `/v1/configs/${enc(category)}`);
  return r.status === 200 ? json(r)[category] ?? {} : null;
}

/** Put every item whose value differs from `before` back; returns the names that could not be restored. */
export async function restoreCategory(ctx, category, before) {
  const now = await categoryValues(ctx, category);
  const failed = [];
  for (const [item, v] of Object.entries(before)) {
    if (now && String(now[item]) === String(v)) continue;
    const r = await ctx.rest("PUT", `/v1/configs/${enc(category)}/${enc(item)}?value=${enc(v)}`);
    if (r.status !== 200) failed.push(`${item}: HTTP ${r.status}`);
  }
  return failed;
}
