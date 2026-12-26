import { RequestQueue } from "../../src/loggingHttpClient.js";

/** Runs `body` as a server whose C64BRIDGE_STREAM_TAKEOVER has `value`; undefined leaves it unset. */
export async function withTakeOver(value, body) {
  const before = process.env.C64BRIDGE_STREAM_TAKEOVER;
  const set = (to) => { if (to === undefined) delete process.env.C64BRIDGE_STREAM_TAKEOVER; else process.env.C64BRIDGE_STREAM_TAKEOVER = to; };
  set(value);
  try {
    return await body();
  } finally {
    set(before);
  }
}

/** Shortens the time after a request without an answer, in which no other one is sent. Returns a function that sets it. */
export function shortBackOff(test, ms = 100) {
  const { markDown } = RequestQueue.prototype;
  let backOffMs = ms;
  test.before(() => { RequestQueue.prototype.markDown = function markDownShortly(baseUrl) { markDown.call(this, baseUrl, backOffMs); }; });
  test.after(() => { RequestQueue.prototype.markDown = markDown; });
  return (to = ms) => { backOffMs = to; };
}
