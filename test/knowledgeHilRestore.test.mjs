// Knowledge HIL runner: a configuration left changed by a failed case is written back from the snapshot taken before
// the run (scripts/hil/u2rig.mjs restoreSnapshot). No device is contacted: the backend is a fake.
import test from "#test/runner";
import assert from "#test/assert";
import { diffSnapshots, restoreSnapshot } from "../scripts/hil/u2rig.mjs";

function fakeBackend(state) {
  const puts = [];
  return {
    puts,
    async configPut(cat, item, value) { puts.push([cat, item, value]); const old = state[cat][item]; state[cat][item] = old && typeof old === "object" ? { ...old, current: value } : value; },
    async snapshot() { return JSON.parse(JSON.stringify(state)); },
  };
}

test("every item that differs from the snapshot is written back with its value from before the run", async () => {
  const before = { "U64 Specific Settings": { "Badline Timing": { current: "Enabled", values: ["Enabled", "Disabled"] } }, Audio: { Vol: "0 dB" } };
  const live = JSON.parse(JSON.stringify(before));
  live["U64 Specific Settings"]["Badline Timing"].current = "Disabled";
  live.Audio.Vol = "+1 dB";
  const be = fakeBackend(live);
  const r = await restoreSnapshot(be, before, await be.snapshot());
  assert.deepEqual(be.puts, [["U64 Specific Settings", "Badline Timing", "Enabled"], ["Audio", "Vol", "0 dB"]]);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(diffSnapshots(before, await be.snapshot()), []);
});

test("an item that cannot be written back is reported, and the others are still restored", async () => {
  const before = { A: { x: "1", y: "2" } };
  const live = { A: { x: "9", y: "8" } };
  const be = fakeBackend(live);
  const put = be.configPut;
  be.configPut = async (c, i, v) => { if (i === "x") throw new Error("refused"); return put(c, i, v); };
  const r = await restoreSnapshot(be, before, await be.snapshot());
  assert.equal(r.failed.length, 1);
  assert.match(r.failed[0], /A\/x/);
  assert.equal(live.A.y.current ?? live.A.y, "2");
});

test("an item that appeared or vanished is reported, not written", async () => {
  const be = fakeBackend({ A: { x: "1", n: "new" } });
  const r = await restoreSnapshot(be, { A: { x: "1" } }, { A: { x: "1", n: "new" } });
  assert.deepEqual(be.puts, []);
  assert.equal(r.failed.length, 1);
});
