// Raw client of the VICE binary monitor protocol for the knowledge tests (independent of src/vice/viceClient.ts).
import assert from "#test/assert";
import net from "node:net";

const STX = 0x02;
const API_VERSION = 0x02;
const EVENT_ID = 0xffffffff;

export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const u16 = (n) => [n & 0xff, (n >> 8) & 0xff];
export const u32 = (n) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
export const text = (s) => [...Buffer.from(s, "latin1")];

export class Monitor {
  /** Frames received so far in arrival order: { type, err, id, body, api }. */
  frames = [];
  nextId = 1;
  waiters = new Set();
  buffer = Buffer.alloc(0);
  constructor(socket) {
    this.socket = socket;
    socket.on("data", (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      while (this.buffer.length >= 12) {
        assert.equal(this.buffer[0], STX, "response frame must start with STX");
        const length = this.buffer.readUInt32LE(2);
        if (this.buffer.length < 12 + length) break;
        this.frames.push({ api: this.buffer[1], type: this.buffer[6], err: this.buffer[7], id: this.buffer.readUInt32LE(8), body: this.buffer.subarray(12, 12 + length) });
        this.buffer = this.buffer.subarray(12 + length);
      }
      for (const w of [...this.waiters]) w();
    });
    socket.on("error", () => {});
  }
  static async connect(port) {
    const socket = await new Promise((resolve, reject) => {
      const s = net.connect(port, "127.0.0.1", () => resolve(s));
      s.once("error", reject);
    });
    return new Monitor(socket);
  }
  /** Sends one command; returns its request ID. */
  send(type, body = [], { api = API_VERSION, id } = {}) {
    const requestId = id ?? this.nextId++;
    const header = Buffer.alloc(11);
    header[0] = STX; header[1] = api; header.writeUInt32LE(body.length, 2); header.writeUInt32LE(requestId, 6); header[10] = type;
    this.socket.write(Buffer.concat([header, Buffer.from(body)]));
    return requestId;
  }
  /** Resolves with the first frame (searching from `from`) that satisfies `pred`, or rejects after `ms`. */
  waitFor(pred, ms = 8000, from = 0) {
    return new Promise((resolve, reject) => {
      const check = () => {
        const f = this.frames.slice(from).find(pred);
        if (f) { cleanup(); resolve(f); }
      };
      const timer = setTimeout(() => { cleanup(); reject(new Error(`timeout after ${ms} ms; frames: ${this.describe()}`)); }, ms);
      const cleanup = () => { clearTimeout(timer); this.waiters.delete(check); };
      this.waiters.add(check);
      check();
    });
  }
  /** Sends a command and returns its direct response (the frame with the same request ID). */
  async call(type, body = [], options = {}) {
    const id = this.send(type, body, options);
    return this.waitFor((f) => f.id === id, options.timeoutMs ?? 8000);
  }
  describe() { return this.frames.map((f) => `${f.type.toString(16)}/${f.err.toString(16)}/${f.id.toString(16)}/${f.body.length}`).join(" "); }
  mark() { return this.frames.length; }
  close() { this.socket.destroy(); }
}


export const frameTypes = (monitor, from) => monitor.frames.slice(from).map((f) => f.type);
export const memGet = (start, end, { bank = 0, memspace = 0 } = {}) => [0, ...u16(start), ...u16(end), memspace, ...u16(bank)];
export const EVENT_REQUEST_ID = EVENT_ID;
