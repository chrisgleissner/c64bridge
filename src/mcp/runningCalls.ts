/**
 * The tool calls that run now, so that the end of the server can cancel them. The SDK cancels them when stdin closes, but not
 * for a signal: a call that goes on holds the VICE monitor, and VICE then cannot be asked to exit within the time a client gives.
 */
export class RunningCalls {
  private readonly ending = new AbortController();
  private readonly calls = new Set<Promise<unknown>>();

  /** Aborted when the server ends. */
  get signal(): AbortSignal {
    return this.ending.signal;
  }

  /** Runs `body` as a call that `end` waits for. */
  async run<T>(body: () => Promise<T>): Promise<T> {
    const call = body();
    this.calls.add(call);
    try {
      return await call;
    } finally {
      this.calls.delete(call);
    }
  }

  /** Cancels every call and resolves when the last one is over. */
  async end(): Promise<void> {
    this.ending.abort(new DOMException("The server is shutting down.", "AbortError"));
    await Promise.allSettled(this.calls);
  }
}
