// Roadmap T4: machine run profile (c64_config apply_profile and write_cfg; machine on run_prg and run_scenario).
import test from "#test/runner";
import assert from "#test/assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { context, withMocks } from "./helpers/gd2Mocks.mjs";
import { realVice, realViceSession } from "./helpers/gd1Vice.mjs";
import { assemblyToPrgDetailed } from "../src/tools/translation/assembler.js";
import { configModuleGroup } from "../src/tools/registry/config.js";
import { programModule } from "../src/tools/registry/program.js";
import { testModuleGroup } from "../src/tools/registry/test.js";
import { allResultText } from "../src/mcp/resultText.js";
import { withMachineProfile, parseMachineProfile, planUltimateProfile, planViceProfile, renderCfg } from "../src/machineProfile.js";

const config = (client, id, args) => configModuleGroup.invoke("c64_config", { ...args }, context(client, id));
const program = (client, id, args) => programModule.invoke("c64_program", { ...args }, context(client, id));
const data = (result) => result.structuredContent.data;
const clone = (value) => JSON.parse(JSON.stringify(value));

const profile = {
  turbo: 48,
  reu: { sizeMb: 16 },
  commandInterface: true,
  videoStandard: "NTSC",
};

function tempPrg() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-profile-"));
  const prg = path.join(dir, "probe.prg");
  fs.writeFileSync(prg, Buffer.from([0x01, 0x08, 0x00, 0x00, 0x00]));
  return { dir, prg };
}

// ------------------------------------------------------------------------------------ validation

test("parseMachineProfile names the JSON path of each defect", () => {
  const bad = (value, pathText) => assert.throws(() => parseMachineProfile(value), (error) => error.path === pathText, pathText);
  bad({}, "$.machine");
  bad({ turbo: 7 }, "$.machine.turbo");
  bad({ reu: { sizeMb: 3 } }, "$.machine.reu.sizeMb");
  bad({ reu: { sizeMb: 1, extra: 1 } }, "$.machine.reu.extra");
  bad({ commandInterface: "yes" }, "$.machine.commandInterface");
  bad({ sids: [{ address: 0xd401 }] }, "$.machine.sids[0].address");
  bad({ sids: [{ address: "$D800" }] }, "$.machine.sids[0].address");
  bad({ sids: [{ address: "$DC00" }] }, "$.machine.sids[0].address");
  bad({ sids: [{ address: "$D400" }, { address: 0xd400 }] }, "$.machine.sids[1].address");
  bad({ videoStandard: "SECAM" }, "$.machine.videoStandard");
  bad({ turbos: 1 }, "$.machine.turbos");
  assert.throws(() => parseMachineProfile({ reu: { size: 16 } }), /Unknown reu entry "size"\. Known: sizeMb, image\./);
  assert.throws(() => parseMachineProfile({ sids: [{ address: "$D400", type: "6581" }] }), /Known: address, model\./);
  assert.deepEqual(parseMachineProfile({ sids: [{ address: "$d420", model: "8580" }] }), { sids: [{ address: 0xd420, model: "8580" }] });
});

// ------------------------------------------------------------------------------------ planning

test("Ultimate plan uses the item names and labels of data/gamedev/toolchain.md and data/ultimate/reu.md", () => {
  const plan = planUltimateProfile(profile, { u64: "U64 Specific Settings", cartridge: "C64 and Cartridge Settings", all: [] });
  assert.deepEqual(plan.settings, {
    "U64 Specific Settings": { "Turbo Control": "Manual", "CPU Speed": "48", "System Mode": "NTSC" },
    "C64 and Cartridge Settings": { "Command Interface": "Enabled", "RAM Expansion Unit": "Enabled", "REU Size": "16 MB" },
  });
  assert.deepEqual(plan.unsupported, []);
  assert.equal(planUltimateProfile({ reu: { sizeMb: 0.5 } }, { cartridge: "C64 and Cartridge Settings", all: [] }).settings["C64 and Cartridge Settings"]["REU Size"], "512 KB");
  assert.deepEqual(planUltimateProfile({ turbo: 1 }, { u64: "C64U Specific Settings", all: [] }).settings, { "C64U Specific Settings": { "Turbo Control": "Off" } });
});

test("Ultimate plan lists entries the device cannot take", () => {
  const plan = planUltimateProfile(
    { turbo: 64, reu: { sizeMb: 1, image: "/Usb0/a.reu" }, sids: [{ address: 0xd400, model: "6581" }] },
    { u64: "U64 Specific Settings", cartridge: "C64 and Cartridge Settings", all: [], speeds: ["1", "2", "48"] },
  );
  assert.deepEqual(plan.unsupported.map((entry) => entry.item), ["turbo", "reu.image", "sids $D400 model", "sids"]);
  assert.equal(planUltimateProfile({ turbo: 8, videoStandard: "PAL" }, { all: [] }).unsupported.length, 2);
});

test("VICE plan maps to resources and lists turbo, Command Interface and the REU image as unsupported", () => {
  const plan = planViceProfile({ ...profile, reu: { sizeMb: 16, image: "x.reu" }, sids: [{ address: 0xd400, model: "8580" }, { address: 0xd420 }] });
  assert.deepEqual(plan.settings, { VICE: { MachineVideoStandard: 2, REU: 1, REUsize: 16384, SidStereo: 1, Sid2AddressStart: 0xd420, SidModel: 1 } });
  assert.deepEqual(plan.unsupported.map((entry) => entry.item), ["turbo", "commandInterface", "reu.image"]);
  assert.throws(() => planViceProfile({ sids: [{ address: 0xd420 }] }), /primary SID/);
});

test("write_cfg text follows the sidecar format and warns about speeds that exist on one product only", () => {
  const rendered = renderCfg({ turbo: 64, reu: { sizeMb: 16 }, commandInterface: true });
  assert.equal(rendered.text, [
    "# Written by c64bridge c64_config write_cfg (the store name U64 Specific Settings also matches a C64 Ultimate)",
    "[U64 Specific Settings]", "Turbo Control=Manual", "CPU Speed=64",
    "[C64 and Cartridge Settings]", "Command Interface=Enabled", "RAM Expansion Unit=Enabled", "REU Size=16 MB", "",
  ].join("\n"));
  assert.match(rendered.warnings[0], /Elite II and C64 Ultimate only/);
});

// ------------------------------------------------------------------------------------ c64u mock

test("c64u mock: apply_profile writes the items and restoring its snapshot returns the original configuration", async () => {
  await withMocks("c64u", async (client, _vice, c64u) => {
    const before = clone(c64u.state.configs);
    const applied = data(await config(client, "c64u", { op: "apply_profile", machine: profile }));
    assert.equal(c64u.state.configs["U64 Specific Settings"]["CPU Speed"], "48");
    assert.equal(c64u.state.configs["C64 and Cartridge Settings"]["REU Size"], "16 MB");
    assert.equal(c64u.state.configs["C64 and Cartridge Settings"]["Command Interface"], "Enabled");
    assert.deepEqual(applied.unsupported, []);
    assert.ok(fs.existsSync(applied.snapshotPath));
    const diff = data(await config(client, "c64u", { op: "diff", path: applied.snapshotPath }));
    assert.deepEqual(Object.keys(diff.diff).sort(), ["C64 and Cartridge Settings", "U64 Specific Settings"]);
    await config(client, "c64u", { op: "restore", path: applied.snapshotPath });
    assert.deepEqual(c64u.state.configs, before);
    assert.deepEqual(data(await config(client, "c64u", { op: "diff", path: applied.snapshotPath })).diff, {});
  });
});

test("c64u mock: run_prg with machine keeps the profile and returns a handle whose restore equals the snapshot", async () => {
  const { dir, prg } = tempPrg();
  try {
    await withMocks("c64u", async (client, _vice, c64u) => {
      const before = clone(c64u.state.configs);
      const result = await program(client, "c64u", { op: "run_prg", path: prg, location: "host", machine: profile });
      assert.ok(!result.isError, JSON.stringify(result.content));
      assert.equal(c64u.state.runCount, 1);
      assert.equal(c64u.state.configs["C64 and Cartridge Settings"]["REU Size"], "16 MB", "the profile stays while the program runs");
      const { machine } = data(result);
      assert.equal(machine.restored, false);
      assert.ok(fs.existsSync(machine.restoreHandle));
      assert.match(result.content.at(-1).text, /call c64_config restore with path .* when done/);
      await config(client, "c64u", { op: "restore", path: machine.restoreHandle });
      assert.deepEqual(c64u.state.configs, before, "configuration after the restore equals the snapshot");
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("c64u mock: a run_prg whose start fails restores the configuration", async () => {
  await withMocks("c64u", async (client, _vice, c64u) => {
    const before = clone(c64u.state.configs);
    // A device path: the mock has no PUT /v1/runners:run_prg, so the runner fails after the profile was applied.
    const result = await program(client, "c64u", { op: "run_prg", path: "//USB0/missing.prg", machine: profile });
    assert.ok(result.isError, "the run failed");
    assert.ok(JSON.stringify(c64u.state.configWrites).includes("16 MB"), "the profile had been applied");
    assert.deepEqual(c64u.state.configs, before);
  });
});

test("a wrong argument or file is refused before the machine profile is applied", async () => {
  const { dir, prg } = tempPrg();
  const short = path.join(dir, "short.prg");
  fs.writeFileSync(short, Buffer.from([1]));
  const machine = { videoStandard: "NTSC" };
  const step = [{ frame: 1, assert: [{ memory: { at: "$0400", equals: 1 } }] }];
  const scenario = (args) => ({ op: "run_scenario", program: { prgPath: prg }, frameClock: { rasterLine: 251 }, maxFrames: 2, timeline: step, machine, ...args });
  const axes = { videoStandard: ["NTSC"] };
  const timelineFile = path.join(dir, "steps.json");
  fs.writeFileSync(timelineFile, JSON.stringify(step));
  const text = async (run) => { try { const result = await run(); assert.ok(result.isError, "refused"); return result.content.map((entry) => entry.text).join(" "); } catch (error) { return error.message; } };
  try {
    for (const id of ["c64u", "vice"]) {
      await withMocks(id, async (client) => {
        let applied = 0;
        client.configBatchUpdate = async () => { applied += 1; return { success: true, details: {} }; };
        const run = (args) => text(() => program(client, id, { op: "run_prg", location: "host", machine, ...args }));
        assert.match(await run({ path: path.join(dir, "nothere.prg") }), /ENOENT/);
        assert.match(await run({ path: short }), /must be 2 to 65538 bytes/);
        assert.match(await run({ path: prg, symbolsFile: path.join(dir, "none.vs") }), /Failed to read symbols file/);
        const unknown = await programModule.invoke("c64_program", { op: "run_prg", path: prg, machine, bogus: 1 }, context(client, id)).then((result) => result.metadata.error, (error) => error);
        assert.deepEqual([unknown.path, unknown.details.allowed], ["$.bogus", ["path", "location", "symbolsFile", "verify", "machine"]]);
        const runTest = (args) => text(() => testModuleGroup.invoke("c64_test", args, context(client, id)));
        assert.match(await runTest(scenario({ program: { prgPath: path.join(dir, "nothere.prg") } })), /ENOENT/);
        assert.match(await runTest(scenario({ bogus: 1 })), /Unexpected property "bogus"/);
        if (id === "vice") {
          assert.match(await runTest(scenario({ frameClock: { label: "tick" } })), /tick/);
          assert.match(await runTest({ op: "matrix", scenarioPath: timelineFile, program: { prgPath: path.join(dir, "nothere.prg") }, frameClock: { rasterLine: 251 }, maxFrames: 2, axes }), /ENOENT/);
        }
        assert.equal(applied, 0, id);
      });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("c64u mock: a failing restore after a bounded run reports the snapshot file", async () => {
  await withMocks("c64u", async (client) => {
    const original = client.configBatchUpdate.bind(client);
    let calls = 0;
    client.configBatchUpdate = async (payload) => (++calls === 1 ? original(payload) : { success: false, details: { message: "boom" } });
    await assert.rejects(
      () => withMachineProfile({ reu: { sizeMb: 1 } }, context(client, "c64u"), async () => ({ content: [] })),
      /restoring the configuration failed.*c64_config restore from .*snapshot\.json/s,
    );
  });
});

test("an invalid machine entry is rejected before anything is written", async () => {
  await withMocks("c64u", async (client, _vice, c64u) => {
    const before = clone(c64u.state.configs);
    await assert.rejects(() => config(client, "c64u", { op: "apply_profile", machine: { turbo: 7 } }), /turbo is a CPU speed/);
    assert.deepEqual(c64u.state.configs, before);
    assert.equal(c64u.state.configWrites.length, 0);
  });
});

test("a store the device lacks makes its entries unsupported instead of creating the store", async () => {
  await withMocks("c64u", async (client, _vice, c64u) => {
    delete c64u.state.configs["C64 and Cartridge Settings"];
    const result = data(await config(client, "c64u", { op: "apply_profile", machine: { reu: { sizeMb: 2 }, videoStandard: "NTSC" } }));
    assert.deepEqual(result.unsupported.map((entry) => entry.item), ["reu"]);
    assert.equal(c64u.state.configs["C64 and Cartridge Settings"], undefined);
    assert.equal(c64u.state.configs["U64 Specific Settings"]["System Mode"], "NTSC");
  });
});

test("write_cfg writes the sidecar next to the PRG", async () => {
  const { dir, prg } = tempPrg();
  try {
    await withMocks("c64u", async (client) => {
      const result = data(await config(client, "c64u", { op: "write_cfg", prgPath: prg, machine: { turbo: 48, reu: { sizeMb: 2 } } }));
      assert.equal(result.path, path.join(dir, "probe.cfg"));
      assert.equal(fs.readFileSync(result.path, "utf8"), result.text);
      assert.match(result.text, /^\[U64 Specific Settings\]\nTurbo Control=Manual\nCPU Speed=48\n\[C64 and Cartridge Settings\]\nRAM Expansion Unit=Enabled\nREU Size=2 MB\n$/m);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------------------------ VICE mock

test("VICE mock: apply_profile writes resources, lists unsupported entries and the snapshot restores them", async () => {
  await withMocks("vice", async (client) => {
    const resources = (names) => Promise.all(names.map((name) => client.viceResourceGet(name).then((entry) => entry.value)));
    const names = ["REU", "REUsize", "MachineVideoStandard", "SidStereo"];
    const before = await resources(names);
    const applied = data(await config(client, "vice", { op: "apply_profile", machine: { ...profile, sids: [{ address: 0xd400 }, { address: 0xd420 }] } }));
    assert.deepEqual(await resources(names), [1, 16384, 2, 1]);
    assert.deepEqual(applied.unsupported.map((entry) => entry.item), ["turbo", "commandInterface"]);
    await config(client, "vice", { op: "restore", path: applied.snapshotPath });
    assert.deepEqual(await resources(names), before);
  });
});

test("[A:TOOL-629b] VICE mock: a changed video standard says that the C64 was power-cycled, an unchanged one does not", async () => {
  await withMocks("vice", async (client) => {
    const note = /VICE power-cycles the C64 when the video standard changes: start the program again/;
    const setTo = (value) => config(client, "vice", { op: "set", category: "VICE", item: "MachineVideoStandard", value });
    const batch = (updates) => config(client, "vice", { op: "batch_update", updates: { VICE: updates } });
    const text = (result) => JSON.stringify([result.content, result.structuredContent]);
    for (const [name, run, reset] of [
      ["set to another standard", () => setTo("2"), true],
      ["set to the same one", () => setTo("2"), false],
      ["batch with another standard", () => batch({ SoundVolume: 50, MachineVideoStandard: 1 }), true],
      ["batch without the standard", () => batch({ SoundVolume: 60 }), false],
    ]) {
      const result = await run();
      assert.ok(!result.isError, name);
      assert.equal(note.test(text(result)), reset, name);
      assert.equal(result.metadata.machineReset, reset ? true : undefined, name);
    }
    const applied = data(await config(client, "vice", { op: "apply_profile", machine: { videoStandard: "NTSC" } }));
    assert.equal(applied.machineReset, true);
    assert.match(applied.note, note);
    const restored = data(await config(client, "vice", { op: "restore", path: applied.snapshotPath }));
    assert.equal(restored.machineReset, true);
    assert.equal(data(await config(client, "vice", { op: "restore", path: applied.snapshotPath })).machineReset, undefined, "nothing to restore");
    assert.equal(data(await config(client, "vice", { op: "apply_profile", machine: { videoStandard: "PAL" } })).machineReset, undefined);
  });
});

test("VICE mock: run_prg with machine keeps the resources until the handle is restored", async () => {
  const { dir, prg } = tempPrg();
  try {
    await withMocks("vice", async (client) => {
      const result = await program(client, "vice", { op: "run_prg", path: prg, machine: { reu: { sizeMb: 4 }, turbo: 8 } });
      assert.ok(!result.isError, JSON.stringify(result.content));
      assert.equal((await client.viceResourceGet("REU")).value, 1, "kept while the program runs");
      assert.equal((await client.viceResourceGet("REUsize")).value, 4096);
      await config(client, "vice", { op: "restore", path: data(result).machine.restoreHandle });
      assert.equal((await client.viceResourceGet("REU")).value, 0);
      assert.equal((await client.viceResourceGet("REUsize")).value, 512);
      assert.deepEqual(data(result).machine.unsupported.map((entry) => entry.item), ["turbo"]);
      const shown = allResultText(result);
      assert.equal(shown.split(data(result).machine.restoreHandle).length, 2, `the snapshot is named once: ${shown}`);
      assert.equal(data(result).machine.applied.VICE.REUsize, 4096);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("run_scenario takes machine: an invalid profile is a validation error and no resource changes", async () => {
  await withMocks("vice", async (client) => {
    await assert.rejects(
      () => testModuleGroup.invoke("c64_test", { op: "run_scenario", machine: { reu: { sizeMb: 3 } }, program: { prgPath: "x.prg" }, frameClock: { rasterLine: 1 }, maxFrames: 2, timeline: [] }, context(client, "vice")),
      /reu\.sizeMb/,
    );
    assert.equal((await client.viceResourceGet("REU")).value, 0);
  });
});

// ------------------------------------------------------------------------------------ several starts

test("the last handle restores the original configuration after several starts, and keeps a setting that was changed in between", async () => {
  const { dir, prg } = tempPrg();
  try {
    await withMocks("c64u", async (client, _vice, c64u) => {
      const run = async (machine) => data(await program(client, "c64u", { op: "run_prg", path: prg, location: "host", machine })).machine.restoreHandle;
      const before = clone(c64u.state.configs);
      const first = await run(profile);
      const second = await run(profile);
      // A third start with another profile: the REU of the earlier ones is still on and has to go as well.
      const third = await run({ turbo: 8 });
      assert.equal(new Set([first, second, third]).size, 3);
      await config(client, "c64u", { op: "restore", path: third });
      assert.deepEqual(c64u.state.configs, before);

      // After a restore, a value that the user sets is the original one for the next start, even where the earlier profile named the item.
      c64u.state.configs["U64 Specific Settings"]["CPU Speed"] = " 4";
      const changed = clone(c64u.state.configs);
      await config(client, "c64u", { op: "restore", path: await run(profile) });
      assert.deepEqual(c64u.state.configs, changed);
      // The same with apply_profile, whose handle is the snapshot path; a deleted earlier snapshot does not stop the start.
      const applied = data(await config(client, "c64u", { op: "apply_profile", machine: profile }));
      await config(client, "c64u", { op: "restore", path: data(await config(client, "c64u", { op: "apply_profile", machine: profile })).snapshotPath });
      assert.deepEqual(c64u.state.configs, changed);
      fs.rmSync(applied.snapshotPath, { force: true });
      assert.ok(await run(profile));
    });
    await withMocks("vice", async (client) => {
      const value = async () => (await client.viceResourceGet("MachineVideoStandard")).value;
      const before = await value();
      const run = async () => data(await program(client, "vice", { op: "run_prg", path: prg, machine: { videoStandard: "NTSC" } })).machine.restoreHandle;
      await run();
      const second = await run();
      assert.equal(await value(), 2);
      await config(client, "vice", { op: "restore", path: second });
      assert.equal(await value(), before);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------------------------ real VICE (roadmap T4 b)

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("real VICE: the REU probe reports the requested size, Command Interface and turbo are unsupported, and the resources are restored", { skip: !realVice }, async () => {
  const source = fs.readFileSync(fileURLToPath(new URL("./fixtures/gd2/machine/reuprobe.asm", import.meta.url)), "utf8");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-gd2-reu-"));
  try {
    const prgPath = path.join(dir, "reuprobe.prg");
    fs.writeFileSync(prgPath, assemblyToPrgDetailed(source).prg);
    await realViceSession({ port: 6528, display: ":128" }, async (call) => {
      const probe = async () => {
        const read = await call("c64_memory", { op: "read", address: "$C100", length: 3 });
        return String(read.hexData).replace(/[^0-9a-fA-F]/g, "").toLowerCase();
      };
      const resource = async (name) => (await call("c64_vice", { op: "resource_get", name })).value;
      const initial = { reu: await resource("REU"), size: await resource("REUsize") };

      // Without a profile: no REU answers (VICE starts without one).
      await call("c64_program", { op: "run_prg", path: prgPath });
      await delay(2_000);
      assert.equal(await probe(), "000001", "no REU: result 0, done flag set");

      // run_prg with machine keeps the profile and returns a handle, so the program sees the REU while it runs.
      const started = await call("c64_program", { op: "run_prg", path: prgPath, machine: { reu: { sizeMb: 4 }, commandInterface: true, turbo: 8 } });
      assert.deepEqual(started.machine.unsupported.map((entry) => entry.item), ["turbo", "commandInterface"]);
      assert.equal(started.machine.restored, false);
      await delay(2_000);
      assert.equal(await probe(), "400001", "4 MB = 64 banks");
      await call("c64_config", { op: "restore", path: started.machine.restoreHandle });
      assert.equal(await resource("REU"), initial.reu);
      assert.equal(await resource("REUsize"), initial.size);
      assert.deepEqual((await call("c64_config", { op: "diff", path: started.machine.restoreHandle })).diff, {});

      // run_scenario with machine: the profile covers the whole bounded run, then the resources are restored.
      for (const sizeMb of [1, 16]) {
        const result = await call("c64_test", {
          op: "run_scenario", program: { prgPath }, frameClock: { rasterLine: 251 }, maxFrames: 60, machine: { reu: { sizeMb }, commandInterface: true },
          timeline: [{ frame: 40, assert: [{ memory: { at: "$C100", type: "u16", equals: sizeMb * 16 } }, { memory: { at: "$C102", type: "u8", equals: 1 } }] }],
        });
        assert.equal(result.passed, true, JSON.stringify(result));
        assert.equal(result.machine.restored, true);
        assert.deepEqual(result.machine.unsupported.map((entry) => entry.item), ["commandInterface"]);
        assert.equal(await resource("REU"), initial.reu, "REU restored after the scenario");
      }
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CPU Speed is sent as the label the device reports, with its padding", () => {
  const plan = planUltimateProfile({ turbo: 4 }, { u64: "U64 Specific Settings", all: [], speeds: ["1", " 2", " 4", "48"] });
  assert.equal(plan.settings["U64 Specific Settings"]["CPU Speed"], " 4");
  assert.equal(planUltimateProfile({ turbo: 4 }, { u64: "U64 Specific Settings", all: [] }).settings["U64 Specific Settings"]["CPU Speed"], "4");
});

test("write_cfg checks the PRG and the directory and refuses to overwrite without overwrite: true", async () => {
  const { dir, prg } = tempPrg();
  try {
    await withMocks("c64u", async (client) => {
      const machine = { turbo: 8 };
      await assert.rejects(() => config(client, "c64u", { op: "write_cfg", prgPath: path.join(dir, "missing.prg"), machine }), /existing file/);
      await assert.rejects(() => config(client, "c64u", { op: "write_cfg", prgPath: path.join(dir, "nodir", "x.prg"), machine }), /Directory of prgPath/);
      await config(client, "c64u", { op: "write_cfg", prgPath: prg, machine });
      await assert.rejects(() => config(client, "c64u", { op: "write_cfg", prgPath: prg, machine: { turbo: 16 } }), /overwrite: true/);
      assert.match(fs.readFileSync(path.join(dir, "probe.cfg"), "utf8"), /CPU Speed=8/);
      await config(client, "c64u", { op: "write_cfg", prgPath: prg, machine: { turbo: 16 }, overwrite: true });
      assert.match(fs.readFileSync(path.join(dir, "probe.cfg"), "utf8"), /CPU Speed=16/);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed start whose restore also fails names the snapshot path and says the restore failed", async () => {
  await withMocks("c64u", async (client) => {
    const original = client.configBatchUpdate.bind(client);
    let calls = 0;
    client.configBatchUpdate = async (payload) => (++calls === 1 ? original(payload) : { success: false, details: { message: "boom" } });
    const result = await program(client, "c64u", { op: "run_prg", path: "//USB0/x.prg", machine: { reu: { sizeMb: 1 } } });
    assert.ok(result.isError);
    assert.match(result.content.at(-1).text, /restoring the configuration failed.*c64_config restore from .*snapshot\.json/s);
    assert.equal(result.metadata.machine.restored, false);
  });
});

test("run_scenario refuses machine together with snapshot", async () => {
  await withMocks("vice", async (client) => {
    await assert.rejects(
      () => testModuleGroup.invoke("c64_test", { op: "run_scenario", machine: { reu: { sizeMb: 1 } }, snapshot: "s.vsf", program: {}, frameClock: { rasterLine: 1 }, maxFrames: 2, timeline: [] }, context(client, "vice")),
      /cannot be combined with snapshot/,
    );
  });
});

test("a VICE profile takes ten SIDs and not eleven", () => {
  const sids = Array.from({ length: 10 }, (_, i) => ({ address: 0xd400 + i * 0x20 }));
  const { VICE } = planViceProfile(parseMachineProfile({ sids })).settings;
  assert.deepEqual([VICE.SidStereo, VICE.Sid10AddressStart], [9, 0xd520]);
  assert.throws(() => parseMachineProfile({ sids: [...sids, { address: 0xd540 }] }), /1 to 10/);
});

test("a ten-SID profile on a VICE without the ninth SID names the needed VICE version", async () => {
  await withMocks("vice", async (client, vice) => {
    vice.removeResource("Sid9AddressStart");
    vice.removeResource("Sid10AddressStart");
    const sids = Array.from({ length: 10 }, (_, i) => ({ address: 0xd400 + i * 0x20 }));
    await assert.rejects(() => config(client, "vice", { op: "apply_profile", machine: { sids } }), /10 SIDs need VICE 3\.11 or later/);
  });
});

test("VICE configGet skips a resource the build lacks and lists it", async () => {
  await withMocks("vice", async (client, vice) => {
    vice.removeResource("Sid8AddressStart");
    const all = await client.configGet("VICE");
    assert.ok(all.SidStereo !== undefined);
    assert.deepEqual(all._unavailable, ["Sid8AddressStart"]);
  });
});

test("on a VICE without the ninth and tenth SID, snapshot, diff and restore are complete", async () => {
  await withMocks("vice", async (client, vice) => {
    vice.removeResource("Sid9AddressStart");
    vice.removeResource("Sid10AddressStart");
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-sid9-")), "snapshot.json");
    const taken = await config(client, "vice", { op: "snapshot", path: file });
    assert.equal(taken.structuredContent.data.partial, undefined, JSON.stringify(taken.structuredContent));
    const written = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.ok(!Object.keys(written.categories.VICE).some((name) => /Sid(9|10)Address/.test(name)));
    const unchanged = await config(client, "vice", { op: "restore", path: file });
    assert.equal(unchanged.structuredContent.data.restored, true, JSON.stringify(unchanged.structuredContent));
    await client.configSet("VICE", "REU", "1");
    const diff = await config(client, "vice", { op: "diff", path: file });
    assert.equal(diff.structuredContent.data.partial, undefined, JSON.stringify(diff.structuredContent));
    const restored = await config(client, "vice", { op: "restore", path: file });
    assert.equal(restored.structuredContent.data.restored, true, JSON.stringify(restored.structuredContent));
    assert.equal(restored.structuredContent.data.changedItems, 1);
  });
});
