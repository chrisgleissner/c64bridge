// c64_config batch_update when the device refuses a part of the batch: POST /v1/configs applies the rest and answers 400
// (route_configs.cc apply_store), so the batch is checked first, and an error names what was applied.
import test from "#test/runner";
import assert from "#test/assert";
import { configModuleGroup } from "../src/tools/registry/config.js";
import { context, withMocks } from "./helpers/gd2Mocks.mjs";

const CARTRIDGE = "C64 and Cartridge Settings";
const batch = (client, updates, id = "c64u") => configModuleGroup.invoke("c64_config", { op: "batch_update", updates }, context(client, id));
const text = (result) => result.content.map((entry) => entry.text).join(" ");

const withDevice = (fn) => withMocks("c64u", (client, _vice, c64u) => fn(client, c64u.state));

test("[A:TOOL-972] a batch with a value or name that the device would refuse changes nothing", async () => {
  await withDevice(async (client, state) => {
    const before = JSON.stringify(state.configs);
    const cases = [
      [{ [CARTRIDGE]: { "REU Size": "8 MB", "RAM Expansion Unit": "Maybe" } }, /Nothing was changed.*RAM Expansion Unit: "Maybe" is not one of "Disabled", "Enabled"/],
      [{ [CARTRIDGE]: { "REU Size": "8 MB", "REU Colour": "red" } }, /REU Colour: the category has no such item/],
      [{ [CARTRIDGE]: { "REU Size": "8 MB" }, "Cartridge": { Size: "1" } }, /Cartridge: the device has no such category/],
      [{ [CARTRIDGE]: { "REU Size": "8 MB" }, "Printer Settings": { "Bus ID": 12 } }, /Bus ID: 12 is outside 4 to 5/],
    ];
    for (const [updates, message] of cases) {
      const result = await batch(client, updates);
      assert.equal(result.isError, true);
      assert.match(text(result), message);
      assert.equal(result.metadata.error.kind, "validation");
    }
    assert.equal(JSON.stringify(state.configs), before);
    assert.equal(state.configWrites.length, 0);

    const valid = await batch(client, { [CARTRIDGE.toLowerCase()]: { "reu size": "8 mb", "RAM Expansion Unit": "enabled" }, "Printer Settings": { "Bus ID": 5 } });
    assert.ok(!valid.isError, text(valid));
    assert.equal(state.configs[CARTRIDGE]["REU Size"], "8 MB");
  });
});

test("[A:TOOL-972b] set with a value or item that the device refuses names the choices, and other errors stay as they are", async () => {
  await withDevice(async (client, state) => {
    const set = (category, item, value) => configModuleGroup.invoke("c64_config", { op: "set", category, item, value }, context(client, "c64u"));
    const refused = await set(CARTRIDGE, "RAM Expansion Unit", "Maybe");
    assert.match(text(refused), /The device refused the value\. C64 and Cartridge Settings\/RAM Expansion Unit: "Maybe" is not one of "Disabled", "Enabled"/);
    assert.equal(refused.metadata.error.kind, "validation");
    assert.ok(!(await set(CARTRIDGE, "RAM Expansion Unit", "Enabled")).isError);

    client.configGet = async () => ({});
    assert.match(text(await set(CARTRIDGE, "RAM Expansion Unit", "Maybe")), /not a valid choice/);
    state.forbiddenConfigCategories = [CARTRIDGE];
    const forbidden = await set(CARTRIDGE, "RAM Expansion Unit", "Maybe");
    assert.ok(forbidden.isError && !text(forbidden).includes("is not one of"), text(forbidden));
  });
});

test("[A:TOOL-972] a batch that the device refuses in part says which items were applied", async () => {
  await withDevice(async (client, state) => {
    // A device that does not describe its choices, so that the batch cannot be checked before it is sent.
    const read = client.configGet.bind(client);
    client.configGet = async (category, item) => (item === undefined ? read(category) : {});
    const updates = { [CARTRIDGE]: { "REU Size": "8 MB", "RAM Expansion Unit": "Maybe" }, "No Category": { Item: "1" } };
    const result = await batch(client, updates);
    assert.match(text(result), /The valid items of the batch were applied: C64 and Cartridge Settings\/REU Size\. Not applied: C64 and Cartridge Settings\/RAM Expansion Unit, No Category\/Item: .*'Maybe' is not a valid choice/);
    assert.deepEqual(result.metadata.error.details.applied, [`${CARTRIDGE}/REU Size`]);
    assert.equal(state.configs[CARTRIDGE]["REU Size"], "8 MB");

    const none = await batch(client, { [CARTRIDGE]: { "REU Size": "9 MB", "RAM Expansion Unit": "Maybe" } });
    assert.match(text(none), /No item of the batch was applied/);

    client.configGet = async () => { throw new Error("offline"); };
    assert.match(text(await batch(client, updates)), /The valid items of the batch were applied: Request failed/);

    // One item alone cannot be applied in part.
    assert.ok(!text(await batch(client, { [CARTRIDGE]: { "RAM Expansion Unit": "Maybe" } })).includes("batch were applied"));

    // The whole request is refused with 403, and a lost connection leaves the outcome open: no claim in both cases.
    state.forbiddenConfigCategories = [CARTRIDGE];
    assert.ok(!text(await batch(client, updates)).includes("batch were applied"));
  });
});

test("VICE: a batch with a wrong value says which resources were set", async () => {
  await withMocks("vice", async (client) => {
    const result = await batch(client, { VICE: { SoundVolume: 40, REUsize: "big", MachineVideoStandard: 2 } }, "vice");
    assert.match(text(result), /The valid items of the batch were applied: VICE\/SoundVolume, VICE\/MachineVideoStandard\. Not applied: VICE\/REUsize\. VICE power-cycles the C64/);
    assert.equal(result.metadata.error.details.machineReset, true);
    assert.equal((await client.viceResourceGet("SoundVolume")).value, 40);
  });
});

test("config get says that no item has the given name", async () => {
  await withDevice(async (client) => {
    const get = async (item) => (await configModuleGroup.invoke("c64_config", { op: "get", category: CARTRIDGE, item }, context(client, "c64u"))).structuredContent.data;
    assert.match((await get("REU Colour")).note, /No item matches "REU Colour"\. Read the category without item/);
    assert.equal((await get("REU Size")).note, undefined);
  });
});
