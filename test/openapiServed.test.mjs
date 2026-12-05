import { readFileSync } from "node:fs";
import test from "#test/runner";
import assert from "#test/assert";
import YAML from "yaml";

const configException = { "PUT /v1/configs/{}/{}/{} ?value": "Served description says this query is only for the two-segment route, where the curated profile includes it." };
const profiles = [
  ["doc/c64u/served/c64u-1.2.1-openapi.yaml", "doc/c64u/c64-openapi.yaml", configException],
  ["doc/u2/served/u2-bc1e47f85-openapi.yaml", "doc/u2/u2-openapi.yaml", {
    ...configException,
    "GET /v1/machine:input": "U2 cartridge input returns 501 and is excluded from its supported profile.",
    "POST /v1/machine:input": "U2 cartridge input returns 501 and is excluded from its supported profile.",
    "PUT /v1/machine:poweroff": "U2 cartridge poweroff returns 501 and is excluded from its supported profile.",
  }],
];
const load = (file) => YAML.parse(readFileSync(file, "utf8"));
function operations(spec) {
  const result = new Map();
  for (const [path, item] of Object.entries(spec.paths)) for (const [method, operation] of Object.entries(item)) {
    if (!/^(get|put|post|delete|patch)$/.test(method)) continue;
    const key = `${method.toUpperCase()} ${path.replace(/\{[^}]+\}/g, "{}")}`;
    const params = [...(item.parameters ?? []), ...(operation.parameters ?? [])].map((p) => p.$ref ? p.$ref.slice(2).split("/").reduce((v, k) => v[k], spec) : p);
    result.set(key, new Set(params.filter((p) => p.in === "query").map((p) => p.name)));
  }
  return result;
}
for (const [served, curated, exceptions] of profiles) test(`${curated} covers served operations and query parameters`, () => {
  const actual = operations(load(curated));
  const missing = [];
  for (const [key, params] of operations(load(served))) {
    if (!actual.has(key)) { if (!exceptions[key]) missing.push(key); continue; }
    for (const param of params) if (!actual.get(key).has(param) && !exceptions[`${key} ?${param}`]) missing.push(`${key} ?${param}`);
  }
  for (const [key, reason] of Object.entries(exceptions)) {
    assert.ok(reason.length > 20, `${key} needs a reason`);
    const [operation, query] = key.split(" ?");
    assert.ok(operations(load(served)).has(operation), `stale exception ${key}`);
    assert.ok(!actual.has(operation) || (query && !actual.get(operation).has(query)), `stale exception ${key}`);
  }
  assert.deepEqual(missing, []);
});
