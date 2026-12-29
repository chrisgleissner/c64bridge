import test from "#test/runner";
import assert from "#test/assert";
import { C64Client } from "../src/c64Client.js";
import { parseSidSource } from "sidsource/sidsource";
import { compileSidSourceToPrg } from "sidsource/compiler";
import { audioModule } from "../src/tools/audio.js";
import { metaModule } from "../src/tools/meta/index.js";
import { sidsourceSetupWarnings } from "../src/sidsourcePlaybackConfig.js";
import { knowledgeTest } from "./helpers/knowledge.mjs";

const ADDRESSING = "SID Addressing";
const SOCKETS = "SID Sockets Configuration";
const MIXER = "Audio Mixer";
const ULTISID = "UltiSID Configuration";
const clocks = "Board clock settings";
const score = (sids, options = {}) => ({
  sidsource: 1.7, mode: "PAL", tempo: 120, title: "Setup test", sids,
  voices: [{ id: 1, patterns: { A: { groove: ["C4"] } } }],
  timeline: [{ bars: 1, layers: { v1: "A" } }],
  ...options,
});
const logger = { info() {}, warn() {}, debug() {}, error() {} };
const ok = { success: true };

function hardware(type = "c64u", registers = "U64 Turbo Registers") {
  const calls = [];
  const memory = new Uint8Array(65536);
  const config = {
    [ADDRESSING]: {
      "Auto Address Mirroring": "Enabled", "UltiSID Range Split": "Off", "Ext DualSID Range Split": "A9",
      "UltiSID 1 Address": "$D440", "UltiSID 2 Address": "$D460",
      "SID Socket 1 Address": "$D400", "SID Socket 2 Address": "$D420",
    },
    [SOCKETS]: { "SID Socket 1": "Disabled", "SID Socket 2": "Disabled", "SID Detected Socket 1": "6581", "SID Detected Socket 2": "8580" },
    [MIXER]: { "Pan UltiSID 1": "Center", "Pan UltiSID 2": "Center", "Pan Socket 1": "Center", "Pan Socket 2": "Center" },
    [ULTISID]: { "Digis Level": "Medium" },
    [clocks]: { "Turbo Control": "Manual", "CPU Speed": " 4" },
  };
  const configBaseline = structuredClone(config);
  const facade = {
    type,
    async configsList() { calls.push(["list"]); return { categories: Object.keys(config) }; },
    async configGet(category, item) {
      calls.push(["get", category, item]);
      if (item) {
        return { [category]: { [item]: { current: config[category][item], values: ["Off", "Manual", registers, "TurboEnable Bit"] } } };
      }
      return { [category]: { ...config[category] }, errors: [] };
    },
    async configBatchUpdate(payload) {
      calls.push(["write", structuredClone(payload)]);
      for (const [category, fields] of Object.entries(payload)) Object.assign(config[category], fields);
      return ok;
    },
    async runPrg() { calls.push(["run"]); return ok; },
    async sidplayAttachment() { calls.push(["attachment"]); return ok; },
    async reset() { calls.push(["reset"]); return ok; },
    async readMemory(address, length) { return memory.slice(address, address + length); },
    async writeMemory(address, data) { calls.push(["mem", address]); memory.set(data, address); },
  };
  return { facade, calls, config, configBaseline, memory };
}

function clientFor(facade, others = []) {
  // Exercise the real client transition methods with only in-memory facades.
  const facadePromise = Promise.resolve(facade);
  return Object.assign(Object.create(C64Client.prototype), {
    facadePromise, activeType: facade.type, initPromise: Promise.resolve(),
    allFacades: new Map([[facade.type, facadePromise], ...others.map((other) => [other.type, Promise.resolve(other)])]),
    sidsourceSessions: new Map(), sidsourceQueue: new WeakMap(), pendingSidSource: 0,
    sidControl: new WeakMap(), sidVolume: new WeakMap(), pauseStates: new WeakMap(), keyboardLocks: new WeakMap(),
  });
}

const expectedAddressing = (sockets) => ({
  "Auto Address Mirroring": "Disabled", "UltiSID Range Split": "1/4 (A7,A8)",
  "UltiSID 1 Address": "$D400", "UltiSID 2 Address": "$D420",
  "SID Socket 1 Address": sockets >= 1 ? "$D440" : "Unmapped",
  "SID Socket 2 Address": sockets >= 2 ? "$D460" : "Unmapped",
  "Ext DualSID Range Split": "Off",
});

for (const [layout, sockets, backend] of [
  ["ultisid8", 0, "c64u"], ["ultisid8+socket1", 1, "c64u"], ["ultisid8+sockets", 2, "u2"],
]) {
  test(`configure writes the exact ${layout} decoder and socket settings and restores them on stop`, async () => {
    const { facade, memory, calls, config, configBaseline } = hardware(backend);
    const client = clientFor(facade);
    const doc = parseSidSource(score({ layout }));
    const compiled = compileSidSourceToPrg(doc);
    await client.playSidSource(doc, compiled, { configure: true });
    const socketsWrite = sockets === 0 ? {} : { [SOCKETS]: {
      "SID Socket 1": "Enabled", ...(sockets === 2 ? { "SID Socket 2": "Enabled" } : {}),
    } };
    const writes = () => calls.filter(([op]) => op === "write").map(([, payload]) => payload);
    assert.deepEqual(writes(), [{ [ADDRESSING]: expectedAddressing(sockets), ...socketsWrite }]);
    assert.deepEqual(calls.filter(([op]) => op === "get").map(([, name]) => name), [ADDRESSING, SOCKETS, MIXER, ULTISID]);
    assert.equal(calls.at(-1)[0], "run");
    memory.set([compiled.irqAddress & 255, compiled.irqAddress >> 8], 0x0314);
    await client.stopSidSourcePlayback();
    assert.deepEqual([...memory.slice(0x0314, 0x0316)], [0x31, 0xea]);
    assert.deepEqual(config, configBaseline);
    assert.equal(writes().length, 2);
    for (const sid of doc.sids) assert.ok(calls.some(([op, address]) => op === "mem" && address === sid.address + 24));
  });
}

test("configure closes a socket's mixer channel while it switches the socket on and off", async () => {
  const { facade, calls, config, configBaseline } = hardware("c64u");
  config[MIXER]["Vol Socket 1"] = "+1 dB";
  configBaseline[MIXER]["Vol Socket 1"] = "+1 dB";
  const client = clientFor(facade);
  const doc = parseSidSource(score({ layout: "ultisid8+socket1" }));
  const compiled = compileSidSourceToPrg(doc);
  await client.playSidSource(doc, compiled, { configure: true });
  const writes = () => calls.filter(([op]) => op === "write").map(([, payload]) => payload);
  assert.deepEqual(writes(), [
    { [MIXER]: { "Vol Socket 1": "OFF" } },
    { [ADDRESSING]: expectedAddressing(1), [SOCKETS]: { "SID Socket 1": "Enabled" } },
    { [MIXER]: { "Vol Socket 1": "+1 dB" } },
  ]);
  await client.stopSidSourcePlayback();
  assert.deepEqual(writes().slice(3).map((payload) => Object.keys(payload)), [[MIXER], [ADDRESSING, SOCKETS], [MIXER]]);
  assert.deepEqual(writes()[3], { [MIXER]: { "Vol Socket 1": "OFF" } });
  assert.deepEqual(config, configBaseline);
});

for (const [action, replace] of [
  ["replace SIDSOURCE", (client, doc, compiled) => client.playSidSource(doc, compiled, { configure: true })],
  ["run_prg", (client, _doc, compiled) => client.runPrg(compiled.prg)],
  ["reset", (client) => client.reset()],
  ["switch", (client) => client.switchBackend("u2")],
  ["silence", (client) => client.sidSilenceAll()],
]) {
  test(`restores the backend snapshot before ${action}`, async () => {
    const { facade, calls, config, configBaseline } = hardware();
    const other = hardware("u2");
    const client = clientFor(facade, [other.facade]);
    const doc = parseSidSource(score({ layout: "ultisid8" }));
    const compiled = compileSidSourceToPrg(doc);
    await client.playSidSource(doc, compiled, { configure: true });
    const first = calls.length;
    await replace(client, doc, compiled);
    const tail = calls.slice(first);
    assert.deepEqual(tail.find(([op]) => op === "write"), ["write", { [ADDRESSING]: configBaseline[ADDRESSING] }]);
    if (action === "replace SIDSOURCE") {
      assert.deepEqual(tail.filter(([op]) => op === "write").at(-1), ["write", { [ADDRESSING]: expectedAddressing(0) }]);
      await client.stopSidSourcePlayback();
    }
    if (action === "switch") {
      assert.equal(await client.getActiveBackendType(), "u2");
      assert.deepEqual(other.calls, []);
    }
    assert.deepEqual(config, configBaseline);
  });
}

for (const registers of ["U64 Turbo Registers", "C64U Turbo Registers"]) {
  test(`configure selects the advertised ${registers} label and sets one pan per decoder`, async () => {
    const { facade, calls, config, configBaseline } = hardware("c64u", registers);
    const client = clientFor(facade);
    const doc = parseSidSource(score([
      { id: "a", address: "$D400", pan: "Left 5" }, { id: "b", address: "$D480", pan: "Left 5" },
      { id: "c", address: "$D420", pan: "Right 4" }, { id: "socket", address: "$D440", pan: "Right 3" },
    ], { cpu: "turbo" }));
    await client.playSidSource(doc, compileSidSourceToPrg(doc), { configure: true });
    assert.ok(calls.some(([op, category, item]) => op === "get" && category === clocks && item === "Turbo Control"));
    const [, plan] = calls.find(([op]) => op === "write");
    assert.deepEqual(plan[MIXER], { "Pan UltiSID 1": "Left 5", "Pan UltiSID 2": "Right 4", "Pan Socket 1": "Right 3" });
    assert.deepEqual(plan[clocks], { "Turbo Control": registers });
    await client.stopSidSourcePlayback();
    assert.deepEqual(config, configBaseline);
  });
}

test("a partially applied configuration is rolled back when setup fails", async () => {
  const { facade, calls, config, configBaseline } = hardware();
  const client = clientFor(facade);
  const doc = parseSidSource(score({ layout: "ultisid8+socket1" }));
  const write = facade.configBatchUpdate;
  let fail = true;
  facade.configBatchUpdate = async (payload) => {
    await write(payload);
    if (fail) { fail = false; return { success: false }; }
    return ok;
  };
  await assert.rejects(() => client.playSidSource(doc, compileSidSourceToPrg(doc), { configure: true }), /apply SIDSOURCE settings/);
  assert.deepEqual(config, configBaseline);
  assert.ok(!calls.some(([op]) => op === "run"));
});

test("VICE probes and sets exact Binary Monitor resources for eight SIDs", async () => {
  const calls = [];
  const state = { SidStereo: 1, ...Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`Sid${2 + i}AddressStart`, 0xd420 + i * 32])) };
  const before = { ...state };
  const facade = {
    type: "vice",
    withMonitor: (fn) => fn({
      async resourceGet(name) { calls.push(["get", name]); return { value: state[name] }; },
      async resourceSet(name, value) { calls.push(["set", name, value]); state[name] = value; },
    }),
    async runPrg() { calls.push(["run"]); return ok; },
    async readMemory() { return new Uint8Array(2); },
  };
  const client = clientFor(facade);
  const doc = parseSidSource(score({ layout: "ultisid8" }));
  await client.playSidSource(doc, compileSidSourceToPrg(doc));
  assert.deepEqual(calls.filter(([op]) => op === "get").map(([, name]) => name), Object.keys(before));
  assert.deepEqual(calls.filter(([op]) => op === "set"), [
    ...doc.sids.slice(1).map(({ address }, i) => ["set", `Sid${2 + i}AddressStart`, address]),
    ["set", "SidStereo", 7],
  ]);
  await client.stopSidSourcePlayback();
  assert.deepEqual(state, before);
});

/** A VICE whose Binary Monitor has Sid2AddressStart up to Sid<sids>AddressStart. */
function viceWithSids(sids) {
  const state = { SidStereo: 0, ...Object.fromEntries(Array.from({ length: sids - 1 }, (_, i) => [`Sid${2 + i}AddressStart`, 0xd420 + i * 32])) };
  const calls = [];
  const facade = {
    type: "vice",
    withMonitor: (fn) => fn({
      async resourceGet(name) {
        if (!(name in state)) throw new Error("BM error 0x1 (object does not exist) in resource get 0x51");
        return { value: state[name] };
      },
      async resourceSet(name, value) { calls.push(["set", name, value]); state[name] = value; },
    }),
    async runPrg() { calls.push(["run"]); return ok; },
    async readMemory() { return new Uint8Array(2); },
  };
  return { facade, state, calls };
}

test("VICE plays ten SIDs and restores the SID resources", async () => {
  const { facade, state, calls } = viceWithSids(10);
  const before = { ...state };
  const client = clientFor(facade);
  const doc = parseSidSource(score({ layout: "ultisid8+sockets" }));
  assert.equal(doc.sids.length, 10);
  await client.playSidSource(doc, compileSidSourceToPrg(doc));
  assert.equal(state.SidStereo, 9);
  assert.deepEqual([state.Sid9AddressStart, state.Sid10AddressStart], [doc.sids[8].address, doc.sids[9].address]);
  assert.ok(calls.some(([op]) => op === "run"));
  await client.stopSidSourcePlayback();
  assert.deepEqual(state, before);
});

test("a VICE with at most eight SIDs refuses nine or more with the needed VICE version and writes nothing", async () => {
  const { facade, calls } = viceWithSids(8);
  const client = clientFor(facade);
  const doc = parseSidSource(score({ layout: "ultisid8+socket1" }));
  await assert.rejects(() => client.playSidSource(doc, compileSidSourceToPrg(doc)), /9 SIDs need VICE 3\.11 or later/);
  assert.deepEqual(calls, []);
});

test("compile_play warns about the map and turbo when configure is omitted", async () => {
  const { facade, calls } = hardware();
  const client = clientFor(facade);
  const result = await audioModule.invoke("music_compile_and_play", {
    sidsource: score({ layout: "ultisid8+socket1" }, { cpu: "turbo" }),
  }, { client, logger, platform: { id: "c64u" } });
  assert.equal(result.isError, undefined);
  assert.match(result.content[0].text, /Auto Address Mirroring=Disabled/);
  assert.match(result.content[0].text, /SID Socket 1 Address=\$D440/);
  assert.match(result.content[0].text, /U64 Turbo Registers.*C64U Turbo Registers/);
  assert.deepEqual(calls, [["run"]]);
});

test("compiled playback, pipeline, preset and generator all forward configure", async () => {
  const setup = [];
  const ctx = {
    client: {
      async playSidSource(doc, _compiled, options) { setup.push([doc.sids.length, options.configure]); return ok; },
      async getActiveBackendType() { return "c64u"; }, getAvailableBackends() { return ["c64u"]; },
      switchBackend() {}, async sidSilenceAll() { return ok; },
      async recordAndAnalyzeAudio() {
        return { analysis: { source: "mock", voices: [], global_metrics: { average_rms: 0.1, max_rms: 0.1 } } };
      },
    },
    setPlatform() {}, logger, platform: { id: "c64u" },
  };
  const doc = score({ layout: "ultisid8" });
  const results = [
    await audioModule.invoke("music_compile_and_play", { sidsource: doc, configure: true }, ctx),
    await metaModule.invoke("music_compile_play_analyze", {
      sidsource: JSON.stringify(doc), configure: true, waitBeforeCaptureMs: 0,
    }, ctx),
    await metaModule.invoke("music_play_preset", { configure: true }, ctx),
    await audioModule.invoke("music_generate", { configure: true, system: "PAL" }, ctx),
  ];
  assert.ok(results.every((result) => !result.isError), JSON.stringify(results.filter((result) => result.isError)));
  assert.deepEqual(setup, [[8, true], [8, true], [1, true], [1, true]]);
});

test("stopping a configured digi PRG detaches its CIA2 NMI before restoring the decoder map", async () => {
  const { facade, calls, memory, config, configBaseline } = hardware();
  const client = clientFor(facade);
  const doc = parseSidSource(score({ layout: "ultisid8" }, { samples: {
    rate: 2000, voices: [{ sid: "sid2", at: [0], hex: "018f" }],
  } }));
  const compiled = compileSidSourceToPrg(doc);
  await client.playSidSource(doc, compiled, { configure: true });
  memory.set([compiled.irqAddress & 255, compiled.irqAddress >> 8], 0x0314);
  memory.set([compiled.digiNmiAddress & 255, compiled.digiNmiAddress >> 8], 0x0318);
  memory.set([0x47, 0xfe], compiled.digiChainAddress + 1);
  const first = calls.length;
  await client.stopSidSourcePlayback();
  assert.deepEqual(calls.slice(first, first + 4), [["mem", 0x0314], ["mem", 0xdd0d], ["mem", 0xdd0e], ["mem", 0x0318]]);
  assert.deepEqual([...memory.slice(0x0318, 0x031a)], [0x47, 0xfe]);
  assert.equal(calls.findLastIndex(([op]) => op === "write") < calls.length - 1, true);
  assert.equal(calls.at(-1)[0], "mem");
  assert.deepEqual(config, configBaseline);
});

// These sample methods keep the CPU and enter their interrupts through $FFFA and $FFFE, so the KERNAL vectors do not reach them.
for (const method of ["volume_fast", "oscillator"]) {
  const playing = () => {
    const machine = hardware();
    const doc = parseSidSource(score([{ id: "main", address: "$D400" }], {
      sidsource: 1.8, samples: { method, rate: 6000, defs: { kick: { kit: "kick" } }, triggers: [{ sample: "kick", at_beat: [0] }] },
    }));
    const compiled = compileSidSourceToPrg(doc);
    machine.memory.set(compiled.prg.subarray(2), compiled.loadAddress);
    machine.memory.set([compiled.irqAddress & 255, compiled.irqAddress >> 8], 0x0314);
    machine.memory.set([0x47, 0xfe], 0x0318);
    const plain = parseSidSource(score([{ id: "main", address: "$D400" }]));
    return { ...machine, doc, compiled, client: clientFor(machine.facade), plain, plainProgram: compileSidSourceToPrg(plain) };
  };
  const operations = (calls) => calls.map(([op]) => op).filter((op) => op === "run" || op === "reset");

  knowledgeTest(["SWV-309"], `a player with ${method} samples is stopped by a reset, because it does not use the KERNAL vectors`, async () => {
    const { client, doc, compiled, calls } = playing();
    await client.playSidSource(doc, compiled);
    await client.stopSidSourcePlayback();
    assert.deepEqual(operations(calls), ["run", "reset"]);
  });

  knowledgeTest(["SWV-309"], `silencing the SID stops a player with ${method} samples of an earlier session and says that it reset the machine`, async () => {
    const { client, calls } = playing();
    const result = await client.sidReset();
    assert.deepEqual(result, { success: true, details: { stoppedSidSourcePlayer: true, machineReset: true } });
    assert.deepEqual(operations(calls), ["reset"]);
  });

  knowledgeTest(["SWV-309"], `a score is not written over a running player with ${method} samples`, async () => {
    const earlier = playing();
    await earlier.client.playSidSource(earlier.plain, earlier.plainProgram);
    assert.deepEqual(operations(earlier.calls), ["run"], "a player of an earlier session");
    const own = playing();
    await own.client.playSidSource(own.doc, own.compiled);
    await own.client.playSidSource(own.plain, own.plainProgram);
    assert.deepEqual(operations(own.calls), ["run", "reset", "run"], "a player of this session");
  });
}

test("parts of one UltiSID cannot request different hardware pans", async () => {
  const { facade, calls } = hardware();
  const client = clientFor(facade);
  const doc = parseSidSource(score([
    { id: "a", address: "$D400", pan: "Left 3" }, { id: "b", address: "$D500", pan: "Right 3" },
  ]));
  await assert.rejects(() => client.playSidSource(doc, compileSidSourceToPrg(doc), { configure: true }), /Conflicting values for Pan UltiSID 1/);
  assert.ok(calls.every(([op]) => op !== "write" && op !== "run"));
});

test("configure refuses a map that needs a socket without a detected chip and writes nothing", async () => {
  const { facade, calls, config } = hardware("c64u");
  config[SOCKETS]["SID Detected Socket 2"] = "None";
  const client = clientFor(facade);
  const doc = parseSidSource(score({ layout: "ultisid8+sockets" }));
  await assert.rejects(client.playSidSource(doc, compileSidSourceToPrg(doc), { configure: true }), /SID socket 2, but no chip is detected/);
  assert.equal(calls.filter(([op]) => op === "write").length, 0);
  assert.equal(calls.filter(([op]) => op === "run").length, 0);
});

test("the socket layout refuses an explicitly empty socket before applying settings", async () => {
  const { facade, calls, config } = hardware();
  const client = clientFor(facade);
  config[SOCKETS]["SID Detected Socket 1"] = "None";
  const doc = parseSidSource(score({ layout: "ultisid8+socket1" }));
  await assert.rejects(() => client.playSidSource(doc, compileSidSourceToPrg(doc), { configure: true }), /SID socket 1, but no chip is detected/);
  assert.ok(calls.every(([op]) => op !== "write" && op !== "run"));
});

function readyBasic(memory, curlinHigh = 0xff) {
  memory.set([0x31, 0xea], 0x0314);
  memory[0x3a] = curlinHigh;
  memory[0xc5] = 0x40;
  memory[0xc6] = 0;
  memory[0xd3] = 0;
  memory[0xd6] = 5;
  memory[0x0288] = 4;
  memory.fill(0x20, 0x0400 + 4 * 40, 0x0400 + 6 * 40);
  memory.set([18, 5, 1, 4, 25, 46], 0x0400 + 4 * 40);
}

for (const backend of ["c64u", "u2"]) {
  test(`${backend} launches a SIDSOURCE PRG at BASIC READY by DMA and SYS`, async () => {
    const { facade, memory, calls, config } = hardware(backend);
    readyBasic(memory);
    config[ADDRESSING]["UltiSID 1 Address"] = "$D400";
    config[ADDRESSING]["UltiSID 2 Address"] = "$D420";
    config[ADDRESSING]["Ext DualSID Range Split"] = "Off";
    memory.fill(0x99, 0xd400, 0xd460);
    const client = clientFor(facade);
    const doc = parseSidSource(score([{ id: "main", address: "$D400" }, { id: "second", address: "$D420" }]));
    const compiled = compileSidSourceToPrg(doc);
    const result = await client.playSidSource(doc, compiled);
    assert.deepEqual(result, { success: true, details: { launch: "dma_sys" } });
    assert.ok(!calls.some(([op]) => op === "run" || op === "reset"));
    assert.deepEqual(memory.slice(compiled.loadAddress, compiled.endAddress), Uint8Array.from(compiled.prg.subarray(2)));
    assert.equal(Buffer.from(memory.slice(0x0277, 0x0277 + memory[0xc6])).toString(), "SYS 2061\r");
    for (const base of [0xd400, 0xd420]) assert.deepEqual([...memory.slice(base, base + 25)], Array(25).fill(0));
    assert.deepEqual(calls.filter(([op]) => op === "mem").slice(-3), [["mem", compiled.loadAddress], ["mem", 0x0277], ["mem", 0xc6]]);
  });
}

test("replacing the managed player unhooks its IRQ and clears old and remapped windows before SYS", async () => {
  const { facade, memory, calls, config } = hardware();
  const client = clientFor(facade);
  const previous = parseSidSource(score([{ id: "old", address: "$D460" }]));
  const oldProgram = compileSidSourceToPrg(previous);
  await client.playSidSource(previous, oldProgram);
  memory.set([oldProgram.irqAddress & 255, oldProgram.irqAddress >> 8], 0x0314);
  memory[0xc6] = 0;
  const fresh = parseSidSource(score({ layout: "ultisid8" }));
  const next = compileSidSourceToPrg(fresh);
  const stages = [];
  const write = facade.writeMemory;
  facade.writeMemory = async (address, bytes) => {
    stages.push([address, bytes.length, bytes.every((byte) => byte === 0)]);
    return write(address, bytes);
  };
  const set = facade.configBatchUpdate;
  facade.configBatchUpdate = async (plan) => {
    stages.push(["remap"]);
    return set(plan);
  };
  const result = await client.playSidSource(fresh, next, { configure: true });
  assert.equal(result.details.launch, "dma_sys");
  assert.deepEqual(stages[0].slice(0, 2), [0x0314, 2]);
  const remap = stages.findIndex(([step]) => step === "remap");
  assert.ok(stages.slice(1, remap).some(([base, size, zero]) => base <= 0xd460 && base + size >= 0xd460 + 25 && zero), "old SID cleared before remap");
  assert.ok(stages.slice(remap + 1).some(([base, size, zero]) => base === 0xd400 && size >= 0x39 && zero), "new SID windows cleared after remap");
  assert.equal(config[ADDRESSING]["UltiSID Range Split"], "1/4 (A7,A8)");
  assert.equal(calls.filter(([op]) => op === "run").length, 1);
});

test("a player started by an earlier session can be identified by its IRQ stub", async () => {
  const { facade, memory, calls } = hardware();
  const client = clientFor(facade);
  const doc = parseSidSource(score([{ id: "old", address: "$D460" }]));
  const compiled = compileSidSourceToPrg(doc);
  memory.set(compiled.prg.subarray(2), compiled.loadAddress);
  memory.set([compiled.irqAddress & 255, compiled.irqAddress >> 8], 0x0314);
  memory.set([0x47, 0xfe], 0x0318);
  memory[0xd464] = 0x21;
  const result = await client.playSidSource(doc, compiled);
  assert.equal(result.details.launch, "dma_sys");
  assert.deepEqual(calls[0], ["mem", 0x0314]);
  assert.deepEqual([...memory.slice(0x0314, 0x0316)], [0x31, 0xea]);
  assert.equal(memory[0xd464], 0);
  assert.ok(!calls.some(([op]) => op === "run" || op === "reset"));
});

for (const scenario of ["other IRQ", "busy keyboard", "no READY prompt"]) {
  test(`SIDSOURCE falls back to run_prg for ${scenario}`, async () => {
    const { facade, memory, calls } = hardware();
    readyBasic(memory);
    if (scenario === "other IRQ") memory.set([0x00, 0xc0], 0x0314);
    else if (scenario === "busy keyboard") memory[0xc6] = 1;
    else memory[0x0400 + 4 * 40] = 0x20;
    const doc = parseSidSource(score([{ id: "main", address: "$D400" }]));
    await clientFor(facade).playSidSource(doc, compileSidSourceToPrg(doc));
    assert.deepEqual(calls, [["run"]]);
  });
}

test("the READY prompt right after a reset ($3A = $00) also launches by DMA and SYS", async () => {
  const { facade, memory, calls } = hardware();
  readyBasic(memory, 0x00);
  const client = clientFor(facade);
  const doc = parseSidSource(score([{ id: "main", address: "$D400" }]));
  const result = await client.playSidSource(doc, compileSidSourceToPrg(doc));
  assert.deepEqual(result, { success: true, details: { launch: "dma_sys" } });
  assert.ok(!calls.some(([op]) => op === "run" || op === "reset"));
});

test("the filter curve warning needs a declared SID model on a hardware backend", () => {
  const modelled = parseSidSource(score([{ id: "sid1", address: "$D400", model: "8580" }, { id: "sid2", address: "$D420", model: "6581" }]));
  const curve = (doc, backend) => sidsourceSetupWarnings(doc, backend).filter((warning) => warning.startsWith("Filter cutoffs in Hz"));
  const [warning] = curve(modelled, "c64u");
  assert.ok(warning, "a hardware backend with declared models gets the warning");
  assert.ok(warning.includes("8580 Lo for an 8580 and 6581 for a 6581"), warning);
  assert.equal(curve(modelled, "u2").length, 1);
  assert.deepEqual(curve(modelled, "vice"), [], "VICE emulates the declared model");
  const unmodelled = parseSidSource(score([{ id: "sid1", address: "$D400" }]));
  assert.deepEqual(curve(unmodelled, "c64u"), [], "without a declared model there is no curve to name");
});
