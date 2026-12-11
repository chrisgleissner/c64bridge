// Does a REST machine:reset keep the C64 RAM? (GDEV-556, data/gamedev/crash-record.md). Four 256-byte patterns are written to
// RAM at $4000, $9000, $C100 and $E000 (under the KERNAL ROM; the REST writes reach the RAM), read back to prove the writes
// landed, then machine:reset is sent and the same areas are read after the KERNAL has finished its start (the READY screen
// shows). The KERNAL start clears only $0002-$0101 and $0200-$03FF and the screen, so these areas are outside what it touches.

export const AREAS = [0x4000, 0x9000, 0xc100, 0xe000];
export const pattern = (addr) => Buffer.from(Array.from({ length: 256 }, (_, i) => (i * 7 + (addr >> 8) + 1) & 255));
/** Per area: how many of its 256 bytes still hold the pattern. */
export const survivors = (reads) => Object.fromEntries(AREAS.map((a, i) => [`$${a.toString(16)}`, reads[i].filter((b, k) => b === pattern(a)[k]).length]));

export default {
  assertions: ["A:GDEV-556"],
  targets: ["u64", "c64u"],
  description: "RAM contents across a REST machine:reset: four 256-byte patterns in RAM before, how many bytes hold after",
  timeoutMs: 120000,
  async run(ctx) {
    await ctx.reset();
    await ctx.sleep(4000);
    for (const a of AREAS) await ctx.writemem(a, [...pattern(a)]);
    const before = [];
    for (const a of AREAS) before.push([...(await ctx.readmem(a, 256))]);
    const pre = survivors(before);
    await ctx.reset();
    await ctx.sleep(5000);
    const after = [];
    for (const a of AREAS) after.push([...(await ctx.readmem(a, 256))]);
    const post = survivors(after);
    ctx.observe("survivors", { before: pre, after: post });
    ctx.check("precondition: the four patterns read back before the reset", Object.values(pre).every((n) => n === 256), JSON.stringify(pre));
    ctx.expect("survivors", "GDEV-556: the reset path does not call clear_ram; the four areas keep all 256 bytes");
    ctx.check("machine:reset keeps the RAM at $4000, $9000, $C100 and $E000 (all 256 bytes of each pattern still there)", Object.values(post).every((n) => n === 256), JSON.stringify(post), "GDEV-556");
  },
};
