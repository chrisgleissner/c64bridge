import test from "node:test";
import assert from "node:assert/strict";
import { u64MemoryChecks } from "../scripts/hil/knowledge/cases/rest-conformance.mjs";

const run = (id, raw, extra, info) => u64MemoryChecks.find((c) => c.ids.includes(id)).check("u64", raw, { extra, info })[0];
const err = (status, ...errors) => ({ status, json: { errors } });

test("ULT-085: a wrong error text fails", () => {
  const raw = {
    "readmem-default-length": [{ status: 200, length: 256 }], "readmem-full-64k": [{ status: 200, length: 65536 }],
    "readmem-length-zero": [err(400, "Invalid length")], "readmem-length-over-64k": [err(400, "Invalid length")],
    "readmem-past-ffff": [err(400, "Memory read exceeds location $FFFF")],
  };
  const extra = { mem: { lengthOne: { status: 200, length: 1 } } };
  assert.equal(run("ULT-085", raw, extra), true);
  assert.equal(run("ULT-085", { ...raw, "readmem-length-zero": [err(400, "other")] }, extra), false);
});

const bank = {
  cpu: { a: "aa", e: "bb", icrAfterRest: 0, icrControl: 1, d020Ram: 0x5a, d020Kept: 0xf6, d020Written: 0xf2 },
  ramA: "55", ramE: "44", restRomIn: { a: "aa", e: "bb" }, restRomOut: { a: "55", e: "44" }, icrFirst: 1, icrSecond: 0,
};

test("ULT-086: a REST read that leaves the CIA2 flag set fails", () => {
  assert.equal(run("ULT-086", {}, { mem: { bank } }), true);
  assert.equal(run("ULT-086", {}, { mem: { bank: { ...bank, cpu: { ...bank.cpu, icrAfterRest: 1 } } } }), false);
});

test("ULT-087: a rejected PUT that writes fails", () => {
  const raw = { "writemem-empty-data": [err(400)] };
  const put = {
    one: { status: 200, ram: "11" + "ee".repeat(139) }, full: { status: 200, ram: "22".repeat(128) + "ee".repeat(12) },
    over: { status: 400, errors: ["Maximum length of 128 bytes exceeded."], ram: "ee".repeat(140) },
  };
  assert.equal(run("ULT-087", raw, { mem: { put } }), true);
  assert.equal(run("ULT-087", raw, { mem: { put: { ...put, over: { ...put.over, ram: "33".repeat(140) } } } }), false);
});

test("ULT-088: a wrapped 65,537th byte fails", () => {
  const raw = { "writemem-post-past-ffff": [err(400)] };
  const big = { status: 200, address: "0000-FFFF", atFfff: 0x5a, at0000: 0 };
  assert.equal(run("ULT-088", raw, { mem: { bank, big } }), true);
  assert.equal(run("ULT-088", raw, { mem: { bank, big: { ...big, at0000: 0xa5 } } }), false);
});

test("ULT-089, ULT-091, TOOL-900: decoded route, a non-matching name and a present setting fail", () => {
  const raw = { "configs-dotdot-category": [err(404, "No configuration category matches '..'.")] };
  const r = { info: { status: 200 }, colonRoute: { status: 404 }, encodedInfo: { status: 404 }, tempInfo: { status: 200, json: { files: { path: "/Temp" } } } };
  assert.equal(run("ULT-089", raw, { raw: r }), true);
  assert.equal(run("ULT-089", raw, { raw: { ...r, encodedInfo: { status: 200 } } }), false);
  const hit = (filename) => ({ status: 200, json: { files: { filename } } });
  const files = { created: [200, 200], listed: ["a", "b"], star: hit("a"), doubleStar: hit("a"), noMatch: err(404, "FILE DOESN'T EXIST"), noRoot: err(404, "PATH DOESN'T EXIST") };
  assert.equal(run("ULT-091", {}, { files }), true);
  assert.equal(run("ULT-091", {}, { files: { ...files, star: hit("c"), doubleStar: hit("c") } }), false);
  const power = { "configs-power-on-after-power-loss": [err(404)], "configs-item-shape": [{ status: 200 }] };
  const configs = { category: { json: { "U64 Specific Settings": { "CPU Speed": 1 } } }, everyCategory: { a: {}, b: {} } };
  const info = { product: "Ultimate 64 Elite" };
  assert.equal(run("TOOL-900", power, { configs }, info), true);
  assert.equal(run("TOOL-900", power, { configs: { ...configs, everyCategory: { a: {}, b: { "Power On After Power Loss": 0 } } } }, info), false);
});
