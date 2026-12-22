import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { homeDirectory } from "../hostPaths.js";
import { createOutputTailCapture, getDiagnosticsSessionInfo, writeDiagnosticEvent } from "../diagnostics.js";

export interface ViceProcessOptions {
  binary: string;
  directory?: string;
  host: string;
  port: number;
  warp?: boolean;
  visible?: boolean;
  display?: string;
  extraArgs?: string[];
  /** When true, skip Xvfb: for a VICE built with the headless UI (configure --enable-headlessui), which needs no display. */
  headless?: boolean;
  /** When false, a VICE that nobody sees gets a window on Xvfb instead of the console mode. Default: `usesConsole`. */
  console?: boolean;
}

export interface ViceProcessHandle {
  readonly host: string;
  readonly port: number;
  readonly process: ChildProcess;
  /**
   * Stops the emulator and its Xvfb. With `exitGraceMs`, first waits that long for the emulator to exit by itself
   * (after a monitor quit it detaches the drives and writes buffered disk data back); signals only if it has not.
   * Resolves to true when the emulator exited by itself, false when it had to be signalled.
   */
  stop(options?: { exitGraceMs?: number }): Promise<boolean>;
  /** Tells that the monitor is asked to end VICE: a signal at its end is no reason to start the next one differently. */
  expectExit?(): void;
  stopSync(): void;
}

const DEFAULT_DISPLAY = ":99";

/**
 * Every emulator and Xvfb this server spawned and that has not exited yet. A child is listed from the moment it is
 * spawned, so a server that exits while VICE is still starting (before a ViceProcessHandle exists) can stop it.
 */
const liveChildren = new Set<ChildProcess>();

/** The full path of a program that this computer can start, or undefined. */
function executablePath(program: string): string | undefined {
  const folders = program.includes("/") ? [""] : (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  return folders.map((folder) => path.join(folder, program)).find((file) => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  });
}

/** Whether a setpriv knows --pdeathsig; BusyBox has one without it. Tried once for each program. */
const setprivWorks = new Map<string, boolean>();

function hasDeathSignal(setpriv: string): boolean {
  let works = setprivWorks.get(setpriv);
  if (works === undefined) {
    works = spawnSync(setpriv, ["--pdeathsig", "KILL", "--", "true"], { stdio: "ignore", timeout: 2_000 }).status === 0;
    setprivWorks.set(setpriv, works);
  }
  return works;
}

/**
 * The command that makes Linux end a program together with this process, even when this process is killed and cannot
 * stop it. A VICE that nobody sees would otherwise run on and use a processor until somebody finds it. A program that
 * does not exist keeps its own command, so that the start fails with the usual error.
 */
export function endsWithServer(program: string, args: readonly string[]): [string, string[]] {
  const setpriv = process.platform === "linux" && executablePath(program) !== undefined ? executablePath("setpriv") : undefined;
  return setpriv === undefined || !hasDeathSignal(setpriv) ? [program, [...args]] : [setpriv, ["--pdeathsig", "KILL", "--", program, ...args]];
}

function trackChild(child: ChildProcess): ChildProcess {
  liveChildren.add(child);
  const forget = () => liveChildren.delete(child);
  child.once("exit", forget);
  child.once("error", () => { if (child.pid === undefined) forget(); }); // it was never started
  return child;
}

/** Kills the spawned children that still run. For process exit: no later tick could observe SIGTERM, so it is SIGKILL. */
export function killSpawnedViceChildrenSync(): void {
  for (const child of liveChildren) {
    try { child.kill("SIGKILL"); } catch {}
  }
}

function hasDisplayArtifacts(display: string): boolean {
  const match = /^:([0-9]+)$/.exec(display.trim());
  if (!match) {
    return false;
  }
  const displayNumber = match[1];
  return fs.existsSync(`/tmp/.X11-unix/X${displayNumber}`) || fs.existsSync(`/tmp/.X${displayNumber}-lock`);
}

export function resolveXvfbDisplayForLaunch(display: string): string {
  const explicitDisplay = process.env.VICE_XVFB_DISPLAY?.trim();
  if (explicitDisplay) {
    return explicitDisplay;
  }
  if (display !== DEFAULT_DISPLAY || !hasDisplayArtifacts(display)) {
    return display;
  }
  const baseDisplay = Number.parseInt(display.slice(1), 10);
  for (let candidate = baseDisplay + 1; candidate < baseDisplay + 100; candidate += 1) {
    const candidateDisplay = `:${candidate}`;
    if (!hasDisplayArtifacts(candidateDisplay)) {
      return candidateDisplay;
    }
  }
  return display;
}

/**
 * The environment handed to VICE and Xvfb: the server's own, without the bridge's settings and
 * anything that looks like a credential, so the emulator (and whatever it starts) never sees the
 * HTTP token or an Ultimate network password.
 */
export function viceChildEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (/^C64BRIDGE_/i.test(key) || /(PASSWORD|PASSWD|TOKEN|SECRET|API_?KEY)/i.test(key)) continue;
    result[key] = value;
  }
  return result;
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hasGraphicalSession(): boolean {
  if (process.platform === "darwin" || process.platform === "win32") return true;
  return configuredDisplay() !== undefined || configuredWaylandDisplay() !== undefined;
}

function configuredDisplay(): string | undefined {
  const display = process.env.DISPLAY?.trim();
  return display ? display : undefined;
}

function configuredWaylandDisplay(): string | undefined {
  const display = process.env.WAYLAND_DISPLAY?.trim();
  return display ? display : undefined;
}

function currentDisplayLabel(): string {
  return configuredDisplay() ?? configuredWaylandDisplay() ?? DEFAULT_DISPLAY;
}

export function shouldUseXvfb(visible: boolean | undefined): { useXvfb: boolean; display: string } {
  if (process.env.FORCE_XVFB === "1") {
    return { useXvfb: true, display: process.env.VICE_XVFB_DISPLAY ?? DEFAULT_DISPLAY };
  }
  if (visible === false) {
    if (process.env.DISABLE_XVFB === "1") {
      return { useXvfb: false, display: currentDisplayLabel() };
    }
    return { useXvfb: true, display: process.env.VICE_XVFB_DISPLAY ?? DEFAULT_DISPLAY };
  }
  if (hasGraphicalSession()) {
    return { useXvfb: false, display: currentDisplayLabel() };
  }
  if (process.env.DISABLE_XVFB === "1") {
    return { useXvfb: false, display: currentDisplayLabel() };
  }
  const ci = (process.env.CI || "").toLowerCase();
  if (ci === "true" || ci === "1" || ci === "yes") {
    return { useXvfb: true, display: process.env.VICE_XVFB_DISPLAY ?? DEFAULT_DISPLAY };
  }
  return { useXvfb: true, display: process.env.VICE_XVFB_DISPLAY ?? DEFAULT_DISPLAY };
}

/**
 * Whether VICE runs without a window (`-console`) where it would otherwise get one on Xvfb. On Xvfb the window is drawn by a
 * software renderer, which takes about half of the processor time of VICE. FORCE_XVFB=1 asks for the window.
 */
export function usesConsole(visible: boolean | undefined): boolean {
  return process.env.FORCE_XVFB !== "1" && shouldUseXvfb(visible).useXvfb;
}

/** VICE without a window ended with a signal: it cannot show a message box there (g_error in GTK) and does not go on without. */
class ConsoleCrash extends Error {}
let consoleCrashed = false;
const CRASHES: ReadonlySet<string | null> = new Set(["SIGTRAP", "SIGABRT", "SIGSEGV"]);

export async function waitForPort(host: string, port: number, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      await new Promise<void>((resolve, reject) => {
        const socket = net.connect({ host, port }, () => {
          socket.end();
          resolve();
        });
        socket.on("error", reject);
        socket.setTimeout(300, () => {
          socket.destroy(new Error("timeout"));
        });
      });
      return;
    } catch {
      await delay(10);
    }
  }
  throw new Error(`Timeout waiting for VICE monitor at ${host}:${port}`);
}

async function waitForXvfb(display: string, timeoutMs = 5_000): Promise<void> {
  const match = /^:([0-9]+)/.exec(display.trim());
  if (!match) {
    await delay(500);
    return;
  }
  const socketPath = `/tmp/.X11-unix/X${match[1]}`;
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      if (fs.existsSync(socketPath)) {
        return;
      }
    } catch {
      // Ignore transient fs errors while polling for the display socket.
    }
    await delay(50);
  }
  throw new Error(`Timeout waiting for Xvfb display socket ${socketPath}`);
}

export function waitForExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.removeListener("exit", onExit);
      resolve();
    }, Math.max(0, timeoutMs));
    const onExit = () => {
      clearTimeout(timer);
      resolve();
    };
    child.once("exit", onExit);
  });
}

export async function terminateProcess(child: ChildProcess | null, signal: NodeJS.Signals = "SIGTERM", timeoutMs = 1000): Promise<void> {
  if (!child) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  try { child.kill(signal); } catch {}
  await waitForExit(child, timeoutMs);
}

/**
 * Rejects when something already listens on the monitor address. waitForPort
 * succeeds against any listener, so without this check a foreign process on
 * the port would be taken for the new emulator's monitor.
 */
export async function assertMonitorPortFree(host: string, port: number): Promise<void> {
  if (!Number.isInteger(port) || port <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const probe = net.connect({ host, port });
    probe.setTimeout(500, () => probe.destroy(new Error("timeout")));
    probe.once("connect", () => {
      probe.destroy();
      reject(new Error(`Cannot start VICE: port ${port} on ${host} is already in use by another process. If that is a VICE which another c64bridge server holds (a pause or a stop-on-hit checkpoint), let that server continue; otherwise stop it or configure a different vice.port.`));
    });
    probe.once("error", () => resolve()); // refused or unreachable: nothing is listening
  });
}

/**
 * Starts VICE and waits until its monitor accepts connections. A VICE that nobody sees runs in console mode; when it crashes
 * there, this start and the later ones use a window on Xvfb.
 */
export async function startViceProcess(options: ViceProcessOptions): Promise<ViceProcessHandle> {
  const withoutWindow = options.console ?? (options.headless !== true && process.env.VICE_HEADLESS !== "1" && usesConsole(options.visible));
  if (!withoutWindow) return launch(options, false);
  // Without Xvfb there is no other way than the console, whatever has crashed VICE.
  if (consoleCrashed && options.console !== true) return launch(options, false).catch(() => launch(options, true));
  try {
    return await launch(options, true);
  } catch (error) {
    if (!(error instanceof ConsoleCrash) || options.console) throw error;
    return launch(options, false).catch(() => { throw error; });
  }
}

async function launch(options: ViceProcessOptions, withoutWindow: boolean): Promise<ViceProcessHandle> {
  await assertMonitorPortFree(options.host, options.port);
  const debugEnabled = process.env.VICE_DEVICE_TEST_DEBUG === "1";
  // headless: skip Xvfb for a VICE built with the headless UI. VICE has no -headless command-line option, so none is passed.
  const useHeadless = options.headless === true || process.env.VICE_HEADLESS === "1";
  let useXvfb: boolean;
  let display: string;
  if (useHeadless || withoutWindow) {
    useXvfb = false;
    display = "";
  } else {
    const probe = shouldUseXvfb(options.visible);
    useXvfb = probe.useXvfb;
    display = useXvfb ? resolveXvfbDisplayForLaunch(probe.display) : probe.display;
  }
  const viceEnv: NodeJS.ProcessEnv = viceChildEnvironment(process.env);
  // VICE 3.10 exits with signal 11 at shutdown, logging nothing, when its state directory is missing and its
  // output is inherited; creating the directory is cheap insurance. VICE on Windows does not use APPDATA for it.
  if (process.platform !== "win32") {
    const configuredHome = viceEnv.XDG_STATE_HOME?.trim();
    const stateHome = configuredHome ? path.resolve(configuredHome) : path.join(homeDirectory(), ".local", "state");
    if (configuredHome) viceEnv.XDG_STATE_HOME = stateHome;
    try {
      await fs.promises.mkdir(path.join(stateHome, "vice"), { recursive: true });
    } catch (error) {
      writeDiagnosticEvent("vice_state_directory_unavailable", { stateHome, error: String(error) });
    }
  }
  if (withoutWindow) {
    delete viceEnv.DISPLAY;
    delete viceEnv.WAYLAND_DISPLAY;
  }
  let xvfb: ChildProcess | null = null;
  const xvfbOutput = createOutputTailCapture("xvfb");
  const viceOutput = createOutputTailCapture("vice");

  writeDiagnosticEvent("vice_process_start_requested", {
    binary: options.binary,
    directory: options.directory,
    display,
    extraArgs: options.extraArgs ?? [],
    headless: useHeadless,
    console: withoutWindow,
    host: options.host,
    port: options.port,
    useXvfb,
    visible: options.visible === true,
    warp: options.warp !== false,
  });

  if (useXvfb) {
    ensureXvfbSocketDir(debugEnabled);
    if (debugEnabled) {
      console.error("[vice-process] launching Xvfb", { display });
    }
    xvfb = trackChild(spawn(...endsWithServer("Xvfb", [display, "-screen", "0", "640x480x24"]), { stdio: ["ignore", "pipe", "pipe"], env: viceChildEnvironment(process.env) }));
    if (debugEnabled) {
      console.error("[vice-process] Xvfb pid", { pid: xvfb.pid });
    }
    xvfb.stdout?.on("data", (chunk) => {
      xvfbOutput.pushStdout(chunk);
      if (debugEnabled) console.error("[vice-process][xvfb stdout]", chunk.toString().trim());
    });
    xvfb.stderr?.on("data", (chunk) => {
      xvfbOutput.pushStderr(chunk);
      if (debugEnabled) console.error("[vice-process][xvfb stderr]", chunk.toString().trim());
    });
    xvfb.once("exit", (code, signal) => {
      writeDiagnosticEvent("xvfb_exit", {
        code,
        signal,
        output: xvfbOutput.snapshot(),
      });
    });
    viceEnv.DISPLAY = display;
    const xvfbFailed = new Promise<never>((_resolve, reject) => {
      xvfb!.once("error", (err: NodeJS.ErrnoException) => {
        reject(new Error(
          err.code === "ENOENT"
            ? "Cannot start Xvfb: the Xvfb binary was not found on PATH. Install Xvfb, or set DISPLAY to a running X server (or VICE_HEADLESS=1 with a VICE built with --enable-headlessui)."
            : `Cannot start Xvfb: ${err.message}. Install Xvfb or set DISPLAY to a running X server.`,
        ));
      });
    });
    xvfbFailed.catch(() => {}); // observed below; avoids an unhandled rejection when the wait already ended
    try {
      await Promise.race([waitForXvfb(display), xvfbFailed]);
    } catch (err) {
      await terminateProcess(xvfb, "SIGTERM", 500);
      await terminateProcess(xvfb, "SIGKILL", 200);
      throw err;
    }
  }

  const args = [
    // VICE reads these two only in front of all others. An empty configuration file would open a message box instead.
    ...(withoutWindow ? ["-console"] : []),
    "-default",
    "-binarymonitor",
    "-binarymonitoraddress", `${options.host}:${options.port}`,
    "-sounddev", "dummy",
    // By default VICE draws its window at every stop, which takes 20 ms on Xvfb.
    ...(options.visible === false ? ["+refreshonbreak"] : []),
    ...(options.directory ? ["-directory", options.directory] : []),
    ...(options.extraArgs ?? []),
  ];
  if (options.warp !== false) args.push("-warp");

  if (debugEnabled) {
    console.error("[vice-process] starting VICE", {
      binary: options.binary,
      args,
      display: viceEnv.DISPLAY,
      warp: options.warp !== false,
    });
  }

  const spawnOptions: SpawnOptions = { stdio: ["ignore", "pipe", "pipe"], env: viceEnv };
  let spawnError: Error | null = null;
  // A window that the user sees stays: it may show the program that they work on.
  const [command, commandArgs] = withoutWindow || useXvfb ? endsWithServer(options.binary, args) : [options.binary, args];
  const child = trackChild(spawn(command, commandArgs, spawnOptions));
  if (debugEnabled) {
    console.error("[vice-process] VICE pid", { pid: child.pid });
  }
  child.stdout?.on("data", (chunk) => {
    viceOutput.pushStdout(chunk);
    if (debugEnabled) console.error("[vice-process][vice stdout]", chunk.toString().trim());
  });
  child.stderr?.on("data", (chunk) => {
    viceOutput.pushStderr(chunk);
    if (debugEnabled) console.error("[vice-process][vice stderr]", chunk.toString().trim());
  });
  let stopping = false;
  child.once("exit", (code, signal) => {
    if (withoutWindow && CRASHES.has(signal) && !stopping) consoleCrashed = true;
    writeDiagnosticEvent("vice_process_exit", {
      code,
      signal,
      output: viceOutput.snapshot(),
    });
  });
  child.once("error", (err) => { spawnError = err; });

  try {
    await new Promise<void>((resolve, reject) => {
      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        child.removeListener("error", onError);
        const message = `VICE process exited before monitor became ready (code=${code}, signal=${signal ?? "null"})`;
        if (spawnError) reject(spawnError);
        else reject(withoutWindow && CRASHES.has(signal) ? new ConsoleCrash(message) : new Error(message));
      };
      const onError = (err: Error) => {
        child.removeListener("exit", onExit);
        reject(err);
      };
      child.once("exit", onExit);
      child.once("error", onError);
      // On a busy computer the start takes much longer than usual; an emulator that ends early ends the wait.
      waitForPort(options.host, options.port, 20_000)
        .then(() => {
          if (debugEnabled) {
            console.error("[vice-process] monitor port is ready", { host: options.host, port: options.port });
          }
          writeDiagnosticEvent("vice_process_monitor_ready", {
            host: options.host,
            port: options.port,
            pid: child.pid,
          });
          child.removeListener("exit", onExit);
          child.removeListener("error", onError);
          resolve();
        })
        .catch((err) => {
          child.removeListener("exit", onExit);
          child.removeListener("error", onError);
          reject(err);
        });
    });
  } catch (err) {
    const diagnosticsFile = getDiagnosticsSessionInfo()?.filePath;
    const detail = {
      diagnosticsFile,
      display,
      host: options.host,
      output: {
        vice: viceOutput.snapshot(),
        xvfb: xvfbOutput.snapshot(),
      },
      pid: child.pid,
      useXvfb,
      error: err,
    };
    writeDiagnosticEvent("vice_process_start_failed", detail);
    if (debugEnabled) {
      console.error("[vice-process] failed to start VICE", err instanceof Error ? err : new Error(String(err)));
    }
    await terminateProcess(child, "SIGTERM", 500);
    await terminateProcess(child, "SIGKILL", 200);
    await terminateProcess(xvfb, "SIGTERM", 500);
    await terminateProcess(xvfb, "SIGKILL", 200);
    const stderrTail = viceOutput.snapshot().stderrTail || xvfbOutput.snapshot().stderrTail;
    const suffix = diagnosticsFile
      ? ` Diagnostics: ${diagnosticsFile}`
      : "";
    const error = err instanceof Error ? err : new Error(String(err));
    if (stderrTail) {
      error.message = `${error.message}${suffix} Last stderr: ${stderrTail}`;
    } else if (suffix) {
      error.message = `${error.message}${suffix}`;
    }
    throw error;
  }

  const stop = async (stopOptions: { exitGraceMs?: number } = {}): Promise<boolean> => {
    stopping = true;
    if (debugEnabled) {
      console.error("[vice-process] stopping VICE/xvfb");
    }
    writeDiagnosticEvent("vice_process_stop_requested", {
      pid: child.pid,
      useXvfb,
      exitGraceMs: stopOptions.exitGraceMs ?? 0,
    });
    // A signal ends VICE before it writes a buffered track and the BAM back to an attached image (issue #298).
    if (stopOptions.exitGraceMs && stopOptions.exitGraceMs > 0) {
      await waitForExit(child, stopOptions.exitGraceMs);
    }
    const exitedByItself = child.exitCode !== null || child.signalCode !== null;
    await terminateProcess(child, "SIGTERM", 750);
    if (child.exitCode === null && child.signalCode === null) {
      await terminateProcess(child, "SIGKILL", 300);
    }
    await terminateProcess(xvfb, "SIGTERM", 500);
    if (xvfb && xvfb.exitCode === null && xvfb.signalCode === null) {
      await terminateProcess(xvfb, "SIGKILL", 200);
    }
    return exitedByItself;
  };

  const stopSync = (): void => {
    stopping = true;
    // Runs from signal handlers: no later tick to observe SIGTERM, so go straight to SIGKILL.
    for (const process of [child, xvfb]) {
      if (!process || process.exitCode !== null || process.signalCode !== null) continue;
      try { process.kill("SIGKILL"); } catch {}
    }
  };

  child.once("exit", async () => {
    await terminateProcess(xvfb, "SIGTERM", 0);
  });

  return { host: options.host, port: options.port, process: child, stop, stopSync, expectExit: () => { stopping = true; } };
}

function isIgnorableSocketDirError(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("code" in error)) {
    return false;
  }
  const code = String((error as NodeJS.ErrnoException).code ?? "");
  return code === "EACCES" || code === "EPERM" || code === "EROFS" || code === "EEXIST";
}

export function ensureXvfbSocketDir(debugEnabled: boolean): void {
  const socketDir = "/tmp/.X11-unix";
  try {
    if (!fs.existsSync(socketDir)) {
      fs.mkdirSync(socketDir, { mode: 0o1777 });
    }
  } catch (error) {
    if (isIgnorableSocketDirError(error)) {
      if (debugEnabled) {
        console.error("[vice-process] unable to create Xvfb socket dir; continuing", error);
      }
      return;
    }
    writeDiagnosticEvent("xvfb_socket_dir_failed", { socketDir, error });
    if (debugEnabled) {
      console.error("[vice-process] failed to prepare Xvfb socket dir", error);
    }
    return;
  }
  try {
    fs.chmodSync(socketDir, 0o1777);
  } catch (error) {
    if (isIgnorableSocketDirError(error)) {
      if (debugEnabled) {
        console.error("[vice-process] unable to chmod Xvfb socket dir; continuing", error);
      }
      return;
    }
    writeDiagnosticEvent("xvfb_socket_dir_failed", { socketDir, error });
    if (debugEnabled) {
      console.error("[vice-process] failed to prepare Xvfb socket dir", error);
    }
  }
}
