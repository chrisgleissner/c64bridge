// A small Chrome DevTools Protocol client for rendering the video page headlessly (SPEC.md section 7.1).
//
// Chrome is started and ended only through its process handle. `close()` asks the browser to quit and kills the
// handle if it does not.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const running = new Set();
process.on("exit", () => {
  for (const child of running) child.kill("SIGKILL");
});

export function chromePath(env = process.env) {
  if (env.CHROME_BIN) return env.CHROME_BIN;
  for (const name of ["google-chrome", "chromium"]) {
    const found = (env.PATH ?? "").split(path.delimiter).some((directory) => directory && fs.existsSync(path.join(directory, name)));
    if (found) return name;
  }
  throw new Error("no Chrome found: set CHROME_BIN or install google-chrome or chromium");
}

export function chromeVersion(binary = chromePath()) {
  const result = spawnSync(binary, ["--version"], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${binary} --version failed: ${result.stderr || result.error?.message}`);
  return result.stdout.trim();
}

export function chromeArguments(userDataDir, extra = []) {
  return [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    "--disable-gpu",
    "--force-color-profile=srgb",
    "--font-render-hinting=none",
    "--disable-lcd-text",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--mute-audio",
    // Chrome refuses to start its sandbox as root, which is the user in CI containers.
    ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
    ...extra,
    "about:blank",
  ];
}

async function devToolsEndpoint(userDataDir, child, timeoutMs) {
  const file = path.join(userDataDir, "DevToolsActivePort");
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Chrome ended during start (code ${child.exitCode}, signal ${child.signalCode})`);
    if (fs.existsSync(file)) {
      const [port, route] = fs.readFileSync(file, "utf8").split("\n");
      if (port && route) return `ws://127.0.0.1:${port}${route}`;
    }
    if (Date.now() > deadline) throw new Error(`Chrome wrote no DevToolsActivePort within ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Starts a headless Chrome with one page and returns `{ send, evaluate, setViewport, screenshot, navigate, close }`. */
export async function startChrome({ binary = chromePath(), args = [], timeoutMs = 30000 } = {}) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "c64bridge-video-chrome-"));
  const child = spawn(binary, chromeArguments(userDataDir, args), { stdio: ["ignore", "ignore", "pipe"] });
  running.add(child);
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-4000);
  });
  const exited = new Promise((resolve) => {
    child.once("exit", resolve);
    child.once("error", resolve);
  });

  const pending = new Map();
  const listeners = new Set();
  let socket;
  let nextId = 0;
  let closed;

  const failPending = (reason) => {
    for (const { reject } of pending.values()) reject(new Error(reason));
    pending.clear();
  };

  const close = () => {
    closed ??= (async () => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ id: ++nextId, method: "Browser.close" }));
      else child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
      await exited;
      clearTimeout(timer);
      running.delete(child);
      socket?.close();
      failPending("Chrome was closed");
      // Helper processes may still write for a moment after the main process has ended.
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    })();
    return closed;
  };

  try {
    const endpoint = await Promise.race([
      devToolsEndpoint(userDataDir, child, timeoutMs),
      new Promise((_, reject) => child.once("error", reject)),
    ]);
    socket = new WebSocket(endpoint);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", () => reject(new Error("cannot connect to Chrome")), { once: true });
    });
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id === undefined) {
        for (const listener of listeners) listener(message);
        return;
      }
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      if (message.error) request.reject(new Error(`${request.method}: ${message.error.message}`));
      else request.resolve(message.result);
    });
    socket.addEventListener("close", () => failPending(`Chrome closed the connection\n${stderr}`));

    const sendRaw = (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        if (socket.readyState !== WebSocket.OPEN) {
          reject(new Error(`${method}: Chrome is not connected\n${stderr}`));
          return;
        }
        const id = ++nextId;
        pending.set(id, { resolve, reject, method });
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      });

    const { targetId } = await sendRaw("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await sendRaw("Target.attachToTarget", { targetId, flatten: true });
    const send = (method, params) => sendRaw(method, params, sessionId);
    const errors = [];
    listeners.add((message) => {
      if (message.sessionId !== sessionId) return;
      if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
      if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") errors.push(message.params.args.map((arg) => arg.value ?? arg.description).join(" "));
      if (message.method === "Network.loadingFailed") errors.push(`loading failed: ${message.params.errorText}`);
    });
    await send("Page.enable");
    await send("Runtime.enable");

    const evaluate = async (expression) => {
      const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    };

    return {
      pid: child.pid,
      errors,
      send,
      evaluate,
      async setViewport(width, height) {
        await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      },
      /** Loads `url` and waits for its load event. */
      async navigate(url) {
        let done;
        const loaded = new Promise((resolve) => {
          done = (message) => {
            if (message.sessionId === sessionId && message.method === "Page.loadEventFired") resolve();
          };
          listeners.add(done);
        });
        try {
          const { errorText } = await send("Page.navigate", { url });
          if (errorText) throw new Error(`cannot load ${url}: ${errorText}`);
          let timer;
          await Promise.race([loaded, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`${url} did not load within ${timeoutMs} ms`)), timeoutMs)))]).finally(() => clearTimeout(timer));
        } finally {
          listeners.delete(done);
        }
      },
      async screenshot() {
        const { data } = await send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true });
        return Buffer.from(data, "base64");
      },
      close,
    };
  } catch (error) {
    await close();
    throw new Error(`${error.message}\n${stderr}`);
  }
}
