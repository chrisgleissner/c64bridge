// The packed video and sound of the Wi-Fi streams of the Ultimate 64 and C64 Ultimate.
// The format is doc/stream_formats.md of the firmware (GideonZ/1541ultimate#1223).

export const WIFI_PICTURE_WIDTH = 384;
export const WIFI_PICTURE_LINES = 272;
/** Code bytes in every packet of a picture except the last one, which may be shorter. */
export const WIFI_PICTURE_PAYLOAD_BYTES = 1440;
/**
 * More packets than a picture can take: a colour bit costs at most log2(512) = 9 bits of code, so the
 * 384 x 272 pixels of four bits take at most 470,016 bytes.
 */
export const WIFI_PICTURE_MAX_PACKETS = 328;

const ROW = WIFI_PICTURE_WIDTH + 2;
const TABLE_SIZE = 4096;
const UNUSED = 256;

const rotate = (value: number, by: number): number => ((value << by) | (value >> (12 - by))) & 4095;
const firstHash = Uint16Array.from({ length: TABLE_SIZE }, (_, c) => c ^ rotate(c, 1) ^ rotate(c, 9));
const secondHash = Uint16Array.from({ length: TABLE_SIZE }, (_, c) => c ^ rotate(c, 3) ^ rotate(c, 11));

/** Start value of an unused entry, by the colour above (bits 8-11), the colour to the left (4-7) and the node (0-3). */
const startValues = Uint16Array.from({ length: TABLE_SIZE }, (_, index) => {
  const above = index >> 8;
  const left = (index >> 4) & 15;
  const node = index & 15;
  if (node === 0) return UNUSED;
  const bit = Math.clz32(node) - 28;
  const aboveAgrees = (16 | above) >> (bit + 1) === node;
  const leftAgrees = (16 | left) >> (bit + 1) === node;
  const aboveBit = (above >> bit) & 1;
  const leftBit = (left >> bit) & 1;
  if (aboveAgrees && leftAgrees && aboveBit !== leftBit) return aboveBit ? 300 : 212;
  if (aboveAgrees) return aboveBit ? 480 : 32;
  if (leftAgrees) return leftBit ? 480 : 32;
  return UNUSED;
});

/**
 * Decodes the first `lines` lines of a picture to one colour number per byte. Every sequence of bytes
 * decodes to some picture, so the caller checks that all packets of the code have arrived.
 */
export function decodeWifiPicture(code: Uint8Array, lines: number = WIFI_PICTURE_LINES): Uint8Array {
  if (!Number.isInteger(lines) || lines < 0 || lines > WIFI_PICTURE_LINES) {
    throw new Error(`A Wi-Fi picture has 0 to ${WIFI_PICTURE_LINES} lines, not ${lines}`);
  }
  const first = new Uint16Array(TABLE_SIZE).fill(UNUSED);
  const second = new Uint16Array(TABLE_SIZE).fill(UNUSED);
  // A frame of colour 0 above, left and right stands for the neighbours outside the picture.
  const picture = new Uint8Array(ROW * (lines + 1));
  const end = code.length;
  const next = (at: number): number => (at < end ? code[at]! : 0);
  let value = (next(0) << 16) | (next(1) << 8) | next(2);
  let at = 3;
  let range = 0xffffff;
  for (let y = 1; y <= lines; y += 1) {
    let out = y * ROW + 1;
    let left = 0;
    for (let x = 0; x < WIFI_PICTURE_WIDTH; x += 1, out += 1) {
      const above = picture[out - ROW]!;
      const near = left | (above << 4);
      const i = firstHash[near | (picture[out - ROW - 1]! << 8)]!;
      const j = secondHash[near | (picture[out - ROW + 1]! << 8)]!;
      const start = (above << 8) | (left << 4);
      let node = 1;
      while (node < 16) {
        const a = i ^ node;
        const b = j ^ node;
        let p = first[a]!;
        let q = second[b]!;
        if (p === UNUSED) p = startValues[start | node]!;
        if (q === UNUSED) q = startValues[start | node]!;
        const bound = (range >>> 9) * ((p + q) >> 1);
        if (value < bound) {
          range = bound;
          node = (node << 1) | 1;
          if (p !== 511) p += ((511 - p) >> 3) || 1;
          if (q !== 511) q += ((511 - q) >> 3) || 1;
        } else {
          value -= bound;
          range -= bound;
          node <<= 1;
          if (p !== 1) p -= (p >> 3) || 1;
          if (q !== 1) q -= (q >> 3) || 1;
        }
        first[a] = p;
        second[b] = q;
        while (range < 0x10000) {
          // Both stay below 2^24, so the shifts cannot reach the sign bit.
          value = (value << 8) | (at < end ? code[at]! : 0);
          at += 1;
          range <<= 8;
        }
      }
      left = node & 15;
      picture[out] = left;
    }
  }
  const pixels = new Uint8Array(WIFI_PICTURE_WIDTH * lines);
  for (let y = 0; y < lines; y += 1) {
    const from = (y + 1) * ROW + 1;
    pixels.set(picture.subarray(from, from + WIFI_PICTURE_WIDTH), y * WIFI_PICTURE_WIDTH);
  }
  return pixels;
}

// ---------------------------------------------------------------------- sound --

/** Sample pairs of a block of 8 ms at 48 kHz; at 24 kHz a block has half of them. */
export const WIFI_SOUND_BLOCK_PAIRS = 384;
const SOUND_HEADER_BYTES = 4;
const SOUND_MAX_BYTES = 1440;
/** Bytes of an Ethernet sound packet. A Wi-Fi packet that would have as many ends with one more byte of 0. */
export const PLAIN_SOUND_BYTES = 770;
/** A packet that has this many complete bytes ends after an even number of pairs, and the block goes on in a second one. */
const SOUND_FULL_BYTES = 1424;
/** A step of up to this many blocks is the next block or a gap; one of up to BLOCKS_BEHIND back is a late packet. */
const BLOCKS_AHEAD = 250;
const BLOCKS_BEHIND = 16;

export interface WifiSoundPacket {
  readonly block: number;
  readonly sampleRate: 48000 | 24000;
  readonly mono: boolean;
  /** Pairs of the whole block, and the number of the first pair that this packet holds. */
  readonly blockPairs: number;
  readonly firstPair: number;
  /** Left and right alternate, also when the packet is mono. */
  readonly samples: Int16Array;
}

/** The sound format of a packet, bits 4-7 of byte 2. Only 0 is defined. */
export function wifiSoundFormat(data: Uint8Array): number {
  if (data.length < SOUND_HEADER_BYTES) throw new Error(`Wi-Fi sound packet too small: ${data.length}`);
  return data[2]! >> 4;
}

/** Decodes one packet of sound format 0. Throws when a length, an index or a sample is outside its range. */
export function decodeWifiSoundPacket(data: Uint8Array): WifiSoundPacket {
  if (data.length === PLAIN_SOUND_BYTES) throw new Error("770 bytes are reserved for Ethernet sound");
  const format = wifiSoundFormat(data);
  if (format !== 0) throw new Error(`Unknown Wi-Fi sound format ${format}`);
  if (data.length > SOUND_MAX_BYTES) throw new Error(`Wi-Fi sound packet too large: ${data.length}`);
  const flags = data[2]!;
  const mono = (flags & 4) !== 0;
  if (mono && (flags & 2) !== 0) throw new Error("Wi-Fi sound packet predicts a channel that it does not send");
  const blockPairs = (flags & 8) !== 0 ? WIFI_SOUND_BLOCK_PAIRS / 2 : WIFI_SOUND_BLOCK_PAIRS;
  const firstPair = 2 * data[3]!;
  // Only stereo at 48 kHz can need two packets for a block.
  const divisible = !mono && (flags & 8) === 0;
  if (firstPair > 0 && !divisible) throw new Error("Wi-Fi sound packet is the second part of a block that has only one");
  if (firstPair >= blockPairs) throw new Error(`Wi-Fi sound packet starts at pair ${firstPair} of ${blockPairs}`);

  const samples = new Int16Array(2 * (blockPairs - firstPair));
  const end = 8 * data.length;
  let at = 8 * SOUND_HEADER_BYTES;
  const bits = (count: number): number => {
    if (at + count > end) throw new Error("Wi-Fi sound packet ends inside a sample");
    let result = 0;
    let have = 0;
    while (have < count) {
      const skip = at & 7;
      const take = Math.min(8 - skip, count - have);
      result |= ((data[at >> 3]! >> skip) & ((1 << take) - 1)) << have;
      at += take;
      have += take;
    }
    return result;
  };
  const before = [0, 0];
  const difference = [0, 0];
  const mean = [1024, 1024];
  const channels = mono ? 1 : 2;
  let pairs = 0;
  for (let i = 0; i < blockPairs - firstPair; i += 1) {
    for (let c = 0; c < channels; c += 1) {
      const k = 32 - Math.clz32(mean[c]! >> 4);
      let ones = 0;
      while (ones < 8 && bits(1) === 1) ones += 1;
      const u = ones < 8 ? ones * 2 ** k + bits(k) : bits(20);
      if (ones === 8 && u < 8 * 2 ** k) throw new Error("Wi-Fi sound packet writes a small value in the long form");
      let d = u % 2 === 1 ? -(u + 1) / 2 : u / 2;
      if (((flags >> c) & 1) === 1 && i >= 2) d += difference[c]!;
      before[c]! += d;
      difference[c] = d;
      mean[c]! += u - (mean[c]! >> 3);
    }
    const left = before[0]!;
    const right = mono ? left : left + before[1]!;
    if (left < -32768 || left > 32767 || right < -32768 || right > 32767) {
      throw new Error(`Wi-Fi sound packet holds a sample outside 16 bits at pair ${firstPair + i}`);
    }
    samples[2 * i] = left;
    samples[2 * i + 1] = right;
    pairs = i + 1;
    if (i % 2 === 1 && at >> 3 >= SOUND_FULL_BYTES) break;
  }
  if (firstPair + pairs !== blockPairs && (firstPair > 0 || !divisible)) throw new Error("Wi-Fi sound packet ends before its block");
  if ((at & 7) !== 0 && data[at >> 3]! >> (at & 7) !== 0) throw new Error("Wi-Fi sound packet has bits after its last sample");
  const used = (at + 7) >> 3;
  const size = used === PLAIN_SOUND_BYTES ? used + 1 : used;
  if (size !== data.length) throw new Error(`Wi-Fi sound packet has ${data.length} bytes, but its samples end at byte ${used}`);
  if (size > used && data[used] !== 0) throw new Error("Wi-Fi sound packet has bits after its last sample");
  return {
    block: data[0]! | (data[1]! << 8),
    sampleRate: (flags & 8) !== 0 ? 24000 : 48000,
    mono,
    blockPairs,
    firstPair,
    samples: samples.subarray(0, 2 * pairs),
  };
}

/**
 * Fills a gap of `missing` pairs between `history` and `next` (all interleaved stereo) and returns the fill and
 * the changed start of `next`. The last 20 ms before the gap select the distance of 2 to 80 ms at which the sound
 * repeats best; that stretch goes on, fades to silence over 40 ms and blends into `next` over 2 ms. When the
 * history is too short for the search, the last sample fades out and `next` fades in, over 1 ms each. Each channel of the
 * fill stays within its own peak of those 20 ms.
 */
export function fillSoundGap(history: Int16Array, missing: number, next: Int16Array, sampleRate: number): { fill: Int16Array; next: Int16Array } {
  const fill = new Int16Array(2 * missing);
  const joined = next.slice();
  if (missing <= 0) return { fill, next: joined };
  const have = history.length >> 1;
  const span = sampleRate / 50;
  const shortest = sampleRate / 500;
  const longest = Math.min(sampleRate * 0.08, have - span);
  if (longest < shortest) {
    const ramp = sampleRate / 1000;
    for (let i = 0; i < Math.min(ramp, missing) && have > 0; i += 1) {
      for (let c = 0; c < 2; c += 1) fill[2 * i + c] = Math.round(history[2 * (have - 1) + c]! * (1 - (i + 1) / ramp));
    }
    for (let i = 0; i < Math.min(ramp, next.length >> 1); i += 1) {
      for (let c = 0; c < 2; c += 1) joined[2 * i + c] = Math.round((next[2 * i + c]! * (i + 1)) / (ramp + 1));
    }
    return { fill, next: joined };
  }

  const sum = new Float64Array(have);
  for (let i = 0; i < have; i += 1) sum[i] = history[2 * i]! + history[2 * i + 1]!;
  let best = -2;
  let lag = shortest;
  for (let k = shortest; k <= longest; k += 1) {
    let product = 0;
    let earlier = 0;
    let latest = 0;
    for (let i = have - span; i < have; i += 1) {
      const s = sum[i - k]!;
      const t = sum[i]!;
      product += s * t;
      earlier += s * s;
      latest += t * t;
    }
    const similarity = earlier * latest > 0 ? product / Math.sqrt(earlier * latest) : 0;
    // The multiples of a period are about equally similar; the margin keeps the shortest one.
    if (similarity > best + 1e-3) {
      best = similarity;
      lag = k;
    }
  }
  const fade = sampleRate / 25;
  const blend = Math.min(sampleRate / 500, next.length >> 1);
  // The stretch can begin before the last 20 ms, where the sound may have been louder.
  const peak = [0, 0];
  for (let i = 2 * (have - span); i < 2 * have; i += 1) peak[i & 1] = Math.max(peak[i & 1]!, Math.abs(history[i]!));
  for (let i = 0; i < missing + blend; i += 1) {
    const level = Math.max(0, 1 - i / fade);
    const from = 2 * (have - lag + (i % lag));
    for (let c = 0; c < 2; c += 1) {
      const value = Math.max(-peak[c]!, Math.min(peak[c]!, history[from + c]!)) * level;
      if (i < missing) {
        fill[2 * i + c] = Math.round(value);
      } else {
        const at = 2 * (i - missing) + c;
        const weight = blend > 1 ? (i - missing) / (blend - 1) : 1;
        joined[at] = Math.round(next[at]! * weight + value * (1 - weight));
      }
    }
  }
  return { fill, next: joined };
}

/** What a sound packet adds to the sound: first `filledPairs` made-up pairs, then the pairs that arrived. */
export interface WifiSoundPiece {
  readonly samples: Int16Array;
  readonly filledPairs: number;
  readonly sampleRate: 48000 | 24000;
  readonly mono: boolean;
  /** The stream started again or was away for more than 2 s, so an unknown amount of sound is missing before this piece. */
  readonly restarted: boolean;
}

/** Turns the packets of one Wi-Fi sound stream into continuous stereo sound and fills what is lost. */
export class WifiSoundReceiver {
  private block: number | null = null;
  private blockPairs = WIFI_SOUND_BLOCK_PAIRS;
  /** Pairs of the newest block that have arrived or were filled. */
  private filled = 0;
  private sampleRate: 48000 | 24000 = 48000;
  private history = new Int16Array(0);
  private received = 0;
  private lost = 0;

  get packetsReceived(): number { return this.received; }
  /** Packets that did not arrive. The missing half of a divided block counts as one, a missing block as one. */
  get packetsLost(): number { return this.lost; }

  /** Returns null for a late or repeated packet. */
  push(packet: WifiSoundPacket): WifiSoundPiece | null {
    this.received += 1;

    let missing = 0;
    let restarted = false;
    if (packet.block === this.block) {
      if (packet.firstPair === 0 || packet.firstPair < this.filled) return null;
      missing = packet.firstPair - this.filled;
      if (missing > 0) this.lost += 1;
    } else if (this.block !== null) {
      const step = (packet.block - this.block + 0x10000) % 0x10000;
      if (step >= 0x10000 - BLOCKS_BEHIND) return null;
      if (step <= BLOCKS_AHEAD) {
        const unfinished = this.blockPairs - this.filled;
        // The rest of the newest block has the old rate, everything after it the new one.
        missing = Math.round((unfinished * packet.sampleRate) / this.sampleRate) + (step - 1) * packet.blockPairs + packet.firstPair;
        this.lost += (unfinished > 0 ? 1 : 0) + step - 1 + (packet.firstPair > 0 ? 1 : 0);
      } else {
        restarted = true;
      }
    }
    if (restarted || packet.sampleRate !== this.sampleRate) this.history = new Int16Array(0);
    this.block = packet.block;
    this.blockPairs = packet.blockPairs;
    this.sampleRate = packet.sampleRate;
    this.filled = packet.firstPair + packet.samples.length / 2;

    let samples = packet.samples;
    if (missing > 0) {
      const joined = fillSoundGap(this.history, missing, packet.samples, packet.sampleRate);
      samples = new Int16Array(joined.fill.length + joined.next.length);
      samples.set(joined.fill);
      samples.set(joined.next, joined.fill.length);
    }
    this.remember(samples);
    return { samples, filledPairs: missing, sampleRate: packet.sampleRate, mono: packet.mono, restarted };
  }

  /** Keeps the last 100 ms, which is all that fillSoundGap uses. */
  private remember(samples: Int16Array): void {
    const keep = this.sampleRate / 5;
    const joined = new Int16Array(this.history.length + samples.length);
    joined.set(this.history);
    joined.set(samples, this.history.length);
    this.history = joined.length > keep ? joined.slice(joined.length - keep) : joined;
  }
}

// --------------------------------------------------------------- packet numbers --

/** A packet this many numbers behind is late; a step of more than RESTART_STEP ahead is a stream that started again. */
const LATE_STEP = 8;
const RESTART_STEP = 1000;

/** Counts the packets of a stream that did not arrive, from their packet numbers. */
export class PacketCounter {
  private newest: number | null = null;
  private seen = 0;
  private missing = 0;

  get received(): number { return this.seen; }
  get lost(): number { return this.missing; }

  /** Returns true when the stream started again before this packet. */
  note(sequence: number): boolean {
    this.seen += 1;
    if (this.newest === null) {
      this.newest = sequence;
      return false;
    }
    const step = (sequence - this.newest + 0x10000) % 0x10000;
    if (step === 0 || 0x10000 - step <= LATE_STEP) return false;
    this.newest = sequence;
    if (step > RESTART_STEP) return true;
    this.missing += step - 1;
    return false;
  }
}

// --------------------------------------------------------------- lost sound --

/** Positions of filled sound that are kept; the counts go on. */
const MAX_LOSS_POSITIONS = 20;

/** Sound that did not arrive, and what stands in its place. */
export interface SoundLoss {
  readonly packetsReceived: number;
  readonly packetsLost: number;
  /** Packets that were not recognised as sound of this stream. None of their bytes is in the sound. */
  readonly packetsRejected?: number;
  readonly filledPairs: number;
  /** Times that the stream started again, with an unknown amount of sound missing. */
  readonly restarts: number;
  /** Where filled sound lies, in stereo pairs from the start, at most MAX_LOSS_POSITIONS entries. */
  readonly positions: ReadonlyArray<{ readonly pair: number; readonly pairs: number }>;
}

/** Collects the sound of a capture up to a number of stereo pairs, and notes which of it is filled. */
export class WifiSoundRecorder {
  private readonly receiver = new WifiSoundReceiver();
  private readonly pieces: Int16Array[] = [];
  private readonly positions: Array<{ pair: number; pairs: number }> = [];
  private collected = 0;
  private filled = 0;
  private restarts = 0;

  constructor(private readonly neededPairs: number, readonly sampleRate: 48000 | 24000) {}

  get pairs(): number { return this.collected; }
  get complete(): boolean { return this.collected >= this.neededPairs; }

  /** Takes a packet that SoundGate let through. Throws when the stream cannot be used. */
  add(packet: WifiSoundPacket): void {
    if (this.complete) return;
    const piece = this.receiver.push(packet);
    if (!piece) return;
    if (piece.sampleRate !== this.sampleRate) {
      throw new Error(`The sample rate of the audio stream changed to ${piece.sampleRate} Hz during the capture. Another client may have started the stream again; repeat the capture.`);
    }
    if (piece.restarted) this.restarts += 1;
    const room = this.neededPairs - this.collected;
    if (piece.filledPairs > 0) {
      const pairs = Math.min(piece.filledPairs, room);
      this.filled += pairs;
      if (this.positions.length < MAX_LOSS_POSITIONS) this.positions.push({ pair: this.collected, pairs });
    }
    const samples = piece.samples.subarray(0, 2 * room);
    this.pieces.push(samples);
    this.collected += samples.length >> 1;
  }

  samples(): Int16Array {
    const all = new Int16Array(2 * this.collected);
    let offset = 0;
    for (const piece of this.pieces) {
      all.set(piece, offset);
      offset += piece.length;
    }
    return all;
  }

  get loss(): SoundLoss {
    return {
      packetsReceived: this.receiver.packetsReceived,
      packetsLost: this.receiver.packetsLost,
      filledPairs: this.filled,
      restarts: this.restarts,
      positions: this.positions,
    };
  }
}

/** The loss in the form that results use. Empty when everything arrived. */
export function soundLossReport(loss: SoundLoss, sampleRateHz: number): Record<string, unknown> {
  const ms = (pairs: number): number => Math.round((pairs * 1000) / sampleRateHz);
  const { packetsLost, packetsRejected = 0, filledPairs, restarts, positions } = loss;
  const rejected = packetsRejected > 0 ? { packetsRejected } : {};
  if (packetsLost === 0 && restarts === 0) return { packetsLost: 0, ...rejected };
  return {
    packetsLost,
    ...rejected,
    filledMs: ms(filledPairs),
    ...(positions.length > 0 ? { filled: positions.map(({ pair, pairs }) => ({ atMs: ms(pair), ms: ms(pairs) })) } : {}),
    ...(restarts > 0 ? { restarts } : {}),
  };
}
