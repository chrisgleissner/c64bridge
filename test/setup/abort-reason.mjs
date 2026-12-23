// Bun 1.3.1 holds the reason of an aborted signal only weakly: after a garbage collection `signal.reason` is undefined and
// `throwIfAborted()` throws undefined, so a test of a cancelled call fails now and then. Node keeps the reason, and the server runs
// on Node. This keeps the reason alive for as long as the controller or the signal; Bun can replace the signal object of a live controller.
const reasons = new WeakMap();

export function keepAbortReasons(Controller = AbortController) {
  const { abort } = Controller.prototype;
  Controller.prototype.abort = function (...args) {
    abort.apply(this, args);
    const { signal } = this;
    const reason = reasons.get(this) ?? signal.reason;
    reasons.set(this, reason);
    reasons.set(signal, reason);
  };
}

if (typeof Bun !== "undefined") keepAbortReasons();
