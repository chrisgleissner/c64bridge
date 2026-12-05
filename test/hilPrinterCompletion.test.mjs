import assert from "node:assert/strict";
import test from "node:test";
import { printerJobState, waitForPrinterJob } from "../scripts/hil/printer-completion.mjs";

const load = 'READY.\nLOAD"...LOAD/TEMP0653",8,1';
const loading = load + '\n\nSEARCHING FOR ...LOAD/TEMP0653\nLOADING';
const loaded = loading + '\n\nREADY.';
const running = loaded + '\nRUN';

test("printer HIL distinguishes the boot handoff, loader, and BASIC program", () => {
  assert.equal(printerJobState("READY.\n"), "waiting for the boot LOAD command");
  assert.equal(printerJobState(load), "LOAD typed but not executed");
  assert.equal(printerJobState(loading), "loading the printer program");
  assert.equal(printerJobState(loaded), "loaded but has not started RUN");
  assert.equal(printerJobState(running), "RUN started but has not returned to READY.");
});

test("printer HIL requires READY after RUN and detects BASIC errors", () => {
  assert.equal(printerJobState(running + "\n\nREADY.\n"), "complete");
  assert.equal(printerJobState(running + "\n\n?DEVICE NOT PRESENT  ERROR IN 10\nREADY.\n"), "BASIC error");
  assert.equal(printerJobState('READY.\nLOAD"RUN",8,1\nREADY.'), "loaded but has not started RUN");
});

function fakeSession(screens) {
  const reads = [];
  return {
    reads,
    must: async (tool, args) => {
      assert.deepEqual([tool, args.op], ["c64_memory", "read_screen"]);
      reads.push(screens[Math.min(reads.length, screens.length - 1)]);
      return { val: { screen: reads.at(-1) } };
    },
  };
}

test("printer HIL reads the screen once at 3 s for a completed job", async () => {
  const waits = [];
  const c = fakeSession([running + "\n\nREADY.\n"]);
  await waitForPrinterJob(c, "job", { wait: async (ms) => { waits.push(ms); } });
  assert.deepEqual(waits, [3000]);
  assert.equal(c.reads.length, 1);
});

test("printer HIL fails a job not complete at 3 s and labels it with one later read", async () => {
  const waits = [];
  const c = fakeSession([running, running + "\n\nREADY.\n"]);
  await assert.rejects(waitForPrinterJob(c, "job", { wait: async (ms) => { waits.push(ms); } }),
    /job: RUN started but has not returned to READY\. at 3 s; complete at 8 s/);
  assert.deepEqual(waits, [3000, 5000]);
  assert.equal(c.reads.length, 2);
});

test("printer HIL reports a BASIC error from the first read", async () => {
  const c = fakeSession([running + "\n\n?DEVICE NOT PRESENT  ERROR IN 10\nREADY.\n"]);
  await assert.rejects(waitForPrinterJob(c, "job", { wait: async () => {} }), /job: BASIC error/);
  assert.equal(c.reads.length, 1);
});
