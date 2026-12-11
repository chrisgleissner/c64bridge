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

test("the bench builds without a clone are decided by the list: 3.15a ea0ec5432, U2 bc1e47f85 and C64U 31687dbd have the defects", () => {
  for (const hash of ["ea0ec5432", "bc1e47f85", "31687dbd"]) {
    const f = buildFeatures(hash, { git: () => 128, repo: "/none" });
    for (const k of Object.keys(FEATURE_COMMITS)) assert.equal(featureState(f[k]), "defect", `${hash} ${k}`);
  }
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

test("modem parser expectation: all three steps are answered after the fix and none before it", async () => {
  const { parserExpectation } = await import("../scripts/hil/knowledge/cases/net-modem.mjs");
  assert.deepEqual(parserExpectation("fixed"), { aThenAt: true, aat: true, dtrDropsPartial: true });
  assert.deepEqual(parserExpectation("defect"), { aThenAt: false, aat: false, dtrDropsPartial: false });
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
  assert.equal(inflightExpectation("defect", null, 5000), false);
  assert.equal(inflightExpectation("unknown", 20000, 5000), false);
});
