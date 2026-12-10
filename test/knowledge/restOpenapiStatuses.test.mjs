// The response lists of doc/c64u/c64-openapi.yaml against the statuses that devices returned for the recorded requests
// (test/fixtures/knowledge/rest/c64u-3811a3e2.json and u64-ea0ec543.json, recorded by the HIL case rest-conformance).
// The fixtures are the oracle: a status that a device returned for a path of the file must be declared for that operation.
// The file states that its response lists are not complete; this test covers only the recorded requests (review c7 finding 2).
import test from "#test/runner";
import assert from "#test/assert";
import YAML from "yaml";
import { readJson, readRepo } from "../helpers/knowledgeDocs.mjs";

const SPEC = YAML.parse(readRepo("doc/c64u/c64-openapi.yaml"));
const FIXTURES = ["c64u-3811a3e2", "u64-ea0ec543"].map((name) => ({ name, fx: readJson(`test/fixtures/knowledge/rest/${name}.json`) }));

/** OpenAPI paths as regular expressions; `{path}` may hold slashes, every other parameter is one segment. */
function pathMatchers(spec) {
  return Object.keys(spec.paths).map((p) => {
    const body = p
      .split(/(\{[^}]+\})/)
      .map((part) => (part === "{path}" ? ".+" : part.startsWith("{") ? "[^/:]+" : part.replace(/[.*+?^$()|[\]\\]/g, "\\$&")))
      .join("");
    return { path: p, re: new RegExp(`^${body}$`) };
  });
}

/** Statuses recorded for requests to paths of the file that the operation does not declare. */
export function undeclaredStatuses(spec, fixtures) {
  const matchers = pathMatchers(spec);
  const problems = [];
  let checked = 0;
  for (const { name, fx } of fixtures) {
    for (const [id, steps] of Object.entries(fx.cases)) {
      for (const step of steps) {
        const url = decodeURIComponent(step.request.path.split("?")[0]);
        // Most specific path: a fixed command (`/v1/configs:save_to_flash`) wins over a parameter (`/v1/configs/{category}`).
        const hits = matchers.filter((m) => m.re.test(url)).sort((a, b) => b.path.replace(/\{[^}]+\}/g, "").length - a.path.replace(/\{[^}]+\}/g, "").length);
        if (!hits.length) continue;
        const op = spec.paths[hits[0].path][step.request.method.toLowerCase()];
        checked++;
        if (!op) problems.push(`${name} ${id}: ${step.request.method} ${hits[0].path} is not in the file`);
        else if (!(String(step.status) in op.responses) && !("default" in op.responses)) problems.push(`${name} ${id}: ${step.request.method} ${hits[0].path} answered ${step.status}, declared ${Object.keys(op.responses).join(",")}`);
      }
    }
  }
  return { problems, checked };
}

test("OpenAPI response lists declare every status recorded on the C64U 1.2.1 and the U64 ea0ec543", () => {
  const { problems, checked } = undeclaredStatuses(SPEC, FIXTURES);
  assert.ok(checked >= 60, `only ${checked} recorded requests matched a path of the file`);
  assert.deepEqual(problems, []);
});

test("the status check reports a recorded 404 that the file does not declare", () => {
  const spec = structuredClone(SPEC);
  delete spec.paths["/v1/configs/{category}"].get.responses["404"];
  const { problems } = undeclaredStatuses(spec, FIXTURES);
  assert.ok(problems.some((p) => p.includes("configs-unknown-category") && p.includes("answered 404")), problems.join("\n"));
});
