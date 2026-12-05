// Behavioural definitions of the Ultimate REST interface, shared by the device recorder
// (scripts/hil/knowledge/cases/rest-conformance.mjs, `npm run hil:knowledge`) and the mock test
// (test/restMockConformance.test.mjs). Each case is a list of requests; `check` holds what every firmware in
// scope must satisfy, and the recorded responses (test/fixtures/knowledge/rest/<target>-<firmware>.json) hold what
// one firmware answered. Requests are chosen so that they change no device state, or restore it in a later step.
//
// Normaliser (normaliseResponse): JSON bodies keep every field except VOLATILE_KEYS (identity and network values that
// differ per unit) and not the byte count, which depends on the firmware's pretty-printing; binary bodies are reduced to their length plus the hex bytes when the step sets `keepBytes`;
// other bodies to their length and the first 80 characters. A step's `dropKeys` removes state-dependent fields
// (such as the current value of a setting) from its JSON body; `keysOnly` keeps only the structure (keys and value
// types) of a body whose values change from call to call. Status codes and error texts are kept verbatim.

import net from "node:net";

export const VOLATILE_KEYS = ["unique_id", "ethernet_mac", "wifi_mac", "hostname"];
export const SCRATCH = 0x033c; // cassette buffer; restored by the case that writes it
const UNRESOLVABLE = "nohost.invalid"; // RFC 2606 name: the stream start fails before anything is sent

const hex = (b) => Buffer.from(b).toString("hex");
const json = (r) => r.body?.json;
const errors = (r) => json(r)?.errors ?? [];

/** @typedef {{ method: string, path: string | ((prior: any[]) => string), body?: Buffer | ((prior: any[]) => Buffer), headers?: Record<string,string>, keepBytes?: boolean, record?: boolean }} Step */
const cpuPort = (responses) => {
  const read = responses[0];
  if (read.status !== 200 || !/^[0-9a-f]{4}$/.test(read.body.hex)) throw new Error("cannot determine the original value at $0001");
  return read.body.hex.slice(2);
};
const cpuPortRead = { method: "GET", path: "/v1/machine:readmem?address=0000&length=2", keepBytes: true };
const basicAreaRead = { method: "GET", path: "/v1/machine:readmem?address=A000&length=4", keepBytes: true };
// The parked CPU program of rest-conformance (cpuPortIdle) copies what the 6510 reads at $00, $01 and $A000-$A003 to
// CPU_VIEW-CPU_VIEW+5 in a loop, so REST reads the CPU's own view next to its DMA view (REST-137). Without that
// program (the mock) the bytes are whatever RAM holds.
export const CPU_VIEW = 0xcff0;
const cpuViewRead = { method: "GET", path: "/v1/machine:readmem?address=CFF0&length=6", keepBytes: true };

/**
 * The comparison of the CPU port probe (writemem-cpu-port-visibility) from its recorded steps: the REST (DMA) and the
 * CPU view of $00/$01 and $A000-$A003 before and after REST wrote $0001 with bit 0 (LORAM) flipped.
 */
export function cpuPortComparison(steps) {
  const read = (addr) => steps.filter((s) => String(s.request?.path).includes(`address=${addr}&`)).map((s) => s.hex);
  const [zpB, zpA] = read("0000"), [aB, aA] = read("A000"), [cB, cA] = read("CFF0");
  const cpu = (h) => (h ? { zp: h.slice(0, 4), a000: h.slice(4, 12) } : undefined);
  const out = {
    rest: { before: { zp: zpB, a000: aB }, after: { zp: zpA, a000: aA } },
    cpu: { before: cpu(cB), after: cpu(cA) },
  };
  // REST-137: the written value is $0001 before the write with bit 0 flipped.
  const written = zpB ? (parseInt(zpB.slice(2), 16) ^ 1).toString(16).padStart(2, "0") : undefined;
  out.restShowsWrite = Boolean(zpA && written) && zpA.slice(2) === written;
  out.cpuPortUnchanged = Boolean(cB && cA) && out.cpu.before.zp.slice(2) === out.cpu.after.zp.slice(2);
  out.cpuA000Unchanged = Boolean(cB && cA) && out.cpu.before.a000 === out.cpu.after.a000;
  return out;
}

/** @type {{ id: string, doc?: string[], steps: Step[], restore?: { step: Step, verify: Step, check: (prior: any[], read: any) => boolean }, check?: (res: any[], assert: any) => void }[]} */
export const REST_CASES = [
  { id: "openapi-yaml", steps: [{ method: "GET", path: "/openapi.yaml", textLimit: 512 }],
    check: ([r], a) => { a.equal(r.status, 200); a.match(r.body.text, /^(?:[ \t]*#[^\n]*\r?\n)*[ \t]*openapi:\s*['"]?3\./); } },
  { id: "info", doc: ["src/mcp-server.ts (startup probe)"], steps: [{ method: "GET", path: "/v1/info" }],
    check: ([r], a) => { a.equal(r.status, 200); for (const k of ["product", "firmware_version", "core_version", "fpga_version"]) a.equal(typeof json(r)[k], "string", k); a.deepEqual(errors(r), []); } },
  { id: "version", steps: [{ method: "GET", path: "/v1/version" }], check: ([r], a) => { a.equal(r.status, 200); a.equal(typeof json(r).version, "string"); } },
  { id: "unknown-route", steps: [{ method: "GET", path: "/v1/nonexistent" }], check: ([r], a) => a.equal(r.status, 404) },
  { id: "unknown-machine-action", steps: [{ method: "PUT", path: "/v1/machine:bogus" }], check: ([r], a) => a.equal(r.status, 404) },
  { id: "non-api-path", steps: [{ method: "GET", path: "/nope" }], check: ([r], a) => a.equal(r.status, 404) },

  // machine:readmem (route_machine.cc readmem): parameter checks, limits, I/O reads through DMA.
  { id: "readmem-length-zero", steps: [{ method: "GET", path: "/v1/machine:readmem?address=0400&length=0" }], check: ([r], a) => { a.equal(r.status, 400); a.deepEqual(errors(r), ["Invalid length"]); } },
  { id: "readmem-length-over-64k", steps: [{ method: "GET", path: "/v1/machine:readmem?address=0000&length=65537" }], check: ([r], a) => a.equal(r.status, 400) },
  { id: "readmem-past-ffff", steps: [{ method: "GET", path: "/v1/machine:readmem?address=FF00&length=512" }], check: ([r], a) => { a.equal(r.status, 400); a.deepEqual(errors(r), ["Memory read exceeds location $FFFF"]); } },
  { id: "readmem-invalid-address", steps: [{ method: "GET", path: "/v1/machine:readmem?address=XYZ&length=1" }], check: ([r], a) => a.equal(r.status, 400) },
  { id: "readmem-missing-address", steps: [{ method: "GET", path: "/v1/machine:readmem?length=1" }], check: ([r], a) => a.equal(r.status, 400) },
  { id: "readmem-default-length", steps: [{ method: "GET", path: "/v1/machine:readmem?address=0400" }], check: ([r], a) => a.equal(r.status, 200) },
  { id: "readmem-full-64k", steps: [{ method: "GET", path: "/v1/machine:readmem?address=0000&length=65536" }], check: ([r], a) => { a.equal(r.status, 200); a.equal(r.body.length, 65536); } },
  { id: "readmem-vic-unused", doc: ["data/ultimate/hardware.md (registers read $FF when not enabled)"], steps: [{ method: "GET", path: "/v1/machine:readmem?address=D02F&length=17", keepBytes: true }],
    check: ([r], a) => a.equal(r.body.hex, "ff".repeat(17)) },
  { id: "readmem-sid-write-only", steps: [{ method: "GET", path: "/v1/machine:readmem?address=D400&length=25", keepBytes: true }], check: ([r], a) => a.equal(r.status, 200) },

  // machine:writemem: PUT with hex data, POST with a body; write then read back then restore.
  { id: "writemem-readback", steps: [
    { method: "GET", path: `/v1/machine:readmem?address=${SCRATCH.toString(16)}&length=8`, keepBytes: true, record: false },
    { method: "PUT", path: `/v1/machine:writemem?address=${SCRATCH.toString(16)}&data=A1B2C3D4E5F60718` },
    { method: "GET", path: `/v1/machine:readmem?address=${SCRATCH.toString(16)}&length=8`, keepBytes: true },
    { method: "POST", path: `/v1/machine:writemem?address=${SCRATCH.toString(16)}`, body: () => Buffer.from([1, 2, 3, 4]), headers: { "Content-Type": "application/octet-stream" } },
    { method: "GET", path: `/v1/machine:readmem?address=${SCRATCH.toString(16)}&length=8`, keepBytes: true },
    { method: "PUT", path: (p) => `/v1/machine:writemem?address=${SCRATCH.toString(16)}&data=${p[0].body.hex}`, record: false },
  ], check: (r, a) => { a.equal(r[1].status, 200); a.equal(r[2].body.hex, "a1b2c3d4e5f60718"); a.equal(r[3].status, 200); a.equal(r[4].body.hex, "01020304e5f60718"); } },
  { id: "writemem-put-129-bytes", steps: [{ method: "PUT", path: `/v1/machine:writemem?address=c000&data=${"00".repeat(129)}` }], check: ([r], a) => a.equal(r.status, 400) },
  { id: "writemem-put-past-ffff", steps: [{ method: "PUT", path: "/v1/machine:writemem?address=FFFF&data=0102" }], check: ([r], a) => a.equal(r.status, 400) },
  { id: "writemem-put-invalid-hex", steps: [{ method: "PUT", path: `/v1/machine:writemem?address=${SCRATCH.toString(16)}&data=ZZ` }], check: ([r], a) => a.equal(r.status, 400) },
  { id: "writemem-post-past-ffff", steps: [{ method: "POST", path: "/v1/machine:writemem?address=FFF0", body: () => Buffer.alloc(32), headers: { "Content-Type": "application/octet-stream" } }], check: ([r], a) => a.equal(r.status, 400) },

  // configs: category list, unknown names, invalid value, set then get then restore.
  { id: "configs-unknown-category", steps: [{ method: "GET", path: "/v1/configs/NoSuchCategory" }], check: ([r], a) => a.equal(r.status, 404) },
  { id: "configs-unknown-item", steps: [{ method: "GET", path: "/v1/configs/Audio%20Mixer/NoSuchItem" }] },
  { id: "configs-invalid-value", steps: [{ method: "PUT", path: "/v1/configs/U64%20Specific%20Settings/Turbo%20Control?value=Bogus" }], check: ([r], a) => a.equal(r.status, 400) },
  { id: "configs-set-get-restore", steps: [
    { method: "GET", path: "/v1/configs/U64%20Specific%20Settings/Mouse%20Sensitivity", record: false },
    { method: "PUT", path: (p) => `/v1/configs/U64%20Specific%20Settings/Mouse%20Sensitivity?value=${Number(p[0].body.json["U64 Specific Settings"]["Mouse Sensitivity"].current) === 9 ? 10 : 9}` , record: false },
    { method: "GET", path: "/v1/configs/U64%20Specific%20Settings/Mouse%20Sensitivity", record: false },
    { method: "PUT", path: (p) => `/v1/configs/U64%20Specific%20Settings/Mouse%20Sensitivity?value=${p[0].body.json["U64 Specific Settings"]["Mouse Sensitivity"].current}` },
    { method: "GET", path: "/v1/configs/U64%20Specific%20Settings/Mouse%20Sensitivity", record: false },
  ], check: (r, a) => {
    const cur = (x) => x.body.json["U64 Specific Settings"]["Mouse Sensitivity"].current;
    a.equal(r[1].status, 200); a.notEqual(String(cur(r[2])), String(cur(r[0]))); a.equal(String(cur(r[4])), String(cur(r[0])));
  } },
  { id: "configs-integer-out-of-range", steps: [{ method: "PUT", path: "/v1/configs/U64%20Specific%20Settings/Mouse%20Sensitivity?value=99" }], check: ([r], a) => a.equal(r.status, 400) },
  { id: "configs-item-shape", steps: [{ method: "GET", path: "/v1/configs/C64%20and%20Cartridge%20Settings/Command%20Interface", dropKeys: ["current"] }],
    check: ([r], a) => { const it = json(r)["C64 and Cartridge Settings"]["Command Interface"]; a.equal(it.current, undefined); a.deepEqual(it.values, ["Disabled", "Enabled"]); a.equal(it.default, "Disabled"); } },

  // streams (route_streams.cc): every request here is refused before a stream starts.
  { id: "stream-start-without-ip", steps: [{ method: "PUT", path: "/v1/streams/video:start" }], check: ([r], a) => a.equal(r.status, 400) },
  { id: "stream-unknown-name", steps: [{ method: "PUT", path: `/v1/streams/screen:start?ip=${UNRESOLVABLE}` }], check: ([r], a) => a.equal(r.status, 404) },
  { id: "stream-video-palette-1", doc: ["data/ultimate/hardware.md palette=1 (#240)"], steps: [{ method: "PUT", path: `/v1/streams/video:start?ip=${UNRESOLVABLE}&palette=1` }], check: ([r], a) => a.ok(r.status >= 400) },
  { id: "stream-video-palette-0", doc: ["data/ultimate/hardware.md palette=0 (#240)"], steps: [{ method: "PUT", path: `/v1/streams/video:start?ip=${UNRESOLVABLE}&palette=0` }], check: ([r], a) => a.ok(r.status >= 400) },
  { id: "stream-video-palette-2", steps: [{ method: "PUT", path: `/v1/streams/video:start?ip=${UNRESOLVABLE}&palette=2` }], check: ([r], a) => a.equal(r.status, 400) },
  { id: "stream-audio-palette-0", steps: [{ method: "PUT", path: `/v1/streams/audio:start?ip=${UNRESOLVABLE}&palette=0` }], check: ([r], a) => a.equal(r.status, 400) },
  { id: "stream-unknown-parameter", steps: [{ method: "PUT", path: `/v1/streams/video:start?ip=${UNRESOLVABLE}&bogus=1` }], check: ([r], a) => a.equal(r.status, 400) },

  // runners and files with names that do not exist; drives with an invalid id.
  { id: "run-prg-missing-file", steps: [{ method: "PUT", path: "/v1/runners:run_prg?file=/nonexistent/x.prg" }], check: ([r], a) => a.ok(r.status >= 400) },
  { id: "run-crt-missing-file", steps: [{ method: "PUT", path: "/v1/runners:run_crt?file=/nonexistent/x.crt" }], check: ([r], a) => a.ok(r.status >= 400) },
  { id: "sidplay-missing-file", steps: [{ method: "PUT", path: "/v1/runners:sidplay?file=/nonexistent/x.sid" }], check: ([r], a) => a.ok(r.status >= 400) },
  { id: "file-info-missing", steps: [{ method: "GET", path: "/v1/files/%2Fnonexistent%2Fx.prg:info" }], check: ([r], a) => a.equal(r.status, 404) },
  { id: "drive-invalid-id", steps: [{ method: "PUT", path: "/v1/drives/z:on" }], check: ([r], a) => a.equal(r.status, 400) },

  // feature probes
  { id: "machine-input-get", steps: [{ method: "GET", path: "/v1/machine:input" }] },
  { id: "machine-menu-screen-no-menu", steps: [{ method: "GET", path: "/v1/machine:menu_screen" }] },
  { id: "machine-debugreg-get", steps: [{ method: "GET", path: "/v1/machine:debugreg" }] },
  { id: "machine-heap", doc: ["doc/c64u/c64-rest-api.md REST-012"], steps: [{ method: "GET", path: "/v1/machine:heap", keysOnly: true }] },
  { id: "machine-measure", doc: ["doc/c64u/c64-rest-api.md REST-012"], steps: [{ method: "GET", path: "/v1/machine:measure" }] },
  { id: "help-without-command", steps: [{ method: "GET", path: "/v1/help" }] },
  { id: "help-readmem", steps: [{ method: "GET", path: "/v1/help?command=machine:readmem" }] },

  // writemem parameter checks and the REST-visible byte at $0001.
  { id: "writemem-missing-address", steps: [{ method: "PUT", path: "/v1/machine:writemem?data=00" }], check: ([r], a) => a.equal(r.status, 400) },
  { id: "writemem-empty-data", steps: [{ method: "PUT", path: "/v1/machine:writemem?address=33c&data=" }], check: ([r], a) => a.equal(r.status, 400) },
  { id: "writemem-invalid-address", steps: [{ method: "PUT", path: "/v1/machine:writemem?address=zz&data=00" }], check: ([r], a) => a.equal(r.status, 400) },
  { id: "writemem-cpu-port", doc: ["REST-136"],
    steps: [{ method: "PUT", path: "/v1/machine:writemem?address=0001&data=37" }, { method: "GET", path: "/v1/machine:readmem?address=0000&length=2", keepBytes: true }] },

  // The ROM-area read records what REST observes. A program running on the 6510 is needed to prove a banking change.
  // REST-136 and REST-137 (knowledge coverage review H3): REST and CPU view of $00/$01 and $A000 before and after REST
  // flips LORAM; rest-conformance compares them (cpuPortComparison).
  { id: "writemem-cpu-port-visibility", doc: ["REST-136", "REST-137"], steps: [
    cpuPortRead, basicAreaRead, cpuViewRead,
    { method: "PUT", path: (prior) => `/v1/machine:writemem?address=0001&data=${(parseInt(cpuPort(prior), 16) ^ 1).toString(16).padStart(2, "0")}` },
    cpuPortRead, basicAreaRead, cpuViewRead,
  ], restore: {
    step: { method: "PUT", path: (prior) => `/v1/machine:writemem?address=0001&data=${cpuPort(prior)}` },
    verify: cpuPortRead,
    check: (prior, restored) => restored.body.hex === prior[0].body.hex,
  },
    check: ([before, beforeBasic, beforeCpu, write, after, afterBasic, afterCpu], a) => {
      a.equal(before.status, 200);
      a.equal(write.status, 200);
      a.equal(write.body.json.address, "0001-0001");
      a.equal(after.status, 200);
      a.match(after.body.hex, /^[0-9a-f]{4}$/);
      for (const read of [beforeBasic, afterBasic]) {
        a.equal(read.status, 200);
        a.match(read.body.hex, /^[0-9a-f]{8}$/);
      }
      for (const read of [beforeCpu, afterCpu]) {
        a.equal(read.status, 200);
        a.match(read.body.hex, /^[0-9a-f]{12}$/);
      }
    } },

  // configs names with a colon or a parent reference (TOOL-726), and an item only the C64U has (TOOL-069).
  { id: "configs-colon-category", steps: [{ method: "GET", path: "/v1/configs/Foo%3ABar" }], check: ([r], a) => a.ok(r.status >= 400) },
  { id: "configs-dotdot-category", steps: [{ method: "GET", path: "/v1/configs/%2E%2E" }], check: ([r], a) => a.ok(r.status >= 400) },
  // Recorded only: rest-conformance checks the C64U answer under ULT-185, so a different answer fails only that ID.
  { id: "configs-wake-on-wifi", doc: ["ULT-185"],
    steps: [{ method: "GET", path: "/v1/configs/U64%20Specific%20Settings/Wake%20On%20Wi-Fi", dropKeys: ["current"] }] },
  { id: "configs-power-on-after-power-loss", doc: ["TOOL-069"],
    steps: [{ method: "GET", path: "/v1/configs/U64%20Specific%20Settings/Power%20On%20After%20Power%20Loss", dropKeys: ["current"] }] },
  // configs name patterns (ULT-092): category and item as patterns without regard to case; PUT to an unknown category or
  // item answers 404 and changes nothing (the mock used to answer 200 and create the entry, review cycle 4 finding 1).
  { id: "configs-wildcard-item", doc: ["ULT-092"], steps: [{ method: "GET", path: "/v1/configs/c64*/command%20int*", dropKeys: ["current"] }] },
  { id: "configs-put-unknown-category", doc: ["ULT-092"], steps: [{ method: "PUT", path: "/v1/configs/NoSuchCategory/Foo?value=1" }], check: ([r], a) => a.equal(r.status, 404) },
  { id: "configs-put-unknown-item", doc: ["ULT-092"], steps: [{ method: "PUT", path: "/v1/configs/U64%20Specific%20Settings/NoSuchItem?value=1" }], check: ([r], a) => a.equal(r.status, 404) },

  // Disk image creation (route_files.cc create_*): track ranges. Files go to /Temp/_kc-scratch, which the device
  // recorder creates and removes; the failing requests create nothing.
  { id: "create-d64-tracks-41", doc: ["doc/c64u/c64-rest-api.md REST-121"],
    steps: [{ method: "PUT", path: "/v1/files/Temp/_kc-scratch/t41.d64:create_d64?tracks=41&diskname=KC" },
      { method: "GET", path: "/v1/files/Temp/_kc-scratch/t41.d64:info", dropKeys: ["date", "time"] }] },
  { id: "create-d64-tracks-42", steps: [{ method: "PUT", path: "/v1/files/Temp/_kc-scratch/t42.d64:create_d64?tracks=42" }], check: ([r], a) => a.equal(r.status, 400) },
  { id: "create-d64-tracks-34", steps: [{ method: "PUT", path: "/v1/files/Temp/_kc-scratch/t34.d64:create_d64?tracks=34" }], check: ([r], a) => a.equal(r.status, 400) },
  { id: "create-dnp-tracks-0", steps: [{ method: "PUT", path: "/v1/files/Temp/_kc-scratch/t0.dnp:create_dnp?tracks=0" }], check: ([r], a) => a.equal(r.status, 400) },
  { id: "create-dnp-missing-tracks", steps: [{ method: "PUT", path: "/v1/files/Temp/_kc-scratch/tn.dnp:create_dnp" }], check: ([r], a) => a.equal(r.status, 400) },
];

/** Files the create-* cases may leave in /Temp/_kc-scratch (removed by the device recorder). */
export const CREATED_FILES = ["t41.d64", "t42.d64", "t34.d64", "t0.dnp", "tn.dnp"];

// Structure of a JSON value: object keys with the shape of each value, arrays by their first element, scalars by type.
function shape(v) {
  if (Array.isArray(v)) return v.length ? [shape(v[0])] : [];
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x)]));
  return typeof v;
}

function stripVolatile(v, drop = VOLATILE_KEYS) {
  if (Array.isArray(v)) return v.map((x) => stripVolatile(x, drop));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([k]) => !drop.includes(k)).map(([k, x]) => [k, stripVolatile(x, drop)]));
  return v;
}

/** Normalised form of one response (see the header comment). */
export function normaliseResponse(status, contentType, bytes, { keepBytes = false, dropKeys = [], keysOnly = false, textLimit = 80 } = {}) {
  const ct = (contentType ?? "").split(";")[0].trim();
  const text = Buffer.from(bytes).toString("latin1");
  if (ct === "application/json" || /^\s*\{/.test(text)) {
    try {
      const parsed = stripVolatile(JSON.parse(text), [...VOLATILE_KEYS, ...dropKeys]);
      return { status, contentType: "application/json", json: keysOnly ? shape(parsed) : parsed };
    } catch { /* fall through */ }
  }
  if (ct === "application/octet-stream") return { status, contentType: ct, length: bytes.length, ...(keepBytes ? { hex: hex(bytes) } : {}) };
  return { status, contentType: ct, length: bytes.length, text: text.slice(0, textLimit) };
}

/**
 * One HTTP/1.1 request written to a node:net socket, so the path is sent byte for byte. fetch and the WHATWG URL parser
 * remove dot segments (/v1/configs/%2E%2E becomes /v1/), and so does Bun's node:http client; Node's node:http does not.
 * The response ends at its Content-Length or last chunk, or else when the connection closes; a chunked body is decoded.
 */
export function rawRequest(baseUrl, method, requestPath, { headers = {}, body, timeoutMs = 15000 } = {}) {
  const base = new URL(baseUrl);
  const port = Number(base.port || 80);
  const payload = body === undefined ? undefined : Buffer.from(body);
  // Content-Length 0 on a PUT or POST without a body, as fetch sends it.
  const all = { Host: base.port ? `${base.hostname}:${base.port}` : base.hostname, ...headers, Connection: "close",
    ...(payload ? { "Content-Length": String(payload.length) } : method === "GET" ? {} : { "Content-Length": "0" }) };
  const head = `${method} ${requestPath} HTTP/1.1\r\n${Object.entries(all).map(([k, v]) => `${k}: ${v}\r\n`).join("")}\r\n`;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let done = false;
    const finish = (raw) => { done = true; sock.destroy(); try { resolve(parseHttpResponse(raw)); } catch (e) { reject(e); } };
    // write, not end: Bun's node:http server drops a request whose connection the client half-closed.
    const sock = net.connect({ host: base.hostname, port }, () => sock.write(payload ? Buffer.concat([Buffer.from(head, "latin1"), payload]) : Buffer.from(head, "latin1")));
    sock.setTimeout(timeoutMs, () => sock.destroy(new Error(`timeout after ${timeoutMs} ms: ${method} ${requestPath}`)));
    // Bun's node:http server keeps the connection open after an asynchronous response despite Connection: close, so
    // the response ends when its Content-Length or the last chunk has arrived, or else when the connection closes.
    sock.on("data", (c) => { chunks.push(c); const raw = Buffer.concat(chunks); if (!done && responseComplete(raw)) finish(raw); });
    sock.on("error", (e) => { if (!done) reject(e); });
    sock.on("close", () => { if (!done) finish(Buffer.concat(chunks)); });
  });
}

/** True when `raw` holds a whole response whose end is marked by Content-Length or the final chunk. */
function responseComplete(raw) {
  const end = raw.indexOf("\r\n\r\n");
  if (end < 0) return false;
  const head = raw.subarray(0, end).toString("latin1");
  const len = /\r\ncontent-length:\s*(\d+)/i.exec(head);
  if (len) return raw.length - end - 4 >= Number(len[1]);
  if (/\r\ntransfer-encoding:\s*chunked/i.test(head)) return raw.subarray(end + 4).toString("latin1").endsWith("0\r\n\r\n"); // last chunk, no trailers
  return false;
}

/** Status, content type and body of a complete HTTP/1.x response (Content-Length, chunked, or read to the end). */
export function parseHttpResponse(raw) {
  const end = raw.indexOf("\r\n\r\n");
  if (end < 0) throw new Error(`incomplete HTTP response (${raw.length} bytes)`);
  const lines = raw.subarray(0, end).toString("latin1").split("\r\n");
  const m = /^HTTP\/1\.[01] (\d{3})/.exec(lines[0]);
  if (!m) throw new Error(`not an HTTP response: ${lines[0]}`);
  const h = Object.fromEntries(lines.slice(1).map((l) => { const i = l.indexOf(":"); return [l.slice(0, i).trim().toLowerCase(), l.slice(i + 1).trim()]; }));
  let bytes = raw.subarray(end + 4);
  if (/chunked/i.test(h["transfer-encoding"] ?? "")) {
    const parts = [];
    for (let at = 0; ;) {
      const eol = bytes.indexOf("\r\n", at);
      const size = parseInt(bytes.subarray(at, eol).toString("latin1"), 16);
      if (!(size > 0)) break;
      parts.push(bytes.subarray(eol + 2, eol + 2 + size));
      at = eol + 2 + size + 2;
    }
    bytes = Buffer.concat(parts);
  } else if (h["content-length"] !== undefined) bytes = bytes.subarray(0, Number(h["content-length"]));
  return { status: Number(m[1]), contentType: h["content-type"] ?? null, bytes: Buffer.from(bytes) };
}

/** Run one case against `baseUrl` with rawRequest (path sent unchanged). Returns [{ request, status, body }] for every step. */
export async function runRestCase(baseUrl, def, { headers = {}, timeoutMs = 15000 } = {}) {
  const out = [];
  const send = async (step, onSend) => {
    const path = typeof step.path === "function" ? step.path(out) : step.path;
    const body = typeof step.body === "function" ? step.body(out) : step.body;
    onSend?.();
    const res = await rawRequest(baseUrl, step.method, path, { headers: { ...headers, ...(step.headers ?? {}) }, body, timeoutMs });
    const norm = normaliseResponse(res.status, res.contentType, res.bytes, step);
    // A computed path depends on the device state (for example the value to restore), so it is not recorded.
    out.push({ request: { method: step.method, path: typeof step.path === "function" ? "(computed)" : path }, record: step.record !== false, status: res.status, body: norm });
  };
  let needsRestore = false;
  try {
    for (const step of def.steps) await send(step, () => { if (def.restore && step.method !== "GET") needsRestore = true; });
  } finally {
    if (needsRestore) {
      await send(def.restore.step);
      const restored = out.at(-1);
      if (restored.status !== 200 || (restored.body.json?.errors ?? []).length) {
        throw new Error(`REST case ${def.id} failed to restore its original value (HTTP ${restored.status})`);
      }
      await send(def.restore.verify);
      if (out.at(-1).status !== 200 || !def.restore.check(out, out.at(-1))) {
        throw new Error(`REST case ${def.id} did not read back the original value after restoring it`);
      }
    }
  }
  return out;
}

/** The recorded form of a case run: the steps marked for recording, without the `record` flag. */
export function recordable(results) {
  return results.filter((r) => r.record).map(({ request, body }) => ({ request, ...body }));
}
