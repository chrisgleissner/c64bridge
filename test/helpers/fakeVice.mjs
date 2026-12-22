// A VICE monitor in memory with the rules of monitor_binary.c that a run through many frames depends on: commands wait
// in a queue, the CPU runs from an exit to the next checkpoint, and at the start of a video frame it stops only when a
// command waits. Each stop sends the registers and the stopped event.

const LINES = [0, 20, 60, 100, 140, 180, 220, 260, 300];
const REGISTERS = [{ id: 3, name: "PC" }, { id: 4, name: "SP" }, { id: 53, name: "LIN" }];
export const FRAME_CYCLES = 312 * 63;

/**
 * The program: `tick` runs on line 100 of each video frame (or of those that `ticksIn(frame)` names) and counts at $FB.
 * `brk` and `jam` name the {frame, line} at which it crashes; `handlerAt` one at which $FE66 runs without a BRK.
 */
export function fakeVice({ holdsBatch = true, brk, jam, handlerAt, ticksIn = () => true, tick = 0x0900, standard = 1, history = true, redraw = 1, skipFrameAt, onStop } = {}) {
  const memory = new Uint8Array(65536);
  memory.set([0x20, 0x15, 0xfd], 0xfe66);
  memory.set([0x02], 0x0a00);
  const queue = [];
  const checkpoints = new Map();
  const resources = new Map([["MachineVideoStandard", standard], ["JoyPort1Device", 1], ["JoyPort2Device", 1], ...(redraw === null ? [] : [["RefreshOnBreak", redraw]])]);
  const conditions = new Map();
  let handler = () => {};
  let nextId = 1;
  let step = LINES.length + 3; // video frame 1, line 100
  let running = false;
  let scheduled = false;
  let crashed;
  const at = () => ({ frame: Math.floor(step / LINES.length), line: LINES[step % LINES.length] });
  const is = (place, { frame, line }) => place !== undefined && place.frame === frame && place.line === line;
  const state = () => {
    const here = at();
    if (crashed === "jam") return { pc: 0x0a00, sp: 0xf5, line: here.line };
    if (crashed === "brk") return { pc: 0xe5cd, sp: 0xf6, line: here.line };
    if (is(brk, here)) return { pc: 0xfe66, sp: 0xe0, line: here.line };
    if (is(handlerAt, here)) return { pc: 0xfe66, sp: 0xf0, line: here.line };
    if (is(jam, here)) return { pc: 0x0a00, sp: 0xf5, line: here.line };
    if (here.line === 100 && ticksIn(here.frame)) return { pc: tick, sp: 0xf4, line: here.line };
    // The main loop is never at the same address in two successive frames.
    return { pc: 0x0850 + (here.frame % 7) * 3, sp: 0xf6, line: here.line };
  };
  const enter = () => {
    const here = at();
    if (crashed === undefined && is(brk, here)) memory.set([0, 0, 0, 0x30, 0x12, 0x09], 0x01e1);
    const now = state();
    if (now.pc === tick) memory[0xfb] = (memory[0xfb] + 1) & 0xff;
  };
  const advance = () => {
    const here = at();
    if (is(brk, here)) { crashed = "brk"; memory.fill(0, 0x0100, 0x0200); memory.fill(0, 0x02, 0xfb); }
    if (is(jam, here)) crashed = "jam";
    step += 1;
    if (skipFrameAt !== undefined && at().frame === skipFrameAt) { step += LINES.length; skipFrameAt = undefined; }
    enter();
  };
  const hits = ({ pc, line }) => [...checkpoints].filter(([id, options]) => {
    if (options.enabled === false || pc < options.start || pc > options.end) return false;
    const condition = conditions.get(id);
    if (condition === undefined) return true;
    const [, operator, value] = /^RL (>=|<) \$([0-9A-F]+)$/.exec(condition);
    return operator === ">=" ? line >= parseInt(value, 16) : line < parseInt(value, 16);
  }).map(([id]) => id);
  const word = (value, length) => { const frame = Buffer.alloc(length); frame.writeUInt16LE(value, 12); return frame; };
  const stop = (hit) => {
    running = false;
    const now = state();
    for (const id of hit) handler(0x11, Buffer.from([id]));
    handler(0x31, Buffer.from(JSON.stringify([{ id: 3, value: now.pc }, { id: 4, value: now.sp }, { id: 53, value: now.line }])));
    handler(0x62, word(now.pc, 14));
    fake.stops += 1;
    onStop?.(fake);
  };
  const work = () => {
    scheduled = false;
    for (let budget = 400; budget > 0; budget -= 1) {
      if (!running) {
        const command = queue.shift();
        if (!command) return;
        command();
        continue;
      }
      advance();
      const hit = hits(state());
      if (hit.length > 0 && !(crashed === "jam" && hit.every((id) => checkpoints.get(id).start === 0xffff))) stop(hit);
      else if (at().line === 0 && queue.length > 0) stop([]);
    }
    // A CPU that nothing can stop runs on when the next command arrives.
    if (checkpoints.size > 0 || queue.length > 0) schedule();
  };
  const schedule = () => { if (!scheduled) { scheduled = true; setImmediate(work); } };
  const command = (fn) => new Promise((resolve, reject) => {
    fake.batches[fake.batches.length - 1].commands += 1;
    queue.push(() => { try { resolve(fn()); } catch (error) { reject(error); } });
    schedule();
  });
  const picture = () => {
    // Every video frame has its own picture: the number of the last complete frame in two pixels.
    const complete = at().frame - 1;
    const pixels = Buffer.alloc(504 * 312, complete % 16);
    pixels[16 * 504 + 104] = (complete >> 4) % 16;
    return { debugWidth: 504, debugHeight: 312, offsetX: 136, offsetY: 51, innerWidth: 320, innerHeight: 200, bitsPerPixel: 8, pixels };
  };
  const fake = {
    memory, resources, checkpoints, holdsBatch, stops: 0, batches: [{ commands: 0 }],
    get videoFrame() { return at().frame; },
    get cpuRunning() { return running; },
    setUnsolicitedHandler(fn) { handler = fn; },
    decodeCheckpoint: (frame) => ({ id: frame[0], hit: true }),
    decodeRegisters: (frame) => JSON.parse(frame.toString()),
    batch(fn) { fake.batches.push({ commands: 0 }); try { return fn(); } finally { fake.batches.push({ commands: 0 }); } },
    memGet: (start, end) => command(() => Buffer.from(memory.slice(start, end + 1))),
    memGetBank: (start, end) => command(() => Buffer.from(memory.slice(start, end + 1))),
    memSet: (start, bytes) => command(() => { memory.set(bytes, start); }),
    banksAvailable: () => command(() => [{ id: 1, name: "ram" }, { id: 3, name: "io" }]),
    registersAvailable: () => command(() => REGISTERS),
    registersGet: () => command(() => { const now = state(); return [{ id: 3, value: now.pc }, { id: 4, value: now.sp }, { id: 53, value: now.line }]; }),
    checkpointCreate: (options) => command(() => { const id = nextId++; checkpoints.set(id, { ...options }); return { id }; }),
    checkpointDelete: (id) => command(() => { checkpoints.delete(id); }),
    checkpointToggle: (id, enabled) => command(() => { checkpoints.get(id).enabled = enabled; }),
    checkpointSetCondition: (id, expression) => command(() => { conditions.set(id, expression); }),
    exitMonitor: () => command(() => { running = true; }),
    joyportSet: () => command(() => {}),
    keyboardFeed: () => command(() => {}),
    resourceGet: (name) => command(() => { if (!resources.has(name)) throw new Error("BM error 0x1"); return { type: "int", value: resources.get(name) }; }),
    resourceSet: (name, value) => command(() => { resources.set(name, value); }),
    displayGet: () => command(picture),
    undumpSnapshot: () => command(() => 0),
    cpuHistoryGet: () => command(() => { if (!history) throw new Error("BM error 0x83"); return [{ pc: state().pc, cycle: BigInt(at().frame * FRAME_CYCLES + at().line * 63) }]; }),
  };
  return fake;
}

