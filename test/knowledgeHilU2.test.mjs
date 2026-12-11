// Knowledge HIL runner, target u2: an Ultimate II-family cartridge in the cartridge port of a C64 Ultimate
// (scripts/hil/knowledge/run.mjs, scripts/hil/u2rig.mjs). No device is contacted: fetch and the backends are fakes.
import test from "#test/runner";
import assert from "#test/assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO } from "../scripts/knowledge.mjs";
import { ultimateBackend } from "../scripts/hil/knowledge/device.mjs";
import { applicability, casesFor, loadCases, lockFiles, registryTargets, runTarget, underLock } from "../scripts/hil/knowledge/run.mjs";
import { CARTRIDGE_PREFERENCE, enterU2Rig, leaveU2Rig } from "../scripts/hil/u2rig.mjs";

const CAT = CARTRIDGE_PREFERENCE.category, ITEM = CARTRIDGE_PREFERENCE.item;
const U2_INFO = { product: "Ultimate II+L", firmware_version: "3.15a", git_commit_hash: "bc1e47f85", fpga_version: "126", hostname: "u2" };
const C64U_INFO = { product: "C64 Ultimate", firmware_version: "1.2.1", git_commit_hash: "3811a3e2", fpga_version: "126", core_version: "1.50", hostname: "c64u" };
const tmp = (p) => fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), p));

/** Replaces fetch with a fake device per host; records every request. */
async function withFakeFetch(devices, fn) {
  const requests = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    requests.push(`${init.method ?? "GET"} ${u.host}${u.pathname}`);
    const info = devices[u.host];
    if (!info) throw new Error(`no fake device ${u.host}`);
    if (u.pathname === "/v1/info") return new Response(JSON.stringify({ ...info, errors: [] }), { headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ errors: [] }), { headers: { "content-type": "application/json" } });
  };
  try { return await fn(requests); } finally { globalThis.fetch = real; }
}

const quiet = async (fn) => {
  const log = console.log, err = console.error;
  console.log = () => {}; console.error = () => {};
  try { return await fn(); } finally { console.log = log; console.error = err; }
};

/** Fake C64U backend: an in-memory configuration; records configuration writes and resets. */
function fakeHost(pref = "Auto", { failRestore = false } = {}) {
  const config = { [CAT]: { [ITEM]: pref, "Command Interface": "Enabled" }, "U64 Specific Settings": { "CPU Speed": "1" } };
  const calls = [];
  return {
    calls, config, info: C64U_INFO, host: "fake-c64u",
    async configGet(cat, item) { return config[cat]?.[item]; },
    async configPut(cat, item, value) {
      calls.push(`put ${item}=${value}`);
      if (failRestore && value !== "External") throw new Error("HTTP 500");
      config[cat][item] = value;
    },
    async reset() { calls.push("reset"); },
    async snapshot() { return JSON.parse(JSON.stringify(config)); },
    async close() { calls.push("close"); },
  };
}

/** Fake U2 backend. */
function fakeU2() {
  const config = { [CAT]: { "Command Interface": "Enabled" } };
  return {
    info: U2_INFO, host: "fake-u2", calls: [],
    async configGet(cat, item) { return config[cat]?.[item]; },
    async configPut(cat, item, value) { config[cat][item] = value; },
    async runPrg() {},
    async writemem() {},
    async readmem(addr, length) {
      if (addr === 0xcfff) return Buffer.from([0xa5]);
      if (config[CAT]["Command Interface"] === "Disabled") return Buffer.alloc(length);
      const slot = Buffer.alloc(length);
      const product = Buffer.from(U2_INFO.product);
      slot[3] = product.length;
      slot[5] = 5;
      product.copy(slot, 16);
      slot.write("00,OK", 80);
      return slot;
    },
    async reset() { this.calls.push("reset"); },
    async snapshot() { return JSON.parse(JSON.stringify(config)); },
    async close() {},
  };
}

test("u2 runner: the U2 and its host must answer as their products before anything is written", async () => {
  await withFakeFetch({ "fake-u2": C64U_INFO }, async (requests) => {
    await assert.rejects(ultimateBackend("u2", { host: "fake-u2" }), /answers as "C64 Ultimate" \(c64u\), not u2; nothing was written/);
    assert.deepEqual(requests, ["GET fake-u2/v1/info"]);
  });
  await withFakeFetch({ "fake-u2": U2_INFO }, async () => {
    assert.equal((await ultimateBackend("u2", { host: "fake-u2" })).info.product, "Ultimate II+L");
  });
  // A whole u2 run stops at the product check of the U2, and at that of the host that should be the C64U.
  for (const [devices, re] of [[{ "fake-u2": C64U_INFO, "fake-c64u": C64U_INFO }, /fake-u2: .*not u2/], [{ "fake-u2": U2_INFO, "fake-c64u": U2_INFO }, /fake-c64u: .*not c64u/]]) {
    const outRoot = tmp("knowledge-u2-");
    try {
      await withFakeFetch(devices, async (requests) => {
        const c = { name: "x", assertions: [], targets: ["u2"], run: async () => { throw new Error("the case must not run"); } };
        await quiet(() => assert.rejects(runTarget("u2", [c], { ledger: false, repeat: 1, host: "fake-u2", rigHost: "fake-c64u" }, { outRoot }), re));
        assert.ok(requests.every((r) => r.startsWith("GET ")), `only reads: ${requests.join(", ")}`);
      });
    } finally { fs.rmSync(outRoot, { recursive: true, force: true }); }
  }
});

test("u2 runner: a u2 run takes both u2.lock and c64u.lock with flock -n", () => {
  const dir = tmp("knowledge-locks-");
  const env = process.env.HIL_KNOWLEDGE_LOCK;
  delete process.env.HIL_KNOWLEDGE_LOCK;
  try {
    const u2 = path.join(dir, "u2.lock"), c64u = path.join(dir, "c64u.lock");
    assert.deepEqual(lockFiles("u2", dir), [u2, c64u]);
    assert.deepEqual(lockFiles("c64u", dir), [c64u]);
    // While the child runs, a second flock -n on each file fails (exit 9), so both are held.
    const probe = `flock -n -E 9 ${u2} true; a=$?; flock -n -E 9 ${c64u} true; b=$?; [ $a = 9 ] && [ $b = 9 ]`;
    assert.equal(underLock("u2", { lockDir: dir, child: ["sh", "-c", probe], stdio: "ignore" }), 0);
    // With c64u.lock held by another process the u2 run does not start (75), and the child never runs.
    const marker = path.join(dir, "ran");
    const runUrl = pathToFileURL(path.join(REPO, "scripts/hil/knowledge/run.mjs")).href;
    const script = `const { underLock } = await import(${JSON.stringify(runUrl)}); console.error = () => {}; process.exit(underLock("u2", { lockDir: ${JSON.stringify(dir)}, child: ["touch", ${JSON.stringify(marker)}], stdio: "ignore" }));`;
    const r = spawnSync("flock", ["-n", c64u, process.execPath, "--input-type=module", "-e", script], { encoding: "utf8", env: { ...process.env, HIL_KNOWLEDGE_LOCK: "" } });
    assert.equal(r.status, 75, r.stderr);
    assert.equal(fs.existsSync(marker), false);
  } finally {
    if (env === undefined) delete process.env.HIL_KNOWLEDGE_LOCK; else process.env.HIL_KNOWLEDGE_LOCK = env;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("u2 runner: the C64U Cartridge Preference is External while the cases run and restored afterwards", async () => {
  const outRoot = tmp("knowledge-u2-");
  try {
    const host = fakeHost("Auto"), u2 = fakeU2();
    const seen = [];
    const c = { name: "x", assertions: ["X-001"], targets: ["u2"], run: async (ctx) => { seen.push(host.config[CAT][ITEM]); ctx.check("X-001 ok", true, "", ["X-001"]); } };
    const failed = await quiet(() => runTarget("u2", [c], { ledger: false, repeat: 1 }, { backend: u2, rigBackend: host, outRoot }));
    assert.equal(failed, 0);
    assert.deepEqual(seen, ["External"]);
    assert.equal(host.config[CAT][ITEM], "Auto");
    assert.deepEqual(host.calls, ["put Cartridge Preference=External", "reset", "put Cartridge Preference=Auto", "reset", "close"]);
    const rowFile = path.join(outRoot, "u2", fs.readdirSync(path.join(outRoot, "u2"))[0], "x", "ledger-row.json");
    const row = JSON.parse(fs.readFileSync(rowFile, "utf8"));
    assert.equal(row.product, "Ultimate II+L");
    assert.equal(row.git_commit_hash, "bc1e47f85");
    assert.ok(row.code && typeof row.dirty === "boolean");
    assert.deepEqual(row.rig, { product: "C64 Ultimate", firmware: "1.2.1", git_commit_hash: "3811a3e2", core: "1.50", fpga: "126", cartridgePreference: "Auto -> External (RAM only, C64U reset)" });
    assert.equal(row.verdicts["X-001"], "pass");
    assert.equal(row.configDiffers, undefined);
  } finally { fs.rmSync(outRoot, { recursive: true, force: true }); }
});

test("u2 runner: a C64U that is not restored marks every row of the run", async () => {
  const outRoot = tmp("knowledge-u2-");
  try {
    const host = fakeHost("Auto", { failRestore: true });
    const c = { name: "x", assertions: ["X-001"], targets: ["u2"], run: async (ctx) => { ctx.check("X-001 ok", true, "", ["X-001"]); } };
    const ledgerPath = path.join(outRoot, "ledger.jsonl");
    const failed = await quiet(() => runTarget("u2", [c], { ledger: true, allowDirty: true, repeat: 1 }, { backend: fakeU2(), rigBackend: host, outRoot, ledgerPath }));
    assert.ok(failed >= 1);
    const [row] = fs.readFileSync(ledgerPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(row.result, "error");
    assert.equal(row.verdicts["X-001"], "not-checked");
    assert.ok(row.configDiffers.some((x) => /^C64U setting Cartridge Preference back to Auto failed/.test(x)), JSON.stringify(row.configDiffers));
    assert.ok(row.configDiffers.some((x) => /^C64U C64 and Cartridge Settings\/Cartridge Preference: "Auto" -> "External"/.test(x)), JSON.stringify(row.configDiffers));
  } finally { fs.rmSync(outRoot, { recursive: true, force: true }); }
});

test("u2 rig: nothing is written when the preference cannot be read, or when it is already External", async () => {
  const writes = [];
  const adapter = (value) => ({ get: async () => value, set: async (c, i, v) => { writes.push(v); }, reset: async () => { writes.push("reset"); }, snapshot: async () => ({}), diff: async () => [] });
  await assert.rejects(enterU2Rig(adapter(undefined)), /cannot read .* nothing was written/);
  const rig = await enterU2Rig(adapter("External"));
  assert.equal(rig.changed, false);
  assert.deepEqual(await leaveU2Rig(adapter("External"), rig), { clean: true, diff: [], problems: [] });
  assert.deepEqual(writes, []);
  const left = await leaveU2Rig({ ...adapter("External"), diff: async () => ["C64 and Cartridge Settings/REU Size: \"16 MB\" -> \"2 MB\""] }, rig);
  assert.equal(left.clean, false);
});

test("u2 runner: a case applies to u2 only when it lists u2 and needs nothing the U2 lacks", async () => {
  const base = { name: "c", assertions: ["UCI-001"], targets: ["u64", "c64u"] };
  assert.deepEqual(applicability({ ...base, targets: ["u2"] }, "u2"), { applies: true, reason: "" });
  assert.match(applicability({ ...base, needs: ["machine:input"] }, "u2").reason, /needs machine:input \(not in the U2 REST API/);
  assert.equal(applicability({ ...base, needs: ["machine:input"] }, "c64u").applies, true);
  const registry = new Map([["UCI-001", ["u2", "c64u"]], ["CPU-001", ["c64", "c64u"]]]);
  assert.match(applicability(base, "u2", registry).reason, /does not list u2 .*registry targets of UCI-001 include u2/);
  assert.match(applicability({ ...base, assertions: ["CPU-001"] }, "u2", registry).reason, /no ID of the case names u2 in the registry/);

  // The repository's cases: detection runs on u2; a case that needs machine:input is skipped with that reason.
  const all = [...(await loadCases()).values()];
  const { run, skipped } = casesFor(all, "u2", registryTargets());
  assert.ok(run.some((c) => c.name === "detection"));
  assert.match(skipped.find((s) => s.name === "rest-input-pause")?.reason ?? "", /needs machine:input/);
  assert.equal(run.length + skipped.length, all.length);

  // A case may not list u2 and need a feature the U2 lacks.
  // (Each case in its own folder: a module URL is imported once per process.)
  const dirs = [tmp("knowledge-cases-"), tmp("knowledge-cases-")];
  try {
    fs.writeFileSync(path.join(dirs[0], "bad.mjs"), 'export default { assertions: [], targets: ["u2"], needs: ["machine:input"], description: "d", async run() {} };\n');
    await assert.rejects(loadCases(dirs[0]), /case bad lists u2 but needs machine:input, which u2 lacks/);
    fs.writeFileSync(path.join(dirs[1], "bad.mjs"), 'export default { assertions: [], targets: ["c64u"], needs: ["machine:inptu"], description: "d", async run() {} };\n');
    await assert.rejects(loadCases(dirs[1]), /needs unknown features machine:inptu/);
  } finally { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); }
});

/** The PRG source that a case passes to its first ctx.runPrg on `target`; the case stops there. */
async function firstProgram(name, target) {
  const c = (await loadCases()).get(name);
  const stop = new Error("stop after the first program");
  let src;
  const ctx = {
    target, hw: target !== "vice", info: target === "u2" ? U2_INFO : C64U_INFO,
    rest: async () => ({ status: 200, json: target === "u2" ? U2_INFO : C64U_INFO }),
    configSet: async () => {}, configGet: async () => "Enabled", observe() {}, expect() {}, check() {}, notApplicable() {},
    runPrg: async (s) => { src = s; throw stop; },
  };
  await assert.rejects(c.run(ctx), (e) => e === stop);
  return src;
}

test("u2 cases: uci-off-detection does not write the PRG unlock that would unlock the C64U's own command interface", async () => {
  // In the rig the C64 is the C64U's core; $D038=$AB, $D036=$CD unlocked the C64U's interface next to the U2's
  // (GET_HWINFO 0 then answered "C64 Ultimate", and later UCI cases failed). Other targets keep the unlock (UCI-067).
  assert.ok(!/sta \$d03[68]/.test(await firstProgram("uci-off-detection", "u2")), "the u2 program writes the unlock");
  for (const target of ["c64u", "u64"]) assert.match(await firstProgram("uci-off-detection", target), /lda #\$ab\n sta \$d038\n lda #\$cd\n sta \$d036/);
});

test("u2 cases: sampler-period waits 50 frames before its first sampler access", async () => {
  // The firmware restores the cartridge settings about 10-20 ms after a run_prg start and switches the sampler mapping
  // off and on (C64_Subsys::restoreCart); a measurement in that window read $DF20 = $FF.
  const src = await firstProgram("sampler-period", "u2");
  const body = src.slice(src.indexOf("start: sei"));
  const wait = body.indexOf(" ldx #50\nfw1: lda $d012");
  assert.ok(wait > 0 && wait < body.search(/\$df[0-9a-f]{2}/), "the 50-frame wait comes before the first $DFxx access");
});

test("u2 rig preflight rejects another command interface answering with the U2 disabled", async () => {
  const { verifyU2Rig } = await import("../scripts/hil/u2rig.mjs");
  let commandInterface = "Enabled";
  const adapter = {
    configGet: async () => commandInterface,
    configSet: async (_category, _key, value) => { commandInterface = value; },
    writemem: async () => {},
    runPrg: async () => {},
    waitByte: async () => 0xa5,
    readmem: async () => Uint8Array.of(0xc9),
  };
  await assert.rejects(verifyU2Rig(adapter), /another command interface/);
  assert.equal(commandInterface, "Enabled", "restore the U2 setting after a failed preflight");
});

test("u2 rig preflight stops before loading a program if configuration writes are ignored", async () => {
  const { verifyU2Rig } = await import("../scripts/hil/u2rig.mjs");
  let loads = 0;
  const adapter = {
    configGet: async () => "Enabled",
    configSet: async () => {},
    writemem: async () => {},
    runPrg: async () => { loads++; },
    waitByte: async () => 0xa5,
    readmem: async () => Uint8Array.of(0xc9),
  };
  await assert.rejects(verifyU2Rig(adapter), /expected Disabled/);
  assert.equal(loads, 0);
});

test("u2 runner: the command-interface preflight runs before the first case, and a failed one runs no case", async () => {
  for (const isolated of [true, false]) {
    const outRoot = tmp("knowledge-u2-");
    try {
      const host = fakeHost("Auto"), u2 = fakeU2();
      const events = [];
      const runPrg = u2.runPrg, readmem = u2.readmem;
      u2.runPrg = async (...a) => { events.push("preflight program"); return runPrg.apply(u2, a); };
      // Without isolation another command interface answers $C9 at $DF1D while the U2's is disabled.
      if (!isolated) u2.readmem = async (addr, length) => (addr === 0xc000 && length === 1 ? Buffer.from([0xc9]) : readmem.call(u2, addr, length));
      const c = { name: "x", assertions: ["X-001"], targets: ["u2"], run: async (ctx) => { events.push("case"); ctx.check("X-001 ok", true, "", ["X-001"]); } };
      const run = quiet(() => runTarget("u2", [c], { ledger: false, repeat: 1 }, { backend: u2, rigBackend: host, outRoot }));
      if (isolated) {
        assert.equal(await run, 0);
        assert.deepEqual(events, ["preflight program", "preflight program", "case"]);
      } else {
        await assert.rejects(run, /another command interface/);
        assert.deepEqual(events, ["preflight program"]);
      }
      // The C64U gets its Cartridge Preference back either way.
      assert.equal(host.config[CAT][ITEM], "Auto");
    } finally { fs.rmSync(outRoot, { recursive: true, force: true }); }
  }
});

test("u2 rig preflight: a failed restore of the U2 setting does not hide the preflight error", async () => {
  const { verifyU2Rig } = await import("../scripts/hil/u2rig.mjs");
  let commandInterface = "Enabled", writes = 0;
  const adapter = {
    configGet: async () => commandInterface,
    // The first write (Disabled) works; the restore to Enabled fails.
    configSet: async (_category, _key, value) => { if (writes++) throw new Error("HTTP 500 on restore"); commandInterface = value; },
    writemem: async () => {},
    runPrg: async () => {},
    waitByte: async () => 0xa5,
    readmem: async () => Uint8Array.of(0xc9),
  };
  await assert.rejects(verifyU2Rig(adapter), (e) => /another command interface/.test(e.message) && /HTTP 500 on restore/.test(e.message));
});

test("u2 rig: after a failed preflight the C64U is reset on leave, also when its preference was already External", async () => {
  const { preflightU2Rig } = await import("../scripts/hil/u2rig.mjs");
  const host = fakeHost("External");
  const state = await enterU2Rig({ get: host.configGet, set: host.configPut, reset: () => host.reset(), snapshot: () => host.snapshot(), diff: async () => [] });
  assert.equal(state.changed, false);
  await assert.rejects(preflightU2Rig(state, async () => { throw new Error("U2 rig: another command interface answers"); }), /another command interface/);
  const left = await leaveU2Rig({ get: host.configGet, set: host.configPut, reset: () => host.reset(), snapshot: () => host.snapshot(), diff: async () => [] }, state);
  assert.equal(left.clean, true);
  assert.deepEqual(host.calls, ["reset"]);
  // A passing preflight leaves the reset to the cases: nothing is written on leave.
  const ok = await enterU2Rig({ get: host.configGet, set: host.configPut, reset: () => host.reset(), snapshot: () => host.snapshot(), diff: async () => [] });
  await preflightU2Rig(ok, async () => {});
  host.calls.length = 0;
  await leaveU2Rig({ get: host.configGet, set: host.configPut, reset: () => host.reset(), snapshot: () => host.snapshot(), diff: async () => [] }, ok);
  assert.deepEqual(host.calls, []);
});

test("HIL gate: the u2 rig preflight runs before the cases of the u2 backend", () => {
  // scripts/hil/run.mjs runs main() on import, so its order is checked in the source: the preflight helper is called
  // before the case context is set up, and its failure returns before any case runs.
  const src = fs.readFileSync(path.join(REPO, "scripts/hil/run.mjs"), "utf8");
  const preflight = src.indexOf("await preflightU2Rig(");
  assert.ok(preflight > 0, "the gate calls preflightU2Rig");
  assert.ok(preflight < src.indexOf("await ctx.setup();") && src.indexOf("await ctx.setup();") < src.indexOf("for (const [key, c] of queue)"));
  const failure = src.indexOf('res.results["(harness).u2-rig-preflight"]');
  assert.ok(failure > preflight && src.indexOf("return;", failure) < src.indexOf("await ctx.setup();"));
});

test("u2 runner: a failed preflight resets the C64U on leave when its preference was already External", async () => {
  const outRoot = tmp("knowledge-u2-");
  try {
    const host = fakeHost("External"), u2 = fakeU2();
    const readmem = u2.readmem;
    // Another command interface answers $C9 at $DF1D while the U2's is disabled: the preflight fails.
    u2.readmem = async (addr, length) => (addr === 0xc000 && length === 1 ? Buffer.from([0xc9]) : readmem.call(u2, addr, length));
    const c = { name: "x", assertions: ["X-001"], targets: ["u2"], run: async () => { throw new Error("the case must not run"); } };
    await assert.rejects(quiet(() => runTarget("u2", [c], { ledger: false, repeat: 1 }, { backend: u2, rigBackend: host, outRoot })), /another command interface/);
    // Nothing was written to the preference; the C64U is reset so that the probe program does not keep running.
    assert.deepEqual(host.calls, ["reset", "close"]);
    assert.equal(host.config[CAT][ITEM], "External");
  } finally { fs.rmSync(outRoot, { recursive: true, force: true }); }
});

test("runner: an item a failed case changed without configSet is written back", async () => {
  const outRoot = tmp("knowledge-u2-");
  try {
    const host = fakeHost("Auto"), u2 = fakeU2();
    const c = { name: "x", assertions: ["X-001"], targets: ["u2"], run: async () => { await u2.configPut(CAT, "Command Interface", "Disabled"); throw new Error("case failed half-way"); } };
    const failed = await quiet(() => runTarget("u2", [c], { ledger: false, repeat: 1 }, { backend: u2, rigBackend: host, outRoot }));
    assert.ok(failed > 0);
    assert.equal((await u2.configGet(CAT, "Command Interface")), "Enabled", "the runner wrote the item back");
  } finally { fs.rmSync(outRoot, { recursive: true, force: true }); }
});
