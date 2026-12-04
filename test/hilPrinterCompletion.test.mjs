import assert from "node:assert/strict";
import test from "node:test";
import { printerJobState } from "../scripts/hil/printer-completion.mjs";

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
