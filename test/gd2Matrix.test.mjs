// Roadmap R3 (configuration matrix) and R5 (backend differential) on mock drivers.
import test from "#test/runner";
import assert from "#test/assert";
import { parseTimeline, runScenario } from "../src/testing/scenario.js";
import {
  MatrixValidationError, UnavailableConfiguration, expandAxes, firstDivergence, profileOf, runMatrix, sampleFrame,
} from "../src/testing/matrix.js";

/**
 * A machine whose counter at $1000 rises by `step` per frame. `divergeAt` changes RAM and `hashFrom`
 * changes the picture from that frame on, which stands for a backend that behaves differently.
 */
function machine({ step = 1, divergeAt, hashFrom } = {}) {
  let frame = -1;
  const memory = new Uint8Array(0x10000);
  return {
    backend: "mock",
    modes: ["exact"],
    observer: {
      readMemory: async (address, length) => { memory[0x1000] = (frame * step) & 0xff; if (divergeAt !== undefined && frame >= divergeAt) memory[0x20] = 9; return memory.slice(address, address + length); },
      readIo: async () => new Uint8Array(0x2f),
      readScreenText: async () => "",
      frameHash: async () => (hashFrom !== undefined && frame >= hashFrom ? "b" : "a").repeat(64),
    },
    async start() {},
    async waitForFrame(target) { frame = target; },
    async applyJoystick() {},
    async typeKeys() {},
    async capture() { return "x.png"; },
    async finish() {},
  };
}

const steps = parseTimeline([{ frame: 40, assert: [{ memory: { at: "$1000", type: "u8", equals: 40 } }] }], 100);

async function execute(driver, every = 1) {
  const trace = [];
  const result = await runScenario(steps, driver, { maxFrames: 100, visitEvery: every, onVisit: async (frame, observer) => { trace.push(await sampleFrame(frame, observer)); } });
  return { passed: result.passed, framesRun: result.framesRun, failed: result.failed, trace };
}

test("expandAxes builds the product with the backend innermost and rejects bad axes", () => {
  const configs = expandAxes({ videoStandard: ["PAL", "NTSC"], sidModel: ["6581", "8580"] });
  assert.deepEqual(configs.map((config) => config.label), ["PAL/6581/vice", "PAL/8580/vice", "NTSC/6581/vice", "NTSC/8580/vice"]);
  assert.deepEqual(expandAxes({ backend: ["vice", "c64u"] }).map((config) => config.label), ["vice", "c64u"]);
  const bad = (axes, at) => assert.throws(() => expandAxes(axes), (error) => error instanceof MatrixValidationError && error.path === at);
  bad({}, "$.axes");
  bad({ clock: ["x"] }, "$.axes.clock");
  bad({ videoStandard: [] }, "$.axes.videoStandard");
  bad({ videoStandard: ["SECAM"] }, "$.axes.videoStandard[0]");
  bad({ sidModel: ["6581", "6581"] }, "$.axes.sidModel[1]");
});

test("profileOf maps the VICE axes to a machine profile", () => {
  assert.deepEqual(profileOf({ label: "x", backend: "vice", videoStandard: "NTSC", sidModel: "8580" }), { videoStandard: "NTSC", sids: [{ address: 0xd400, model: "8580" }] });
  assert.equal(profileOf({ label: "x", backend: "vice" }), undefined);
});

test("the four PAL/NTSC and 6581/8580 configurations pass on a machine that does not depend on them", async () => {
  const report = await runMatrix(expandAxes({ videoStandard: ["PAL", "NTSC"], sidModel: ["6581", "8580"] }), () => execute(machine()));
  assert.equal(report.passed, true);
  assert.deepEqual(report.configurations.map((entry) => entry.status), ["passed", "passed", "passed", "passed"]);
  assert.equal(report.failsOnlyOn, undefined);
  assert.equal(report.divergences, undefined);
});

test("a scenario that fails only on NTSC is reported for NTSC only", async () => {
  const report = await runMatrix(expandAxes({ videoStandard: ["PAL", "NTSC"], sidModel: ["6581", "8580"] }),
    (config) => execute(machine({ step: config.videoStandard === "NTSC" ? 2 : 1 })));
  assert.equal(report.passed, false);
  assert.deepEqual(report.configurations.filter((entry) => entry.status === "failed").map((entry) => entry.configuration), ["NTSC/6581/vice", "NTSC/8580/vice"]);
  assert.deepEqual(report.failsOnlyOn, [{ axis: "videoStandard", value: "NTSC" }]);
  assert.deepEqual(report.configurations[2].failed[0], { frame: 40, kind: "memory", step: 0, at: "$1000", expected: { equals: 40 }, observed: 80 });
});

test("a failure in every configuration names no single axis value", async () => {
  const report = await runMatrix(expandAxes({ videoStandard: ["PAL", "NTSC"] }), () => execute(machine({ step: 3 })));
  assert.equal(report.passed, false);
  assert.equal(report.failsOnlyOn, undefined);
});

test("a planted state divergence between backends is reported with its first frame", async () => {
  const report = await runMatrix(expandAxes({ backend: ["vice", "c64u"] }),
    (config) => execute(machine(config.backend === "c64u" ? { divergeAt: 37 } : {})));
  assert.equal(report.passed, false);
  assert.deepEqual(report.configurations.map((entry) => entry.status), ["passed", "passed"]);
  assert.equal(report.divergences.length, 1);
  assert.equal(report.divergences[0].frame, 37);
  assert.equal(report.divergences[0].kind, "state");
  assert.deepEqual(report.divergences[0].backends, ["vice", "c64u"]);
});

test("a picture-only divergence is reported as a frame difference; identical backends report none", async () => {
  const picture = await runMatrix(expandAxes({ backend: ["vice", "c64u"] }),
    (config) => execute(machine(config.backend === "c64u" ? { hashFrom: 12 } : {})));
  assert.equal(picture.divergences[0].frame, 12);
  assert.equal(picture.divergences[0].kind, "frame");
  const same = await runMatrix(expandAxes({ backend: ["vice", "c64u"] }), () => execute(machine()));
  assert.equal(same.passed, true);
  assert.deepEqual(same.divergences, []);
});

test("backends are compared within one machine configuration only", async () => {
  const report = await runMatrix(expandAxes({ videoStandard: ["PAL", "NTSC"], backend: ["vice", "c64u"] }),
    (config) => execute(machine({ divergeAt: config.videoStandard === "NTSC" && config.backend === "c64u" ? 5 : undefined })));
  assert.deepEqual(report.divergences.map((entry) => [entry.configuration, entry.frame]), [["NTSC", 5]]);
});

test("a configuration without a driver is unavailable, not a pass, and does not mask the others", async () => {
  const report = await runMatrix(expandAxes({ backend: ["vice", "c64u"] }), async (config) => {
    if (config.backend === "c64u") throw new UnavailableConfiguration("pending (U64)");
    return execute(machine());
  });
  assert.deepEqual(report.configurations.map((entry) => entry.status), ["passed", "unavailable"]);
  assert.equal(report.configurations[1].reason, "pending (U64)");
  assert.equal(report.passed, true);
  const none = await runMatrix(expandAxes({ backend: ["c64u"] }), async () => { throw new UnavailableConfiguration("pending (U64)"); });
  assert.equal(none.passed, false);
});

test("another error is reported for its configuration and the rest still run", async () => {
  const report = await runMatrix(expandAxes({ videoStandard: ["PAL", "NTSC"] }), async (config) => {
    if (config.videoStandard === "PAL") throw new Error("monitor connection lost");
    return execute(machine());
  });
  assert.deepEqual(report.configurations.map((entry) => entry.status), ["error", "passed"]);
  assert.equal(report.passed, false);
});

test("firstDivergence treats a frame missing in one trace as a difference", () => {
  const a = [{ frame: 0, frameHash: "a", stateHash: "s" }, { frame: 1, frameHash: "a", stateHash: "s" }];
  assert.equal(firstDivergence(a, a), undefined);
  assert.deepEqual(firstDivergence(a, a.slice(0, 1)), { frame: 1, kind: "frames missing", reference: a[1], other: {} });
});

test("visitEvery adds a stop at every multiple of the step up to the last frame", async () => {
  const run = await execute(machine(), 10);
  assert.deepEqual(run.trace.map((sample) => sample.frame), [0, 10, 20, 30, 40]);
  assert.equal(run.passed, true);
});

test("a fatal error ends the matrix; unavailable configurations set partial", async () => {
  await assert.rejects(
    runMatrix(expandAxes({ videoStandard: ["PAL", "NTSC"] }), async () => { throw new Error("restore failed"); }, (error) => error.message === "restore failed"),
    /restore failed/,
  );
  const report = await runMatrix(expandAxes({ backend: ["vice", "c64u"] }), async (config) => {
    if (config.backend === "c64u") throw new UnavailableConfiguration("pending (U64)");
    return execute(machine());
  });
  assert.equal(report.partial, true);
  const full = await runMatrix(expandAxes({ backend: ["vice"] }), () => execute(machine()));
  assert.equal(full.partial, false);
});
