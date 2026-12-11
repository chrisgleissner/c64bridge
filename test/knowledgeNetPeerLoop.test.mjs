import assert from "node:assert/strict";
import test from "node:test";
import { analyzeLoop, FRAMES, loopOk } from "../scripts/hil/knowledge/cases/net-peer-loop.mjs";

test("loopOk uses the frame count the program sent, not the analysis window", () => {
  const rtt = Array.from({ length: FRAMES }, () => 10);
  const peer = Array.from({ length: FRAMES }, (_, i) => i & 255);
  const result = { errors: 0, sent: FRAMES, ...analyzeLoop(rtt, peer, 800, 2400) };
  assert.equal(result.frames, 1600);
  assert.equal(loopOk(result), true);
  assert.equal(loopOk({ ...result, sent: 1600 }), false);
  assert.equal(loopOk({ ...result, errors: 1 }), false);
  assert.equal(loopOk({ ...result, wentBack: 1 }), false);
});
