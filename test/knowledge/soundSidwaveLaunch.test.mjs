// The c64bridge additions to the SIDWave specification (scripts/sidwave-spec-mcp.md, Playback setup): the DMA launch, the
// configure: true store handling, dry runs and the VICE resources, run against the real C64Client with an in-memory device.
// Expected values do not come from the document or the implementation:
//  - setting names and values: 1541ultimate u64_config.cc at 8094c1661 (sid_split[] :269, speed_regs[] :328, items :390-451),
//  - $0314 / $EA31, the keyboard buffer $0277 with its count at $C6, and the READY screen codes: KERNAL and BASIC ROM facts
//    (rom-facts.json), screen code table,
//  - the SYS number is read from the BASIC stub inside the compiled PRG, not from the compiler's entryAddress.
import assert from "#test/assert";
import { knowledgeTest } from "../helpers/knowledge.mjs";
import { C64Client } from "../../src/c64Client.js";
import { parseSidwave } from "sidwave/sidwave";
import { compileSidwaveToPrg } from "sidwave/compiler";
import { audioModule } from "../../src/tools/audio.js";
import { metaModule } from "../../src/tools/meta/index.js";
import { ultimateSidSettings } from "../../src/sidwavePlaybackConfig.js";
import { read } from "./soundOracles.mjs";

const ADDRESSING = "SID Addressing", SOCKETS = "SID Sockets Configuration", MIXER = "Audio Mixer", ULTISID = "UltiSID Configuration", CLOCKS = "Board clock settings";
const logger = { info() {}, warn() {}, debug() {}, error() {} };
const ok = { success: true };
const score = (sids, extra = {}) => ({
  sidwave: 1.2, mode: "PAL", tempo: 120, title: "Launch test", sids,
  voices: [{ id: 1, patterns: { A: { groove: ["C4"] } } }], timeline: [{ bars: 1, layers: { v1: "A" } }], ...extra,
});

/** An Ultimate with memory, a configuration store and an ordered event log. */
function device(type = "c64u", registers = "U64 Turbo Registers") {
  const events = [];
  const memory = new Uint8Array(65536);
  const config = {
    [ADDRESSING]: {
      "Auto Address Mirroring": "Enabled", "UltiSID Range Split": "Off", "Ext DualSID Range Split": "A9",
      "UltiSID 1 Address": "$D440", "UltiSID 2 Address": "$D460", "SID Socket 1 Address": "$D400", "SID Socket 2 Address": "$D420",
    },
    [SOCKETS]: { "SID Socket 1": "Disabled", "SID Socket 2": "Disabled", "SID Detected Socket 1": "6581", "SID Detected Socket 2": "8580" },
    [MIXER]: { "Pan UltiSID 1": "Center", "Pan UltiSID 2": "Center", "Pan Socket 1": "Center", "Pan Socket 2": "Center" },
    [ULTISID]: { "Digis Level": "Medium" },
    [CLOCKS]: { "Turbo Control": "Manual", "CPU Speed": " 4" },
  };
  const baseline = structuredClone(config);
  const facade = {
    type,
    async configsList() { return { categories: Object.keys(config) }; },
    async configGet(category, item) {
      events.push(["get", category, item]);
      if (item) return { [category]: { [item]: { current: config[category][item], values: ["Off", "Manual", registers, "TurboEnable Bit"] } } };
      return { [category]: { ...config[category] }, errors: [] };
    },
    async configBatchUpdate(payload) {
      events.push(["cfg", structuredClone(payload), memory.slice(0xd400, 0xd7e0)]);
      for (const [category, fields] of Object.entries(payload)) Object.assign(config[category], fields);
      return ok;
    },
    async runPrg() { events.push(["run"]); return ok; },
    async sidplayAttachment() { events.push(["attachment"]); return ok; },
    async reset() { events.push(["reset"]); return ok; },
    async readMemory(address, length) { return memory.slice(address, address + length); },
    async writeMemory(address, data) { events.push(["mem", address, data.length, [...data].every((byte) => byte === 0)]); memory.set(data, address); },
  };
  return { facade, events, memory, config, baseline };
}

function clientFor(facade, others = []) {
  const promise = Promise.resolve(facade);
  return Object.assign(Object.create(C64Client.prototype), {
    facadePromise: promise, activeType: facade.type, initPromise: Promise.resolve(),
    allFacades: new Map([[facade.type, promise], ...others.map((other) => [other.type, Promise.resolve(other)])]),
    sidwaveSessions: new Map(), sidwaveQueue: new WeakMap(), pendingSidwave: 0,
    sidControl: new WeakMap(), sidVolume: new WeakMap(), pauseStates: new WeakMap(), keyboardLocks: new WeakMap(),
  });
}

const compile = (sids, extra) => { const doc = parseSidwave(score(sids, extra)); return { doc, compiled: compileSidwaveToPrg(doc) }; };

/** Put BASIC at an idle READY. prompt: default IRQ vector ($EA31), no key pending, "READY." in screen codes on the cursor row. */
function readyBasic(memory) {
  memory.set([0x31, 0xea], 0x0314);
  memory[0x3a] = 0xff; memory[0xc5] = 0x40; memory[0xc6] = 0; memory[0xd3] = 0; memory[0xd6] = 5; memory[0x0288] = 4;
  memory.fill(0x20, 0x0400 + 4 * 40, 0x0400 + 6 * 40);
  memory.set([18, 5, 1, 4, 25, 46], 0x0400 + 4 * 40); // R E A D Y .
}

/** The SYS argument of the BASIC stub at the start of a PRG: link, line number, $9E (SYS token), digits, 0. */
function sysTargetOfStub(prg) {
  assert.equal(prg.readUInt16LE(0), 0x0801, "BASIC start address");
  assert.equal(prg[6], 0x9e, "SYS token");
  let digits = "";
  for (let i = 7; prg[i] >= 0x30 && prg[i] <= 0x39; i++) digits += String.fromCharCode(prg[i]);
  return Number(digits);
}

const SOLO = [{ id: "main", address: "$D400" }];
const TWO = [{ id: "main", address: "$D400" }, { id: "second", address: "$D420" }];

knowledgeTest(["SWV-261", "SWV-263"], "an Ultimate starts a SIDWAVE PRG without a reset at an idle READY. or when the player owns the IRQ, and uses the PRG runner otherwise", async () => {
  const { doc, compiled } = compile(SOLO);
  const start = async (prepare) => {
    const d = device();
    readyBasic(d.memory);
    prepare?.(d);
    const result = await clientFor(d.facade).playSidwave(doc, compiled);
    return { result, events: d.events };
  };
  const dma = await start();
  assert.equal(dma.result.details.launch, "dma_sys");
  assert.ok(!dma.events.some(([op]) => op === "run" || op === "reset"), "no PRG runner and no reset");
  // the player owns the IRQ (vector at the handler of an earlier SIDWAVE session) and the keyboard queue is idle
  {
    const d = device();
    readyBasic(d.memory);
    const client = clientFor(d.facade);
    await client.playSidwave(doc, compiled);
    d.memory.set([compiled.irqAddress & 255, compiled.irqAddress >> 8], 0x0314);
    d.memory[0xc6] = 0;
    d.events.length = 0;
    const again = await client.playSidwave(doc, compiled);
    assert.equal(again.details.launch, "dma_sys");
    assert.ok(!d.events.some(([op]) => op === "run" || op === "reset"));
  }
  // an unmanaged SIDWAVE IRQ stub of an earlier player (no session in this client) with the default NMI vector $FE47
  for (const [label, nmi, launch] of [["default NMI vector", [0x47, 0xfe], "dma_sys"], ["custom NMI vector", [0x00, 0xc0], undefined]]) {
    const d = device();
    readyBasic(d.memory);
    await clientFor(d.facade).playSidwave(doc, compiled); // leaves the player body in memory
    d.memory.set([compiled.irqAddress & 255, compiled.irqAddress >> 8], 0x0314);
    d.memory.set(nmi, 0x0318);
    d.memory[0xc6] = 0;
    d.events.length = 0;
    const result = await clientFor(d.facade).playSidwave(doc, compiled);
    if (launch) {
      assert.equal(result.details.launch, launch, label);
      assert.ok(!d.events.some(([op]) => op === "run" || op === "reset"), label);
      const first = d.events.find(([op]) => op === "mem");
      assert.deepEqual([first[1], first[2]], [0x0314, 2], "the old IRQ vector is reset first");
    } else {
      assert.deepEqual(d.events.map(([op]) => op), ["run"], label);
    }
  }
  // other machine states: another IRQ owner, a pending key, no READY. prompt
  for (const [label, prepare] of [
    ["other IRQ owner", ({ memory }) => memory.set([0x00, 0xc0], 0x0314)],
    ["pending key", ({ memory }) => { memory[0xc6] = 1; }],
    ["no READY. prompt", ({ memory }) => { memory[0x0400 + 4 * 40] = 0x20; }],
  ]) {
    const other = await start(prepare);
    assert.deepEqual(other.events.map(([op]) => op), ["run"], label);
  }
  // after an explicit pause the PRG runner is used although BASIC is at an idle READY. prompt
  {
    const d = device();
    readyBasic(d.memory);
    const client = clientFor(d.facade);
    client.pauseStates.set(d.facade, { explicit: true });
    await client.playSidwave(doc, compiled);
    assert.deepEqual(d.events.map(([op]) => op), ["run"], "explicit pause");
  }
});

knowledgeTest(["SWV-262"], "the DMA launch detaches the previous player, clears the SID registers, writes the PRG body and queues SYS in the keyboard buffer", async () => {
  const first = compile([{ id: "old", address: "$D460" }]);
  const next = compile(SOLO);
  const d = device();
  readyBasic(d.memory);
  const client = clientFor(d.facade);
  await client.playSidwave(first.doc, first.compiled);
  d.memory.set([first.compiled.irqAddress & 255, first.compiled.irqAddress >> 8], 0x0314); // the old player is running
  d.memory[0xc6] = 0;
  d.memory.fill(0x99, 0xd400, 0xd419);
  d.memory.fill(0x99, 0xd460, 0xd460 + 25);
  d.events.length = 0;
  await client.playSidwave(next.doc, next.compiled);
  const mem = d.events.filter(([op]) => op === "mem").map(([, address, length, zero]) => ({ address, length, zero }));
  const at = (predicate) => mem.findIndex(predicate);
  const detach = at((w) => w.address === 0x0314 && w.length === 2);
  const clearOld = at((w) => w.zero && w.address <= 0xd460 && w.address + w.length >= 0xd460 + 25);
  const clearNew = at((w) => w.zero && w.address <= 0xd400 && w.address + w.length >= 0xd400 + 25);
  const body = at((w) => w.address === next.compiled.prg.readUInt16LE(0) && w.length === next.compiled.prg.length - 2);
  const keys = at((w) => w.address === 0x0277);
  const count = at((w) => w.address === 0xc6);
  assert.ok(detach === 0, "the first write detaches the old IRQ handler");
  assert.ok(clearOld > detach && clearNew > detach, "SID registers cleared after the detach");
  assert.ok(body > clearOld && body > clearNew, "the body is written after the SID registers are cleared");
  assert.ok(keys > body && count > keys, "the keys are queued after the body, and the count is written last");
  assert.deepEqual([...d.memory.slice(0x0314, 0x0316)], [0x31, 0xea], "vector back at the KERNAL default");
  for (let a = 0xd400; a <= 0xd418; a++) assert.equal(d.memory[a], 0, `$${a.toString(16)}`);
  const sys = sysTargetOfStub(next.compiled.prg);
  assert.equal(Buffer.from(d.memory.slice(0x0277, 0x0277 + d.memory[0xc6])).toString("latin1"), `SYS ${sys}\r`);
  assert.deepEqual(d.memory.slice(next.compiled.loadAddress, next.compiled.endAddress), Uint8Array.from(next.compiled.prg.subarray(2)));
});

knowledgeTest(["SWV-264", "SWV-265"], "configure: true snapshots the four SID stores, clears the old windows before the remap and the new windows after it", async () => {
  const { doc, compiled } = compile({ layout: "ultisid8" });
  const d = device();
  readyBasic(d.memory);
  d.memory.fill(0x99, 0xd400, 0xd7e0);
  await clientFor(d.facade).playSidwave(doc, compiled, { configure: true });
  const reads = d.events.filter(([op]) => op === "get").map(([, category]) => category);
  assert.deepEqual(reads, [ADDRESSING, SOCKETS, MIXER, ULTISID], "each store is read once, before any change");
  const firstWrite = d.events.findIndex(([op]) => op === "cfg");
  assert.ok(d.events.findIndex(([op]) => op === "get") < firstWrite && d.events.map(([op]) => op).lastIndexOf("get") < firstWrite);
  const [, plan, memoryAtRemap] = d.events[firstWrite];
  assert.equal(plan[ADDRESSING]["UltiSID Range Split"], "1/4 (A7,A8)");
  const at = (address) => memoryAtRemap[address - 0xd400];
  // old windows of the baseline map: UltiSID 1 at $D440, UltiSID 2 at $D460, sockets at $D400 and $D420 (split A9 also at $D600 and $D620)
  for (const address of [0xd440, 0xd460, 0xd400]) assert.equal(at(address), 0, `old window $${address.toString(16)} cleared before the remap`);
  assert.equal(at(0xd480), 0x99, "the new window $D480 is not touched before the remap");
  for (const base of [0xd400, 0xd420, 0xd480, 0xd4a0, 0xd500, 0xd520, 0xd580, 0xd5a0]) {
    for (let a = base; a <= base + 0x18; a++) assert.equal(d.memory[a], 0, `new window $${a.toString(16)} cleared after the remap`);
  }
});

knowledgeTest(["SWV-266"], "the changed settings are restored when playback stops, is replaced, the machine resets or the backend switches", async () => {
  for (const [label, end] of [
    ["stop", (client) => client.stopSidwavePlayback()],
    ["replace", async (client, doc, compiled) => { await client.playSidwave(doc, compiled, { configure: true }); await client.stopSidwavePlayback(); }],
    ["reset", (client) => client.reset()],
    ["backend switch", (client) => client.switchBackend("u2")],
  ]) {
    const d = device();
    const other = device("u2");
    readyBasic(d.memory);
    const client = clientFor(d.facade, [other.facade]);
    const { doc, compiled } = compile({ layout: "ultisid8+socket1" });
    await client.playSidwave(doc, compiled, { configure: true });
    assert.notEqual(JSON.stringify(d.config), JSON.stringify(d.baseline), `${label}: the configuration was changed`);
    await end(client, doc, compiled);
    assert.deepEqual(d.config, d.baseline, `${label}: restored`);
  }
});

knowledgeTest(["SWV-268", "SWV-269"], "the ultisid8 layouts split both UltiSIDs with 1/4 (A7,A8) at $D400/$D420, disable mirroring and enable the sockets at $D440 and $D460", async () => {
  // Oracle: 1541ultimate u64_config.cc at 8094c1661: sid_split[] :269 ("1/4 (A7,A8)" splits on A7 and A8, so four windows
  // 0x80 apart), items :406-424 (setting names; en_dis enum "Disabled"/"Enabled").
  const ultimateBases = ["$D400", "$D420"];
  const socketBases = ["$D440", "$D460"];
  const lines = read("data/sound/sidwave.md").split("\n");
  const assertions = ["SWV-268", "SWV-269"].map((id) => lines.find((line) => line.includes(`A:${id}`)));
  const addresses = (line) => [...line.matchAll(/\$[0-9A-F]{4}/g)].map(([address]) => address);
  assert.deepEqual(addresses(assertions[0]), ultimateBases, "documented UltiSID bases");
  assert.match(assertions[0], /disable mirroring and split both UltiSIDs with `1\/4 \(A7,A8\)`/);
  assert.deepEqual(addresses(assertions[1]), socketBases, "documented socket addresses");
  assert.match(assertions[1], /map and enable the required sockets/);
  for (const [layout, socket1, socket2] of [["ultisid8", false, false], ["ultisid8+socket1", true, false], ["ultisid8+sockets", true, true]]) {
    const d = device();
    readyBasic(d.memory);
    const { doc, compiled } = compile({ layout });
    await clientFor(d.facade).playSidwave(doc, compiled, { configure: true });
    const addressing = d.config[ADDRESSING], sockets = d.config[SOCKETS];
    assert.equal(addressing["Auto Address Mirroring"], "Disabled", layout);
    assert.equal(addressing["UltiSID Range Split"], "1/4 (A7,A8)", layout);
    assert.equal(addressing["UltiSID 1 Address"], "$D400", layout);
    assert.equal(addressing["UltiSID 2 Address"], "$D420", layout);
    assert.equal(addressing["SID Socket 1 Address"], socket1 ? "$D440" : "Unmapped", layout);
    assert.equal(addressing["SID Socket 2 Address"], socket2 ? "$D460" : "Unmapped", layout);
    assert.equal(sockets["SID Socket 1"], socket1 ? "Enabled" : "Disabled", layout);
    assert.equal(sockets["SID Socket 2"], socket2 ? "Enabled" : "Disabled", layout);
    // the eight UltiSID windows of the split: base + k * 0x80 (k = 0..3), UltiSID 2 at +0x20, are the SIDs of the score
    assert.deepEqual(doc.sids.slice(0, 8).map((sid) => sid.address).sort((a, b) => a - b), [0xd400, 0xd420, 0xd480, 0xd4a0, 0xd500, 0xd520, 0xd580, 0xd5a0], layout);
  }
});

knowledgeTest(["SWV-267"], "a dry run of compile_play leaves the device alone", async () => {
  const touched = [];
  const client = new Proxy({}, { get: (_target, name) => (...args) => { touched.push(String(name)); throw new Error(`device access ${String(name)}`); } });
  const result = await audioModule.invoke("music_compile_and_play", { sidwave: score({ layout: "ultisid8" }), configure: true, dryRun: true },
    { client, logger, platform: { id: "c64u" } });
  assert.equal(result.isError, undefined, JSON.stringify(result));
  assert.match(result.content[0].text, /\(dry run\)/);
  assert.deepEqual(touched, []);
});

knowledgeTest(["SWV-270"], "explicit maps use up to four unsplit decoders or the split windows; other maps need manual setup", () => {
  const unsplit = ultimateSidSettings([0xd400, 0xd420, 0xd440, 0xd460])[ADDRESSING];
  assert.deepEqual(unsplit, {
    "Auto Address Mirroring": "Disabled", "UltiSID Range Split": "Off", "UltiSID 1 Address": "$D400", "UltiSID 2 Address": "$D420",
    "SID Socket 1 Address": "$D440", "SID Socket 2 Address": "$D460", "Ext DualSID Range Split": "Off",
  });
  const subset = ultimateSidSettings([0xd400, 0xd420])[ADDRESSING];
  assert.equal(subset["SID Socket 1 Address"], "Unmapped");
  assert.equal(subset["SID Socket 2 Address"], "Unmapped");
  const split = ultimateSidSettings([0xd400, 0xd480])[ADDRESSING];
  assert.equal(split["UltiSID Range Split"], "1/4 (A7,A8)");
  assert.equal(split["UltiSID 1 Address"], "$D400");
  assert.equal(split["UltiSID 2 Address"], "Unmapped");
  assert.throws(() => ultimateSidSettings([0xd400, 0xd420, 0xd440, 0xd460, 0xd700]), /manual/i);
});

knowledgeTest(["SWV-271"], "cpu: turbo snapshots the turbo settings store and selects the registers mode the firmware advertises, leaving CPU Speed alone", async () => {
  for (const registers of ["U64 Turbo Registers", "C64U Turbo Registers"]) {
    const d = device("c64u", registers);
    const { doc, compiled } = compile(SOLO, { cpu: "turbo" });
    const client = clientFor(d.facade);
    await client.playSidwave(doc, compiled, { configure: true });
    assert.equal(d.config[CLOCKS]["Turbo Control"], registers);
    assert.equal(d.config[CLOCKS]["CPU Speed"], d.baseline[CLOCKS]["CPU Speed"]);
    await client.stopSidwavePlayback();
    assert.deepEqual(d.config, d.baseline);
  }
});

knowledgeTest(["SWV-272"], "without configure the playback result lists the device settings that are needed and writes none", async () => {
  const d = device();
  readyBasic(d.memory);
  const result = await audioModule.invoke("music_compile_and_play", { sidwave: score({ layout: "ultisid8+socket1" }, { cpu: "turbo" }) },
    { client: clientFor(d.facade), logger, platform: { id: "c64u" } });
  assert.equal(result.isError, undefined, JSON.stringify(result));
  const text = result.content[0].text;
  for (const setting of ["Auto Address Mirroring=Disabled", "UltiSID Range Split=1/4 (A7,A8)", "UltiSID 1 Address=$D400", "UltiSID 2 Address=$D420", "SID Socket 1 Address=$D440"]) {
    assert.ok(text.includes(setting), setting);
  }
  assert.match(text, /Turbo Control/);
  assert.ok(!d.events.some(([op]) => op === "cfg"), "no setting is written");
  assert.deepEqual(d.config, d.baseline);
});

knowledgeTest(["SWV-273"], "VICE playback sets SidStereo and Sid2AddressStart.. through the monitor and restores the original values", async () => {
  const state = { SidStereo: 0, Sid2AddressStart: 0xdf00, Sid3AddressStart: 0xdf20 };
  const before = { ...state };
  const log = [];
  const facade = {
    type: "vice",
    withMonitor: (fn) => fn({
      async resourceGet(name) { return { value: state[name] }; },
      async resourceSet(name, value) { log.push([name, value]); state[name] = value; },
    }),
    async runPrg() { return ok; },
    async readMemory() { return new Uint8Array(2); },
  };
  const client = clientFor(facade);
  const { doc, compiled } = compile([{ id: "a", address: "$D400" }, { id: "b", address: "$D420" }, { id: "c", address: "$D500" }]);
  await client.playSidwave(doc, compiled);
  assert.deepEqual(state, { SidStereo: 2, Sid2AddressStart: 0xd420, Sid3AddressStart: 0xd500 });
  await client.stopSidwavePlayback();
  assert.deepEqual(state, before);
  // the same text names both options of the document
  assert.match(read("scripts/sidwave-spec-mcp.md"), /`SidStereo` and `Sid2AddressStart` through `Sid8AddressStart`/);
});

knowledgeTest(["SWV-283"], "play_preset refuses wall_of_sid without configure: true", async () => {
  const d = device();
  const result = await metaModule.invoke("music_play_preset", { preset: "wall_of_sid" }, { client: clientFor(d.facade), logger, platform: { id: "c64u" } });
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result), /wall_of_sid requires configure: true and a fitted SID in socket 1/);
  assert.ok(!d.events.some(([op]) => ["run", "cfg", "mem", "reset"].includes(op)), "the device is not touched");
});

knowledgeTest(["SWV-283"], "play_preset refuses wall_of_sid (nine SIDs) on VICE, with and without configure: true", async () => {
  const stages = [];
  const client = {
    getActiveBackendType: async () => "vice", getAvailableBackends: () => ["vice"],
    switchBackend() { stages.push("switch"); }, sidSilenceAll: async () => { stages.push("silence"); return { success: true }; },
    playSidwave: async () => { stages.push("play"); return { success: true }; },
  };
  for (const args of [{ preset: "wall_of_sid" }, { preset: "wall_of_sid", configure: true }]) {
    const result = await metaModule.invoke("music_play_preset", args, { client, logger, setPlatform() {}, platform: { id: "vice" } });
    assert.equal(result.isError, true, JSON.stringify(args));
    assert.match(JSON.stringify(result), /wall_of_sid has nine SIDs and VICE supports at most 8/);
  }
  assert.deepEqual(stages, [], "the backend is not touched");
  // the nine SIDs are the reason: the example declares nine and the VICE limit is 8
  assert.equal(parseSidwave(read("data/sound/examples/wall_of_sid.yaml")).sids.length, 9);
});
