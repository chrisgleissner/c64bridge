// Does a REST machine:reset keep the C64 RAM? (GDEV-790, data/gamedev/crash-record.md). Four 256-byte patterns are written to
// RAM at $2000, $4000, $9000 and $C100, read back to prove the writes
// landed, then machine:reset is sent and the same areas are read after the KERNAL has finished its start (the READY screen
// shows). The KERNAL start clears only $0002-$0101 and $0200-$03FF and the screen, so these areas are outside what it touches.

export const AREAS = [0x2000, 0x4000, 0x9000, 0xc100];
export const pattern = (addr) => Buffer.from(Array.from({ length: 256 }, (_, i) => (i * 7 + (addr >> 8) + 1) & 255));
/** Per area: how many of its 256 bytes still hold the pattern. */
export const survivors = (reads) => Object.fromEntries(AREAS.map((a, i) => [`$${a.toString(16)}`, reads[i].filter((b, k) => b === pattern(a)[k]).length]));

/** The KERNAL start clears $0200-$03FF (RAMTAS), so a marker in the tape buffer shows that the reset ran. */
export const MARKER = { addr: 0x0340, bytes: Array(16).fill(0xa5) };
/** The reset ran (the marker is gone: all 16 bytes read 0) and every area kept all 256 bytes. */
export const resetRan = (markerAfter) => markerAfter.length === 16 && markerAfter.every((b) => b === 0);
export const keptAll = (post) => Object.values(post).length === AREAS.length && Object.values(post).every((n) => n === 256);

export default {
  assertions: ["A:GDEV-790"],
  targets: ["u64", "c64u"],
  description: "RAM contents across a REST machine:reset: four 256-byte patterns in RAM before, how many bytes hold after",
  timeoutMs: 120000,
  async run(ctx) {
    await ctx.reset();
    await ctx.sleep(4000);
    for (const a of AREAS) await ctx.writemem(a, [...pattern(a)]);
    await ctx.writemem(MARKER.addr, MARKER.bytes);
    const before = [];
    for (const a of AREAS) before.push([...(await ctx.readmem(a, 256))]);
    const pre = survivors(before);
    const markerBefore = [...(await ctx.readmem(MARKER.addr, 16))];
    await ctx.reset();
    await ctx.sleep(5000);
    const after = [];
    for (const a of AREAS) after.push([...(await ctx.readmem(a, 256))]);
    const post = survivors(after);
    const markerAfter = [...(await ctx.readmem(MARKER.addr, 16))];
    ctx.observe("survivors", { before: pre, after: post, markerBefore, markerAfter });
    ctx.check("precondition: the four patterns read back before the reset", keptAll(pre) && markerBefore.every((b) => b === 0xa5), JSON.stringify({ pre, markerBefore }));
    ctx.check("precondition: the reset ran, the marker at $0340 that the KERNAL start clears (RAMTAS) is gone", resetRan(markerAfter), JSON.stringify(markerAfter));
    ctx.expect("survivors", "GDEV-790: the reset path does not call clear_ram; the four areas keep all 256 bytes");
    ctx.check("machine:reset keeps the RAM at $2000, $4000, $9000 and $C100 (all 256 bytes of each pattern still there)", keptAll(post), JSON.stringify(post), "GDEV-790");
  },
};
