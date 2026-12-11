// UCI network target (target 3) commands against a host peer: the command table of data/ultimate/uci.md, READ_SOCKET sizes
// and reply blocks, the handle after a close, empty reads, the cost of a blocking READ in frames, (the pushed READ is uci-network-pushed-read) once
// per frame, OPEN_TCP that blocks, the number of sockets and of UDP sockets, and what a C64 reset closes.
// Build-dependent statements are decided by the git_commit_hash of /v1/info (netBuilds.mjs).
import dgram from "node:dgram";
import net from "node:net";
import os from "node:os";
import dns from "node:dns";
import { execFileSync } from "node:child_process";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { ascii, FRAMES_50, parseSlot, uciProgram, UCI_ABORT_DONE, UCI_RECOVER } from "../uci-asm.mjs";
import { buildFeatures, featureState, socketLimit, udpPoolSize } from "../netBuilds.mjs";
import { patch, pause } from "./uci-network-limits.mjs";

/** Command codes of target 3 (network) that exist in 3.15a or master; the scan for further commands skips them. */
export const KNOWN_CODES = Object.freeze([0x01, 0x02, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x10, 0x11, 0x17, 0x18, 0x19]);

/** Codes 0 to 63 that no network command uses, in groups of at most 24 (one program each). */
export function scanGroups(size = 24, limit = 0x40) {
  const codes = Array.from({ length: limit }, (_, i) => i).filter((c) => !KNOWN_CODES.includes(c));
  const groups = [];
  for (let i = 0; i < codes.length; i += size) groups.push(codes.slice(i, i + size));
  return groups;
}

/** Whether the stream payload after the 2-byte count equals (offset + i) mod 256 for the bytes the slot kept. */
export function streamPayloadMatches(respHex, offset, count) {
  const data = Buffer.from(respHex, "hex");
  if (data.length < 2 || data.readUInt16LE(0) !== count) return false;
  return [...data.subarray(2)].every((b, i) => b === ((offset + i) & 255));
}

/** Jiffy ($A2) differences over a READ: the clock increments once per KERNAL interrupt, one per frame. */
export function jiffyDeltas(before, after) {
  return before.map((b, i) => (after[i] - b + 256) & 255);
}

/**
 * Frames a READ on an empty socket takes: a wait of 40 ms (3.15a, C64U 1.2.1) crosses 2 or 3 frame starts at 50 or 60 Hz
 * (40 / 19.95 = 2.0 and 40 / 16.7 = 2.4), so every sample is 2 or 3 and a run over several phases has both; a build
 * that answers at once crosses 0 or 1.
 */
export function framesOk(deltas, waits) {
  const allowed = waits ? [2, 3] : [0, 1];
  return deltas.length >= 10 && deltas.every((d) => allowed.includes(d));
}

/**
 * Milliseconds a READ on an empty socket takes, timed on the C64: a build that waits sleeps 40 ms in 5 ms ticks (200 Hz),
 * so it answers 35 to 45 ms after the command, plus the cost of the command itself (2.1 to 3.1 ms on master, which answers at once);
 * a build that answers at once needs only the command itself, at most 5 ms.
 */
export function readWaitOk(ms, waits) {
  if (waits === null || !Number.isFinite(ms)) return false;
  return waits ? ms >= 35 && ms <= 48 : ms >= 0 && ms <= 5;
}

/** UDP pool check: at least one and at most `pool` sockets (and fewer than 16) open, the next open fails, every close succeeds. */
export function udpPoolOk({ pool, opened, failedStatus, badClose }) {
  return pool !== null && opened >= 1 && opened <= pool && opened < 16 && !failedStatus.startsWith("00") && badClose === 0;
}

/**
 * TCP socket limit check: fewer than `limit` sockets open (the listeners of the services hold netconns; the exact count is
 * observed, not derived), the next open answers 85, the host saw every connection, and the program closed them all.
 */
export function socketLimitOk({ limit, done, opened, failedStatus, hostConnections, badClose, allClosed }) {
  return limit !== null && done === true && opened >= 1 && opened < limit && failedStatus === "85,ERROR OPENING SOCKET" && hostConnections === opened && badClose === 0 && allClosed === true;
}

/** OPEN_TCP to an address that does not answer: the status arrives only after lwIP gave up, at least its first 3 s retransmission timeout. */
export function openBlocks(ms, status) {
  return ms >= 3000 && /^11,ERROR ON CONNECT: \d+$/.test(status);
}

/**
 * Open-loop program body: opens sockets with `openCmd` until an open fails or `max` is reached (slot i at $4000 + 128 i,
 * handles at $C900, count at $C801, first failed status in slot count), then with `closeAll` closes every handle (status
 * not OK counted at $C803).
 */
export function openLoop(openCmd, { max, closeAll, waitFrames = 0 }) {
  const bytes = (b) => b.map((x) => `$${x.toString(16)}`).join(", ");
  return ` lda #0
 sta $c800
 sta $c803
ol: lda #<ocmd
 sta cmdptr
 lda #>ocmd
 sta cmdptr+1
 lda #${openCmd.length}
 sta cmdlen
 lda #0
 sta cmdlen+1
 sta outp
 lda $c800
 lsr
 ror outp
 clc
 adc #$40
 sta outp+1
 jsr uci
 ldy #80
 lda (outp),y
 cmp #$30
 bne odone
 iny
 lda (outp),y
 cmp #$30
 bne odone
 ldy #16
 lda (outp),y
 ldx $c800
 sta $c900,x
 inc $c800
 lda $c800
 cmp #${max}
 bne ol
odone: lda $c800
 sta $c801
${waitFrames ? FRAMES_50.replace("#50", `#${waitFrames}`).replaceAll("fw1", "owa").replaceAll("fw2", "owb") : ""}
${closeAll ? ` lda #0
 sta $c802
cl: ldx $c802
 cpx $c801
 beq cdone
 lda $c900,x
 sta cc+2
 lda #<cc
 sta cmdptr
 lda #>cc
 sta cmdptr+1
 lda #3
 sta cmdlen
 lda #0
 sta cmdlen+1
 sta outp
 lda #$58
 sta outp+1
 jsr uci
 ldy #80
 lda (outp),y
 cmp #$30
 bne cbad
 iny
 lda (outp),y
 cmp #$30
 beq cnext
cbad: inc $c803
cnext: inc $c802
 jmp cl
cdone:` : ""}
 jmp pend
ocmd: .byte ${bytes(openCmd)}
cc: .byte $03, $09, $00
pend:`;
}

function localAddressFor(host) {
  const m = / src (\d+\.\d+\.\d+\.\d+)/.exec(execFileSync("ip", ["route", "get", host], { encoding: "utf8" }));
  if (!m) throw new Error(`no source address towards ${host}`);
  return m[1];
}

const listen = (server, host) => new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, host, resolve); });

export default {
  assertions: ["A:UCI-130", "A:UCI-132", "A:UCI-134", "A:UCI-137", "A:UCI-139", "A:UCI-140", "A:UCI-141", "A:UCI-145", "A:UCI-146", "A:UCI-147", "A:UCI-148", "A:UCI-157", "A:UCI-261", "A:UCI-158", "A:UCI-163", "A:NET-021", "A:NET-053", "A:NET-150", "A:NET-151", "A:NET-155", "A:NET-159", "A:UCI-143", "A:UCI-242", "A:UCI-245", "A:UCI-247"],
  targets: ["u64", "c64u", "u2"],
  description: "UCI network target: commands and statuses, READ sizes and blocks, empty reads, frames per blocking READ, blocking OPEN_TCP, socket and UDP limits, sockets closed at reset",
  timeoutMs: 600000,
  async run(ctx) {
    const device = HOSTS[ctx.target];
    const hostIp = localAddressFor(device);
    const features = buildFeatures(ctx.info?.git_commit_hash);
    ctx.observe("build", { hash: ctx.info?.git_commit_hash, features: Object.fromEntries(Object.entries(features).map(([k, v]) => [k, featureState(v)])) });
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    const mode = ctx.target === "u2" ? ((await ctx.readmem(0x02a6, 1))[0] === 0 ? "NTSC" : "PAL") : await ctx.configGet("U64 Specific Settings", "System Mode");
    const run = async (cmds, opts = {}) => {
      await ctx.runPrg(uciProgram(cmds, { stub: BASIC_STUB, ...opts }));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: opts.timeoutMs ?? 40000 });
      const data = await ctx.readmem(0xc000, Math.max(cmds.length, 1) * 128);
      return cmds.map((_, i) => parseSlot(data.subarray(i * 128, (i + 1) * 128)));
    };
    const alive = async () => (await ctx.rest("GET", "/v1/info", { timeoutMs: 5000 })).status === 200;
    ctx.check("device answers before the case", await alive(), "no /v1/info");

    // Static commands: counts, addresses, bad parameters, unknown codes.
    const info = ctx.info ?? {};
    const staticCmds = [
      { bytes: [3, 2], after: " lda $c010\n sta cmd3+2" },
      { bytes: [3, 4, 0] },
      { bytes: [3, 5, 0] },
      { bytes: [3, 5, 0] },
      { bytes: [3, 5] },
      { bytes: [3, 6, 0] },
      { bytes: [3, 0x0b] },
      { bytes: [3, 3, 0] },
      { bytes: [3, 0x0a, 0, 0, 0, 0, 0x30] },
      { bytes: [3, 0x0a, 0x50, 0, 0, 0] },
      { bytes: [3, 4, 1] },
      { bytes: [3, 5, 1] },
    ];
    // The closed firmware of the C64U gets no probe whose answer on that build is unknown: a short SET_IPADDR, code 0B,
    // OPEN_UDP_LOCAL probes (indexes 5, 6, 8, 9). The same applies to the code scan below.
    const probeRisky = ctx.target !== "c64u";
    const sendIdx = staticCmds.map((_, i) => i).filter((i) => probeRisky || ![5, 6, 8, 9].includes(i));
    const sent = await run(sendIdx.map((i) => staticCmds[i]));
    const st = staticCmds.map(() => ({ status: null, respHex: "", respCount: 0 }));
    sendIdx.forEach((i, k) => { st[i] = sent[k]; });
    const mac = String(info.ethernet_mac ?? "").toLowerCase().replaceAll(":", "");
    const ipBytes = st[2].respHex.slice(0, 8);
    const ipText = [0, 2, 4, 6].map((i) => parseInt(ipBytes.slice(i, i + 2), 16)).join(".");
    const count = parseInt(st[0].respHex.slice(0, 2), 16);
    ctx.observe("static", { count, mac: st[1].respHex, ip: st[2].respHex, indexAtCount: st[3].status, shortGetIp: st[4].status, shortSetIp: st[5].status, code0b: st[6].status, code03: st[7].status });
    ctx.check("GET_INTERFACE_COUNT answers one byte, at least 1", st[0].status === "00,OK" && st[0].respCount === 1 && count >= 1, JSON.stringify(st[0]), "UCI-132");
    const ipOf = (slot) => [0, 2, 4, 6].map((i) => parseInt(slot.respHex.slice(i, i + 2), 16)).join(".");
    const macs = [info.ethernet_mac, info.wifi_mac].filter(Boolean).map((m) => String(m).toLowerCase().replaceAll(":", ""));
    const ifaces = [{ mac: st[1].respHex, ip: ipText, ok: st[2].status === "00,OK" && st[2].respCount === 12 }, { mac: st[10].respHex, ip: st[11].status === "00,OK" ? ipOf(st[11]) : null, ok: st[11].status === "00,OK" && st[11].respCount === 12 }];
    ctx.observe("interfaces", { count, ifaces, device, macs });
    ctx.check("GET_NETADDR answers the 6-byte MAC of an interface of /v1/info and GET_IPADDR 12 bytes for it, whose first four are the address of the device; interface 0 answers the MAC of the wired interface", st[1].status === "00,OK" && st[1].respHex === mac && ifaces.some((f, i) => i < count && f.ok && f.ip === device && macs.includes(f.mac)), JSON.stringify({ ifaces, count, mac, macs, device }), "UCI-134");
    ctx.check("an interface index equal to the count answers 82,PARAMETER(S) OUT OF RANGE; a GET_IPADDR without index and a SET_IPADDR shorter than 15 bytes answer 81,INVALID PARAMS", st[3].status === "82,PARAMETER(S) OUT OF RANGE" && st[4].status === "81,INVALID PARAMS" && (!probeRisky || st[5].status === "81,INVALID PARAMS"), JSON.stringify([st[3].status, st[4].status, st[5].status]), "UCI-134");
    const udpLocal = featureState(features.udpLocal);
    const expectProbe = udpLocal === "fixed" ? { probe: "82,PARAMETER(S) OUT OF RANGE", emptyHost: "81,INVALID PARAMS" } : udpLocal === "defect" ? { probe: "21,UNKNOWN COMMAND", emptyHost: "21,UNKNOWN COMMAND" } : null;
    if (probeRisky) {
      ctx.observe("udpLocalProbe", { state: udpLocal, probe: st[8].status, emptyHost: st[9].status });
      ctx.check(`the probe 03 0A 00 00 00 00 30 answers ${expectProbe?.probe ?? "(build unknown)"} and 03 0A with an empty host ${expectProbe?.emptyHost ?? ""}: OPEN_UDP_LOCAL ${udpLocal === "fixed" ? "exists" : "does not exist"} on this build`, expectProbe !== null && st[8].status === expectProbe.probe && st[9].status === expectProbe.emptyHost, JSON.stringify({ udpLocal, probe: st[8].status, emptyHost: st[9].status, hash: info.git_commit_hash }), udpLocal === "fixed" ? ["UCI-245", "UCI-247"] : ["UCI-247"]);
      if (udpLocal !== "fixed") ctx.notApplicable("UCI-245", "the probe answers 82 only where the command exists (master since 2026-12-04); the 21 observed here is recorded (udpLocalProbe)");
    } else ctx.notApplicable(["UCI-245", "UCI-247"], "not probed on the C64U 1.2.1: the answer of the closed firmware to an unknown command is not known to be harmless");
    ctx.check("interface 0 has an IP that is not 0.0.0.0", ipText !== "0.0.0.0", ipText, "UCI-141");
    if (probeRisky) ctx.check("command 0B (not decimal 11) answers 21,UNKNOWN COMMAND, and the decimal reading of READ and WRITE (10, 11 = 0A, 0B) is not the data command", st[6].status === "21,UNKNOWN COMMAND", st[6].status, "UCI-130");
    else ctx.notApplicable("UCI-130", "code 0B is not sent to the C64U 1.2.1 (closed firmware)");

    if (probeRisky) {
      const scan = [];
      for (const group of scanGroups()) {
        const rows = await run(group.map((c) => [3, c]));
        group.forEach((c, i) => scan.push({ code: c, status: rows[i].status }));
      }
      const odd = scan.filter((s) => s.status !== "21,UNKNOWN COMMAND");
      ctx.observe("codeScan", { scanned: scan.length, answeredOtherwise: odd });
      ctx.check("every network command code from 00 to 3F that is not in the command table answers 21,UNKNOWN COMMAND, so there is no listen, accept or name-lookup command", odd.length === 0 && scan.length === 0x40 - KNOWN_CODES.length, JSON.stringify(odd), ["UCI-158", "UCI-140"]);
    } else ctx.notApplicable("UCI-158", "the code scan is not sent to the C64U 1.2.1 (closed firmware)");

    // Peer servers.
    const sockets = new Set();
    const track = (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); s.on("error", () => {}); };
    const dataConn = [];
    const dataServer = net.createServer((s) => {
      track(s);
      const c = { received: 0, closed: false };
      dataConn.push(c);
      s.on("data", (d) => { c.received += d.length; });
      s.on("close", () => { c.closed = true; });
      const payload = Buffer.alloc(4000);
      for (let i = 0; i < payload.length; i++) payload[i] = i & 255;
      s.write(payload);
    });
    const holdConn = [];
    const holdServer = net.createServer((s) => { track(s); const c = { closed: false }; holdConn.push(c); s.on("close", () => { c.closed = true; }); });
    const closeServer = net.createServer((s) => { track(s); s.end(); });
    const udp = dgram.createSocket("udp4");
    await new Promise((resolve) => udp.bind(0, hostIp, resolve));
    try {
      await listen(dataServer, hostIp); await listen(holdServer, hostIp); await listen(closeServer, hostIp);
      const open = (port, host = hostIp) => [3, 7, port & 255, port >> 8, ...ascii(host), 0];
      const D = dataServer.address().port, H = holdServer.address().port, C = closeServer.address().port;
      const handlesFor = (n, list) => list.map((m) => patch(n, m)).join("\n");
      const cmds = [
        { bytes: open(D), after: `${handlesFor(0, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])}\n${pause("pa", 50)}` },
        { bytes: [3, 0x10, 0, 0x00, 0x02] }, { bytes: [3, 0x10, 0, 0x7d, 0x03] }, { bytes: [3, 0x10, 0, 0x7e, 0x03] }, { bytes: [3, 0x10, 0, 0xc0, 0x05] },
        { bytes: [3, 0x10, 0, 0xc1, 0x05] },
        { bytes: [3, 0x11, 0, ...ascii("ABCDEFG")] },
        { bytes: [3, 0x11, 0, ...new Array(900).fill(0x5a)] },
        { bytes: [3, 9, 0] }, { bytes: [3, 0x10, 0, 0x40, 0x00] }, { bytes: [3, 9, 0] },
        { bytes: open(H), after: handlesFor(11, [12, 13]) },
        { bytes: [3, 0x10, 0, 0x40, 0x00] }, { bytes: [3, 9, 0] },
        { bytes: open(C), after: `${handlesFor(14, [15, 16, 17])}\n${pause("pb", 50)}` },
        { bytes: [3, 0x10, 0, 0x40, 0x00] }, { bytes: [3, 0x10, 0, 0x40, 0x00] }, { bytes: [3, 9, 0] },
      ];
      const r = await run(cmds);
      await ctx.sleep(300);
      const sent = dataConn.reduce((n, c) => n + c.received, 0);
      const row = (i) => ({ status: r[i].status, count: r[i].respCount, blocks: r[i].blocks, head: r[i].respHex.slice(0, 12) });
      ctx.observe("peer", { rows: r.map((x, i) => ({ i, ...row(i) })), hostReceived: sent, dataClosed: dataConn.map((c) => c.closed), holdClosed: holdConn.map((c) => c.closed) });
      const ok = (i) => r[i].status === "00,OK";
      ctx.check("READ_SOCKET <h> 00 02 reads 512 bytes (count 512 plus the 2-byte header, payload in stream order)", ok(0) && ok(1) && r[1].respCount === 514 && streamPayloadMatches(r[1].respHex, 0, 512), JSON.stringify(row(1)), "UCI-163");
      ctx.check("READ_SOCKET answers 1472 bytes for a request of 1472, in more than one reply block, and 82 for 1473", ok(4) && r[4].respCount === 1474 && r[4].blocks >= 2 && r[5].status === "82,PARAMETER(S) OUT OF RANGE" && r[5].respCount === 0, JSON.stringify([row(4), row(5)]), "UCI-145");
      ctx.check("a reply of 512 bytes and one of 893 bytes arrive in one block, one of 894 bytes in two", r[1].blocks === 1 && r[2].blocks === 1 && r[2].respCount === 895 && r[3].blocks === 2 && r[3].respCount === 896, JSON.stringify([row(1), row(2), row(3)]), "UCI-146");
      ctx.check("WRITE_SOCKET answers the count sent as 2 bytes (7 bytes: 07 00)", r[6].status === "00,OK" && r[6].respHex === "0700", JSON.stringify(row(6)), "UCI-139");
      ctx.check("a WRITE_SOCKET command that holds 897 bytes sends 892 payload bytes (the command is cut at 895): the host received 7 + 892 bytes", r[7].respHex === "7c03" && sent === 7 + 892, JSON.stringify({ reply: r[7].respHex, hostReceived: sent }), "NET-053");
      ctx.check("CLOSE_SOCKET answers 00,OK for an open socket and the host sees the connection end", ok(8) && dataConn.length === 1 && dataConn[0].closed, JSON.stringify({ close: r[8].status, closed: dataConn.map((c) => c.closed) }), "UCI-137");
      ctx.check("an empty socket answers count FFFF with 02,NO DATA: 11", r[12].status === "02,NO DATA: 11" && r[12].respHex === "ffff", JSON.stringify(row(12)), "NET-150");
      ctx.check("a TCP connection closed by the peer answers 01,CONNECTION CLOSED BY HOST", r[15].status === "01,CONNECTION CLOSED BY HOST", r[15].status, "NET-150");
      ctx.check("after 01 the handle is released: READ answers 02,NO DATA: 9 and CLOSE answers 12,ERROR ON CLOSE: 9; the same after a CLOSE", r[16].status === "02,NO DATA: 9" && r[17].status === "12,ERROR ON CLOSE: 9" && r[9].status === "02,NO DATA: 9" && r[10].status === "12,ERROR ON CLOSE: 9", JSON.stringify([r[16].status, r[17].status, r[9].status, r[10].status]), ["UCI-147", "NET-151"]);
    } finally {
      for (const s of sockets) s.destroy();
      dataServer.close(); holdServer.close(); closeServer.close();
    }
    ctx.check("device answers after the peer exchange", await alive(), "no /v1/info");

    // A name is resolved by the open command.
    {
      const lookup = await dns.promises.lookup(os.hostname(), { family: 4 }).catch(() => null);
      const server = net.createServer((s) => { track(s); });
      await listen(server, hostIp);
      const hostName = lookup?.address === hostIp ? os.hostname() : null;
      try {
        const port = server.address().port;
        const names = [["h6-nohost.invalid", 84], ...(hostName ? [[hostName, 0]] : [])];
        const rows = await run(names.map(([n]) => [3, 7, port & 255, port >> 8, ...ascii(n), 0]));
        ctx.observe("names", names.map(([n], i) => ({ name: n, status: rows[i].status })));
        ctx.check("OPEN_TCP resolves names itself: an unresolvable name answers 84,UNRESOLVED HOST" + (hostName ? ` and the host name ${hostName} opens a socket` : ""), rows[0].status === "84,UNRESOLVED HOST" && (!hostName || rows[1].status === "00,OK"), JSON.stringify(rows.map((x) => x.status)), "UCI-140");
      } finally { for (const s of sockets) s.destroy(); server.close(); }
    }

    // Frames taken by a READ on an empty socket.
    {
      const port = udp.address().port;
      const waits = featureState(features.readNoWait) === "defect" ? true : featureState(features.readNoWait) === "fixed" ? false : ctx.target === "c64u" ? true : null;
      const N = 20;
      const delay = (k) => ` ldy #${1 + ((k * 7) % 19)}\nd${k}o: ldx #0\nd${k}i: dex\n bne d${k}i\n dey\n bne d${k}o\n lda $a2\n sta $ce00+${k}\n`;
      const cmds = [{ bytes: [3, 8, port & 255, port >> 8, ...ascii(hostIp), 0], after: `${handlesFor0(N)}\n${delay(0)}` }];
      for (let k = 1; k <= N; k++) cmds.push({ bytes: [3, 0x10, 0, 0x40, 0x00], after: ` lda $a2\n sta $ce40+${k - 1}\n${k < N ? delay(k) : ""}` });
      cmds.push({ bytes: [3, 9, 0] });
      const rows = await run(cmds, { pre: " cli", timed: true });
      const before = [...(await ctx.readmem(0xce00, N))], after = [...(await ctx.readmem(0xce40, N))];
      const deltas = jiffyDeltas(before, after);
      const phi2 = mode.startsWith("NTSC") ? 1022727 : 985248;
      const ms = rows.slice(1, N + 1).map((x) => x.cycles / phi2 * 1000);
      ctx.observe("readFrames", { mode, waits, deltas, ms, statuses: rows.slice(1, N + 1).map((x) => x.status) });
      ctx.check(`a READ on an empty socket takes ${waits === false ? "0 or 1" : "2 or 3"} frames (jiffy clock differences over 20 phases) and ${waits === false ? "at most 5 ms" : "35 to 48 ms (40 ms in 5 ms ticks plus the command, up to 3 ms)"} on the C64 timer`, waits !== null && framesOk(deltas, waits) && ms.every((m) => readWaitOk(m, waits)) && rows.slice(1, N + 1).every((x) => x.status === "02,NO DATA: 11"), JSON.stringify({ deltas, waits, hash: ctx.info?.git_commit_hash }), waits === false ? ["UCI-143"] : ["NET-021", "UCI-242"]);
      if (waits === false) ctx.notApplicable(["NET-021", "UCI-242"], "a build that answers an empty READ at once: the 40 ms wait of 3.15a is not there; the frames are recorded (readFrames)");
      else ctx.notApplicable("UCI-143", "master only: this build waits 40 ms on an empty READ (readFrames)");
    }
    ctx.check("device answers after the frame measurements", await alive(), "no /v1/info");

    // OPEN_TCP blocks while the connection is pending.
    {
      const server = net.createServer((s) => { track(s); });
      await listen(server, hostIp);
      try {
        const port = server.address().port;
        const rows = await run([{ bytes: [3, 7, port & 255, port >> 8, ...ascii(hostIp), 0] }, { bytes: [3, 7, 80, 0, ...ascii("192.0.2.1"), 0] }], { timed: true, timeoutMs: 150000 });
        const phi2 = mode.startsWith("NTSC") ? 1022727 : 985248;
        const ms = rows.map((x) => x.cycles / phi2 * 1000);
        ctx.observe("openBlocking", { ms, status: rows.map((x) => x.status) });
        ctx.check("OPEN_TCP to a listening peer returns within 1 s, to an address that does not answer only after at least 3 s (the lwIP first retransmission timeout) with 11,ERROR ON CONNECT", rows[0].status === "00,OK" && ms[0] < 1000 && openBlocks(ms[1], rows[1].status), JSON.stringify({ ms, status: rows.map((x) => x.status) }), "UCI-148");
      } finally { for (const s of sockets) s.destroy(); server.close(); }
    }
    ctx.check("device answers after the blocking open", await alive(), "no /v1/info");

    // UDP pool.
    {
      const port = udp.address().port;
      const pool = udpPoolSize(features);
      const program = uciProgram([], { stub: BASIC_STUB, post: openLoop([3, 8, port & 255, port >> 8, ...ascii(hostIp), 0], { max: 20, closeAll: true }) });
      await ctx.runPrg(program);
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 60000 });
      const [, opened, , badClose] = [...(await ctx.readmem(0xc800, 4))];
      const failed = parseSlot(await ctx.readmem(0x4000 + opened * 128, 128));
      ctx.observe("udpPool", { opened, firstFailure: failed.status, closeFailures: badClose, pool });
      ctx.check(`UDP sockets: at most ${pool ?? "(build unknown)"} can be open at once (the lwIP pool, shared with firmware services), fewer than 16; the next open fails and every close succeeds`, udpPoolOk({ pool, opened, failedStatus: failed.status, badClose }), JSON.stringify({ opened, failed: failed.status, badClose, pool }), ["NET-155", "NET-159"]);
    }
    ctx.check("device answers after the UDP pool test", await alive(), "no /v1/info");

    // Socket limit: the program opens until an open fails, holds the sockets for 3 s and closes them itself, because with
    // that many sockets open the REST server of the U64 reset every connection (2026-12-11), and only closing them (or a
    // restart of the firmware) brings it back; the host therefore makes no REST request during the hold.
    let watchdogReset = false;
    if (ctx.target === "u64") {
      const server = net.createServer((s) => { track(s); });
      const conns = [];
      server.on("connection", (s) => { const c = { closed: false }; conns.push(c); s.on("close", () => { c.closed = true; }); });
      await listen(server, hostIp);
      try {
        const port = server.address().port;
        const limit = socketLimit(features);
        await ctx.runPrg(uciProgram([], { stub: BASIC_STUB, post: openLoop([3, 7, port & 255, port >> 8, ...ascii(hostIp), 0], { max: 40, closeAll: true, waitFrames: 150 }) }));
        await ctx.sleep(9000);
        // Watchdog: the program closes its sockets itself after about 3 s of holding them. Sockets left open can wedge REST on
        // 3.15a, so after 15 s the harness resets the C64, which closes every socket (resetCloses below).
        let done = false;
        const watchdogEnd = Date.now() + 15000;
        while (!done && Date.now() < watchdogEnd) { try { done = (await ctx.readmem(0xcfff, 1))[0] === 0xa5; } catch { /* REST busy while sockets are open */ } if (!done) await ctx.sleep(1000); }
        if (!done) { watchdogReset = true; await ctx.reset(); await ctx.sleep(3000); }
        ctx.observe("socketLimitWatchdog", { done, watchdogReset });
        const [opened, , badClose] = [(await ctx.readmem(0xc801, 1))[0], 0, (await ctx.readmem(0xc803, 1))[0]];
        const failed = parseSlot(await ctx.readmem(0x4000 + opened * 128, 128));
        await ctx.sleep(500);
        ctx.observe("socketLimit", { opened, firstFailure: failed.status, hostConnections: conns.length, closeFailures: badClose, limit });
        ctx.check(`fewer than ${limit ?? "(build unknown)"} TCP sockets can be open at once (the lwIP netconns, shared with the listeners of the services), the open after the last one answers 85,ERROR OPENING SOCKET, the host sees every opened connection and the program closes them all`, socketLimitOk({ limit, done, opened, failedStatus: failed.status, hostConnections: conns.length, badClose, allClosed: conns.every((c) => c.closed) }), JSON.stringify({ done, opened, failed: failed.status, hostConnections: conns.length, badClose, limit }), "UCI-261");
      } finally { for (const s of sockets) s.destroy(); server.close(); }
    }
    ctx.check("device answers after the socket limit test", await alive(), "no /v1/info");

    // A C64 reset closes the open sockets (few enough that REST keeps answering: 6 on the U64, 3 on the C64U and the U2).
    {
      // Three sockets on every target: the netconns the services leave free varied from 9 to 5 on the U64 (3.15a), and a 6th socket starved REST and wedged it.
      const count = 3;
      const server = net.createServer((s) => { track(s); });
      const conns = [];
      server.on("connection", (s) => { const c = { closed: false }; conns.push(c); s.on("close", () => { c.closed = true; }); });
      await listen(server, hostIp);
      try {
        const port = server.address().port;
        await ctx.runPrg(uciProgram([], { stub: BASIC_STUB, post: openLoop([3, 7, port & 255, port >> 8, ...ascii(hostIp), 0], { max: count, closeAll: false }) }));
        await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 60000 });
        await ctx.sleep(500);
        const openAtHost = conns.filter((c) => !c.closed).length;
        await ctx.reset();
        let closedAfterReset = false;
        for (let i = 0; i < 40 && !closedAfterReset; i++) { await ctx.sleep(250); closedAfterReset = conns.length > 0 && conns.every((c) => c.closed); }
        ctx.observe("resetCloses", { hostConnections: conns.length, openAtHost, closedAfterReset });
        ctx.check(`a C64 reset closes every open socket: the host saw ${count} connections open and all of them end after the reset`, conns.length === count && openAtHost === count && closedAfterReset, JSON.stringify({ hostConnections: conns.length, openAtHost, closedAfterReset }), "UCI-157");
      } finally { for (const s of sockets) s.destroy(); server.close(); }
    }
    ctx.check("device answers after the reset test", await alive(), "no /v1/info");
    udp.close();
  },
};

function handlesFor0(n) {
  return Array.from({ length: n }, (_, k) => patch(0, 1 + k)).concat([patch(0, n + 1)]).join("\n");
}
