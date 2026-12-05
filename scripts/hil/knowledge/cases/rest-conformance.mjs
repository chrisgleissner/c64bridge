// Records the device's answers to the shared REST definitions (test/conformance/rest-cases.mjs) into
// test/fixtures/knowledge/rest/<target>-<firmware>.json, which test/restMockConformance.test.mjs replays against
// the mock. The fixture's `exclusions` (mock differences kept on purpose, with reasons) survive a re-recording.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { REPO } from "../../session.mjs";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { makeScratch, removeScratch } from "../ftp.mjs";
import { CPU_VIEW, CREATED_FILES, REST_CASES, cpuPortComparison, rawRequest, recordable, runRestCase } from "../../../../test/conformance/rest-cases.mjs";

// The assertion checks of this case: each ID names the recorded definitions it reads and a check of the claim in the
// documents (marker text quoted). The definitions' own `check` (firmware-independent status codes) is a separate check.
// REST-077 ("writing to 6510 I/O registers is not possible") is not listed: the definition writemem-cpu-port writes the
// value $37 that $0001 already holds and reads back RAM, so it cannot distinguish a write to the CPU port.
const json = (r) => r?.json ?? {};
const measure501 = (m) => m.status === 501 && (json(m).errors ?? []).some((e) => /does not support timing measurement/.test(e));

// GET with the path sent byte for byte (rawRequest over node:net; fetch would remove dot segments such as %2E%2E).
async function rawGet(host, p) {
  const r = await rawRequest(`http://${host}`, "GET", p, { timeoutMs: 10000 });
  const text = r.bytes.toString("latin1");
  let body;
  try { body = /json/.test(r.contentType ?? "") ? JSON.parse(text) : undefined; } catch { /* not JSON */ }
  return { status: r.status, contentType: r.contentType ?? "", text, json: body };
}
export const ASSERTION_CHECKS = [
  // machine:measure: the documents state 501 as measured on the C64U 1.2.1 and the U64 ea0ec543 (both targets of this case),
  // so the checks require 501 with the recorded error text; a 200 would contradict the measured clause.
  { ids: ["REST-012"], defs: ["machine-measure"], what: "a call the product cannot perform is registered and answers 501 (machine:measure on the measured C64U and U64)",
    check: (target, { "machine-measure": [m] }) => [measure501(m), `machine:measure HTTP ${m.status} ${JSON.stringify(json(m).errors)}`] },
  { ids: ["REST-113", "TOOL-090"], defs: ["stream-video-palette-1"], targets: ["c64u"], what: "C64U 1.2.1 refuses palette=1 with 400 'Function start does not have parameter palette'",
    check: (target, { "stream-video-palette-1": [r] }) => [r.status === 400 && (json(r).errors ?? []).some((e) => /does not have parameter palette/.test(e)), `HTTP ${r.status} ${JSON.stringify(json(r).errors)}`] },
  { ids: ["REST-138"], defs: ["stream-video-palette-0"], targets: ["c64u"], what: "C64U 1.2.1 refuses palette=0 with the same 400 'Function start does not have parameter palette'",
    check: (target, { "stream-video-palette-0": [r] }) => [r.status === 400 && (json(r).errors ?? []).some((e) => /does not have parameter palette/.test(e)), `HTTP ${r.status} ${JSON.stringify(json(r).errors)}`] },
  { ids: ["REST-113b", "STRM-011"], defs: ["stream-video-palette-1", "stream-video-palette-2", "stream-audio-palette-0"], targets: ["u64"],
    what: "U64 ea0ec543 accepts palette=1 for video and answers 400 'Palette must be 0 or 1 and is only valid for the video stream' for palette=2 and for audio",
    check: (target, { "stream-video-palette-1": [p1], "stream-video-palette-2": [p2], "stream-audio-palette-0": [a0] }) => {
      const palErr = (r) => r.status === 400 && (json(r).errors ?? []).some((e) => /Palette must be 0 or 1/.test(e));
      // palette=1 to an unresolvable host fails on the host name, not on the parameter.
      const p1ok = !(json(p1).errors ?? []).some((e) => /palette/i.test(e));
      return [p1ok && palErr(p2) && palErr(a0), `palette=1 HTTP ${p1.status} ${JSON.stringify(json(p1).errors)}; palette=2 HTTP ${p2.status}; audio HTTP ${a0.status} ${JSON.stringify(json(a0).errors)}`];
    } },
  { ids: ["ULT-084"], defs: ["version", "machine-measure"], what: "GET /v1/version returns 0.1; machine:measure answers 501 without a bus-measure unit (measured C64U and U64)",
    check: (target, { version: [v], "machine-measure": [m] }) => [v.status === 200 && json(v).version === "0.1" && measure501(m), `version HTTP ${v.status} ${JSON.stringify(json(v).version)}, measure HTTP ${m.status}`] },
  { ids: ["ULT-083"], defs: ["machine-input-get", "machine-debugreg-get"], targets: ["u64", "c64u"], what: "U64 family: machine:input and machine:debugreg are registered (the U2 part of the statement is not measured)",
    check: (target, { "machine-input-get": [i], "machine-debugreg-get": [d] }) => [i.status === 200 && d.status === 200, `input HTTP ${i.status}, debugreg HTTP ${d.status}`] },
  { ids: ["REST-121"], defs: ["create-d64-tracks-41"], what: "create_d64 accepts tracks=41 (41-track image of 200960 bytes)",
    check: (target, { "create-d64-tracks-41": [c] }) => [c.status === 200 && json(c).tracks === 41 && json(c).bytes_written === 200960, `HTTP ${c.status} ${JSON.stringify(json(c))}`] },
  // H2: the C64U is a U64-II build; ULT-185 states the item from the Elite II source and is not verified on the C64U.
  { ids: ["ULT-185"], defs: ["configs-wake-on-wifi"], targets: ["c64u"], what: "C64U has 'Wake On Wi-Fi' with Disabled/Enabled, default Disabled",
    check: (target, { "configs-wake-on-wifi": [r] }) => {
      const it = json(r)["U64 Specific Settings"]?.["Wake On Wi-Fi"];
      return [r.status === 200 && JSON.stringify(it?.values) === JSON.stringify(["Disabled", "Enabled"]) && it?.default === "Disabled", `HTTP ${r.status} ${JSON.stringify(it)}`];
    } },
  // H3: REST-136 is the answer to the write of $0001; REST-137 that readmem of $0000 returns RAM, not the direction register
  // that the 6510 reads (the parked program stores its own reads at CPU_VIEW).
  // REST-136: PUT address=0001 data=37 answers 200 0001-0001 and readmem 0000 length 2 returns $37 at $0001. $0000 is the
  // RAM below the port: the KERNAL reset left $2F there on the U64 ae97834cc, so its byte is recorded, not checked.
  { ids: ["REST-136"], defs: ["writemem-cpu-port"], what: "PUT writemem address=0001 data=37 answers 200 0001-0001 and readmem returns $37 at $0001",
    check: (target, { "writemem-cpu-port": [w, r] }) => [w?.status === 200 && json(w).address === "0001-0001" && r?.status === 200 && /^[0-9a-f]{2}37$/.test(r.hex ?? ""), `PUT HTTP ${w?.status} ${JSON.stringify(json(w))}; readmem HTTP ${r?.status} ${r?.hex}`] },
  // REST-137: after REST writes $0001 with LORAM flipped, REST reads the written value while the parked 6510 reads its
  // unchanged port value and BASIC ROM at $A000 (its own reads at CPU_VIEW): REST addresses the RAM below the port.
  { ids: ["REST-137"], defs: ["writemem-cpu-port-visibility"], what: "REST writemem/readmem of $0001 address the RAM below the 6510 port: REST shows the written value, the CPU keeps its port value and BASIC ROM",
    check: (target, { "writemem-cpu-port-visibility": steps }) => {
      const c = cpuPortComparison(steps);
      return [c.restShowsWrite && c.cpuPortUnchanged && c.cpuA000Unchanged, JSON.stringify(c)];
    } },
  { ids: ["TOOL-069"], defs: ["configs-power-on-after-power-loss"], targets: ["c64u"], what: "C64U has 'Power On After Power Loss' with Off/On/Last State, default Off",
    check: (target, { "configs-power-on-after-power-loss": [r] }) => {
      const it = json(r)["U64 Specific Settings"]?.["Power On After Power Loss"];
      return [r.status === 200 && JSON.stringify(it?.values) === JSON.stringify(["Off", "On", "Last State"]) && it?.default === "Off", JSON.stringify(it)];
    } },
  // Route rows of doc/c64u/c64-rest-api.md and doc/vice/vice-bm-vs-c64u-rest.md whose whole statement the recorded
  // definitions measure (sweep-1 M3: a c64u target needs C64U evidence). `extra` holds the case's own calls below.
  { ids: ["REST-004"], defs: ["version", "info", "readmem-length-zero", "stream-unknown-parameter"], what: "JSON responses include an errors array",
    check: (target, raw) => { const all = Object.values(raw).map(([r]) => r); return [all.every((r) => Array.isArray(json(r).errors)), all.map((r) => `${r.status} ${JSON.stringify(json(r).errors)}`).join("; ")]; } },
  { ids: ["REST-005"], defs: ["readmem-default-length", "readmem-length-zero", "machine-measure"], what: "binary success responses are application/octet-stream; an error from such a call is JSON with errors",
    check: (target, { "readmem-default-length": [ok], "readmem-length-zero": [bad], "machine-measure": [m] }) => {
      const binOk = (r) => r.status === 200 && r.contentType === "application/octet-stream";
      const jsonErr = (r) => r.status >= 400 && /json/.test(r.contentType) && (json(r).errors ?? []).length > 0;
      return [binOk(ok) && jsonErr(bad) && (binOk(m) || jsonErr(m)), `readmem ${ok.status} ${ok.contentType}; length 0 ${bad.status} ${bad.contentType}; measure ${m.status} ${m.contentType}`];
    } },
  { ids: ["REST-010"], defs: ["stream-unknown-parameter"], what: "an undeclared argument answers 400 'Function <command> does not have parameter <name>'",
    check: (target, { "stream-unknown-parameter": [r] }) => [r.status === 400 && (json(r).errors ?? []).includes("Function start does not have parameter bogus"), `HTTP ${r.status} ${JSON.stringify(json(r).errors)}`] },
  { ids: ["REST-011"], defs: ["readmem-missing-address", "stream-start-without-ip", "create-dnp-missing-tracks"], what: "a missing required argument answers 400",
    check: (target, raw) => { const all = Object.values(raw).map(([r]) => r); return [all.every((r) => r.status === 400), all.map((r) => `${r.status} ${JSON.stringify(json(r).errors)}`).join("; ")]; } },
  { ids: ["REST-020", "VICE-013"], defs: ["version", "info"], what: "GET /v1/version returns the REST API version and GET /v1/info the device information",
    check: (target, { version: [v], info: [i] }) => [v.status === 200 && json(v).version === "0.1" && i.status === 200 && typeof json(i).product === "string", `version ${v.status} ${json(v).version}; info ${i.status} ${json(i).product}`] },
  { ids: ["REST-132"], defs: ["version", "info"], targets: ["c64u"], what: "the C64 Ultimate numbers its firmware 1.x and has REST and /v1/info",
    check: (target, { version: [v], info: [i] }) => [v.status === 200 && i.status === 200 && /^1\./.test(json(i).firmware_version ?? ""), `version ${v.status}; info ${i.status} firmware ${json(i).firmware_version}`] },
  { ids: ["REST-133"], defs: ["info"], what: "/v1/info formats core_version as 1.%02x and fpga_version as 1%02x (lower-case hex)",
    check: (target, { info: [i] }) => [/^1\.[0-9a-f]{2}$/.test(json(i).core_version ?? "") && /^1[0-9a-f]{2}$/.test(json(i).fpga_version ?? ""), `core ${json(i).core_version}, fpga ${json(i).fpga_version}`] },
  { ids: ["REST-023"], defs: ["info"], targets: ["c64u"], what: "/v1/info carries product, firmware_version, git_commit_hash, fpga_version, core_version, hostname, unique_id, ethernet_mac, wifi_mac (the C64U has both interfaces)",
    check: (target, raw, { info }) => { const keys = ["product", "firmware_version", "git_commit_hash", "fpga_version", "core_version", "hostname", "unique_id", "ethernet_mac", "wifi_mac"]; const miss = keys.filter((k) => !(k in (info ?? {}))); return [miss.length === 0, miss.length ? `missing ${miss.join(", ")}` : "all present"]; } },
  { ids: ["REST-079", "VICE-009"], defs: ["readmem-default-length", "readmem-full-64k", "readmem-length-zero", "readmem-length-over-64k", "readmem-past-ffff"], what: "readmem returns binary data; length 1 to 65536, default 256; the read may not pass $FFFF",
    check: (target, { "readmem-default-length": [d], "readmem-full-64k": [f], "readmem-length-zero": [z], "readmem-length-over-64k": [o], "readmem-past-ffff": [p] }) =>
      [d.status === 200 && d.length === 256 && f.status === 200 && f.length === 65536 && z.status === 400 && o.status === 400 && p.status === 400, `default ${d.status}/${d.length}, 65536 ${f.status}/${f.length}, 0 ${z.status}, 65537 ${o.status}, past $FFFF ${p.status}`] },
  { ids: ["REST-080"], defs: ["machine-debugreg-get"], targets: ["u64", "c64u"], what: "GET machine:debugreg answers 200 with a two-digit hexadecimal value",
    check: (target, { "machine-debugreg-get": [r] }) => [r.status === 200 && /^[0-9A-F]{2}$/i.test(json(r).value ?? ""), `HTTP ${r.status} ${JSON.stringify(json(r))}`] },
  { ids: ["REST-083"], defs: ["machine-measure"], what: "machine:measure answers 501 'does not support timing measurement' on the measured C64U 1.2.1 and U64 ea0ec543",
    check: (target, { "machine-measure": [m] }) => [measure501(m), `HTTP ${m.status} ${JSON.stringify(json(m).errors)}`] },
  { ids: ["REST-084"], defs: ["machine-heap"], what: "machine:heap returns free, min_ever_free and total",
    check: (target, { "machine-heap": [r] }) => [r.status === 200 && ["free", "min_ever_free", "total"].every((k) => json(r)[k] === "number" || typeof json(r)[k] === "number"), `HTTP ${r.status} ${JSON.stringify(json(r))}`] },
  { ids: ["REST-022"], defs: [], what: "GET /v1/help returns the same fixed HTML page whatever command names",
    check: (target, raw, { extra }) => { const [a, b] = extra.help; return [a.status === 200 && b.status === 200 && /html/.test(a.contentType) && a.text === b.text, `${a.status} ${a.contentType} ${a.text.length} bytes; ${b.status} ${b.text.length} bytes; equal ${a.text === b.text}`]; } },
  { ids: ["REST-050", "REST-051", "REST-052", "VICE-021"], defs: ["configs-item-shape"], what: "GET /v1/configs lists the categories; GET /v1/configs/{category} and /{category}/{item} return items and accept wildcards",
    check: (target, { "configs-item-shape": [item] }, { extra }) => {
      const { all, category, categoryWild, itemWild } = extra.configs;
      const cats = all.json?.categories ?? [];
      const ok = all.status === 200 && cats.includes("U64 Specific Settings") && item.status === 200
        && category.status === 200 && "CPU Speed" in (category.json?.["U64 Specific Settings"] ?? {})
        && categoryWild.status === 200 && "U64 Specific Settings" in (categoryWild.json ?? {})
        && itemWild.status === 200 && "CPU Speed" in (itemWild.json?.["U64 Specific Settings"] ?? {});
      return [ok, `all ${all.status} (${cats.length} categories); category ${category.status}; U64* ${categoryWild.status} ${Object.keys(categoryWild.json ?? {}).filter((k) => k !== "errors").join("|")}; item CPU* ${itemWild.status} ${Object.keys(itemWild.json?.["U64 Specific Settings"] ?? {}).join("|")}`];
    } },
  // ULT-092, ULT-182 (data/ultimate/hardware.md): PUT matches category and item as patterns without regard to case and takes the
  // first match; an unknown category or item answers 404; POST matches names exactly apart from case, without patterns.
  // Every write here is refused (a value out of range or not a choice), so no setting changes. "Saved only by
  // save_to_flash" is not checked (it needs a reboot) and stays from the source.
  { ids: ["ULT-092", "ULT-182"], defs: [], what: "configs PUT: patterns, case-insensitive, first match, 404 for an unknown category or item; POST: exact names apart from case, no patterns",
    check: (target, raw, { extra }) => {
      const { category, putUnknownCategory: uc, putUnknownItem: ui, putFirstMatch: fm, postPattern: pp, postLowerCase: pl } = extra.configs;
      const errs = (r) => json(r).errors ?? [];
      const firstMouse = Object.keys(category.json?.["U64 Specific Settings"] ?? {}).find((k) => /^mouse/i.test(k));
      const ok = uc.status === 404 && errs(uc).includes("There is no config category that matches 'NoSuchCategory'")
        && ui.status === 404 && errs(ui).includes("Item 'NoSuchItem' not found in this configuration category [U64 Specific Settings].")
        && firstMouse !== undefined && fm.status === 400 && errs(fm).some((e) => e.endsWith(`for item ${firstMouse}`))
        && pp.status === 400 && errs(pp).includes("'U64*' is not a valid configuration category name.")
        && pl.status === 400 && errs(pl).includes("Value 99 is outside of the allowable range (1-16)");
      return [ok, [uc, ui, fm, pp, pl].map((r) => `${r.status} ${JSON.stringify(errs(r))}`).join("; ") + `; first Mouse* item ${firstMouse}`];
    } },
  // TOOL-726: runRestCase sends each path unchanged (rawRequest over node:net), so the recorded definition configs-dotdot-category is
  // the configs route's answer for category '..'. A fetch-based recording held the unknown-route answer for GET /v1/
  // instead (fetch removes %2E%2E as a dot segment). %3A in a route name (machine%3Areadmem) is checked with a raw call (extra.raw).
  { ids: ["TOOL-726"], defs: ["configs-colon-category", "configs-dotdot-category"], what: "%3A in a route name answers 404; '..' is not normalised (configs/%2E%2E = category '..'); an escape inside a category segment is decoded",
    check: (target, { "configs-colon-category": [c], "configs-dotdot-category": [dotdot] }, { extra }) => {
      const { colonRoute } = extra.raw;
      const catErr = (r, name) => r.status === 404 && (json(r).errors ?? []).includes(`No configuration category matches '${name}'.`);
      return [catErr(dotdot, "..") && colonRoute.status === 404 && !colonRoute.json && catErr(c, "Foo:Bar"),
        `configs/%2E%2E HTTP ${dotdot.status} ${JSON.stringify(json(dotdot).errors)}; machine%3Areadmem HTTP ${colonRoute.status} ${colonRoute.text.length} bytes; configs/Foo%3ABar HTTP ${c.status} ${JSON.stringify(json(c).errors)}`];
    } },
];

// Changing LORAM can hide BASIC ROM. Keep the CPU in RAM with interrupts disabled during the external writes.
const CPU_PORT_READY = 0xcfff;
// The loop copies what the 6510 reads at $00, $01 and $A000-$A003 to CPU_VIEW (REST-137): REST reads the CPU's view.
const cpuPortIdle = `${BASIC_STUB}
start: sei
 lda #$7f
 sta $dd0d
 lda $dd0d
 lda #$a5
 sta $cfff
idle: lda $00
 sta $${CPU_VIEW.toString(16)}
 lda $01
 sta $${(CPU_VIEW + 1).toString(16)}
 ldx #3
cp: lda $a000,x
 sta $${(CPU_VIEW + 2).toString(16)},x
 dex
 bpl cp
 jmp idle
`;

export async function runDefinition(ctx, host, def) {
  const run = () => runRestCase(`http://${host}`, def);
  if (!def.id.startsWith("writemem-cpu-port")) return run();
  try {
    await ctx.writemem(CPU_PORT_READY, [0]);
    await ctx.runPrg(cpuPortIdle);
    await ctx.waitByte(CPU_PORT_READY, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 20000 });
    return await run();
  } finally {
    await ctx.reset();
  }
}

/** Hash the exact definitions that produced this fixture, including the case-local requests. */
export function restInputsSha256(inputs = [
  fs.readFileSync(new URL(import.meta.url)),
  fs.readFileSync(new URL("../../../../test/conformance/rest-cases.mjs", import.meta.url)),
]) {
  const hash = crypto.createHash("sha256");
  for (const input of inputs) hash.update(String(input.length)).update("\0").update(input);
  return hash.digest("hex");
}

/** Where a run writes the recorded fixture: the committed fixture only for a run that writes ledger rows. */
export function fixtureFile(ctx, fw) {
  const dir = ctx.recordFixtures === false ? ctx.artifactDir : path.join(REPO, "test/fixtures/knowledge/rest");
  return path.join(dir, `${ctx.target}-${fw}.json`);
}

export default {
  assertions: ["A:REST-012", "A:REST-113", "A:REST-113b", "A:REST-136", "A:REST-137", "A:REST-138", "A:ULT-185", "A:STRM-011", "A:ULT-083", "A:ULT-084", "A:REST-121", "A:TOOL-069", "A:TOOL-090", "A:TOOL-726",
    "A:REST-004", "A:REST-005", "A:REST-010", "A:REST-011", "A:REST-020", "A:VICE-013", "A:REST-132", "A:REST-023", "A:REST-079", "A:VICE-009",
    "A:REST-080", "A:REST-083", "A:REST-084", "A:REST-133", "A:REST-022", "A:REST-050", "A:REST-051", "A:REST-052", "A:VICE-021", "A:ULT-092", "A:ULT-182"],
  targets: ["u64", "c64u"],
  needs: ["machine:input", "machine:debugreg", "streams", "config:U64 Specific Settings"],
  description: "REST interface: status codes, error texts and state changes of the shared definitions in test/conformance/rest-cases.mjs, recorded as a mock fixture",
  noReset: true,
  timeoutMs: 300000,
  async run(ctx) {
    const inputsSha256 = restInputsSha256();
    const cases = {};
    const host = HOSTS[ctx.target];
    const leftover = makeScratch(host, "/Temp");
    ctx.check("scratch folder", leftover, "cannot create /Temp/_kc-scratch");
    if (leftover?.length) ctx.observe("scratchLeftover", leftover);
    try {
      for (const def of REST_CASES) {
        let res;
        try { res = await runDefinition(ctx, host, def); }
        catch (e) { ctx.check(def.id, false, `request failed: ${e.message}`); continue; }
        cases[def.id] = recordable(res);
        if (def.check) {
          try { def.check(res, assert); } catch (e) { ctx.check(def.id, false, e.message.split("\n")[0]); }
        }
      }
    } finally {
      const left = removeScratch(host, "/Temp", CREATED_FILES, leftover || []);
      ctx.check("scratch cleanup", left.length === 0, `left in /Temp/_kc-scratch: ${left.join(", ")}`);
    }
    // Calls of this case only (not recorded in the fixture): help with two command values, configuration reads.
    const send = async (method, p, body) => {
      const r = await ctx.rest(method, p, body === undefined ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
      return { status: r.status, contentType: r.contentType ?? "", text: r.text ?? "", json: r.json };
    };
    const get = (p) => send("GET", p);
    const extra = {
      help: [await get("/v1/help?command=machine:readmem"), await get("/v1/help?command=runners:run_prg")],
      raw: {
        colonRoute: await rawGet(host, "/v1/machine%3Areadmem?address=0400&length=1"),
      },
      configs: {
        all: await get("/v1/configs"),
        category: await get("/v1/configs/U64%20Specific%20Settings"),
        categoryWild: await get("/v1/configs/U64*"),
        itemWild: await get("/v1/configs/U64%20Specific%20Settings/CPU*"),
        // ULT-092: writes that the firmware refuses, so no setting changes.
        putUnknownCategory: await send("PUT", "/v1/configs/NoSuchCategory/Foo?value=1"),
        putUnknownItem: await send("PUT", "/v1/configs/U64%20Specific%20Settings/NoSuchItem?value=1"),
        putFirstMatch: await send("PUT", "/v1/configs/u64*/MOUSE*?value=99"),
        postPattern: await send("POST", "/v1/configs", { "U64*": { "Mouse Sensitivity": 99 } }),
        postLowerCase: await send("POST", "/v1/configs", { "u64 specific settings": { "mouse sensitivity": 99 } }),
      },
    };
    ctx.observe("rawCalls", Object.fromEntries(Object.entries(extra.raw).map(([k, v]) => [k, `${v.status} ${v.contentType} ${JSON.stringify(v.json?.errors ?? v.text.slice(0, 40))}`])));
    ctx.observe("extraCalls", { help: extra.help.map((h) => `${h.status} ${h.contentType} ${h.text.length}`), configs: Object.fromEntries(Object.entries(extra.configs).map(([k, v]) => [k, `${v.status} ${Object.keys(v.json ?? {}).filter((x) => x !== "errors").slice(0, 4).join("|")}`])) });
    for (const a of ASSERTION_CHECKS) {
      if (a.targets && !a.targets.includes(ctx.target)) { ctx.notApplicable(a.ids, `${a.what}: stated for ${a.targets.join(", ")} only`); continue; }
      const raw = Object.fromEntries(a.defs.map((d) => [d, cases[d]]));
      if (a.defs.some((d) => !raw[d])) { ctx.check(a.what, false, `definition missing: ${a.defs.filter((d) => !raw[d]).join(", ")}`, a.ids); continue; }
      const result = a.check(ctx.target, raw, { info: ctx.info, extra });
      // null: the recorded answers cannot decide the claim; no check runs, so the IDs get not-checked.
      if (result === null) { ctx.observe(`undecided ${a.ids.join(" ")}`, Object.fromEntries(a.defs.map((d) => [d, raw[d]]))); continue; }
      const [ok, detail] = result;
      ctx.check(a.what, ok, detail, a.ids);
    }
    // Build label as in doc/knowledge/sources.md "Firmware builds": the release version only for a released build,
    // otherwise the first 8 digits of git_commit_hash (a development build keeps the last release's version string).
    const RELEASE_COMMITS = { "1.2.1": "3811a3e2", "3.15a": "dddd29b2" };
    const hash = String(ctx.info.git_commit_hash ?? "");
    const released = RELEASE_COMMITS[ctx.info.firmware_version];
    const fw = released && hash.startsWith(released) ? ctx.info.firmware_version : hash.slice(0, 8) || ctx.info.firmware_version;
    // A run without a ledger row (--no-ledger) must not replace a committed fixture: the fixture names the ledger row
    // of its recording (test/restMockConformance.test.mjs), so it goes into the artifact directory instead.
    const file = fixtureFile(ctx, fw);
    const committed = path.join(REPO, "test/fixtures/knowledge/rest", `${ctx.target}-${fw}.json`);
    const old = fs.existsSync(committed) ? JSON.parse(fs.readFileSync(committed, "utf8")) : {};
    const fixture = {
      target: ctx.target, product: ctx.info.product, firmware: fw, reportedFirmware: ctx.info.firmware_version, gitCommitHash: hash, core: ctx.info.core_version, fpga: ctx.info.fpga_version,
      recorded: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
      normaliser: "normaliseResponse() in test/conformance/rest-cases.mjs: drops unique_id, ethernet_mac, wifi_mac, hostname; binary bodies as length (+ hex where the step sets keepBytes); dropKeys and keysOnly per step",
      inputsSha256,
      exclusions: old.exclusions ?? {},
      cases,
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const text = `${JSON.stringify(fixture, null, 2)}\n`;
    fs.writeFileSync(file, text);
    ctx.observe("fixture", path.relative(REPO, file));
    ctx.observe("inputsSha256", inputsSha256);
    // The ledger row names the exact bytes it recorded: a later re-recording or hand edit of the fixture changes the hash.
    ctx.observe("fixtureSha256", crypto.createHash("sha256").update(text).digest("hex"));
    ctx.observe("statuses", Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, v.map((s) => s.status).join(",")])));
  },
};
