import assert from "#test/assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { startMockC64Server } from "../../scripts/mockC64Server.mjs";

// Oracle: the firmware's password handling, copied verbatim from 1541ultimate 8094c166 into
// test/fixtures/knowledge/rest/password-8094c166.json. No device fixture records a password case, so the expected
// answers come from that source extract, not from the mock or the documents under test.
const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/knowledge/rest/password-8094c166.json");
const src = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
const routesH = src.extracts["software/api/routes.h:326-339"].join("\n");
const routesCc = src.extracts["software/api/routes.cc:116-121"].join("\n");

// The firmware answers a matched route with a missing or wrong password with HTTP_FORBIDDEN and this error text.
const forbiddenText = /respw\.error\("([^"]+)"\);\s*\n\s*respw\.json_response\(HTTP_FORBIDDEN\)/.exec(routesCc)?.[1];
// The password is compared only when a route matched (`call && *password && ...`).
const onlyMatchedRoutes = /if\(call && \*password && \(!supplied_password \|\| strcmp\(supplied_password, password\) != 0\)\)/.test(routesH);

knowledgeTest(["ULT-082", "REST-008"], "mock network password: 403 {errors:[\"Forbidden.\"]} for a matched route without or with a wrong X-Password, no check for an unknown route", async () => {
  assert.equal(forbiddenText, "Forbidden.", "source extract: error text of the incorrect-password branch");
  assert.ok(onlyMatchedRoutes, "source extract: the password is compared only for a matched route");
  const mock = await startMockC64Server({ networkPassword: "open-sesame" });
  try {
    const get = async (p, headers = {}) => {
      const r = await fetch(`${mock.baseUrl}${p}`, { headers });
      const text = await r.text();
      let json; try { json = JSON.parse(text); } catch { json = undefined; }
      return { status: r.status, json };
    };
    const missing = await get("/v1/info");
    assert.equal(missing.status, 403, "matched route without X-Password");
    assert.deepEqual(missing.json, { errors: [forbiddenText] }, "403 body");
    const wrong = await get("/v1/machine:readmem?address=0400&length=1", { "X-Password": "wrong" });
    assert.equal(wrong.status, 403, "matched route with a wrong X-Password");
    assert.deepEqual(wrong.json, { errors: [forbiddenText] }, "403 body");
    // An unknown route is not matched, so the password is not checked: 404, as without a password.
    const unknown = await get("/v1/nonexistent");
    assert.equal(unknown.status, 404, "unknown route without X-Password");
    const unknownCommand = await get("/v1/machine:bogus");
    assert.equal(unknownCommand.status, 404, "unknown command of a known route without X-Password");
    const ok = await get("/v1/info", { "X-Password": "open-sesame" });
    assert.equal(ok.status, 200, "matched route with the right X-Password");
  } finally {
    await mock.close();
  }
});
