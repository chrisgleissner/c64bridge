import { ToolExecutionError } from "./errors.js";

const lastStart = new WeakMap<object, Promise<void>>();

/**
 * Runs `start` when every earlier start on the same client has finished. A start and the observation of its outcome belong
 * together: a second start in between would replace the program that the first call reports on. A call that is cancelled
 * while it waits does not start.
 */
export async function withStartLock<T>(client: object, signal: AbortSignal | undefined, start: () => Promise<T>): Promise<T> {
  const previous = lastStart.get(client) ?? Promise.resolve();
  let release!: () => void;
  const own = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.then(() => own);
  lastStart.set(client, tail);
  try {
    await waitFor(previous, signal);
    return await start();
  } finally {
    release();
  }
}

function waitFor(previous: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) return previous;
  return new Promise((resolve, reject) => {
    const cancel = () => reject(new ToolExecutionError("Cancelled before the program was started; the machine was not changed."));
    if (signal.aborted) { cancel(); return; }
    signal.addEventListener("abort", cancel, { once: true });
    void previous.then(() => { signal.removeEventListener("abort", cancel); resolve(); });
  });
}
