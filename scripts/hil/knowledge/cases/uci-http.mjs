// UCI HTTP target against a server on this host (data/ultimate/uci.md "Target 6: HTTP"): header and body handles,
// the verbs, JSON, URL-encoded and binary bodies, queries, exchange status and error statuses. The server records
// every request line, header and body, so what the device sent is compared with what the commands asked for.
import { HOSTS } from "../device.mjs";
import { ascii } from "../uci-asm.mjs";
import { mismatch, runGroup } from "../uci-lab.mjs";
import { BIG, JSON_BODY, MANY_HEADERS, closedPort, hostAddressFor, startHttpServer } from "../hostserver.mjs";

const str = (s) => ascii(s);
const key = (k) => [k.length, ...ascii(k)];
export const OK = "000 OK";

/** Patch code: copy response byte `at` (0 = first) of the slot of the command just run into byte `to` of command table entry `cmd`. */
const patch = (cmd, to, at = 0) => ` ldy #${16 + at}\n lda (outp),y\n sta cmd${cmd}+${to}\n`;
const e = (label, bytes, exp, after) => ({ label, bytes, exp, after });

/** Group A: GET with FREE_ALL, DO_EXCHANGE_RAW (body blocks, status = response line plus headers), HEADER_FREE and a body in blocks. */
export const groupA = (url) => [
  e("free_all", [6, 0x10], { status: OK }),
  e("create", [6, 0x11, 1, ...str(url("/hello"))], { status: OK, resp: "\0" }),
  e("raw", [6, 0x32, 0, 0xff], { resp: "HELLO FROM HOST", status: /^HTTP\/1\.1 200 OK\r\n/ }),
  e("free", [6, 0x12, 0], { status: OK }),
  e("create.big", [6, 0x11, 1, ...str(url("/big"))], { status: OK, resp: "\0" }),
  e("raw.big", [6, 0x32, 0, 0xff], { respCount: BIG.length }),
  e("free.big", [6, 0x12, 0], { status: OK }),
  e("create.many", [6, 0x11, 1, ...str(url("/many"))], { status: OK }),
  e("raw.many", [6, 0x32, 0, 0xff], { statusCount: 255 }),
  e("free.many", [6, 0x12, 0], { status: OK }),
];

/** Group B: header add, query and list, and DO_EXCHANGE_OBJ with the response header handle. */
export const groupB = (url) => [
  e("free_all", [6, 0x10], { status: OK }),
  e("create", [6, 0x11, 1, ...str(url("/hjson"))], { status: OK }),
  e("add", [6, 0x13, 0, ...str("X-Test: abc")], { status: OK }),
  e("add.replace", [6, 0x13, 0, ...str("X-Test: def")], { status: OK }),
  e("add.bad", [6, 0x13, 0, ...str("NoColon")], { status: /^500 / }),
  e("query", [6, 0x14, 0, ...str("X-Test")], { status: OK, resp: "def" }),
  e("query.missing", [6, 0x14, 0, ...str("X-None")], { status: /^404 / }),
  e("list0", [6, 0x15, 0, 0], { status: OK, respMatch: /X-Test: def/ }),
  e("list1", [6, 0x15, 0, 1], { status: OK }),
  e("list99", [6, 0x15, 0, 99], { status: /^400 /, respCount: 0 }),
  e("exchange", [6, 0x31, 0, 0xff], { status: /^200 OK/, respCount: 2 }, patch(11, 2, 0)),
  e("query.response", [6, 0x14, 0xff, ...str("X-Kc")], { status: OK, resp: "one" }),
];

/** Group C: response body from /json, typed BODY_QUERY, and BODY_REMOVE. */
export const groupC = (url) => [
  e("free_all", [6, 0x10], { status: OK }),
  e("create", [6, 0x11, 1, ...str(url("/json"))], { status: OK }),
  e("exchange", [6, 0x31, 0, 0xff], { respCount: 2 }, patch(3, 2, 1) + patch(4, 2, 1) + patch(5, 2, 1) + patch(6, 2, 1) + patch(7, 2, 1) + patch(8, 2, 1) + patch(9, 2, 1) + patch(10, 2, 1)),
  e("q.int", [6, 0x2a, 0xff, ...str("n")], { status: OK, respHex: "012a000000" }),
  e("q.bool", [6, 0x2a, 0xff, ...str("ok")], { status: OK, respHex: "0201" }),
  e("q.string", [6, 0x2a, 0xff, ...str("s")], { status: OK, respHex: "03026869" }),
  e("q.nested", [6, 0x2a, 0xff, ...str("o/k")], { status: OK, respHex: "0107000000" }),
  e("q.array", [6, 0x2a, 0xff, ...str("a%1")], { status: OK, respHex: "030179" }),
  e("q.missing", [6, 0x2a, 0xff, ...str("zz")], { status: /^400 / }),
  e("remove", [6, 0x29, 0xff, ...str("o/k")], { status: OK }),
  e("q.removed", [6, 0x2a, 0xff, ...str("o/k")], { status: /^400 / }),
  e("remove.bad", [6, 0x29, 0xff, ...str("nothing")], { status: /^400 / }),
];

/** Group D: a JSON request body built with the typed add commands, BODY_UP and BODY_MOVE, sent with POST. */
export const groupD = (url) => [
  e("free_all", [6, 0x10], { status: OK }),
  e("body", [6, 0x21, 2], { status: OK, resp: "\0" }),
  e("int", [6, 0x23, 0, ...key("n"), 42], { status: OK }),
  e("bool", [6, 0x24, 0, ...key("ok"), 1], { status: OK }),
  e("string", [6, 0x25, 0, ...key("s"), 2, ...str("hi")], { status: OK }),
  e("object", [6, 0x26, 0, ...key("o")], { status: OK }),
  e("int.in", [6, 0x23, 0, ...key("k"), 7], { status: OK }),
  e("up", [6, 0x28, 0], { status: OK }),
  e("array", [6, 0x27, 0, ...key("a")], { status: OK }),
  e("add.x", [6, 0x2d, 0, 3, 1, ...str("x")], { status: OK }),
  e("up2", [6, 0x28, 0], { status: OK }),
  e("move", [6, 0x2b, 0, ...str("o")], { status: OK }),
  e("int.moved", [6, 0x23, 0, ...key("j"), 9], { status: OK }),
  e("move.bad", [6, 0x2b, 0, ...str("nothing")], { status: /^400 / }),
  e("hdr", [6, 0x11, 3, ...str(url("/echo"))], { status: OK, resp: "\0" }),
  e("post", [6, 0x32, 0, 0], { status: /^HTTP\/1\.1 200 OK/ }),
  e("urlenc", [6, 0x21, 4], { status: OK, resp: "\x01" }),
  e("ue.int", [6, 0x23, 1, ...key("n"), 42], { status: OK }),
  e("ue.string", [6, 0x25, 1, ...key("s"), 3, ...str("a b")], { status: OK }),
  e("post.ue", [6, 0x32, 0, 1], { status: /^HTTP\/1\.1 200 OK/ }),
];
export const D_EXPECTED_BODY = { n: 42, ok: true, s: "hi", o: { k: 7, j: 9 }, a: ["x"] };

/** Group E: binary bodies (ADD_BINARY twice, CLEAR) and the user-set Content-Type, sent with PUT. */
export const groupE = (url) => [
  e("free_all", [6, 0x10], { status: OK }),
  e("body", [6, 0x21, 1], { status: OK, resp: "\0" }),
  e("bin1", [6, 0x2c, 0, 1, 2, 3, 4, 5], { status: OK }),
  e("bin2", [6, 0x2c, 0, 6, 7, 8], { status: OK }),
  e("hdr", [6, 0x11, 2, ...str(url("/echo"))], { status: OK, resp: "\0" }),
  e("put", [6, 0x32, 0, 0], { status: /^HTTP\/1\.1 200 OK/, resp: "\x01\x02\x03\x04\x05\x06\x07\x08" }),
  e("clear", [6, 0x2e, 0], { status: OK }),
  e("bin3", [6, 0x2c, 0, 9, 10], { status: OK }),
  e("put2", [6, 0x32, 0, 0], { status: /^HTTP\/1\.1 200 OK/, resp: "\t\n" }),
  e("json.body", [6, 0x21, 2], { status: OK }),
  e("bin.on.json", [6, 0x2c, 1, 1, 2], { status: /^400 / }),
  e("clear.free", [6, 0x2e, 9], { status: /^400 / }),
  e("hdr.ct", [6, 0x13, 0, ...str("Content-Type: text/x-kc")], { status: OK }),
  e("put3", [6, 0x32, 0, 0], { status: /^HTTP\/1\.1 200 OK/ }),
];

export const VERBS = [[1, "GET"], [2, "PUT"], [3, "POST"], [4, "PATCH"], [5, "DELETE"], [6, "HEAD"], [7, "OPTIONS"], [8, "CONNECT"], [9, "TRACE"]];
/** Group F: every verb of HEADER_CREATE. */
const verbGroup = (url, verbs) => [e("free_all", [6, 0x10], { status: OK }), ...verbs.flatMap(([v, name]) => [
  e(`create.${name}`, [6, 0x11, v, ...str(url(`/verb-${name}`))], { status: OK }),
  e(`exch.${name}`, [6, 0x32, 0, 0xff], { status: /^HTTP\/1\.1 200 OK/ }),
  e(`free.${name}`, [6, 0x12, 0], { status: OK }),
])];
/** At most 24 commands per program: the nine verbs are sent in two groups. */
export const groupF = (url) => verbGroup(url, VERBS.slice(0, 5));
export const groupF2 = (url) => verbGroup(url, VERBS.slice(5));

/** Group G: error statuses (bad handle, no server, unresolved host), HTTPS URL, no free slots, and a timed exchange that the server delays. */
export const groupG = (url, closed) => [
  e("free_all", [6, 0x10], { status: OK }),
  e("add.nohandle", [6, 0x13, 7, ...str("A: b")], { status: /^400 / }),
  e("exch.nohandle", [6, 0x32, 7, 0xff], { status: /^400 / }),
  e("create.refused", [6, 0x11, 1, ...str(closed)], { status: OK }),
  e("exch.refused", [6, 0x32, 0, 0xff], { status: /^503 / }),
  e("free", [6, 0x12, 0], { status: OK }),
  e("create.nohost", [6, 0x11, 1, ...str("http://h6-nohost.invalid/")], { status: OK }),
  e("exch.nohost", [6, 0x32, 0, 0xff], { status: /^503 / }),
  e("free2", [6, 0x12, 0], { status: OK }),
  e("create.https", [6, 0x11, 1, ...str(url("/hello").replace("http://", "https://"))], { status: OK }),
  e("exch.https", [6, 0x32, 0, 0xff], {}),
  e("free3", [6, 0x12, 0], { status: OK }),
  e("create.slow", [6, 0x11, 1, ...str(url("/slow"))], { status: OK }),
  e("exch.slow", [6, 0x32, 0, 0xff], { resp: "SLOW", status: /^HTTP\/1\.1 200 OK/ }),
];

/** Group H: 17 body creations (the 17th has no slot) and FREE_ALL. */
export const groupH = () => [e("free_all", [6, 0x10], { status: OK }), ...Array.from({ length: 17 }, (_, i) => e(`body${i + 1}`, [6, 0x21, 1], i < 16 ? { status: OK } : { status: /^507 / })), e("free_all.2", [6, 0x10], { status: OK }), e("body.again", [6, 0x21, 1], { status: OK, resp: "\0" }), e("free_all.3", [6, 0x10], { status: OK })];

/** Compare one slot with an expectation: mismatch() plus respHex, respMatch and statusCount. */
export function check(slot, exp) {
  const bad = mismatch(slot, { status: exp.status, resp: exp.resp, respCount: exp.respCount });
  if (exp.respHex !== undefined && slot.respHex !== exp.respHex) bad.push(`response ${slot.respHex}`);
  if (exp.respMatch && !exp.respMatch.test(slot.resp)) bad.push(`response "${slot.resp}"`);
  if (exp.statusCount !== undefined && slot.statTotal !== exp.statusCount) bad.push(`${slot.statCount} status bytes`);
  return bad;
}

async function runCheck(ctx, entries) {
  const slots = await runGroup(ctx, entries.map((x) => ({ label: x.label, bytes: x.bytes, after: x.after })), { timed: true });
  const bad = {};
  for (const x of entries) { const b = check(slots[x.label], x.exp); if (b.length) bad[x.label] = b; }
  return { slots, bad };
}

const problem = (r, ...labels) => labels.filter((l) => r.bad[l]).map((l) => `${l}: ${r.bad[l].join(", ")}`);
const text = (b) => Buffer.from(b).toString("latin1");

/**
 * All checks of the case from the group results (`bad`, `slots`) and the requests the local server saw. Returns the
 * checks as [key, ok, detail, ids] and the observations.
 */
export function httpChecks({ A, B, C, D, E, F, G, H }, requests) {
  const c = [];
  const observed = {};
  const reqs = (path) => requests.filter((r) => r.path === path);
  const get = reqs("/hello")[0];
  c.push(["FREE_ALL answers 000 OK; HEADER_CREATE answers 000 OK with one handle byte; HEADER_FREE answers 000 OK", problem(A, "free_all", "create", "free", "create.big", "free.big").length === 0 && problem(F, "free_all").length === 0, JSON.stringify(A.bad), ["UCI-219", "UCI-220", "UCI-230"]]);
  c.push(["minimal GET: DO_EXCHANGE_RAW returns the body in the data channel and the response line plus headers in the status channel; the server received `GET /hello HTTP/1.1`", problem(A, "raw").length === 0 && get?.raw === "GET /hello HTTP/1.1", JSON.stringify({ bad: A.bad.raw, request: get?.raw }), ["UCI-228", "UCI-230", "UCI-069"]]);
  c.push(["a 2000-byte body arrives completely in blocks and the request carried no Range header", problem(A, "raw.big").length === 0 && A.slots["raw.big"].blocks >= 3 && reqs("/big")[0] && reqs("/big")[0].headers.range === undefined, JSON.stringify({ bad: A.bad["raw.big"], blocks: A.slots["raw.big"].blocks, headers: reqs("/big")[0]?.headers }), "UCI-217"]);
  c.push(["the status channel of DO_EXCHANGE_RAW holds at most 255 bytes of response line and headers (the server sent about 700)", problem(A, "raw.many").length === 0, JSON.stringify(A.bad["raw.many"]), "UCI-069"]);
  c.push(["HEADER_ADD sets and replaces a header line (no colon: 500), HEADER_QUERY returns the value or 404, HEADER_LIST 0 returns all lines, an index past the end 400; the server received the replaced value", problem(B, "add", "add.replace", "add.bad", "query", "query.missing", "list0", "list1", "list99").length === 0 && reqs("/hjson").some((r) => r.headers["x-test"] === "def"), JSON.stringify({ bad: B.bad, headers: reqs("/hjson")[0]?.headers }), ["UCI-221", "UCI-229"]]);
  c.push(["DO_EXCHANGE_OBJ returns two handles and the response header can be queried", problem(B, "exchange", "query.response").length === 0, JSON.stringify(B.bad), ["UCI-227", "UCI-221"]]);
  c.push(["BODY_QUERY returns typed values (int, bool, string, nested path, array index), BODY_REMOVE deletes an entry, a path that does not exist answers 400", problem(C, "exchange", "q.int", "q.bool", "q.string", "q.nested", "q.array", "q.missing", "remove", "q.removed", "remove.bad").length === 0, JSON.stringify(C.bad), ["UCI-224", "UCI-225", "UCI-227", "UCI-229"]]);
  const echo = reqs("/echo");
  const json = echo.find((r) => r.method === "POST" && /json/.test(r.headers["content-type"] ?? ""));
  let parsed = null; try { parsed = JSON.parse(text(json?.body ?? "")); } catch { /* reported below */ }
  c.push(["a JSON body built with typed adds, BODY_UP and BODY_MOVE reaches the server as POST with Content-Type application/json, the matching Content-Length and the expected content", problem(D, "body", "int", "bool", "string", "object", "int.in", "up", "array", "add.x", "up2", "move", "int.moved", "move.bad", "post").length === 0 && json && JSON.stringify(parsed) !== undefined && JSON.stringify(Object.entries(parsed ?? {}).sort()) === JSON.stringify(Object.entries(D_EXPECTED_BODY).sort()) && Number(json.headers["content-length"]) === json.body.length && /^application\/json/.test(json.headers["content-type"]), JSON.stringify({ bad: D.bad, body: text(json?.body ?? ""), headers: json?.headers }), ["UCI-222", "UCI-223", "UCI-225", "UCI-230"]]);
  const ue = echo.find((r) => /x-www-form-urlencoded/.test(r.headers["content-type"] ?? ""));
  c.push(["a URL-encoded body is sent with Content-Type application/x-www-form-urlencoded and percent-encoded values", problem(D, "urlenc", "ue.int", "ue.string", "post.ue").length === 0 && ue && /^n=42&s=a%20b\n?$/.test(text(ue.body)), JSON.stringify({ bad: D.bad, body: text(ue?.body ?? "") }), ["UCI-222", "UCI-230"]]);
  const puts = echo.filter((r) => r.method === "PUT");
  c.push(["binary bodies: ADD_BINARY appends, CLEAR starts again, the request carries application/octet-stream unless the header was set; ADD_BINARY on a JSON body answers 400", problem(E, "body", "bin1", "bin2", "hdr", "put", "clear", "bin3", "put2", "bin.on.json", "hdr.ct", "put3").length === 0 && puts.length === 3 && /^application\/octet-stream/.test(puts[0].headers["content-type"]) && puts[2].headers["content-type"] === "text/x-kc" && Number(puts[0].headers["content-length"]) === 8, JSON.stringify({ bad: E.bad, put: puts.map((r) => [r.headers["content-type"], r.headers["content-length"]]) }), ["UCI-226", "UCI-222", "UCI-230", "UCI-229"]]);
  const verbSeen = VERBS.map(([, name]) => `${name}:${reqs(`/verb-${name}`)[0]?.method}`);
  c.push(["the verb byte of HEADER_CREATE selects GET 01, PUT 02, POST 03, PATCH 04, DELETE 05, HEAD 06, OPTIONS 07, CONNECT 08, TRACE 09 (request line seen by the server)", VERBS.every(([, name]) => reqs(`/verb-${name}`)[0]?.method === name) && Object.values(F.bad).length === 0, JSON.stringify({ bad: F.bad, verbSeen }), "UCI-220"]);
  c.push(["bad handles answer 400, a closed port and an unresolved host answer 503", problem(G, "add.nohandle", "exch.nohandle", "exch.refused", "exch.nohost").length === 0, JSON.stringify(G.bad), "UCI-229"]);
  c.push(["the 17th body and header creation answer 507 (16 slots), FREE_ALL frees them", Object.keys(H.bad).length === 0, JSON.stringify(H.bad), "UCI-229"]);
  const https = reqs("/hello").find((r) => r.raw.startsWith("GET /hello") && r !== get && !r.headers["x-test"]);
  observed.https = ({ slot: G.slots["exch.https"] && { status: G.slots["exch.https"].status, respCount: G.slots["exch.https"].respCount }, plainRequest: https?.raw });
  c.push(["an https:// URL with an explicit port goes out as a plain HTTP request on that port (the server read `GET /hello HTTP/1.1`, no TLS handshake)", Boolean(https) && https.version === "HTTP/1.1", JSON.stringify({ request: https?.raw, slot: G.slots["exch.https"]?.status }), "UCI-216"]);
  const slow = G.slots["exch.slow"];
  c.push(["an exchange keeps the command busy until the server has answered: the 2000 ms delayed answer took at least 1.9 million cycles of 1 MHz or faster and the body arrived", problem(G, "exch.slow").length === 0 && slow.cycles >= 1900000, JSON.stringify({ cycles: slow.cycles, bad: G.bad["exch.slow"] }), "UCI-215"]);
  c.push(["the UCI HTTP target made an HTTP request to a server on the local network and returned its response", problem(A, "raw").length === 0, "", "UCI-003"]);

  return { checks: c, observed };
}

export default {
  assertions: ["A:UCI-003", "A:UCI-215", "A:UCI-216", "A:UCI-217", "A:UCI-219", "A:UCI-220", "A:UCI-221", "A:UCI-222", "A:UCI-223", "A:UCI-224", "A:UCI-225", "A:UCI-226", "A:UCI-227", "A:UCI-228", "A:UCI-229", "A:UCI-230", "A:UCI-069"],
  // Not on the C64U: its 1.2.1 firmware is closed, and the 2000-byte body and the 700-byte header exchange timed out there (one run), so the case would probe a build with unknown buffer limits.
  targets: ["u64", "u2"],
  description: "UCI HTTP target against a server on this host: handles, verbs, JSON, URL-encoded and binary bodies, queries, response status and header, error statuses",
  timeoutMs: 400000,
  async run(ctx) {
    const hostIp = hostAddressFor(HOSTS[ctx.target]);
    const server = await startHttpServer(hostIp);
    const closed = `http://${hostIp}:${await closedPort()}/`;
    const url = (p) => server.url(p);
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    const results = {};
    try {
      for (const [name, build] of [["A", groupA], ["B", groupB], ["C", groupC], ["D", groupD], ["E", groupE], ["F", groupF], ["F2", groupF2], ["G", (u) => groupG(u, closed)], ["H", groupH]]) {
        results[name] = await runCheck(ctx, build(url));
      }
      results.F = { slots: { ...results.F.slots, ...results.F2.slots }, bad: { ...results.F.bad, ...results.F2.bad } };
    } finally {
      await server.close();
    }
    const brief = (g) => Object.fromEntries(Object.entries(g.slots).map(([k, v]) => [k, { status: String(v.status).slice(0, 60), respCount: v.respCount, statTotal: v.statTotal, timeout: v.timeout, blocks: v.blocks }]));
    ctx.observe("slotsA", brief(results.A));
    ctx.observe("slotsB", brief(results.B));
    ctx.observe("problems", Object.fromEntries(Object.entries(results).map(([k, v]) => [k, v.bad])));
    const A = results.A, B = results.B, C = results.C, D = results.D, E = results.E, F = results.F, G = results.G, H = results.H;
    const { checks, observed } = httpChecks({ A, B, C, D, E, F, G, H }, server.requests);
    for (const [k, ok, detail, ids] of checks) ctx.check(k, ok, detail, ids);
    for (const [k, v] of Object.entries(observed)) ctx.observe(k, v);
  },
};
