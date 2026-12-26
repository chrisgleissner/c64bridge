// A start, a stop or a reset that got no answer may have worked, so it is not sent again. Bun repeats a request on a connection
// that it used before when the device closes it without an answer.
import http from "node:http";
import test from "#test/runner";
import assert from "#test/assert";
import { C64Client } from "../src/c64Client.js";
import { shortBackOff } from "./helpers/streamTakeOver.mjs";

shortBackOff(test);

test("[A:TOOL-766l] a call that changes something reaches the device once when its connection closes without an answer", async () => {
  const requests = [];
  let answers = true;
  const server = http.createServer((request, response) => {
    requests.push(`${request.method} ${request.url.replace(/\?.*/, "")}`);
    if (!answers) return response.destroy();
    response.setHeader("Content-Type", "application/json").end(JSON.stringify({ product: "Ultimate 64", firmware_version: "3.14", errors: [] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const client = new C64Client(`http://127.0.0.1:${server.address().port}`);
  try {
    for (const [call, run] of [["streams/audio:start", () => client.streamStart("audio", "127.0.0.1:9")], ["streams/audio:stop", () => client.streamStop("audio")], ["machine:reset", () => client.reset()]]) {
      answers = true;
      await client.info();
      answers = false;
      requests.length = 0;
      await Promise.resolve(run()).catch(() => undefined);
      assert.ok(requests.filter((each) => each === `PUT /v1/${call}`).length <= 1, `${call}: ${requests}`);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    answers = true;
    await client.info();
    answers = false;
    requests.length = 0;
    await client.reset().catch(() => undefined);
    assert.deepEqual(requests.filter((each) => each.startsWith("PUT")), ["PUT /v1/machine:reset"]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
