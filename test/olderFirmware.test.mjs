// On firmware without the stream list, captures, starts and stops ask the device the same as before there were Wi-Fi streams.
// test/fixtures/older-firmware-requests.json is the record of recordOlderFirmware (test/helpers) on commit 0c298137.
import fs from "node:fs";
import test from "#test/runner";
import assert from "#test/assert";
import { C64Client } from "../src/c64Client.js";
import { toolRegistry } from "../src/tools/registry/index.js";
import { startMockC64Server } from "../scripts/mockC64Server.mjs";
import { recordOlderFirmware } from "./helpers/olderFirmware.mjs";

const expected = JSON.parse(fs.readFileSync(new URL("./fixtures/older-firmware-requests.json", import.meta.url), "utf8"));
const NEW_CALLS = ["GET /v1/streams", "GET /v1/machine:screenshot?format=raw"];
/** The text of Bun for a connection that closed without an answer, in the words of Node. */
const wordsOfNode = (text) => text?.replace(/The socket connection was closed unexpectedly\..*?to fetch\(\)/g, "socket hang up");

test("[A:TOOL-766i] firmware without the stream list gets the same requests, and gives the same errors and warnings", async () => {
  const recorded = await recordOlderFirmware({ C64Client, toolRegistry, startMockC64Server });
  assert.deepEqual(Object.keys(recorded), Object.keys(expected));
  for (const [scenario, steps] of Object.entries(recorded)) {
    for (const call of NEW_CALLS) {
      const count = steps.flatMap((step) => step.requests).filter((request) => request === call).length;
      assert.ok(count <= 1, `${scenario}: ${count} times ${call}`);
    }
    steps.forEach((step, index) => {
      const known = { ...step, ...(typeof step.error !== "string" ? {} : { error: wordsOfNode(step.error) }), requests: step.requests.filter((request) => !NEW_CALLS.includes(request)) };
      assert.deepEqual(known, expected[scenario][index], `${scenario}, step ${index + 1}: ${step.call}`);
    });
  }
});
