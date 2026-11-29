// Xvfb, VICE with the MEGA65 Open ROMs and the binary monitor tap of one shot.
//
// The tap listens on port P (the server's VICE_PORT) and VICE on P+1, with P and P+1 in 6530-6539 and the display in
// :130-:139. Every process is ended through its own handle.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Monitor, connect, listensOn, portIsFree, startXvfb, stopEmulator } from "../../examples/sidwave-showcase/lib/vice.mjs";
import { startTap } from "./bm-tap.mjs";

const FIRST_PORT = 6530;
const LAST_PORT = 6539;
const FIRST_DISPLAY = 130;
const LAST_DISPLAY = 139;
const ROM_HASH_SOURCE = new URL("../../Dockerfile.sidwave-render", import.meta.url);

/** The SHA-256 of the three pinned ROM files, from the Dockerfile that downloads them. */
export function pinnedRomHashes(dockerfile = fs.readFileSync(ROM_HASH_SOURCE, "utf8")) {
  const hashes = Object.fromEntries([...dockerfile.matchAll(/echo '([0-9a-f]{64})\s+\/opt\/c64-open-roms\/([a-z]+\.rom)'/g)].map((m) => [m[2], m[1]]));
  for (const file of ["basic.rom", "kernal.rom", "chargen.rom"]) {
    if (!hashes[file]) throw new Error(`Dockerfile.sidwave-render names no SHA-256 for ${file}`);
  }
  return hashes;
}

/** The ROM directory (C64BRIDGE_VICE_ROM_DIR) after checking that it holds the pinned open ROMs. */
export function openRomDir(directory = process.env.C64BRIDGE_VICE_ROM_DIR) {
  if (!directory) throw new Error("C64BRIDGE_VICE_ROM_DIR must point to the pinned open C64 ROM set");
  for (const [file, expected] of Object.entries(pinnedRomHashes())) {
    const actual = createHash("sha256").update(fs.readFileSync(path.join(directory, file))).digest("hex");
    if (actual !== expected) throw new Error(`${path.join(directory, file)} is not the pinned open ROM (SHA-256 ${actual})`);
  }
  return path.resolve(directory);
}

export function viceArguments({ romDir, wav, port, extra = [] }) {
  return [
    "-default",
    "-pal",
    "-basic", path.join(romDir, "basic.rom"),
    "-kernal", path.join(romDir, "kernal.rom"),
    "-chargen", path.join(romDir, "chargen.rom"),
    "-sidenginemodel", "257",
    "-sound", "-soundrate", "44100", "-sounddev", "wav", "-soundarg", wav,
    ...extra,
    "-binarymonitor", "-binarymonitoraddress", `ip4://127.0.0.1:${port}`,
  ];
}

const exited = (child) => child.exitCode !== null || child.signalCode !== null;

/** A monitor connection of the harness itself, past the tap, so that it is not part of the trace. */
async function directMonitor(child, port) {
  return new Monitor(await connect(port, 150, () => !exited(child) && listensOn(child.pid, port)));
}

function answered(promise, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not answer within ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Starts the tap, Xvfb and VICE. VICE records its sound to `<shotDir>/sound.wav`; the file is complete after `stop()`.
 * Returns the port for the server, the VICE argument list and the emulator's own palette.
 */
export async function startViceSession({ shotDir, trace, logFile, romDir = openRomDir(), viceArgs = [] }) {
  fs.mkdirSync(shotDir, { recursive: true });
  const failures = [];
  for (let port = FIRST_PORT; port < LAST_PORT; port += 2) {
    const vicePort = port + 1;
    let tap;
    try {
      tap = await startTap({ listenPort: port, targetPort: vicePort, trace }); // holding the port claims the pair
    } catch (error) {
      failures.push(`${port}: ${error.message}`);
      continue;
    }
    if (!(await portIsFree(vicePort))) {
      await tap.close();
      failures.push(`${vicePort}: in use`);
      continue;
    }
    let xvfb;
    try {
      xvfb = await startXvfb(FIRST_DISPLAY, LAST_DISPLAY);
    } catch (error) {
      await tap.close();
      throw error;
    }
    const wav = path.join(shotDir, "sound.wav");
    const args = viceArguments({ romDir, wav, port: vicePort, extra: viceArgs });
    if (logFile) fs.mkdirSync(path.dirname(logFile), { recursive: true });
    const log = logFile ? fs.openSync(logFile, "w") : "ignore";
    const child = spawn("x64sc", args, { env: { ...process.env, DISPLAY: xvfb.display, SDL_AUDIODRIVER: "dummy", PULSE_SERVER: "none" }, stdio: ["ignore", log, log] });
    if (logFile) fs.closeSync(log);
    const spawnError = new Promise((_, reject) => child.once("error", reject));
    spawnError.catch(() => {});
    const kill = () => {
      child.kill("SIGKILL");
      xvfb.child.kill("SIGTERM");
    };
    process.once("exit", kill);
    let stopped;
    const stop = () => {
      stopped ??= (async () => {
        await tap.close(); // frees VICE's single monitor connection for the quit command
        let monitor;
        if (!exited(child)) monitor = await directMonitor(child, vicePort).catch(() => undefined);
        if (!monitor) child.kill("SIGTERM");
        await stopEmulator(child, xvfb, monitor);
        process.removeListener("exit", kill);
        return { exitCode: child.exitCode, signal: child.signalCode };
      })();
      return stopped;
    };
    try {
      // The server starts its own emulator when its first probe gets no answer, so VICE must answer before it runs.
      const monitor = await Promise.race([directMonitor(child, vicePort), spawnError]);
      await answered(monitor.send(0x81), 20000, "the VICE monitor");
      const palette = await answered(monitor.palette(), 20000, "the VICE monitor");
      await monitor.resume();
      monitor.socket.destroy();
      return { port, vicePort, display: xvfb.display, args: ["x64sc", ...args], palette, wav, pid: child.pid, tap, stop };
    } catch (error) {
      await stop();
      throw error;
    }
  }
  throw new Error(`no free monitor port pair between ${FIRST_PORT} and ${LAST_PORT} (${failures.join("; ")})`);
}
