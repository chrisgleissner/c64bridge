/**
 * Records the sound that VICE computes, without audio hardware: its "wav" playback device writes it to a file of this
 * server. Measured and read in VICE 3.10 (sound.c, soundwav.c):
 * - With the playback device "dummy" VICE 3.10 gives a recording device no samples, because only a device with an init
 *   function sets the number of channels (fixed in 3.11). So the playback device itself is changed.
 * - In warp mode no samples are written; only the text monitor can switch it.
 * - Speed 200 % with a sample rate of 88,200 Hz makes reSID compute the same 44,100 samples per second of the C64 as
 *   real time does, in half the time.
 */
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { TextMonitor } from "./textMonitor.js";
import type { ViceClient } from "./viceClient.js";

/** Samples per second of the C64 in a recording. */
export const VICE_RECORDING_RATE = 44_100;
const SPEED = 200;
const HEADER_BYTES = 44;
const POLL_MS = 20;
/** The change of the playback device starts reSID anew, and its filter settles for this long with a loud swing. */
const SETTLE_FRAMES = VICE_RECORDING_RATE / 10;
/** VICE flushes the file every few milliseconds of the C64; this long without growth means that it has stopped. */
const STALL_MS = 10_000;

export type ViceSoundClient = Pick<ViceClient, "resourceGet" | "resourceSet" | "exitMonitor" | "info">;

export interface ViceRecording {
  /** Interleaved 16-bit samples, at VICE_RECORDING_RATE per channel. */
  readonly samples: Int16Array;
  readonly channels: number;
}

export interface ViceRecordingOptions {
  readonly seconds: number;
  readonly signal?: AbortSignal;
  readonly stallMs?: number;
}

/**
 * Records `seconds` of the C64 from a VICE whose CPU is stopped, and leaves it stopped with the sound, speed, warp and
 * monitor settings it had, also after an error or a cancellation.
 */
export async function recordViceSound(client: ViceSoundClient, options: ViceRecordingOptions): Promise<ViceRecording> {
  options.signal?.throwIfAborted();
  const read = async (name: string) => (await client.resourceGet(name)).value;
  if (await read("SoundRecordDeviceName") !== "") {
    throw new Error("VICE is recording sound itself: stop that recording, then call again.");
  }
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "c64bridge-sound-"));
  /** Undo steps, run from the last to the first. */
  const undo: Array<() => Promise<unknown>> = [];
  let text: TextMonitor | undefined;
  try {
    const file = path.join(directory, "vice.wav");
    const monitor = await openTextMonitor(client, undo);
    text = monitor;
    if (await monitor.warpIsOn()) {
      undo.push(() => monitor.setWarp(true));
      await monitor.setWarp(false);
    }
    const set = async (name: string, value: string | number) => {
      const before = await read(name);
      if (before === value) return;
      undo.push(() => before === "" ? monitor.clearResource(name) : client.resourceSet(name, before));
      await client.resourceSet(name, value);
    };
    await set("Sound", 1);
    await set("SoundVolume", 100);
    await set("SoundSampleRate", (VICE_RECORDING_RATE * SPEED) / 100);
    await set("Speed", SPEED);
    await set("SoundDeviceArg", file);
    // Last, so that it is put back first: VICE then writes no further to the file.
    await set("SoundDeviceName", "wav");
    await client.exitMonitor();
    const recording = await readRecording(file, options);
    await client.info(); // stops the CPU for the settings that follow
    return recording;
  } finally {
    // Any command stops a CPU that an error or a cancellation has left running.
    await client.info().catch(() => undefined);
    let failed: unknown;
    for (const step of undo.reverse()) await step().catch((error: unknown) => { failed ??= error; });
    text?.close();
    await fs.rm(directory, { recursive: true, force: true });
    if (failed) process.stderr.write(`c64bridge: a VICE setting was not restored after a recording: ${String(failed)}\n`);
  }
}

/** Connects the text monitor, and switches it on for the time of the recording where VICE has it off. */
async function openTextMonitor(client: ViceSoundClient, undo: Array<() => Promise<unknown>>): Promise<TextMonitor> {
  const enabled = Number((await client.resourceGet("MonitorServer")).value) !== 0;
  let address = String((await client.resourceGet("MonitorServerAddress")).value);
  if (!enabled) {
    const before = address;
    address = `ip4://127.0.0.1:${await freePort()}`;
    undo.push(() => client.resourceSet("MonitorServerAddress", before));
    await client.resourceSet("MonitorServerAddress", address);
    undo.push(() => client.resourceSet("MonitorServer", 0));
    await client.resourceSet("MonitorServer", 1);
  }
  const port = Number(/:(\d+)$/.exec(address)?.[1]);
  const monitor = await TextMonitor.connect(port, () => client.info());
  // Closed before the server is switched off again.
  undo.push(async () => monitor.close());
  return monitor;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** Waits until the file holds the wanted time, and returns exactly that much of it. */
async function readRecording(file: string, options: ViceRecordingOptions): Promise<ViceRecording> {
  const frames = Math.round(options.seconds * VICE_RECORDING_RATE);
  const end = SETTLE_FRAMES + frames;
  const stallMs = options.stallMs ?? STALL_MS;
  let size = 0;
  let grown = Date.now();
  let channels = 0;
  for (;;) {
    options.signal?.throwIfAborted();
    const now = await fs.stat(file).then((stat) => stat.size, () => 0);
    if (now > size) {
      size = now;
      grown = Date.now();
    }
    if (!channels && size >= HEADER_BYTES) channels = (await fs.readFile(file)).readUInt16LE(22);
    if (channels && size >= HEADER_BYTES + end * channels * 2) break;
    if (Date.now() - grown > stallMs) {
      throw new Error(size
        ? "VICE stopped producing sound: close its monitor or dialog, then record again."
        : "VICE wrote no sound: it must run on this computer, as a user that can write its temporary directory.");
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  const bytes = await fs.readFile(file);
  const samples = new Int16Array(frames * channels);
  for (let i = 0; i < samples.length; i += 1) samples[i] = bytes.readInt16LE(HEADER_BYTES + (SETTLE_FRAMES * channels + i) * 2);
  return { samples, channels };
}

/** A RIFF/WAVE file of 16-bit samples. */
export function wavFile({ samples, channels }: ViceRecording): Buffer {
  const data = samples.length * 2;
  const bytes = Buffer.alloc(HEADER_BYTES + data);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(36 + data, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(channels, 22);
  bytes.writeUInt32LE(VICE_RECORDING_RATE, 24);
  bytes.writeUInt32LE(VICE_RECORDING_RATE * channels * 2, 28);
  bytes.writeUInt16LE(channels * 2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(data, 40);
  samples.forEach((sample, index) => bytes.writeInt16LE(sample, HEADER_BYTES + index * 2));
  return bytes;
}
