import { test } from "node:test";
import assert from "node:assert/strict";
import { buildFeatures, featureState, FEATURE_COMMITS, socketLimit, udpPoolSize } from "../scripts/hil/knowledge/netBuilds.mjs";

// Fake clone: master (aaaaaaaaa) contains every feature commit, old (bbbbbbbbb) none; the clone does not hold ea0ec5432.
const commits = new Set(["aaaaaaaaa", "bbbbbbbbb", ...Object.values(FEATURE_COMMITS)]);
const git = (repo, args) => {
  if (args[0] === "cat-file") return commits.has(args[2].replace("^{commit}", "")) ? 0 : 128;
  if (args[0] === "merge-base") return args[3] === "aaaaaaaaa" ? 0 : 1;
  return 128;
};

test("a build that contains the feature commits is fixed, one that does not is defective", () => {
  const master = buildFeatures("aaaaaaaaa", { git, repo: "/r" });
  assert.equal(featureState(master.modemParser), "fixed");
  assert.equal(featureState(master.sidecarFullName), "fixed");
  const old = buildFeatures("bbbbbbbbb", { git, repo: "/r" });
  assert.equal(featureState(old.modemParser), "defect");
  assert.equal(featureState(old.sidecarFullName), "defect");
});

test("the bench builds without a clone are decided per feature: only the U2 build bc1e47f85 contains the network task commit", () => {
  const expected = { ea0ec5432: [], bc1e47f85: ["networkTask"], "31687dbd": [] };
  for (const [hash, has] of Object.entries(expected)) {
    const f = buildFeatures(hash, { git: () => 128, repo: "/none" });
    for (const k of Object.keys(FEATURE_COMMITS)) assert.equal(featureState(f[k]), has.includes(k) ? "fixed" : "defect", `${hash} ${k}`);
  }
});

test("the in-flight expectation for the U2 build is fixed without a clone", async () => {
  const { inflightExpectation } = await import("../scripts/hil/knowledge/cases/uci-network-reset-inflight.mjs");
  const f = buildFeatures("bc1e47f85", { git: () => 128, repo: "/none" });
  assert.equal(featureState(f.networkTask), "fixed");
  assert.equal(inflightExpectation("fixed", 2880, 3096), true);
});

test("a build that is neither in the clone nor in the list is unknown, so a gated check cannot pass for it", () => {
  const f = buildFeatures("1234567", { git: () => 128, repo: "/none" });
  assert.equal(featureState(f.modemParser), "unknown");
  assert.equal(udpPoolSize(f), null);
  assert.equal(socketLimit(f), null);
});

test("pool sizes follow the commits: UDP 8 before 125b90bdc and 12 after, sockets 16 before a022d2192 and 32 after", () => {
  const master = buildFeatures("aaaaaaaaa", { git, repo: "/r" });
  const old = buildFeatures("ea0ec5432", { git: () => 128, repo: "/none" });
  assert.equal(udpPoolSize(master), 12);
  assert.equal(udpPoolSize(old), 8);
  assert.equal(socketLimit(master), 32);
  assert.equal(socketLimit(old), 16);
});

test("sidecar expectation: the full name is read after the fix, the name without its last character before it", async () => {
  const { sidecarExpectation } = await import("../scripts/hil/knowledge/cases/sidecar-config.mjs");
  assert.deepEqual(sidecarExpectation("defect"), { noExtensionValue: "-6 dB", uploadFullApplied: false, uploadShortApplied: true });
  assert.deepEqual(sidecarExpectation("fixed"), { noExtensionValue: "-3 dB", uploadFullApplied: true, uploadShortApplied: false });
  assert.equal(sidecarExpectation("unknown"), null);
});

test("modem parser expectation: both steps are answered after the fix and neither before it", async () => {
  const { parserExpectation } = await import("../scripts/hil/knowledge/cases/net-modem-commands.mjs");
  assert.deepEqual(parserExpectation("fixed"), { aThenAt: true, aat: true });
  assert.deepEqual(parserExpectation("defect"), { aThenAt: false, aat: false });
  assert.equal(parserExpectation("unknown"), null);
});

test("the terminal program of the modem case takes a command register value from $C127 and the NMI handler only with nmi", async () => {
  const { termProgram, minSerialSeconds, afterEscape } = await import("../scripts/hil/knowledge/cases/net-modem-commands.mjs");
  assert.match(termProgram(), /lda \$c127/);
  assert.doesNotMatch(termProgram(), /sta \$0318/);
  assert.match(termProgram({ nmi: true }), /sta \$0318/);
  assert.match(termProgram({ base: 0xdf00 }), /sta \$df03/);
  assert.match(termProgram({ dtr: false }), /lda #\$0a/);
  assert.equal(minSerialSeconds(200, 1200), 200 * 10 / 1200);
  assert.equal(afterEscape("ab+++AT"), "AT");
  assert.equal(afterEscape("ab"), null);
});

test("snapshot diff names every changed, added and removed item", async () => {
  const { snapshotDiff } = await import("../scripts/hil/knowledge/cases/net-ultimate-link.mjs");
  assert.deepEqual(snapshotDiff({ A: { x: 1, y: 2 } }, { A: { x: 1, y: 2 } }), []);
  assert.deepEqual(snapshotDiff({ A: { x: 1 } }, { A: { x: 2 } }), ["A/x: 1 -> 2"]);
  assert.deepEqual(snapshotDiff({ A: { x: 1 } }, { A: { x: 1, z: 3 }, B: { q: 1 } }), ["A/z: undefined -> 3", "B/q: undefined -> 1"]);
});

test("inflightExpectation: served inside the wait only with the network task", async () => {
  const { inflightExpectation } = await import("../scripts/hil/knowledge/cases/uci-network-reset-inflight.mjs");
  assert.equal(inflightExpectation("fixed", 2000, 5000), true);
  assert.equal(inflightExpectation("fixed", 20000, 5000), false);
  assert.equal(inflightExpectation("fixed", null, 5000), false);
  assert.equal(inflightExpectation("defect", 20000, 5000), true);
  assert.equal(inflightExpectation("defect", 2000, 5000), false);
  assert.equal(inflightExpectation("defect", null, 5000), true);
  assert.equal(inflightExpectation("unknown", 20000, 5000), false);
});

test("serialWindowMs: the line rate is the lower bound, two 50 ms polls the upper; 9600 or 2400 baud pacing is outside the 38400 window", async () => {
  const { serialWindowMs } = await import("../scripts/hil/knowledge/cases/net-modem-commands.mjs");
  const w = serialWindowMs(200, 38400);
  assert.ok(Math.abs(w.min - 52.083) < 0.01);
  assert.equal(w.max, w.min + 100);
  assert.ok(serialWindowMs(200, 9600).min > w.max);
  assert.ok(serialWindowMs(200, 1200).min > 1666 && serialWindowMs(200, 1200).min < 1667);
});

test("restoreItems reports the items that could not be written back, after one retry, and still writes the others", async () => {
  const { restoreItems } = await import("../scripts/hil/knowledge/cases/net-ultimate-link.mjs");
  const calls = [];
  const device = { configPut: async (cat, item, value) => { calls.push(`${item}=${value}`); if (item === "B") throw new Error("down"); } };
  const failed = await restoreItems(device, [{ cat: "C", item: "A", value: "1" }, { cat: "C", item: "B", value: "2" }]);
  assert.deepEqual(calls, ["B=2", "B=2", "A=1"]);
  assert.equal(failed.length, 1);
  assert.match(failed[0], /^C\/B: down/);
  assert.deepEqual(await restoreItems({ configPut: async () => {} }, [{ cat: "C", item: "A", value: "1" }]), []);
});

test("answersWithin is false for a request that does not finish in time and for one that fails", async () => {
  const { answersWithin } = await import("../scripts/hil/knowledge/cases/net-ultimate-link.mjs");
  assert.equal(await answersWithin(async () => {}, 50), true);
  assert.equal(await answersWithin(() => new Promise(() => {}), 50), false);
  assert.equal(await answersWithin(async () => { throw new Error("x"); }, 50), false);
});

test("DMA service verdicts: the default is per target, port 64 follows the item, the password check needs the clear and the order of frames", async () => {
  const { dmaServiceOk, dmaPasswordOk, DMA_DEFAULT } = await import("../scripts/hil/knowledge/cases/net-dma-service.mjs");
  assert.deepEqual(DMA_DEFAULT, { u64: "Enabled", c64u: "Disabled", u2: "Enabled" });
  const good = { item: { default: "Enabled", values: ["Disabled", "Enabled"] }, pwItem: { default: "" }, open: "connected", disabled: "ECONNREFUSED", blockedWrite: 0, enabled: "connected" };
  assert.equal(dmaServiceOk("u64", good), true);
  assert.equal(dmaServiceOk("c64u", good), false);
  assert.equal(dmaServiceOk("c64u", { ...good, item: { default: "Disabled", values: ["Disabled", "Enabled"] } }), true);
  assert.equal(dmaServiceOk("u64", { ...good, disabled: "connected" }), false);
  assert.equal(dmaServiceOk("u64", { ...good, blockedWrite: 0x5a }), false);
  assert.equal(dmaServiceOk("u64", { ...good, pwItem: { default: "x" } }), false);
  const pw = { cleared: true, plainStatus: 200, aClosed: true, aWrote: 0, reply: "01", bWrote: 0x78 };
  assert.equal(dmaPasswordOk(pw), true);
  for (const k of Object.keys(pw)) assert.equal(dmaPasswordOk({ ...pw, [k]: k === "cleared" ? false : "x" }), false, k);
});
