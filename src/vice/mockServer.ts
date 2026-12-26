import fs from "node:fs";
import net from "node:net";
import { asciiToScreenCodes } from "./readiness.js";

const SCREEN_BASE = 0x0400;
const SCREEN_SIZE = 40 * 25;
const KEYBOARD_BUFFER = 0x0277; // KERNAL keyboard buffer base ($0277), where a typed SYS command lands.
const SYS_COMMAND_PATTERN = /SYS\s*\d+/i; // upload_run_asm enters an assembled program via a typed SYSnnnnn.
const HEARTBEAT_GRANULARITY_MS = 10; // Well below the poll interval so consecutive liveness reads always differ.
const HEARTBEAT_DURATION_MS = 1000; // How long a SYS-triggered program keeps "running".

interface MockCheckpoint {
  id: number;
  start: number;
  end: number;
  stopOnHit: boolean;
  enabled: boolean;
  temporary: boolean;
  load: boolean;
  store: boolean;
  execute: boolean;
  hitCount: number;
  ignoreCount: number;
  hasCondition: boolean;
  condition?: string;
  memspace: number;
}

interface MockRegisterMetadata {
  id: number;
  name: string;
  bits: number;
  /** Registers Set answers 0x01 (unknown register) for the CPU port bytes "00" and "01". */
  settable: boolean;
}

// Register IDs, names, sizes and order of x64sc 3.10 as listed by 0x83 (recorded in
// test/fixtures/knowledge/vice/monitor-recorded-x64sc-3.11.json). Memspace 0 is the main CPU.
const MAIN_CPU_REGISTERS: readonly MockRegisterMetadata[] = Object.freeze([
  { id: 3, name: "PC", bits: 16, settable: true },
  { id: 0, name: "A", bits: 8, settable: true },
  { id: 1, name: "X", bits: 8, settable: true },
  { id: 2, name: "Y", bits: 8, settable: true },
  { id: 4, name: "SP", bits: 8, settable: true },
  { id: 0x37, name: "00", bits: 8, settable: false },
  { id: 0x38, name: "01", bits: 8, settable: false },
  { id: 5, name: "FL", bits: 8, settable: true },
  { id: 0x35, name: "LIN", bits: 16, settable: true },
  { id: 0x36, name: "CYC", bits: 16, settable: true },
]);
// Memspaces 1 to 4 (drive CPUs) list the same registers without the CPU port bytes.
const DRIVE_CPU_REGISTERS: readonly MockRegisterMetadata[] = Object.freeze(MAIN_CPU_REGISTERS.filter((meta) => meta.id !== 0x37 && meta.id !== 0x38));

const REG_PC = 3;

/** Bank list of x64sc 3.10 (0x82): "default" and "cpu" both have ID 0. */
const BANKS: ReadonlyArray<{ id: number; name: string }> = [
  { id: 0, name: "default" }, { id: 0, name: "cpu" }, { id: 1, name: "ram" }, { id: 2, name: "rom" }, { id: 3, name: "io" }, { id: 4, name: "cart" },
];

/** The 16 colours that 0x91 returns on x64sc 3.10 (recorded; "RR GG BB" per entry). */
const PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 0], [255, 255, 255], [175, 60, 88], [126, 243, 214], [170, 64, 245], [98, 213, 50], [44, 61, 236], [255, 255, 70],
  [183, 99, 30], [119, 83, 0], [238, 123, 149], [98, 98, 98], [148, 148, 148], [183, 255, 134], [115, 133, 255], [205, 205, 205],
];

// x64sc 3.10 PAL display buffer (recorded): 504 x 312 indexed pixels, the displayed area is 384 x 272 at (104, 15),
// the 320 x 200 background rectangle starts at (136, 50). Pixels outside the displayed area are 0.
const DISPLAY_W = 504;
const DISPLAY_H = 312;
const DISPLAY_AREA = { x: 104, y: 15, w: 384, h: 272 };
const DISPLAY_BG = { x: 136, y: 50, w: 320, h: 200 };

/** What the CPU reads from BASIC and KERNAL ROM with the `banked` option. */
export const MOCK_ROM_BYTE = 0xea;

const JAM_OPCODES = new Set([0x02, 0x12, 0x22, 0x32, 0x42, 0x52, 0x62, 0x72, 0x92, 0xb2, 0xd2, 0xf2]);

/**
 * Condition expressions that the monitor of x64sc 3.10 accepts, as recorded: operands are registers
 * (A X Y PC SP FL RL CY, any case), numbers ($hex, %binary, decimal) and @bank:address memory
 * references (@bank:address or @bank:(expression)); binary operators are == != > < >= <= && || & | * / and, as in
 * mon_lex.l:485-486, "+" and "-" when not directly followed by a digit; parentheses nest. Recorded as rejected:
 * "A+1 == 2" ("+1" lexes as a number, mon_lex.l:628), "-1", "A == -1", "A % 2", "0x" numbers and other register
 * names. Spaced "A + 1 == 2", "A-1 == 2" and "@cpu:(pc) < $80" follow the source and are not recorded on a live VICE.
 */
function conditionParses(text: string): boolean {
  const tokens = text.trim().match(/\s*(@[a-z]+:\(|@[a-z]+:\$?[0-9a-f]+|\$[0-9a-f]+|%[01]+|\d+|\+\d+|[a-z][a-z0-9]*|==|!=|>=|<=|&&|\|\||[<>&|*/()+-])/giy);
  if (!tokens || tokens.join("").length !== text.trim().length) return false;
  const list = tokens.map((token) => token.trim());
  let at = 0;
  const operand = (): boolean => {
    const token = list[at];
    if (token === undefined) return false;
    if (token === "(" || /^@[a-z]+:\($/i.test(token)) {
      at += 1;
      if (!expression()) return false;
      if (list[at] !== ")") return false;
      at += 1;
      return true;
    }
    if (/^(@[a-z]+:\$?[0-9a-f]+|\$[0-9a-f]+|%[01]+|\d+)$/i.test(token) || /^(a|x|y|pc|sp|fl|rl|cy)$/i.test(token)) {
      at += 1;
      return true;
    }
    return false;
  };
  const expression = (): boolean => {
    if (!operand()) return false;
    while (list[at] !== undefined && /^(==|!=|>=|<=|&&|\|\||[<>&|*/+-])$/.test(list[at]!)) {
      at += 1;
      if (!operand()) return false;
    }
    return true;
  };
  return expression() && at === list.length;
}

/** `(int)strtol(text, &end, 0)` accepted only when `end` reaches the end of the text (resources.c:716): decimal, 0x hex or 0 octal, optional sign and leading white space. */
function strtolBase0(text: string): number | null {
  const match = /^\s*([+-]?)(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)$/.exec(text);
  if (!match) return null;
  const digits = match[2]!;
  const magnitude = /^0[xX]/.test(digits) ? parseInt(digits.slice(2), 16) : digits.startsWith("0") ? parseInt(digits, 8) : parseInt(digits, 10);
  return Number(BigInt.asIntN(32, BigInt(match[1] === "-" ? -magnitude : magnitude)));
}

/**
 * The shortest body VICE 3.10 accepts for a command (the `command->length <` checks in monitor_binary.c), or null when the body
 * length does not matter. A shorter body is answered with 0x80; the mock does the same instead of reading beyond the body.
 * Checks that VICE makes after other checks (Memory Set: 8 + length, Resource Set: empty name or value) stay in the handlers.
 */
function requiredBodyLength(cmd: number, body: Buffer, apiVersion: number): number | null {
  const withLength = (fixed: number, lengthAt: number): number => (body.length > lengthAt ? fixed + body[lengthAt]! : fixed);
  switch (cmd) {
    case 0x01: case 0x02: case 0x12: return 8;
    case 0x11: case 0x13: return 4;
    case 0x15: return 5;
    case 0x22: return withLength(5, 4);
    case 0x31: case 0x83: case 0x91: case 0xcc: return 1;
    case 0x32: return body.length >= 3 ? 3 + 4 * body.readUInt16LE(1) : 3;
    case 0x41: return withLength(3, 2);
    case 0x42: case 0x51: return withLength(1, 0);
    case 0x52: return body.length > 1 && body.length >= 3 + body[1]! ? 3 + body[1]! + body[2 + body[1]!]! : 3 + (body[1] ?? 0);
    case 0x71: return 3;
    case 0x72: return apiVersion < 2 ? null : withLength(1, 0); // the API version is checked first
    case 0x84: return apiVersion < 2 ? null : 2;
    case 0x74: case 0xa3: case 0x86: return 5;
    case 0xa2: return 4;
    case 0xb2: return 2;
    case 0xdd: return withLength(4, 3);
    default: return null;
  }
}

export interface ViceMockServerOptions {
  host?: string;
  port?: number;
  /**
   * Emulates a monitor that, after a client closes its connection while a stop-on-hit
   * checkpoint exists, accepts connections but never answers. x64sc 3.10 does NOT do this
   * (recorded 2026-12-03: after such a close a new client is answered, with the events of the
   * checkpoint stopping the CPU again); the option stays for resilience tests of the bridge.
   */
  wedgeOnUnsafeClose?: boolean;
  /**
   * Emulated KERNAL boot time after a machine reset, counted only while the CPU runs (a stopped
   * CPU does not boot). Until it has passed, the screen is blank and the BASIC pointers are zero,
   * as on VICE. Default 0: the READY prompt is there immediately.
   */
  bootMs?: number;
  /**
   * Emulates VICE acknowledging step (0x71) and step-return (0x73) before the code runs: the
   * acknowledgement is sent first, and the resumed and stopped events follow after this many
   * milliseconds. Without it the events are sent before the acknowledgement.
   */
  stepEventDelayMs?: number;
  /**
   * Emulates a called routine that runs this long: step over (0x71) and step return (0x73) stay armed
   * and stop the CPU only after this time, whatever is sent in between. As in VICE, a new step replaces
   * the armed one.
   */
  routineMs?: number;
  /**
   * Emulates the time VICE's autostart takes to power-cycle and LOAD: the old RAM (and the
   * caller's autoload marker) stays in place and the LOAD text appears only after this many
   * milliseconds. Default 0: the result is there when the command is acknowledged.
   */
  autoloadDelayMs?: number;
  /**
   * Gives the banks their own contents: registers at $D000-$DFFF separate from the RAM below them, and MOCK_ROM_BYTE
   * where $01 maps BASIC or KERNAL ROM for the CPU. Default: every bank reads and writes one flat RAM.
   */
  banked?: boolean;
}

const UNSOLICITED = 0xffffffff;

function buildResponse(cmd: number, reqId: number, body: Buffer = Buffer.alloc(0), err = 0): Buffer {
  const header = Buffer.alloc(12 + body.length);
  header[0] = 0x02;
  header[1] = 0x02;
  header.writeUInt32LE(body.length, 2);
  // VICE sends every error response with response type 0x00 (monitor_binary_error), not the command's type.
  header[6] = err === 0 ? cmd : 0x00;
  header[7] = err;
  header.writeUInt32LE(reqId >>> 0, 8);
  if (body.length > 0) {
    body.copy(header, 12);
  }
  return header;
}

export class ViceMockServer {
  private readonly host: string;
  private readonly requestedPort: number | undefined;
  private server: net.Server | null = null;
  private memory = new Uint8Array(0x10000);
  /** The registers at $D000-$DFFF with the `banked` option; null when all banks are one flat RAM. */
  private readonly io: Uint8Array | null;
  private helloReady = false;
  /** VICE's is_jammed latch: set by the first JAM, cleared by a reset or power cycle. */
  private jammed = false;
  /** Test hook: the conditions of the checkpoints on the raster line that have stopped the CPU, in order. */
  readonly rasterStops: string[] = [];
  /** Test hook: an address that the running CPU executes all the time, so that an enabled temporary checkpoint there is hit at once. */
  busyAddress: number | null = null;
  /** Test hook: the payload of every keyboard feed command received, in order. */
  readonly keyboardFeeds: Buffer[] = [];
  private heartbeat: { startedAt: number; baseValue: number } | null = null;
  private checkpoints = new Map<number, MockCheckpoint>();
  private snapshots = new Map<string, { memory: Uint8Array; registers: Map<number, number> }>();
  private nextCheckpointId = 1;
  /** Register values of the main CPU (memspace 0) by register ID. */
  private registerValues = new Map<number, number>();
  /** Register values of the drive CPUs (memspaces 1 to 4). */
  private driveRegisterValues = new Map<number, Map<number, number>>();
  /** Runs right after the direct response has been written (events that VICE sends after the response). */
  private afterResponse: (() => void) | null = null;
  private readonly autoloadDelayMs: number;
  private autoloadTimer: NodeJS.Timeout | null = null;
  private resources = new Map<string, number | string>();
  /** Output lines of VICE's I/O simulation joyport device per port (0 = port 1). */
  private joyportOutput = [0xff, 0xff];
  private readonly sockets = new Set<net.Socket>();
  /** Test hook: number of monitor connections accepted. */
  connectionsOpened = 0;
  /**
   * Test hook: whether the emulated CPU runs. As in VICE, any command stops it
   * (the emulator enters the monitor), and exit (0xAA) or closing the
   * connection lets it run again.
   */
  running = true;
  /** Test hook: connections closed by the client while a stop-on-hit checkpoint existed. */
  unsafeCloses = 0;
  /** Test hook: every command received, as `[cmd, connection number]`. */
  readonly commands: Array<[number, number]> = [];
  /** Every memory read of the main CPU that VICE would answer, as [start, end, bank]. */
  readonly memoryReads: Array<[number, number, number]> = [];
  /** Test hook: the type byte of every Reset (0xCC) received, in order. */
  readonly resetTypes: number[] = [];
  private readonly wedgeOnUnsafeClose: boolean;
  private readonly stepEventDelayMs: number | undefined;
  private readonly routineMs: number | undefined;
  private armedStep: NodeJS.Timeout | null = null;
  /** True while a step is armed that has not stopped the CPU yet. */
  get stepArmed(): boolean { return this.armedStep !== null; }
  private wedged = false;
  private readonly bootMs: number;
  private bootRemainingMs = 0;
  private bootTick = 0;
  /**
   * Test hook: instructions that the CPU history command (0x86) reports, oldest first. Left undefined,
   * the mock answers 0x8f, as a VICE build without FEATURE_CPUMEMHISTORY does (monitor_binary.c:1604).
   */
  cpuHistory: Array<{ pc: number; a?: number; x?: number; y?: number; sp?: number; flags?: number; cycle?: number; bytes: number[] }> | undefined;
  /** Test hook: while true, commands are received but never answered (a command that times out). */
  hang = false;

  /** Test hook: checkpoints with the stop flag set. */
  get stoppingCheckpoints(): number {
    return [...this.checkpoints.values()].filter((c) => c.stopOnHit).length;
  }

  /** Test hook: monitor connections currently open. */
  get openConnections(): number {
    return this.sockets.size;
  }

  /** Test hook: clears a simulated wedge. */
  unwedge(): void {
    this.wedged = false;
  }

  /** Test hook: closes every connection from the server side, as a crashing VICE would. */
  dropConnections(): void {
    for (const socket of this.sockets) socket.destroy();
  }

  /**
   * Test hook: the CPU reaches the checkpoint. Connected clients receive the checkpoint
   * info (hit = 1), and, when the checkpoint stops the CPU, the register info and a
   * stopped event. A temporary checkpoint is deleted. Returns false when the CPU is not
   * running or the checkpoint does not exist.
   */
  hitCheckpoint(id: number): boolean {
    const checkpoint = this.checkpoints.get(id);
    if (!checkpoint || !this.running || !checkpoint.enabled) return false;
    checkpoint.hitCount += 1;
    // An execution checkpoint is hit when the CPU is about to execute its start address, so VICE reports that PC.
    if (checkpoint.stopOnHit) this.steppedMemspace = checkpoint.memspace;
    if (checkpoint.execute) this.setPc(checkpoint.memspace, checkpoint.start);
    const info = this.encodeCheckpoint(checkpoint, true);
    for (const socket of this.sockets) socket.write(buildResponse(0x11, UNSOLICITED, info));
    if (checkpoint.temporary) this.checkpoints.delete(id);
    if (checkpoint.stopOnHit) {
      this.running = false;
      for (const socket of this.sockets) this.emitStopped(socket);
    }
    return true;
  }

  /** Whether the CPU sees I/O at $D000-$DFFF: CHAREN set and BASIC or KERNAL ROM selected ($01 bits 0-2). */
  private ioVisible(): boolean {
    const port = this.memory[1]! & 7;
    return port >= 5;
  }

  /** One byte of a bank of 0x82 (0 = the CPU's view, 1 = RAM, 3 = I/O). Also a test hook, like poke. */
  peek(address: number, bank: number): number {
    const area = address >> 12;
    if (this.io) {
      const port = this.memory[1]! & 7;
      if (area === 0xd && (bank === 3 || (bank === 0 && this.ioVisible()))) return this.io[address - 0xd000]!;
      const rom = ((area === 0xa || area === 0xb) && (port & 3) === 3) || (area >= 0xe && (port & 2) !== 0);
      if (rom && bank === 0) return MOCK_ROM_BYTE;
    }
    return this.memory[address]!;
  }

  poke(address: number, value: number, bank: number): void {
    if (this.io && address >> 12 === 0xd && (bank === 3 || (bank === 0 && this.ioVisible()))) this.io[address - 0xd000] = value;
    else this.memory[address] = value;
  }

  private pc(): number {
    return this.registerValues.get(REG_PC) ?? 0;
  }

  private registerList(memspace: number): readonly MockRegisterMetadata[] {
    return memspace === 0 ? MAIN_CPU_REGISTERS : DRIVE_CPU_REGISTERS;
  }

  /** The CPU that 0x71 and 0x73 step: as in VICE, the one whose checkpoint stopped last. */
  private steppedMemspace = 0;

  private setPc(memspace: number, value: number): void {
    const registers = memspace === 0 ? this.registerValues : this.driveRegisterValues.get(memspace) ?? new Map<number, number>();
    if (memspace !== 0) this.driveRegisterValues.set(memspace, registers);
    registers.set(REG_PC, value & 0xffff);
  }

  private registerValue(memspace: number, id: number): number {
    if (memspace === 0) {
      if (id === 0x37) return this.memory[0]!;
      if (id === 0x38) return this.memory[1]!;
      return this.registerValues.get(id) ?? 0;
    }
    return this.driveRegisterValues.get(memspace)?.get(id) ?? 0;
  }

  /**
   * The CPU runs from the current PC. As VICE does, a JAM opcode at the PC with the resource JAMAction 0 (ask) sends
   * the empty JAM event and enters the monitor, but only for the first JAM since a reset (VICE keeps a latch, machine.c).
   * With the default JAMAction 1 (continue) nothing is sent, and the latch is set all the same.
   */
  private resumeCpu(socket: net.Socket): void {
    this.running = true;
    this.emitResumed(socket);
    if (JAM_OPCODES.has(this.memory[this.pc()]!)) {
      // machine_jam (machine.c:112): only the first JAM since a reset is handled, whatever JAMAction is; the CPU then keeps executing the JAM opcode.
      const first = !this.jammed;
      this.jammed = true;
      if (first && this.resources.get("JAMAction") === 0) {
        this.running = false;
        socket.write(buildResponse(0x61, UNSOLICITED, Buffer.alloc(0)));
        this.emitStopped(socket);
      }
      return; // no instruction starts any more, so no checkpoint is hit
    }
    // The raster goes on while the CPU runs: a condition on its line holds within a frame.
    const raster = [...this.checkpoints.values()].find((entry) => entry.enabled && entry.condition?.startsWith("RL "));
    if (raster) setImmediate(() => { this.rasterStops.push(raster.condition!); this.hitCheckpoint(raster.id); });
  }

  private emitStopped(socket: net.Socket): void {
    socket.write(buildResponse(0x31, UNSOLICITED, this.encodeRegisterValues()));
    const body = Buffer.alloc(2);
    body.writeUInt16LE(this.pc(), 0);
    socket.write(buildResponse(0x62, UNSOLICITED, body));
  }

  private emitResumed(socket: net.Socket): void {
    const body = Buffer.alloc(2);
    body.writeUInt16LE(this.pc(), 0);
    socket.write(buildResponse(0x63, UNSOLICITED, body));
  }

  constructor(options?: ViceMockServerOptions) {
    this.wedgeOnUnsafeClose = options?.wedgeOnUnsafeClose === true;
    this.stepEventDelayMs = options?.stepEventDelayMs;
    this.routineMs = options?.routineMs;
    this.autoloadDelayMs = Math.max(0, options?.autoloadDelayMs ?? 0);
    this.host = options?.host ?? "127.0.0.1";
    this.requestedPort = options?.port;
    this.bootMs = Math.max(0, options?.bootMs ?? 0);
    this.io = options?.banked ? new Uint8Array(0x1000) : null;
    this.resetState();
    this.resetResources();
  }

  async start(): Promise<{ port: number }> {
    if (this.server) throw new Error("ViceMockServer already started");
    await new Promise<void>((resolve, reject) => {
      this.server = net.createServer((socket) => this.handleSocket(socket));
      const onError = (error: Error) => {
        this.server?.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        this.server?.off("error", onError);
        resolve();
      };
      this.server.once("error", onError);
      this.server.listen(this.requestedPort ?? 0, this.host, () => resolve());
    });
    const address = this.server!.address();
    if (!address || typeof address === "string") throw new Error("Failed to determine mock server port");
    return { port: address.port };
  }

  private stopping = false;

  async stop(): Promise<void> {
    if (!this.server) return;
    this.stopping = true;
    if (this.autoloadTimer) clearTimeout(this.autoloadTimer);
    this.autoloadTimer = null;
    if (this.armedStep) clearTimeout(this.armedStep);
    this.armedStep = null;
    for (const socket of this.sockets) {
      socket.destroy();
    }
    this.sockets.clear();
    await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    this.server = null;
    this.stopping = false;
  }

  private handleSocket(socket: net.Socket): void {
    socket.setNoDelay(true); // Two small writes in a row (event, then response) would otherwise wait for the peer's delayed ACK, about 40 ms.
    this.sockets.add(socket);
    this.connectionsOpened += 1;
    const connection = this.connectionsOpened;
    (socket as net.Socket & { mockConnection?: number }).mockConnection = connection;
    let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    socket.on("error", () => {});
    socket.once("close", () => {
      this.sockets.delete(socket);
      this.advanceBoot();
      this.running = true;
      this.bootTick = Date.now();
      if (this.stoppingCheckpoints > 0 && !this.stopping) {
        this.unsafeCloses += 1;
        if (this.wedgeOnUnsafeClose) this.wedged = true;
      }
      buffer = Buffer.alloc(0);
    });
    socket.on("data", (chunk: string | Uint8Array<ArrayBufferLike>) => {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      buffer = Buffer.concat([buffer, data]);
      buffer = this.processBuffer(buffer, socket);
    });
  }

  private processBuffer(buffer: Buffer<ArrayBufferLike>, socket: net.Socket): Buffer<ArrayBufferLike> {
    while (buffer.length >= 6) {
      if (buffer[0] !== 0x02) { // VICE reads one byte at a time until it finds STX.
        buffer = buffer.slice(1);
        continue;
      }
      if (buffer[1] !== 0x01 && buffer[1] !== 0x02) { // VICE accepts command API versions 1 and 2; for another version it consumes STX, version and the 4-byte length, then scans for the next STX (monitor_binary.c).
        buffer = buffer.slice(6);
        continue;
      }
      if (buffer.length < 11) break;
      const bodyLen = buffer.readUInt32LE(2);
      const frameLen = 11 + bodyLen;
      if (buffer.length < frameLen) break;

      const apiVersion = buffer[1]!;
      const reqId = buffer.readUInt32LE(6);
      const cmd = buffer[10];
      const body = buffer.slice(11, frameLen);
      buffer = buffer.slice(frameLen);

      if (this.wedged || this.hang) continue;
      this.commands.push([cmd, (socket as net.Socket & { mockConnection?: number }).mockConnection ?? 0]);
      this.afterResponse = null;
      let response: Buffer | null;
      try {
        response = this.handleCommand(cmd, reqId, body, socket, apiVersion);
      } catch {
        // A handler that reads beyond a malformed body must not leave the frame in the buffer and kill the connection: answer CMD_FAILURE and go on.
        response = buildResponse(cmd as number, reqId, Buffer.alloc(0), 0x8f);
      }
      if (response) {
        socket.write(response);
      }
      const after = this.afterResponse as (() => void) | null;
      this.afterResponse = null;
      after?.();
    }
    return buffer;
  }

  /** Counts the time the CPU ran since the last command towards the boot after a reset. */
  private advanceBoot(): void {
    if (this.bootRemainingMs <= 0) return;
    const now = Date.now();
    if (this.running) this.bootRemainingMs -= now - this.bootTick;
    this.bootTick = now;
    if (this.bootRemainingMs <= 0) {
      this.bootRemainingMs = 0;
      this.initBasic();
    }
  }

  private handleCommand(cmd: number, reqId: number, body: Buffer, socket: net.Socket, apiVersion = 2): Buffer | null {
    this.advanceBoot();
    try {
      return this.handleCommandNow(cmd, reqId, body, socket, apiVersion);
    } finally {
      this.bootTick = Date.now();
    }
  }

  private handleCommandNow(cmd: number, reqId: number, body: Buffer, socket: net.Socket, apiVersion = 2): Buffer | null {
    // As in VICE: any command, exit included, enters the monitor (stopped events) while the CPU runs.
    if (this.running) {
      this.running = false;
      this.emitStopped(socket);
    }
    // VICE tests start > end before the body length for Memory Get and Set (monitor_binary.c:1636-1648, 1706-1714), and a build without
    // FEATURE_CPUMEMHISTORY answers every CPU History command with 0x8f without validating it (:1609-1613).
    if ((cmd === 0x01 || cmd === 0x02) && body.length >= 5 && body.readUInt16LE(1) > body.readUInt16LE(3)) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x81);
    if (cmd === 0x86 && !this.cpuHistory) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x8f);
    const required = requiredBodyLength(cmd, body, apiVersion);
    if (required !== null && body.length < required) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x80);
    switch (cmd) {
      case 0x81: // ping
        return buildResponse(cmd, reqId);
      case 0x85: // info: ML | MV (main version 3.11.0.0) | SL | SV (SVN revision 0)
        return buildResponse(cmd, reqId, Buffer.from([4, 3, 11, 0, 0, 4, 0, 0, 0, 0]));
      case 0x82: { // banks available (x64sc 3.10 list, recorded)
        const entries = BANKS.map(({ id, name }) => {
          const nameBytes = Buffer.from(name, "utf8");
          const entry = Buffer.alloc(4 + nameBytes.length);
          entry[0] = 3 + nameBytes.length;
          entry.writeUInt16LE(id, 1);
          entry[3] = nameBytes.length;
          nameBytes.copy(entry, 4);
          return entry;
        });
        const count = Buffer.alloc(2);
        count.writeUInt16LE(entries.length, 0);
        return buildResponse(cmd, reqId, Buffer.concat([count, ...entries]));
      }
      case 0x91: { // palette get: VC is ignored on a C64; an empty body is a length error
        if (body.length < 1) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x80);
        const payload = Buffer.alloc(2 + PALETTE.length * 4);
        payload.writeUInt16LE(PALETTE.length, 0);
        PALETTE.forEach(([r, g, b], index) => payload.set([3, r, g, b], 2 + index * 4));
        return buildResponse(cmd, reqId, payload);
      }
      case 0xB2: { // userport set: UV:u16; like the joyport value it must not exceed 0xff
        if (body.length < 2) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x80);
        if (body.readUInt16LE(0) > 0xff) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x81);
        return buildResponse(cmd, reqId);
      }
      case 0x41: { // dump: the mock keeps the snapshot in memory, keyed by file name
        const nameLength = body[2] ?? 0;
        const fileName = body.subarray(3, 3 + nameLength).toString("utf8");
        this.snapshots.set(fileName, { memory: this.memory.slice(), registers: new Map(this.registerValues) });
        return buildResponse(cmd, reqId);
      }
      case 0x42: { // undump
        const nameLength = body[0] ?? 0;
        const snapshot = this.snapshots.get(body.subarray(1, 1 + nameLength).toString("utf8"));
        if (!snapshot) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x8f);
        this.memory = snapshot.memory.slice();
        this.registerValues = new Map(snapshot.registers);
        const pc = Buffer.alloc(2);
        pc.writeUInt16LE(this.pc(), 0);
        return buildResponse(cmd, reqId, pc);
      }
      case 0xCC: { // reset: types 8-11 reset only that drive's CPU
        const type = body[0] ?? 0;
        this.resetTypes.push(type);
        if (type >= 8 && type <= 11) {
          this.driveResets.push(type);
        } else {
          // monitor.c:1335-1353: only type 1 power-cycles (mem_powerup); every other value resets the CPU and keeps RAM
          this.resetState(true, type === 1);
          if (this.bootMs > 0) this.startBoot();
          this.afterResponse = () => this.resumeCpu(socket); // any other type is a system reset and resumes the CPU after the response
        }
        return buildResponse(cmd, reqId);
      }
      case 0xDD: { // autostart: power-cycles, attaches the image to drive 8 and loads (run=1 also runs)
        const nameLength = body[3] ?? 0;
        const autostartFile = body.subarray(4, 4 + nameLength).toString("utf8");
        // monitor_binary.c:787: mon_autostart fails for a file that is not there (this mock does not parse images, so existence is the only check)
        if (!fs.existsSync(autostartFile) || !fs.statSync(autostartFile).isFile()) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x8f);
        this.resetState(true, true); // reboot_for_autostart power-cycles (autostart.c:1541): RAM gets the power-up pattern, registers reset, jam latch cleared
        const run = body[0] !== 0; // monitor_binary.c:774 uses !!body[0]
        this.autostarts.push({
          run,
          fileIndex: body.readUInt16LE(1),
          filename: body.subarray(4, 4 + nameLength).toString("utf8"),
        });
        if (this.autoloadDelayMs > 0) {
          this.autoloadTimer = setTimeout(() => { this.autoloadTimer = null; this.renderAutoload(run); }, this.autoloadDelayMs);
          this.autoloadTimer.unref();
        } else {
          this.renderAutoload(run);
        }
        this.afterResponse = () => this.resumeCpu(socket); // the monitor is left so that the autostart can proceed
        return buildResponse(cmd, reqId);
      }
      case 0x11: { // checkpoint get
        const id = body.readUInt32LE(0);
        const checkpoint = this.checkpoints.get(id);
        if (!checkpoint) {
          return buildResponse(cmd, reqId, Buffer.alloc(0), 0x01); // OBJECT_MISSING, as the specification says
        }
        return buildResponse(cmd, reqId, this.encodeCheckpoint(checkpoint));
      }
      case 0x12: { // checkpoint create
        if (body.length < 8) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x80);
        if (body.length >= 9 && body[8]! > 4) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x02); // invalid memspace, as in VICE
        const start = body.readUInt16LE(0);
        const end = body.readUInt16LE(2);
        const stopOnHit = (body[4] ?? 0) !== 0; // VICE: any nonzero byte is true
        const enabled = (body[5] ?? 0) !== 0;
        const mask = body[6] ?? 0x04;
        const temporary = (body[7] ?? 0) !== 0;
        const memspace = (body[8] ?? 0) & 0xff;
        const id = this.nextCheckpointId++;
        const checkpoint: MockCheckpoint = {
          id,
          start,
          end,
          stopOnHit,
          enabled,
          temporary,
          load: (mask & 0x01) !== 0,
          store: (mask & 0x02) !== 0,
          execute: (mask & 0x04) !== 0,
          hitCount: 0,
          ignoreCount: 0,
          hasCondition: false,
          memspace,
        };
        this.checkpoints.set(id, checkpoint);
        // As in VICE (mon_breakpoint.c), a temporary checkpoint lets the CPU run on at once, and it can be hit before the next command.
        if (temporary) this.afterResponse = () => { this.resumeCpu(socket); if (start === this.busyAddress) this.hitCheckpoint(id); };
        return buildResponse(0x11, reqId, this.encodeCheckpoint(checkpoint));
      }
      case 0x13: { // checkpoint delete
        const id = body.readUInt32LE(0);
        if (!this.checkpoints.delete(id)) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x01);
        return buildResponse(cmd, reqId);
      }
      case 0x14: { // checkpoint list
        for (const checkpoint of this.checkpoints.values()) {
          socket.write(buildResponse(0x11, reqId, this.encodeCheckpoint(checkpoint)));
        }
        const count = Buffer.alloc(4); // the specification: 0x14 | CC:u32, the total checkpoint count
        count.writeUInt32LE(this.checkpoints.size, 0);
        return buildResponse(cmd, reqId, count);
      }
      case 0x15: { // checkpoint toggle
        const id = body.readUInt32LE(0);
        const enabled = (body[4] ?? 0) !== 0;
        const checkpoint = this.checkpoints.get(id);
        if (!checkpoint) {
          return buildResponse(cmd, reqId, Buffer.alloc(0), 0x01); // OBJECT_MISSING, as the specification says
        }
        checkpoint.enabled = enabled;
        return buildResponse(cmd, reqId);
      }
      case 0x22: { // checkpoint condition
        const id = body.readUInt32LE(0);
        const checkpoint = this.checkpoints.get(id);
        if (!checkpoint) {
          return buildResponse(cmd, reqId, Buffer.alloc(0), 0x01); // OBJECT_MISSING, as the specification says
        }
        const expressionLength = body[4] ?? 0;
        if (!conditionParses(body.subarray(5, 5 + expressionLength).toString("latin1"))) {
          return buildResponse(cmd, reqId, Buffer.alloc(0), 0x8f); // the monitor cannot parse the expression
        }
        checkpoint.hasCondition = true;
        checkpoint.condition = body.subarray(5, 5 + expressionLength).toString("latin1");
        return buildResponse(cmd, reqId);
      }
      case 0x01: { // mem get
        // VICE checks start > end, then the body length (a longer body is accepted), the memspace and the bank, in this order.
        const start = body.readUInt16LE(1);
        const end = body.readUInt16LE(3);
        if (start > end) {
          return buildResponse(cmd, reqId, Buffer.alloc(0), 0x81); // VICE rejects start > end with INVALID_PARAMETER.
        }
        if (body[5]! > 4) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x02);
        // The main CPU's memspace knows the banks of 0x82; the drive memspaces ignore the bank ID. Without the `banked` option all banks read one flat RAM.
        if (body[5] === 0 && !BANKS.some((bank) => bank.id === body.readUInt16LE(6))) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x81);
        if (body[5] === 0) this.memoryReads.push([start, end, body.readUInt16LE(6)]);
        const length = end - start + 1;
        const payload = Buffer.alloc(2 + length);
        payload.writeUInt16LE(length & 0xffff, 0); // Like VICE: a full 64 KB read reports ML = 0.
        for (let i = 0; i < length; i += 1) {
          payload[2 + i] = this.peek((start + i) & 0xffff, body[5] === 0 ? body.readUInt16LE(6) : 1);
        }
        this.applyHeartbeatOverlay(start, length, payload);
        this.applyJoyportOverlay(start, length, payload);
        return buildResponse(cmd, reqId, payload);
      }
      case 0x02: { // mem set
        // monitor_binary.c:1706-1726: start > end, body length (shorter than 8 + length is rejected, extra bytes are ignored), memspace, bank.
        const start = body.readUInt16LE(1);
        const end = body.readUInt16LE(3);
        if (start > end) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x81);
        if (body.length < 8 + (end - start + 1)) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x80);
        if (body[5]! > 4) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x02);
        if (body[5] === 0 && !BANKS.some((bank) => bank.id === body.readUInt16LE(6))) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x81);
        const payload = body.subarray(8, 8 + (end - start + 1));
        for (let i = 0; i < payload.length && start + i <= 0xffff; i += 1) {
          this.poke(start + i, payload[i]!, body[5] === 0 ? body.readUInt16LE(6) : 1);
        }
        if (start <= SCREEN_BASE && end >= SCREEN_BASE) {
          this.helloReady = false;
          this.heartbeat = null; // A client writing screen RAM has taken over; end any simulated run.
        }
        this.maybeStartAsmHeartbeat(start, end, payload);
        const KEYBOARD_NDX = 0x00c6; // This mock runs no real 6502 code, so simulate the KERNAL IRQ draining $00C6 shortly after each write.
        if (start <= KEYBOARD_NDX && end >= KEYBOARD_NDX) {
          setTimeout(() => { this.memory[KEYBOARD_NDX] = 0; }, 5).unref();
        }
        return buildResponse(cmd, reqId);
      }
      case 0x74: case 0xa3: { // keyboard matrix set, joystick set (VICE 3.11): accepted, no effect in the mock
        const invalid = cmd === 0x74 ? (body[2]! > 1 || (body[0] !== 0xff && (body[0]! > 7 || body[1]! > 7))) : (body[0]! < 1 || body[0]! > 2 || body.readUInt16LE(1) > 0x0fff);
        return buildResponse(cmd, reqId, Buffer.alloc(0), invalid ? 0x81 : 0);
      }
      case 0x72: { // keyboard feed (API version 2 only, as in VICE)
        if (apiVersion < 2) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x82);
        const len = body[0] ?? 0;
        // kbdbuf_feed uses strlen (kbdbuf.c:246-248): the text ends at the first 0x00
        let fed = body.subarray(1, 1 + len);
        const nul = fed.indexOf(0);
        if (nul >= 0) fed = fed.subarray(0, nul);
        this.keyboardFeeds.push(Buffer.from(fed));
        const text = fed.toString("ascii").toUpperCase();
        if (text.includes("RUN")) {
          this.renderHello();
        }
        return buildResponse(cmd, reqId);
      }
      case 0x31: { // registers get: memspace 0 is the main CPU, 1 to 4 the drives, anything else is invalid
        if (body.length < 1) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x80);
        if (body[0]! > 4) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x02);
        return buildResponse(cmd, reqId, this.encodeRegisterValues(body[0]!));
      }
      case 0x32: { // registers set
        if (body.length < 3) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x80);
        if (body[0]! > 4) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x02);
        const error = this.applyRegisterWrites(body);
        if (error !== 0) return buildResponse(cmd, reqId, Buffer.alloc(0), error);
        return buildResponse(0x31, reqId, this.encodeRegisterValues(body[0]!));
      }
      case 0x71: // step instructions: each step advances the PC by 3 bytes
      case 0x73: { // step return: advances the PC by 0x10 (the mock has no CPU, so it does not look for the RTS)
        if (cmd === 0x71 && body.length < 3) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x80);
        const advance = cmd === 0x71 ? 3 * body.readUInt16LE(1) : 0x10;
        const execute = () => {
          this.armedStep = null;
          this.setPc(this.steppedMemspace, this.registerValue(this.steppedMemspace, REG_PC) + advance);
          if (socket.destroyed) return;
          if (runsRoutine) this.running = false;
          else this.emitResumed(socket);
          this.emitStopped(socket);
        };
        // VICE acknowledges first, then sends Resumed, and Register Info and Stopped when the code has run.
        if (this.armedStep) clearTimeout(this.armedStep);
        this.armedStep = null;
        if (cmd === 0x71 && body.readUInt16LE(1) === 0) { // no instruction to count: the CPU runs on (monitor.c:2885)
          this.afterResponse = () => this.resumeCpu(socket);
          return buildResponse(cmd, reqId);
        }
        const callsRoutine = cmd === 0x73 || body[0] === 1;
        const runsRoutine = callsRoutine && this.routineMs !== undefined;
        const wait = runsRoutine ? this.routineMs : this.stepEventDelayMs;
        if (wait === undefined) this.afterResponse = execute;
        else this.armedStep = setTimeout(execute, wait);
        if (runsRoutine) this.afterResponse = () => { this.running = true; this.emitResumed(socket); };
        return buildResponse(cmd, reqId);
      }
      case 0x83: { // registers metadata
        if (body.length < 1) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x80);
        if (body[0]! > 4) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x02);
        return buildResponse(cmd, reqId, this.encodeRegisterMetadata(body[0]!));
      }
      case 0x84: { // display get (API version 2 only, as in VICE)
        if (apiVersion < 2) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x82);
        if (body.length < 2) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x80);
        if (body[1] !== 0) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x81); // only format 0 (indexed 8-bit) exists
        const payload = this.encodeDisplay();
        return buildResponse(cmd, reqId, payload);
      }
      case 0x51: { // resource get
        const nameLen = body[0] ?? 0;
        if (nameLen < 1) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x80);
        const name = body.subarray(1, 1 + nameLen).toString("utf8");
        const value = this.resources.get(this.resourceKey(name));
        if (value === undefined) {
          return buildResponse(cmd, reqId, Buffer.alloc(0), 0x01); // VICE: OBJECT_MISSING for an unknown resource.
        }
        if (typeof value === "number") {
          const buffer = Buffer.alloc(2 + 4);
          buffer[0] = 1;
          buffer[1] = 4;
          buffer.writeInt32LE(value, 2);
          return buildResponse(cmd, reqId, buffer);
        }
        const strBytes = Buffer.from(value, "utf8");
        if (strBytes.length > 255) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x01); // VICE: string longer than 255 bytes
        const buffer = Buffer.alloc(2 + strBytes.length);
        buffer[0] = 0;
        buffer[1] = strBytes.length & 0xff;
        strBytes.copy(buffer, 2);
        return buildResponse(cmd, reqId, buffer);
      }
      case 0x52: { // resource set, in the order of monitor_binary.c:970
        const type = body[0];
        const nameLen = body[1] ?? 0;
        const name = this.resourceKey(body.subarray(2, 2 + nameLen).toString("utf8"));
        const valueLen = body[2 + nameLen] ?? 0;
        if (nameLen < 1 || valueLen < 1) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x80);
        const valueBytes = body.subarray(3 + nameLen, 3 + nameLen + valueLen);
        if (type === 0) {
          // An unknown resource is OBJECT_MISSING through the string path. A string for an integer resource is parsed by strtol with base 0.
          if (!this.resources.has(name)) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x01);
          const text = valueBytes.toString("utf8");
          if (typeof this.resources.get(name) === "number") {
            const parsed = strtolBase0(text);
            if (parsed === null) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x8f);
            this.resources.set(name, parsed);
          } else if (name === "CartridgeFile") {
            if (!this.setCartridgeFile(text)) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x8f);
          } else {
            this.resources.set(name, text);
          }
        } else if (type === 1) {
          // Values of 1 and 2 bytes are zero-extended, 4 bytes are signed; other lengths are rejected before the resource is looked up.
          if (valueLen !== 1 && valueLen !== 2 && valueLen !== 4) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x80);
          // An unknown integer resource fails resources_set_int, which the monitor reports as CMD_FAILURE.
          if (!this.resources.has(name)) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x8f);
          // resources_set_int refuses a string resource (resources.c:557-567).
          if (typeof this.resources.get(name) === "string") return buildResponse(cmd, reqId, Buffer.alloc(0), 0x8f);
          const padded = Buffer.alloc(4);
          valueBytes.copy(padded);
          const value = padded.readInt32LE(0);
          // VICE rejects joyport device ids it does not have (JOYPORT_MAX_DEVICES is 44 in 3.10).
          if (/^JoyPort\dDevice$/.test(name) && (value < 0 || value >= 44)) {
            return buildResponse(cmd, reqId, Buffer.alloc(0), 0x8f);
          }
          this.resources.set(name, value);
        } else {
          return buildResponse(cmd, reqId, Buffer.alloc(0), 0x81);
        }
        return buildResponse(cmd, reqId);
      }
      case 0xA2: { // joyport set: like VICE, it only stores the I/O simulation device's output lines
        const port = body.readUInt16LE(0);
        const value = body.readUInt16LE(2);
        // mon_joyport_set_output (monitor.c:1406) checks the value before the port.
        if (value > 0xff) {
          return buildResponse(cmd, reqId, Buffer.alloc(0), 0x81);
        }
        if (port > 1) {
          return buildResponse(cmd, reqId, Buffer.alloc(0), 0x01);
        }
        this.joyportOutput[port] = (value & 0x1f) | 0xe0; // VICE 3.11 drives the five joystick lines only
        return buildResponse(cmd, reqId);
      }
      case 0xAA: // exit monitor: the response comes first, then the Resumed event
        this.afterResponse = () => this.resumeCpu(socket);
        return buildResponse(cmd, reqId);
      case 0xBB: // quit
        queueMicrotask(() => socket.destroy());
        return buildResponse(cmd, reqId);
      case 0x86: { // cpu history (VICE 3.10): u32 count, per item a length byte, registers, u64 cycle, instruction bytes
        if (body.length < 5) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x80);
        if (body[0]! > 4) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x02); // monitor_binary.c:1466: invalid memspace
        const requested = body.readUInt32LE(1) & 0xffff; // VICE 3.10 stores HC in a uint16_t (:1457, see MON-138)
        if (requested === 0) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x81); // :1473
        if (!this.cpuHistory) return buildResponse(cmd, reqId, Buffer.alloc(0), 0x8f); // :1604: a build without FEATURE_CPUMEMHISTORY
        const wanted = Math.min(requested, this.cpuHistory.length);
        const items = this.cpuHistory.slice(this.cpuHistory.length - wanted).map((entry, index) => {
          // monitor_binary.c:1531: every item has the 8 registers PC A X Y SP FL LIN CYC in the order of the register list; LIN and CYC are 0xffff.
          const registers = MAIN_CPU_REGISTERS.filter((meta) => ["A", "X", "Y", "PC", "SP", "FL", "LIN", "CYC"].includes(meta.name));
          const values: Record<string, number> = { A: entry.a ?? 0, X: entry.x ?? 0, Y: entry.y ?? 0, PC: entry.pc, SP: entry.sp ?? 0xff, FL: entry.flags ?? 0x20, LIN: 0xffff, CYC: 0xffff };
          const block = Buffer.alloc(2 + registers.length * 4);
          block.writeUInt16LE(registers.length, 0);
          registers.forEach((meta, at) => {
            block[2 + at * 4] = 3;
            block[3 + at * 4] = meta.id;
            block.writeUInt16LE(values[meta.name]!, 4 + at * 4);
          });
          const tail = Buffer.alloc(8 + 1 + 4);
          tail.writeBigUInt64LE(BigInt(entry.cycle ?? 1000 + index * 3), 0);
          tail[8] = 4;
          Buffer.from([...entry.bytes, 0, 0, 0].slice(0, 3)).copy(tail, 9);
          tail[12] = 0xff;
          const item = Buffer.concat([block, tail]);
          return Buffer.concat([Buffer.from([item.length]), item]);
        });
        const head = Buffer.alloc(4);
        head.writeUInt32LE(wanted, 0);
        return buildResponse(cmd, reqId, Buffer.concat([head, ...items]));
      }
      default:
        return buildResponse(cmd, reqId, Buffer.alloc(0), 0x83);
    }
  }

  /** `hit` is the CH byte: VICE sets it only in the event of a hit; Get, Set and List send 0 (monitor_binary.c:556, 597, 630). */
  private encodeCheckpoint(checkpoint: MockCheckpoint, hit = false): Buffer {
    const buffer = Buffer.alloc(23);
    buffer.writeUInt32LE(checkpoint.id, 0);
    buffer[4] = hit ? 1 : 0;
    buffer.writeUInt16LE(checkpoint.start & 0xffff, 5);
    buffer.writeUInt16LE(checkpoint.end & 0xffff, 7);
    buffer[9] = checkpoint.stopOnHit ? 1 : 0;
    buffer[10] = checkpoint.enabled ? 1 : 0;
    let mask = 0;
    if (checkpoint.load) mask |= 0x01;
    if (checkpoint.store) mask |= 0x02;
    if (checkpoint.execute) mask |= 0x04;
    buffer[11] = mask;
    buffer[12] = checkpoint.temporary ? 1 : 0;
    buffer.writeUInt32LE(checkpoint.hitCount >>> 0, 13);
    buffer.writeUInt32LE(checkpoint.ignoreCount >>> 0, 17);
    buffer[21] = checkpoint.hasCondition ? 1 : 0;
    buffer[22] = checkpoint.memspace & 0xff;
    return buffer;
  }

  /** Register Info body: every item has size 3 (ID and a 16-bit value), as VICE sends it. */
  private encodeRegisterValues(memspace = 0): Buffer {
    const list = this.registerList(memspace);
    const payload = Buffer.alloc(2 + list.length * 4);
    payload.writeUInt16LE(list.length, 0);
    list.forEach((meta, index) => {
      const at = 2 + index * 4;
      payload[at] = 3;
      payload[at + 1] = meta.id;
      payload.writeUInt16LE(this.registerValue(memspace, meta.id) & 0xffff, at + 2);
    });
    return payload;
  }

  private encodeRegisterMetadata(memspace = 0): Buffer {
    const entries: Buffer[] = [];
    for (const meta of this.registerList(memspace)) {
      const nameBytes = Buffer.from(meta.name, "utf8");
      const entry = Buffer.alloc(4 + nameBytes.length);
      entry[0] = 3 + nameBytes.length;
      entry[1] = meta.id;
      entry[2] = meta.bits;
      entry[3] = nameBytes.length;
      nameBytes.copy(entry, 4);
      entries.push(entry);
    }
    const count = Buffer.alloc(2);
    count.writeUInt16LE(entries.length, 0);
    return Buffer.concat([count, ...entries]);
  }

  /**
   * Display Get on a PAL x64sc 3.10: 504 x 312 indexed pixels. The border colour ($D020) fills the displayed area and the
   * background colour ($D021) the 320 x 200 rectangle; screen characters are not drawn (the mock has no character ROM).
   */
  private encodeDisplay(): Buffer {
    const pixels = Buffer.alloc(DISPLAY_W * DISPLAY_H);
    const border = this.peek(0xd020, 3) & 0x0f;
    const background = this.peek(0xd021, 3) & 0x0f;
    const fill = (rect: { x: number; y: number; w: number; h: number }, color: number) => {
      for (let y = rect.y; y < rect.y + rect.h; y += 1) pixels.fill(color, y * DISPLAY_W + rect.x, y * DISPLAY_W + rect.x + rect.w);
    };
    fill(DISPLAY_AREA, border);
    fill(DISPLAY_BG, background);
    const header = Buffer.alloc(17);
    header.writeUInt32LE(13, 0); // FL: the fields DW to BP
    header.writeUInt16LE(DISPLAY_W, 4);
    header.writeUInt16LE(DISPLAY_H, 6);
    header.writeUInt16LE(136, 8); // XO
    header.writeUInt16LE(51, 10); // YO
    header.writeUInt16LE(320, 12); // IW
    header.writeUInt16LE(200, 14); // IH
    header[16] = 8;
    const pixelLength = Buffer.alloc(4);
    pixelLength.writeUInt32LE(pixels.length, 0);
    return Buffer.concat([header, pixelLength, pixels]);
  }

  /** Applies the items of a Registers Set body; returns the error code (0 on success). Items before a failing one stay applied. */
  private applyRegisterWrites(body: Buffer): number {
    const memspace = body[0]!;
    const count = body.readUInt16LE(1);
    if (body.length < 3 + 4 * count) return 0x80;
    let offset = 3;
    for (let index = 0; index < count; index += 1) {
      const entrySize = body[offset] ?? 0;
      if (entrySize < 3 || offset + entrySize + 1 > body.length) return 0x80;
      const id = body[offset + 1] ?? 0;
      const meta = this.registerList(memspace).find((m) => m.id === id);
      if (!meta || !meta.settable) return 0x01; // unknown register ID
      const value = body.readUInt16LE(offset + 2);
      // LIN and CYC are accepted but follow the raster and the clock, so a written value does not stay.
      if (id !== 0x35 && id !== 0x36) {
        const mask = meta.bits >= 16 ? 0xffff : (1 << meta.bits) - 1;
        if (memspace === 0) this.registerValues.set(id, value & mask);
        else this.driveRegisterValues.get(memspace)?.set(id, value & mask);
      }
      offset += entrySize + 1;
    }
    return 0;
  }

  /** A machine reset keeps the monitor's checkpoints, as VICE does. */
  private resetState(keepCheckpoints = false, powerCycle = false): void {
    this.jammed = false;
    if (powerCycle) {
      // mem_powerup -> ram_init with the 3.10 defaults (ram.c:50-52): 128 bytes of $FF, then 128 of $00, repeating
      for (let offset = 0; offset < this.memory.length; offset += 1) this.memory[offset] = ((offset >> 7) & 1) === 0 ? 0xff : 0x00;
    } else {
      // A CPU reset keeps RAM; the KERNAL's RAMTAS clears $0002-$0101 and $0200-$03FF
      this.memory.fill(0, 0x0002, 0x0102);
      this.memory.fill(0, 0x0200, 0x0400);
    }
    this.initBasic();
    this.helloReady = false;
    this.heartbeat = null;
    if (!keepCheckpoints) {
      this.checkpoints.clear();
      this.nextCheckpointId = 1;
    }
    this.registerValues.clear();
    for (const meta of MAIN_CPU_REGISTERS) {
      this.registerValues.set(meta.id, 0);
    }
    this.driveRegisterValues = new Map([1, 2, 3, 4].map((memspace) => [memspace, new Map(DRIVE_CPU_REGISTERS.map((meta) => [meta.id, 0]))]));
    this.joyportOutput = [0xff, 0xff];
  }

  /** The screen shows READY. and the BASIC pointers are initialised, as when the KERNAL has booted. */
  private initBasic(): void {
    // Fill screen with spaces and READY.
    this.memory.fill(0x20, SCREEN_BASE, SCREEN_BASE + SCREEN_SIZE);
    const ready = asciiToScreenCodes("READY.");
    ready.copy(Buffer.from(this.memory.buffer, SCREEN_BASE, ready.length));
    // BASIC zero-page pointers, so waitForBasicReady() succeeds on an all-zero machine.
    //   $002B-$002C  TXTTAB  = $0801  (start of BASIC text)
    //   $002D-$002E  VARTAB  = $0803  (start of variables)
    //   $002F-$0030  ARYTAB  = $0803  (start of arrays)
    //   $0031-$0032  STREND  = $0803  (end of BASIC storage)
    this.memory[0] = 0x2f; this.memory[1] = 0x37; // CPU port: data direction and default memory configuration
    this.poke(0xd020, 0xfe, 3); this.poke(0xd021, 0xf6, 3); // border light blue, background blue, as after a KERNAL reset
    this.memory[0x2B] = 0x01; this.memory[0x2C] = 0x08;
    this.memory[0x2D] = 0x03; this.memory[0x2E] = 0x08;
    this.memory[0x2F] = 0x03; this.memory[0x30] = 0x08;
    this.memory[0x31] = 0x03; this.memory[0x32] = 0x08;
  }

  /** A reset with a boot time: blank screen and zero pointers until the CPU has run bootMs. */
  private startBoot(): void {
    this.memory.fill(0x20, SCREEN_BASE, SCREEN_BASE + SCREEN_SIZE);
    this.memory.fill(0, 0x2B, 0x33);
    this.bootRemainingMs = this.bootMs;
    this.bootTick = Date.now();
  }

  /** VICE matches resource names case-insensitively; returns the canonical spelling when the resource exists. */
  private resourceKey(name: string): string {
    const lower = name.toLowerCase();
    for (const key of this.resources.keys()) {
      if (key.toLowerCase() === lower) return key;
    }
    return name;
  }

  // Resources survive a machine reset in VICE. Only resources that exist in
  // VICE 3.10 are known; others fail the way VICE fails (see below).
  private resetResources(): void {
    this.resources = new Map<string, number | string>([
      ["SidEngine", 1],
      ["JoyPort1Device", 1],
      ["JoyPort2Device", 1],
      ["Drive8Type", 1542], // DRIVE_TYPE_1541II, the x64sc 3.10 default (c64drive.c:44-49)
      ["Drive9Type", 0],
      ["Drive10Type", 0],
      ["Drive11Type", 0],
      ["VICIIDoubleSize", 0],
      ["VICIIBorderMode", 0],
      ["VICIIFullscreen", 0],
      ["SoundVolume", 100],
      ["SidModel", 0],
      ["MachineVideoStandard", 1],
      ["REU", 0],
      ["REUsize", 512],
      ["SidStereo", 0],
      ["Sid2AddressStart", 56832],
      ["Sid3AddressStart", 57088],
      ["Sid4AddressStart", 57216],
      ["Sid5AddressStart", 56960],
      ["Sid6AddressStart", 57152],
      ["Sid7AddressStart", 56896],
      ["Sid8AddressStart", 57280],
      ["Sid9AddressStart", 57312],
      ["Sid10AddressStart", 57344],
      ["JAMAction", 1],
      ["KernalName", "kernal-901227-03.bin"],
      ["CartridgeFile", ""],
    ]);
  }

  /** For tests: the image of the attached cartridge, or null. */
  attachedCartridge: Buffer | null = null;

  /**
   * set_cartridge_file (c64cart.c:543): the current name again does nothing, and the name of a missing file only clears the
   * resource. Otherwise the old cartridge is detached with a power cycle, also when the new image holds no ROM and fails.
   */
  private setCartridgeFile(file: string): boolean {
    if (this.resources.get("CartridgeFile") === file) return true;
    const image = fs.existsSync(file) ? fs.readFileSync(file) : null;
    this.resources.set("CartridgeFile", image ? file : "");
    if (!image) return true;
    this.attachedCartridge = image.length > 0x40 ? image : null;
    this.resetState(true, true);
    if (this.attachedCartridge) this.memory.fill(0x20, SCREEN_BASE, SCREEN_BASE + SCREEN_SIZE); // the cartridge runs, not BASIC
    return this.attachedCartridge !== null;
  }

  /** For tests: removes a resource, as a VICE build that lacks it. */
  removeResource(name: string): void {
    this.resources.delete(this.resourceKey(name));
  }

  /** Images attached with autostart, and drive CPU resets, as observed by tests. */
  readonly autostarts: Array<{ filename: string; run: boolean; fileIndex: number }> = [];
  readonly driveResets: number[] = [];

  /** Lines a joyport device drives, as CIA1 sees them (active low); only the I/O simulation device (37) is modelled. */
  joyportLines(port: 1 | 2): number {
    return this.resources.get(`JoyPort${port}Device`) === 37 ? this.joyportOutput[port - 1]! : 0xff;
  }

  // CIA1 port A ($DC00) reads joyport 2 and port B ($DC01) joyport 1, ANDed with the keyboard lines.
  private applyJoyportOverlay(start: number, length: number, payload: Buffer): void {
    for (const [address, port] of [[0xdc00, 2], [0xdc01, 1]] as const) {
      if (address >= start && address < start + length) {
        payload[2 + address - start] = 0xff & this.joyportLines(port);
      }
    }
  }

  // What VICE's autoload leaves on screen after its power cycle: the typed LOAD and READY.
  private renderAutoload(run: boolean): void {
    // The power cycle's KERNAL reset clears $0200-$03FF (RAMTAS).
    this.memory.fill(0x00, 0x0200, 0x0400);
    this.memory.fill(0x20, SCREEN_BASE, SCREEN_BASE + 1000);
    const lines = ['LOAD"*",8,1', "", "SEARCHING FOR *", "LOADING", "READY.", ...(run ? ["RUN"] : [])];
    lines.forEach((line, row) => {
      const codes = asciiToScreenCodes(line);
      codes.copy(Buffer.from(this.memory.buffer, SCREEN_BASE + row * 40, codes.length));
    });
  }

  private renderHello(): void {
    if (this.helloReady) return;
    const row = 10;
    const offset = SCREEN_BASE + row * 40;
    const hello = asciiToScreenCodes("HELLO");
    hello.copy(Buffer.from(this.memory.buffer, offset, hello.length));
    this.helloReady = true;
  }

  private maybeStartAsmHeartbeat(start: number, end: number, payload: Buffer): void { // upload_run_asm enters via a typed SYS in the keyboard buffer; this mock runs no 6502 code, so record a time-computed "alive" window (a descriptor, never a background timer, so nothing leaks into a shared-server test).
    if (start > KEYBOARD_BUFFER || end < KEYBOARD_BUFFER) return; // Only a write covering the KERNAL keyboard buffer can be a typed SYS trigger.
    if (!SYS_COMMAND_PATTERN.test(payload.toString("ascii"))) return;
    this.heartbeat = { startedAt: Date.now(), baseValue: this.memory[SCREEN_BASE]! };
  }

  private applyHeartbeatOverlay(start: number, length: number, payload: Buffer): void { // Overlay a synthetic, time-advancing byte at the screen base while a SYS "alive" window is open: a pure function of elapsed time applied only to the response, so stored memory never mutates on its own.
    const heartbeat = this.heartbeat;
    if (!heartbeat) return;
    const elapsed = Date.now() - heartbeat.startedAt;
    if (elapsed < 0 || elapsed >= HEARTBEAT_DURATION_MS) return;
    const offset = SCREEN_BASE - start;
    if (offset < 0 || offset >= length) return;
    const ticks = Math.floor(elapsed / HEARTBEAT_GRANULARITY_MS);
    payload[2 + offset] = (heartbeat.baseValue + ticks) & 0xff;
  }
}

export async function startViceMockServer(options?: ViceMockServerOptions): Promise<ViceMockServer & { port: number }> {
  const server = new ViceMockServer(options);
  const { port } = await server.start();
  return Object.assign(server, { port });
}
