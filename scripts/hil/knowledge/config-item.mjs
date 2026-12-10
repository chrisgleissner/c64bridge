// One configuration item as the REST API describes it (GET /v1/configs/<category>/<item>).

/** The item object of an answer `{ <category>: { <item>: { current, values | min, max, ... } } }`, or null. */
export function itemOf(json, category, item) {
  const o = json?.[category]?.[item];
  return o && typeof o === "object" ? o : null;
}

/** The allowed values of a list item (in the order the device gives them), or null for a numeric or missing item. */
export function allowedValues(json, category, item) {
  const o = itemOf(json, category, item);
  return Array.isArray(o?.values) ? o.values.map(String) : null;
}

/** Read the item description from a device; the status is returned too (a missing item answers 404). */
export async function readItem(ctx, category, item) {
  const r = await ctx.rest("GET", `/v1/configs/${encodeURIComponent(category)}/${encodeURIComponent(item)}`);
  return { status: r.status, item: r.status === 200 ? itemOf(r.json, category, item) : null, values: r.status === 200 ? allowedValues(r.json, category, item) : null, json: r.json };
}
