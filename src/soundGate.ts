// The only way for sound of the Ultimate into a result, a file or an analysis. Bytes that are read in the wrong format are
// loud noise, which can damage hearing. So a packet passes only when it comes from the interface that sends the stream, has
// the format of that interface from its first to its last byte, and fits the packets around it. Everything else is left out,
// counted, and treated as lost sound.
import type { StreamInterface } from "./streamLink.js";
import { AUDIO_STREAM_HEADER_BYTES, parseAudioPacket } from "./streamCapture.js";
import { decodeWifiSoundPacket, wifiSoundFormat, type WifiSoundPacket } from "./wifiStream.js";

/** A packet over Ethernet has 192 stereo pairs after its number. */
export const PLAIN_SOUND_BYTES = AUDIO_STREAM_HEADER_BYTES + 4 * 192;

/** Packets of one stream follow each other within this many numbers, also when some are lost. */
const NEAR = 8;
/** A jump of up to this many numbers is a gap in the running stream; a longer one is a stream that started again. */
const GAP = 250;
/** Packets that must follow each other before a gap, or a new stream, is believed. */
const PROOF_AFTER_GAP = 2;
const PROOF_OF_START = 3;
/** So many packets in a row with one unknown format are a stream of a newer firmware. */
const UNKNOWN_FORMAT_RUN = 16;
/** Packets whose loudness is remembered, about half a second. */
const REMEMBERED = 64;
/** What a packet may exceed the sound around it by: twice as loud, and this many units, so that silence can end softly. */
const LOUDNESS_MARGIN = 64;

/** A sound packet that was read completely. The samples are a copy, so the buffer of the socket can be used again. */
export interface SoundPacket {
  readonly number: number;
  /** Set for a packet in the packed format of Wi-Fi. */
  readonly packed?: WifiSoundPacket;
  readonly samples: Int16Array;
}

/**
 * Reads a packet in the format of `link`, or returns null when it is not completely in that format. The contents do not tell
 * the two formats apart, so the caller must know that `link` sent the packet.
 */
export function readSoundPacket(data: Uint8Array, link: StreamInterface): SoundPacket | null {
  if (link === "wifi") {
    try {
      const packed = decodeWifiSoundPacket(data);
      return { number: packed.block, packed, samples: packed.samples };
    } catch {
      return null;
    }
  }
  if (data.length !== PLAIN_SOUND_BYTES) return null;
  const { sequence, samples } = parseAudioPacket(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  return { number: sequence, samples };
}

/** Lets the packets of one stream through. There is a new gate for every start. */
export class SoundGate {
  private last: SoundPacket | null = null;
  /** Packets that follow each other but do not continue the stream yet. */
  private waiting: SoundPacket[] = [];
  /** A packed packet that waits for the one after it. */
  private held: SoundPacket | null = null;
  private steps: number[] = [];
  private peaks: number[] = [];
  private seen = 0;
  private left = 0;
  private unknown: { format: number; number: number; run: number } | null = null;

  constructor(private readonly link: StreamInterface) {}

  /** Packets in the format of the link. */
  get recognised(): number { return this.seen; }
  /** Packets that were not let through: other formats, damage, and numbers that fit nothing. */
  get rejected(): number { return this.left; }
  /** Format number of a stream that this version cannot read, or null. */
  get unknownFormat(): number | null { return this.unknown && this.unknown.run >= UNKNOWN_FORMAT_RUN ? this.unknown.format : null; }

  /** Takes a packet that the link of this gate sent. Returns the packets that are now known to be sound of the stream, in order. */
  take(data: Uint8Array): SoundPacket[] {
    const packet = readSoundPacket(data, this.link);
    if (!packet) {
      this.left += 1;
      this.noteFormat(data);
      return [];
    }
    this.seen += 1;
    this.unknown = null;
    const step = this.last ? stepBetween(this.last, packet) : null;
    if (step !== null && step <= 0 && step >= -NEAR) return []; // late, or a second time
    if (step === 1) return this.pass([packet]);
    const before = this.waiting[this.waiting.length - 1];
    const near = before ? stepBetween(before, packet) : 0;
    if (before && near <= 0 && near >= -NEAR) return [];
    if (before && (near < 0 || near > NEAR)) {
      this.left += this.waiting.length;
      this.waiting = [];
    }
    this.waiting.push(packet);
    const jump = this.last ? stepBetween(this.last, this.waiting[0]!) : -1;
    const gap = jump > 0 && jump <= GAP;
    if (this.waiting.length < (gap ? PROOF_AFTER_GAP : PROOF_OF_START)) return [];
    if (!gap) {
      // Nothing of the stream before counts for the new one.
      if (this.held) this.left += 1;
      this.held = null;
      this.steps = [];
      this.peaks = [];
    }
    return this.pass(this.waiting);
  }

  private pass(packets: SoundPacket[]): SoundPacket[] {
    if (packets !== this.waiting) this.left += this.waiting.length;
    this.waiting = [];
    this.last = packets[packets.length - 1]!;
    return packets.every((packet) => packet.packed) ? packets.flatMap((packet) => this.checkJoint(packet)) : packets;
  }

  /**
   * A changed bit can leave a packed packet readable, but as each sample is a difference to the one before, the error stays or
   * grows until the end of the packet. The next packet starts with a full sample and shows it. So a packet passes when the
   * next one has arrived and fits.
   */
  private checkJoint(next: SoundPacket): SoundPacket[] {
    const packet = this.held;
    this.held = next;
    if (!packet) return [];
    const peak = peakOf(packet.samples);
    const step = largestStep(packet.samples);
    const end = packet.samples.length - 2;
    const joint = stepBetween(packet, next) === 1
      ? Math.max(Math.abs(next.samples[0]! - packet.samples[end]!), Math.abs(next.samples[1]! - packet.samples[end + 1]!)) : 0;
    const fits = joint <= 2 * Math.max(...this.steps, Math.min(step, largestStep(next.samples))) + LOUDNESS_MARGIN
      && peak <= 2 * Math.max(...this.peaks, peakOf(next.samples)) + LOUDNESS_MARGIN;
    if (!fits) {
      this.left += 1;
      return [];
    }
    this.steps = [...this.steps, step].slice(-REMEMBERED);
    this.peaks = [...this.peaks, peak].slice(-REMEMBERED);
    return [packet];
  }

  private noteFormat(data: Uint8Array): void {
    if (this.link !== "wifi" || data.length < 4) return;
    const format = wifiSoundFormat(data);
    if (format === 0) return;
    const number = data[0]! | (data[1]! << 8);
    const follows = this.unknown?.format === format && ((number - this.unknown.number) & 0xffff) <= NEAR;
    this.unknown = { format, number, run: follows ? this.unknown!.run + 1 : 1 };
  }
}

function peakOf(samples: Int16Array): number {
  let peak = 0;
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
  return peak;
}

function largestStep(samples: Int16Array): number {
  let step = 0;
  for (let i = 2; i < samples.length; i += 1) step = Math.max(step, Math.abs(samples[i]! - samples[i - 2]!));
  return step;
}

/** How far `to` is after `from`: 1 is the next packet, 0 the same or an earlier part of the block. */
function stepBetween(from: SoundPacket, to: SoundPacket): number {
  const step = (((to.number - from.number) & 0xffff) ^ 0x8000) - 0x8000;
  if (!from.packed || !to.packed) return step;
  const end = from.packed.firstPair + from.packed.samples.length / 2;
  if (step === 0) return to.packed.firstPair === end ? 1 : to.packed.firstPair > end ? 2 : 0;
  // A half that is missing makes the next block a jump.
  return step === 1 && (end < from.packed.blockPairs || to.packed.firstPair > 0) ? 2 : step;
}
