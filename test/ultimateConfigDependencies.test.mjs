// The curated list of Ultimate configuration dependencies (src/ultimateConfigDependencies.ts) against the source code,
// the mock server and the missing-category error of SIDSOURCE playback setup.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "#test/runner";
import assert from "#test/assert";
import { startMockC64Server } from "../scripts/mockC64Server.mjs";
import { parseSidSource } from "sidsource/sidsource";
import {
  CATEGORY_ALIASES, ULTIMATE_CONFIG_DEPENDENCIES, categoryProducts, dependencyProblems, missingCategoriesMessage,
} from "../src/ultimateConfigDependencies.js";
import { prepareSidSourceSetup } from "../src/sidsourcePlaybackConfig.js";
import { scanAll } from "./helpers/configUseScan.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sources = (dir = path.join(repo, "src")) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? sources(path.join(dir, entry.name)) : entry.name.endsWith(".ts") ? [path.join(dir, entry.name)] : []);
const read = (file) => fs.readFileSync(path.join(repo, file), "utf8");
const categories = new Set(ULTIMATE_CONFIG_DEPENDENCIES.map((d) => d.category));
const aliases = new Set(Object.values(CATEGORY_ALIASES).flat());

test("every dependency names the source text that uses it", () => {
  for (const d of ULTIMATE_CONFIG_DEPENDENCIES) {
    assert.ok(d.usedIn.length > 0, `${d.category}/${d.item} has no usedIn`);
    for (const { file, text } of d.usedIn) {
      assert.ok(read(file).includes(text), `${file} does not contain ${text} (${d.category}/${d.item})`);
    }
  }
});

// Names in a configuration context that are not Ultimate categories or items: the VICE store, an HTTP header, the entry that
// stands for a failed read in a snapshot, a VICE resource template and a template that joins two parts.
const NOT_ULTIMATE = [/^VICE$/, /^content-type$/, /^_error$/, /^\$\{\}\$\{\}$/, /^Sid\$\{\}AddressStart$/];
const escapeRegExp = (text) => text.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
/** A name from the source, with "${}" for a template expression, as a pattern over list names. */
const matcher = (name) => new RegExp(`^${escapeRegExp(name).replace(/\\\$\{\}|\$\{\}/g, ".+")}$`);
const itemsOf = (category) => ULTIMATE_CONFIG_DEPENDENCIES.filter((d) => d.item !== undefined && (category === undefined || d.category === category)).map((d) => d.item);
const canonical = (category) => Object.entries(CATEGORY_ALIASES).find(([, names]) => names.includes(category))?.[0] ?? category;

test("every configuration name that src uses in a config call, batch payload or settings key is in the list", () => {
  const uses = scanAll();
  assert.ok(uses.length > 40 && uses.some((u) => u.kind === "key") && uses.some((u) => u.kind === "call" && u.cat === undefined), "the scan finds the known uses");
  const failures = [];
  const known = (name, pool) => { const m = matcher(name); return pool.some((candidate) => m.test(candidate)); };
  for (const { kind, cat, item, file, line } of uses) {
    const where = `${file}:${line}`;
    const category = cat === undefined ? undefined : canonical(cat);
    if (category !== undefined && !NOT_ULTIMATE.some((re) => re.test(category)) && !categories.has(category)) failures.push(`${where}: category "${cat}" is not in the list`);
    if (item === undefined) continue;
    if (NOT_ULTIMATE.some((re) => re.test(item))) continue;
    if (kind === "access" && (categories.has(canonical(item)) || aliases.has(item))) continue; // an access by category name
    if (category !== undefined && categories.has(category)) {
      if (!known(item, itemsOf(category))) failures.push(`${where}: "${item}" is not an item of "${category}" in the list`);
    } else if (!known(item, itemsOf())) {
      failures.push(`${where}: item "${item}" is not in the list`);
    }
  }
  assert.deepEqual(failures, []);
});

const PRODUCT_OF_PROFILE = { "u64-ea0ec543": "u64", "c64u-1.2.1": "c64u", "u2-3.15a": "u2" };

for (const [profile, product] of Object.entries(PRODUCT_OF_PROFILE)) {
  test(`the ${profile} mock has every dependency of ${product} with the values the code uses, and none of the others`, async () => {
    const mock = await startMockC64Server({ profile });
    try {
      const get = async (suffix) => (await fetch(`${mock.baseUrl}/v1/configs${suffix}`)).json();
      const present = (await get("")).categories;
      for (const d of ULTIMATE_CONFIG_DEPENDENCIES) {
        const label = `${d.category}${d.item ? ` / ${d.item}` : ""}`;
        const has = present.includes(d.category);
        if (!d.products.includes(product)) {
          // The category is absent as a whole on a product without it; an item can be absent in a present category.
          if (d.item === undefined || !has) assert.equal(has, false, `${label} must be absent on ${product}`);
          else assert.equal(Object.keys((await get(`/${encodeURIComponent(d.category)}`))[d.category]).includes(d.item), false, `${label} must be absent on ${product}`);
          continue;
        }
        assert.ok(has, `${label} missing in the ${profile} mock`);
        if (d.item === undefined) continue;
        const reply = (await get(`/${encodeURIComponent(d.category)}/${encodeURIComponent(d.item)}`))[d.category]?.[d.item];
        assert.ok(reply, `${label} missing in the ${profile} mock`);
        if (d.values !== undefined) {
          assert.ok(Array.isArray(reply.values), `${label} reports no allowed values`);
          for (const value of d.values) assert.ok(reply.values.includes(value), `${label}: allowed values ${JSON.stringify(reply.values)} lack "${value}"`);
        }
        if (d.valuePattern !== undefined) assert.ok(reply.values?.some((v) => d.valuePattern.test(v)), `${label}: no allowed value matches ${d.valuePattern}`);
      }
    } finally {
      await mock.close();
    }
  });
}

test("the list says that the Ultimate II+L lacks the SID mapping and mixer categories", () => {
  for (const category of ["SID Addressing", "SID Sockets Configuration", "Audio Mixer"]) {
    assert.deepEqual(categoryProducts(category), ["u64", "c64u"]);
  }
  assert.deepEqual(categoryProducts("Printer Settings"), ["u64", "c64u", "u2"]);
  assert.equal(categoryProducts("No Such Category"), undefined);
});

test("missingCategoriesMessage names the product only when the list says the product lacks the category", () => {
  assert.match(missingCategoriesMessage(["SID Addressing"], "u2", "This SID map"), /Ultimate II\+L does not have/);
  assert.ok(!/does not have/.test(missingCategoriesMessage(["SID Addressing"], "c64u", "This SID map")));
});

/** A device facade that reports only the given categories. */
function facade(type, config) {
  const calls = [];
  return {
    calls,
    type,
    async configsList() { return { categories: Object.keys(config) }; },
    async configGet(category) { calls.push(["get", category]); if (!config[category]) throw new Error(`No configuration category matches '${category}'.`); return { [category]: { ...config[category] }, errors: [] }; },
    async configBatchUpdate(payload) { calls.push(["write", payload]); return { success: true }; },
  };
}
const score = (sids) => parseSidSource({
  sidsource: 1.7, mode: "PAL", tempo: 120, title: "Missing category", sids,
  voices: [{ id: 1, patterns: { A: { groove: ["C4"] } } }], timeline: [{ bars: 1, layers: { v1: "A" } }],
});

test("SIDSOURCE setup of a multi-SID map on an Ultimate II+L reports the missing categories before it touches the device", async () => {
  const device = facade("u2", { "C64 and Cartridge Settings": {}, "Printer Settings": {} });
  await assert.rejects(
    () => prepareSidSourceSetup(device, score([{ id: "a", address: "$D400" }, { id: "b", address: "$D420" }]), true),
    (error) => /"SID Addressing"/.test(error.message) && /Ultimate II\+L does not have/.test(error.message) && /C64 Ultimate or an Ultimate 64/.test(error.message),
  );
  assert.deepEqual(device.calls, [], "no configuration read or write before the error");
});

test("SIDSOURCE setup of a single SID at $D400 on an Ultimate II+L needs no SID categories", async () => {
  const device = facade("u2", { "C64 and Cartridge Settings": {} });
  const setup = await prepareSidSourceSetup(device, score([{ id: "a", address: "$D400" }]), true);
  await setup.apply();
  assert.deepEqual(device.calls, []);
});

/** What a device of `product` reports for the list, built from the list itself, so that each test changes one thing. */
function observed(product) {
  const items = {};
  const present = ULTIMATE_CONFIG_DEPENDENCIES.filter((d) => d.products.includes(product));
  for (const d of present) {
    if (d.item !== undefined) items[`${d.category}/${d.item}`] = { values: [...(d.values ?? []), "Turbo Registers", " 4"] };
  }
  return { categories: [...new Set(present.map((d) => d.category))], items };
}

test("dependencyProblems accepts a device that matches the list", () => {
  for (const product of ["u64", "c64u", "u2"]) assert.deepEqual(dependencyProblems(product, observed(product)), []);
});

test("dependencyProblems reports a missing category, a missing item, a missing value and an unexpected category", () => {
  const base = observed("c64u");
  assert.match(dependencyProblems("c64u", { ...base, categories: base.categories.filter((c) => c !== "Audio Mixer") }).join("\n"), /Audio Mixer is missing/);
  assert.match(dependencyProblems("c64u", { ...base, items: { ...base.items, "Printer Settings/IEC printer": null } }).join("\n"), /IEC printer is missing/);
  assert.match(dependencyProblems("c64u", { ...base, items: { ...base.items, "REU Size/x": null, "C64 and Cartridge Settings/REU Size": { values: ["1 MB"] } } }).join("\n"), /REU Size: allowed values \["1 MB"\] lack "16 MB"/);
  assert.match(dependencyProblems("c64u", { ...base, items: { ...base.items, "U64 Specific Settings/Turbo Control": { values: ["Off", "Manual"] } } }).join("\n"), /no allowed value matches/);
  assert.match(dependencyProblems("u2", { ...observed("u2"), categories: [...observed("u2").categories, "SID Addressing"] }).join("\n"), /SID Addressing exists, the list says u2 has none/);
});

test("dependencyProblems accepts the alias of a category and reports an item that the list denies to the product", () => {
  const base = observed("c64u");
  const aliased = {
    categories: base.categories.map((c) => (c === "U64 Specific Settings" ? "C64U Specific Settings" : c)),
    items: Object.fromEntries(Object.entries(base.items).map(([key, value]) => [key.replace(/^U64 Specific Settings\//, "C64U Specific Settings/"), value])),
  };
  assert.deepEqual(dependencyProblems("c64u", aliased), []);
  assert.deepEqual(dependencyProblems("c64u", { ...aliased, categories: aliased.categories.filter((c) => c !== "C64U Specific Settings") }).filter((p) => /Specific/.test(p)), ["U64 Specific Settings is missing"]);
  const u2 = observed("u2");
  assert.match(dependencyProblems("u2", { ...u2, items: { ...u2.items, "C64 and Cartridge Settings/Cartridge Preference": { values: ["Auto"] } } }).join("\n"),
    /C64 and Cartridge Settings \/ Cartridge Preference exists, the list says u2 has none/);
});
