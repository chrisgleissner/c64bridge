import { execFileSync } from "node:child_process";
import dgram from "node:dgram";
import net from "node:net";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { ascii, FRAMES_50, parseSlot, uciProgram } from "../uci-asm.mjs";

// Host wall-clock measurements include HTTP transport and firmware service time.
export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Allow 30% around the documented endpoints for LAN jitter.
export function inNetworkRange(value, low, high) {
  return value >= low * 0.7 && value <= high * 1.3;
}

// Relative tolerance around a centre value. The medians of 20 repeated exchanges differed by under 3 percent between four
// runs on 2026-12-10 (3.08 to 3.13 ms for a 1-byte TCP echo, 94.67 to 94.93 ms for 892 bytes), so 15 percent (five
// times the spread) leaves room for a busier LAN and does not hide a change of the size that the served text states.
export function withinPercent(value, center, percent) {
  return Math.abs(value - center) <= center * percent / 100;
}

// Whether a value lies in [low, high] widened by `percent` of each end.
export function withinWidenedRange(value, low, high, percent) {
  return value >= low * (1 - percent / 100) && value <= high * (1 + percent / 100);
}

// READ_SOCKET prefixes the payload with its little-endian length; parseSlot retains the first 64 response bytes.
export function socketPayloadMatches(slot, size) {
  const data = Buffer.from(slot.respHex, "hex");
  return slot.respCount === size + 2 && data.length >= 2 && data.readUInt16LE(0) === size && data.subarray(2).every((b) => b === 0x5a);
}

export function oversizedDmaCommand(address) {
  return [3, 0x11, 0, 6, 255, 0x7a, 3, address & 255, address >> 8, ...new Array(888).fill(0x5a)];
}

export function portAllocationCommands(host, tcpPort, udpPort) {
  const endpoint = (port) => [port & 255, port >> 8, ...ascii(host), 0];
  const commands = [];
  let closeCount = 0;
  const close = (i) => {
    const slot = 0xc000 + (17 + i) * 128;
    return ` lda #<close${i}\n sta cmdptr\n lda #>close${i}\n sta cmdptr+1\n lda #3\n sta cmdlen\n lda #0\n sta cmdlen+1\n lda #<$${slot.toString(16)}\n sta outp\n lda #>$${slot.toString(16)}\n sta outp+1\n jsr uci`;
  };
  for (let i = 0; i < 8; i++) {
    if (i === 4) {
      const slot = commands.length;
      const n = closeCount++;
      commands.push({ label: "tcp", bytes: [3, 7, ...endpoint(tcpPort)], after: ` lda $${(0xc000 + slot * 128 + 16).toString(16)}\n sta close${n}+2\n${close(n)}` });
    }
    const slot = commands.length;
    const n = closeCount++;
    commands.push({ label: "udp", bytes: [3, 8, ...endpoint(udpPort)], after: ` lda $${(0xc000 + slot * 128 + 16).toString(16)}\n sta cmd${slot + 1}+2\n sta close${n}+2` });
    commands.push({ label: "send", bytes: [3, 0x11, 0, i], after: close(n) });
  }
  const table = Array.from({ length: closeCount }, (_, i) => `close${i}: .byte $03, $09, $00`).join("\n");
  return { commands, closeCount, post: ` jmp closedone\n${table}\nclosedone:` };
}

export default {
  assertions: ["A:NET-020", "A:NET-024", "A:NET-063", "A:NET-071", "A:NET-075", "A:NET-132", "A:NET-010", "A:NET-011", "A:NET-016", "A:NET-013", "A:NET-022", "A:NET-023", "A:NET-123", "A:UCI-048"],
  targets: ["u64"],
  description: "UCI socket timing, UDP loss, DMA framing and host REST latency on U64",
  timeoutMs: 240000,
  async run(ctx) {
    const route = execFileSync("ip", ["route", "get", HOSTS.u64], { encoding: "utf8" });
    const host = / src (\d+\.\d+\.\d+\.\d+)/.exec(route)?.[1];
    if (!host) throw new Error(`no LAN source address: ${route}`);
    const udp = dgram.createSocket("udp4");
    const sockets = new Set();
    let echo = false;
    const tcp = net.createServer((socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); socket.on("error", () => {}); socket.on("data", (data) => { if (echo) socket.write(data); }); });
    const peers = [];
    const lossPackets = [];
    let largePackets = 0;
    const largePacketSamples = [];
    udp.on("message", (data, peer) => {
      if (data.length === 1) peers.push({ index: data[0], port: peer.port });
      if (data.length === 2) lossPackets.push(data.readUInt16LE());
      if (data.length >= 800) {
        if (largePacketSamples.length < 4) largePacketSamples.push({ length: data.length, firstBytes: data.subarray(0, 16).toString("hex") });
        if (data.length === 892 && data.every((b) => b === 0x5a)) largePackets++;
      }
      if (echo) udp.send(data, peer.port, peer.address);
    });
    await new Promise((resolve, reject) => { udp.once("error", reject); udp.bind(0, host, resolve); });
    let dma, password;
    try {
      await new Promise((resolve, reject) => { tcp.once("error", reject); tcp.listen(0, host, resolve); });
      await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
      dma = await ctx.configGet("Network Settings", "Ultimate DMA Service");
      password = await ctx.configGet("Network Settings", "Network Password");
      const { commands, closeCount, post } = portAllocationCommands(host, tcp.address().port, udp.address().port);
      await ctx.runPrg(uciProgram(commands, { stub: BASIC_STUB, post }));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
      // Allow the LAN datagrams to reach the host after the C64 finishes sending.
      await ctx.sleep(250);
      const slots = await ctx.readmem(0xc000, (commands.length + closeCount) * 128);
      const statuses = commands.map((c, i) => ({ label: c.label, status: parseSlot(slots.subarray(i * 128, i * 128 + 128)).status }));
      const closes = Array.from({ length: closeCount }, (_, i) => parseSlot(slots.subarray((commands.length + i) * 128, (commands.length + i + 1) * 128)).status);
      peers.sort((a, b) => a.index - b.index);
      ctx.observe("udpPorts", { peers: [...peers], statuses, closes });
      ctx.check("all sockets closed", closes.every((s) => s === "00,OK"), JSON.stringify(closes));
      ctx.check("eight UDP opens allocate successive ports across a TCP open", statuses.every((s) => s.status === "00,OK") && peers.length === 8 && peers.every((p, i) => p.index === i && p.port === peers[0].port + i), JSON.stringify({ peers, statuses }), "NET-020");
      const mode = await ctx.configGet("U64 Specific Settings", "System Mode");
      const phi2 = /^NTSC/.test(mode ?? "") ? 1022727 : 985248;
      const beforeData = {};
      for (const [label, command] of [["identify", [3, 1]], ["interfaceCount", [3, 2]]]) {
        const cmds = Array.from({ length: 20 }, () => ({ bytes: command }));
        let program = uciProgram(cmds, { stub: BASIC_STUB });
        // CIA 2 measures PUSH_CMD to the first non-busy poll, before the response bytes are copied. The 30% timing
        // margin also covers the bounded busy-poll iteration, which can delay observing the firmware's response.
        const startTimer = ` lda #0\n sta $dd0e\n sta $dd0f\n lda #$ff\n sta $dd04\n sta $dd05\n sta $dd06\n sta $dd07\n lda #$51\n sta $dd0f\n lda #$11\n sta $dd0e`;
        const stopTimer = ` lda #0\n sta $dd0e\n ldy #10\n lda $dd06\n sta (outp),y\n iny\n lda $dd07\n sta (outp),y\n iny\n lda $dd04\n sta (outp),y\n iny\n lda $dd05\n sta (outp),y`;
        program = program.replace("upush: lda #$01\n sta $df1c", `upush:${startTimer}\n lda #$01\n sta $df1c`)
          .replace(" beq ubusy\n ldy #8", ` beq ubusy\n${stopTimer}\n ldy #8`)
          .replace(" bcc uout\n", " bcs ubusycontinue\n jmp uout\nubusycontinue:\n")
          .replace(" cmp #$30\n beq ubusy\nuend:", " cmp #$30\n bne uend\n jmp ubusy\nuend:");
        await ctx.runPrg(program);
        await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
        const data = await ctx.readmem(0xc000, cmds.length * 128);
        const rows = cmds.map((_, i) => parseSlot(data.subarray(i * 128, (i + 1) * 128)));
        beforeData[label] = { median: median(rows.map((r) => r.cycles / phi2 * 1000)), statuses: rows.map((r) => r.status) };
      }
      ctx.observe("beforeDataMs", beforeData);
      // This excludes command-byte setup, so it cannot establish the complete per-command cost in NET-022.
      const copyResults = {};
      await ctx.writemem(0x6000, new Array(892).fill(0x5a));
      for (const cycles of [14, 40]) {
        const port = udp.address().port;
        const patch = Array.from({ length: 21 }, (_, i) => ` sta cmd${i + 1}+2`).join("\n");
        const cmds = [{ bytes: [3, 8, port & 255, port >> 8, ...ascii(host), 0], after: ` lda $c010\n${patch}` }];
        for (let i = 0; i < 20; i++) cmds.push({ bytes: [3, 0x11, 0, ...new Array(892).fill(0x5a)] });
        cmds.push({ bytes: [3, 9, 0] });
        let program = uciProgram(cmds, { stub: BASIC_STUB, timed: true });
        // The full-page inner loop is 14 cycles per byte; 13 NOPs make 40. The short last page uses CPY and the
        // page boundaries add a few cycles, so its whole-command measurement includes that small overhead.
        const nops = " nop\n".repeat(cycles === 40 ? 13 : 0);
        const fast = ` lda cmdlen+1\n cmp #3\n beq fastwrite\n jmp fastnormal\nfastwrite:
 ldy #0\n lda (cmdptr),y\n sta $df1d\n iny\n lda (cmdptr),y\n sta $df1d\n iny\n lda (cmdptr),y\n sta $df1d
 lda #0\n sta $ed\n lda #$60\n sta $ee\n ldx #3\n ldy #0
fastpage: lda ($ed),y\n sta $df1d\n${nops} iny\n bne fastpage\n inc $ee\n dex\n bne fastpage
 ldy #0\nfastlast: lda ($ed),y\n sta $df1d\n${nops} iny\n cpy #124\n bne fastlast\n jmp upush
fastnormal: lda cmdptr\n sta upt+1`;
        program = program.replace(" lda cmdptr\n sta upt+1", fast);
        const receivedBefore = largePackets;
        await ctx.runPrg(program);
        await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
        await ctx.sleep(250);
        const data = await ctx.readmem(0xc000, cmds.length * 128);
        const rows = cmds.map((_, i) => parseSlot(data.subarray(i * 128, (i + 1) * 128)));
        const ms = median(rows.slice(1, 21).map((r) => r.cycles / phi2 * 1000));
        copyResults[cycles] = { ms, kibPerSecond: 892 / 1024 / (ms / 1000), received: largePackets - receivedBefore, statuses: rows.map((r) => r.status) };
        ctx.check(`${cycles}-cycle copy socket closed`, rows.at(-1).status === "00,OK", rows.at(-1).status);
      }
      const identifyCommands = Array.from({ length: 20 }, () => ({ bytes: [3, 1] }));
      await ctx.runPrg(uciProgram(identifyCommands, { stub: BASIC_STUB, timed: true }));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
      const identifyData = await ctx.readmem(0xc000, identifyCommands.length * 128);
      const identify = identifyCommands.map((_, i) => parseSlot(identifyData.subarray(i * 128, (i + 1) * 128)));
      const identifyMs = median(identify.map((r) => r.cycles / phi2 * 1000));
      ctx.observe("copyLoops", { loops: copyResults, largePacketSamples, identifyMs, identifyStatuses: identify.map((r) => r.status) });
      // A 7-byte WRITE_SOCKET (the size of a one-byte port 64 frame) to the host server: the cost of a small command.
      const frameCmds = [{ bytes: [3, 7, tcp.address().port & 255, tcp.address().port >> 8, ...ascii(host), 0], after: Array.from({ length: 21 }, (_, i) => ` lda $c010\n sta cmd${i + 1}+2`).join("\n") }];
      for (let i = 0; i < 20; i++) frameCmds.push({ bytes: [3, 0x11, 0, 6, 255, 3, 0, 0, 0x90, 0x5a] });
      frameCmds.push({ bytes: [3, 9, 0] });
      await ctx.runPrg(uciProgram(frameCmds, { stub: BASIC_STUB, timed: true }));
      await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
      const frameData = await ctx.readmem(0xc000, frameCmds.length * 128);
      const frameRows = frameCmds.map((_, i) => parseSlot(frameData.subarray(i * 128, (i + 1) * 128)));
      const frameMs = frameRows.slice(1, 21).map((r) => r.cycles / phi2 * 1000);
      const frameMedian = median(frameMs);
      ctx.observe("frameWriteMs", { median: frameMedian, min: Math.min(...frameMs), max: Math.max(...frameMs), statuses: frameRows.map((r) => r.status) });
      ctx.check("frame write socket closed", frameRows.every((r) => r.status === "00,OK"), JSON.stringify(frameRows.map((r) => r.status)));
      // The centres are the medians of the run of 2026-12-10T17:07:44Z; the served text gives the medians of the cited ledger row.
      const near = (v, x) => withinPercent(v, x, 15);
      const beforeMs = beforeData.identify.median;
      ctx.check("892-byte writes at 40 and at 14 cycles per byte take within 15 percent of 40.3 and 15.4 ms each, an IDENTIFY exchange within 15 percent of 4.0 ms",
        copyResults[40].statuses.every((x) => x === "00,OK") && copyResults[14].statuses.every((x) => x === "00,OK") && near(copyResults[40].ms, 40.3) && near(copyResults[14].ms, 15.4) && near(identifyMs, 4.0),
        JSON.stringify({ loops: copyResults, identifyMs }), "NET-023");
      // NET-022: a 7-byte WRITE_SOCKET (TCP send to the host server) takes 1.63 to 2.20 ms per write (median 1.71); the
      // firmware has answered an IDENTIFY after 0.128 ms (push to the first non-busy poll), before the response is copied.
      ctx.check("a 7-byte WRITE_SOCKET takes within 15 percent of 1.7 ms, the IDENTIFY answer is ready within 15 percent of 0.128 ms and its whole exchange within 15 percent of 4.0 ms",
        near(frameMedian, 1.7) && near(beforeMs, 0.128) && near(identifyMs, 4.0), `${frameMedian.toFixed(2)} ms write, ${beforeMs.toFixed(3)} ms to answer, ${identifyMs.toFixed(2)} ms identify`, "NET-022");
      ctx.check("a 7-byte WRITE_SOCKET takes within 15 percent of 1.7 ms; 892-byte UDP writes reach within 15 percent of 21.6 KiB/s at 40 cycles per byte and of 56.5 KiB/s at 14", near(frameMedian, 1.7) && near(copyResults[40].kibPerSecond, 21.6) && near(copyResults[14].kibPerSecond, 56.5), `${frameMedian.toFixed(2)} ms; ${copyResults[40].kibPerSecond.toFixed(1)} and ${copyResults[14].kibPerSecond.toFixed(1)} KiB/s`, "NET-013");
      // UCI-048: the 892-byte payloads arrived complete (all 20 datagrams of 892 bytes of $5A); a longer command is cut (checked below with NET-071).
      ctx.check("892 payload bytes of WRITE_SOCKET arrive complete", copyResults[14].received === 20 && copyResults[40].received === 20, JSON.stringify({ 14: copyResults[14].received, 40: copyResults[40].received }), "UCI-048");
      const tcpOpen = [];
      const tcpClose = [];
      for (let batch = 0; batch < 2; batch++) {
        const cmds = [];
        for (let i = 0; i < 10; i++) {
          const index = cmds.length;
          const port = tcp.address().port;
          cmds.push({ bytes: [3, 7, port & 255, port >> 8, ...ascii(host), 0], after: ` lda $${(0xc000 + index * 128 + 16).toString(16)}\n sta cmd${index + 1}+2` });
          cmds.push({ bytes: [3, 9, 0] });
        }
        // CIA 2 measures the complete C64-side UCI exchange at the configured PHI2 rate.
        await ctx.runPrg(uciProgram(cmds, { stub: BASIC_STUB, timed: true }));
        await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
        const data = await ctx.readmem(0xc000, cmds.length * 128);
        for (let i = 0; i < cmds.length; i += 2) {
          const opened = parseSlot(data.subarray(i * 128, (i + 1) * 128));
          const closed = parseSlot(data.subarray((i + 1) * 128, (i + 2) * 128));
          tcpOpen.push({ status: opened.status, ms: opened.cycles / phi2 * 1000 });
          tcpClose.push(closed.status);
        }
      }
      const openMedian = median(tcpOpen.map((r) => r.ms));
      ctx.observe("tcpOpenMs", { mode, phi2, median: openMedian, samples: tcpOpen, closes: tcpClose });
      ctx.check("TCP timing sockets closed", tcpClose.every((s) => s === "00,OK"), JSON.stringify(tcpClose));
      ctx.check("TCP LAN open median within documented range", tcpOpen.every((r) => r.status === "00,OK") && inNetworkRange(openMedian, 3.2, 3.3), `${openMedian.toFixed(2)} ms`, "NET-024");
      const lossStatus = [];
      for (let batch = 0; batch < 12; batch++) {
        const port = udp.address().port;
        const patch = Array.from({ length: 21 }, (_, i) => ` sta cmd${i + 1}+2`).join("\n");
        const cmds = [{ bytes: [3, 8, port & 255, port >> 8, ...ascii(host), 0], after: ` lda $c010\n${patch}` }];
        for (let i = 0; i < 20; i++) {
          const n = batch * 20 + i;
          cmds.push({ bytes: [3, 0x11, 0, n & 255, n >> 8] });
        }
        cmds.push({ bytes: [3, 9, 0] });
        await ctx.runPrg(uciProgram(cmds, { stub: BASIC_STUB }));
        await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
        const data = await ctx.readmem(0xc000, cmds.length * 128);
        lossStatus.push(...cmds.map((_, i) => parseSlot(data.subarray(i * 128, (i + 1) * 128)).status));
      }
      // Allow datagrams already on the LAN to reach the peer before counting unique sequence numbers.
      await ctx.sleep(250);
      const received = new Set(lossPackets.filter((n) => n < 240));
      ctx.observe("udpLoss", { sent: 240, received: received.size, lost: 240 - received.size, packets: lossPackets, statuses: lossStatus });
      ctx.check("UDP loss measurement sends and closes successfully", lossStatus.every((s) => s === "00,OK"), JSON.stringify(lossStatus.filter((s) => s !== "00,OK")));
      const timings = {};
      echo = true;
      // CIA 2 counts PHI2 cycles over each SEND_SOCKET and READ_SOCKET pair, including both C64 copy loops.
      const timerStart = ` lda #0\n sta $dd0e\n sta $dd0f\n lda #$ff\n sta $dd04\n sta $dd05\n sta $dd06\n sta $dd07\n lda #$51\n sta $dd0f\n lda #$11\n sta $dd0e`;
      const timerStop = ` lda #0\n sta $dd0e\n ldy #10\n lda $dd06\n sta (outp),y\n iny\n lda $dd07\n sta (outp),y\n iny\n lda $dd04\n sta (outp),y\n iny\n lda $dd05\n sta (outp),y`;
      for (const [protocol, size] of [["tcp", 1], ["tcp", 64], ["tcp", 892], ["udp", 1], ["udp", 64]]) {
        const rows = [];
        for (let batch = 0; batch < 2; batch++) {
          const port = protocol === "tcp" ? tcp.address().port : udp.address().port;
          const patch = Array.from({ length: 21 }, (_, i) => ` sta cmd${i + 1}+2`).join("\n");
          const cmds = [{ bytes: [3, protocol === "tcp" ? 7 : 8, port & 255, port >> 8, ...ascii(host), 0], after: ` lda $c010\n${patch}\n${timerStart}` }];
          for (let i = 0; i < 10; i++) {
            cmds.push({ bytes: [3, 0x11, 0, ...new Array(size).fill(0x5a)] });
            cmds.push({ bytes: [3, 0x10, 0, size & 255, size >> 8], after: `${timerStop}\n${i < 9 ? timerStart : ""}` });
          }
          cmds.push({ bytes: [3, 9, 0] });
          await ctx.runPrg(uciProgram(cmds, { stub: BASIC_STUB }));
          await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
          const data = await ctx.readmem(0xc000, cmds.length * 128);
          const slots = cmds.map((_, i) => parseSlot(data.subarray(i * 128, (i + 1) * 128)));
          ctx.check(`${protocol} ${size} batch socket closed`, slots.at(-1).status === "00,OK", slots.at(-1).status);
          for (let i = 0; i < 10; i++) {
            const sent = slots[1 + i * 2], received = slots[2 + i * 2];
            rows.push({ send: sent.status, read: received.status, bytes: received.respCount - 2, payloadMatches: socketPayloadMatches(received, size), ms: received.cycles / phi2 * 1000 });
          }
        }
        timings[`${protocol}${size}`] = { median: median(rows.map((r) => r.ms)), rows };
      }
      echo = false;
      ctx.observe("roundTripMs", timings);
      const valid = (v, size) => v.rows.every((r) => r.send === "00,OK" && r.read === "00,OK" && r.bytes === size && r.payloadMatches);
      const med = (k) => timings[k].median;
      const centres = { tcp1: 3.08, tcp64: 10.8, tcp892: 94.7, udp1: 3.07, udp64: 10.8 };
      ctx.check("TCP echo round trips of 1, 64 and 892 bytes are intact and within 15 percent of 3.08, 10.8 and 94.7 ms", ["tcp1", "tcp64", "tcp892"].every((k) => valid(timings[k], Number(k.slice(3))) && near(med(k), centres[k])), JSON.stringify(Object.fromEntries(Object.entries(timings).map(([k, v]) => [k, v.median]))), "NET-010");
      ctx.check("UDP echo round trips of 1 and 64 bytes are intact and within 15 percent of 3.07 and 10.8 ms", ["udp1", "udp64"].every((k) => valid(timings[k], Number(k.slice(3))) && near(med(k), centres[k])), JSON.stringify({ udp1: med("udp1"), udp64: med("udp64") }), "NET-011");
      // Served: 3 to 11 ms for 1 to 64 bytes through a server on the LAN host; the medians are 3.0 to 10.9 ms.
      ctx.check("round trips of 1 to 64 bytes through a host server take 3 to 11 ms (TCP and UDP)", ["tcp1", "tcp64", "udp1", "udp64"].every((k) => withinWidenedRange(med(k), 3, 11, 15)), JSON.stringify({ tcp1: med("tcp1"), tcp64: med("tcp64"), udp1: med("udp1"), udp64: med("udp64") }), "NET-016");
      // Served: at most 5 percent (12 of 240) lost. No loss occurred in 4 runs of 240 on a quiet LAN; more than 12 lost would be 20 times the 2.5 percent once reported, so a failure indicates a real change.
      ctx.check("UDP: at most 12 of 240 datagrams lost; TCP echoes lose nothing", 240 - received.size <= 12 && ["tcp1", "tcp64", "tcp892"].every((k) => valid(timings[k], Number(k.slice(3)))), `${240 - received.size} lost`, "NET-123");
      if (dma === "Enabled" && !password) {
        await ctx.writemem(0x8000, new Array(888).fill(0));
        await ctx.writemem(0x8400, [0]);
        const proxySockets = new Set();
        let bytes = Buffer.alloc(0), firstSnapshot, snapshotLength, snapshotPromise;
        const proxy = net.createServer((incoming) => {
          const outgoing = net.createConnection({ host: HOSTS.u64, port: 64 });
          proxySockets.add(incoming); proxySockets.add(outgoing);
          incoming.on("error", () => {}); outgoing.on("error", () => {});
          incoming.on("data", (chunk) => {
            bytes = Buffer.concat([bytes, chunk]);
            outgoing.write(chunk);
            if (bytes.length >= 892 && !snapshotPromise) {
              snapshotLength = bytes.length;
              snapshotPromise = ctx.readmem(0x8000, 888).then((data) => { firstSnapshot = data; });
            }
          });
          incoming.on("end", () => outgoing.end());
          outgoing.on("data", (chunk) => incoming.write(chunk));
        });
        await new Promise((resolve, reject) => { proxy.once("error", reject); proxy.listen(0, host, resolve); });
        try {
          const port = proxy.address().port;
          const patch = ` lda $c010\n sta cmd1+2\n sta cmd2+2\n sta cmd3+2`;
          const cmds = [
            { bytes: [3, 7, port & 255, port >> 8, ...ascii(host), 0], after: patch },
            // Six PAL/NTSC frames give the host time to read RAM before sending the next frame.
            { bytes: oversizedDmaCommand(0x8000), after: FRAMES_50.replace("#50", "#6").replaceAll("fw1", "pauseframe1").replaceAll("fw2", "pauseframe2") },
            { bytes: [3, 0x11, 0, 6, 255, 3, 0, 0, 0x84, 0xa5] },
            { bytes: [3, 9, 0] },
          ];
          await ctx.runPrg(uciProgram(cmds, { stub: BASIC_STUB }));
          await ctx.waitByte(0xcfff, (b) => b === 0xa5, { firstDelayMs: 1500, timeoutMs: 30000 });
          await ctx.sleep(200);
          if (snapshotPromise) await snapshotPromise;
          const slots = await ctx.readmem(0xc000, cmds.length * 128);
          const status = cmds.map((_, i) => parseSlot(slots.subarray(i * 128, (i + 1) * 128)).status);
          const sentinel = (await ctx.readmem(0x8400, 1))[0];
          ctx.observe("oversizedDma", { inputBytes: cmds[1].bytes.length, forwardedBytes: bytes.length, snapshotLength, initialTargetUnchanged: firstSnapshot?.every((b) => b === 0), sentinel, status });
          ctx.check("oversized DMA socket closed", status[3] === "00,OK", status[3]);
          const expectedBytes = Buffer.from([...cmds[1].bytes.slice(3, 895), ...cmds[2].bytes.slice(3)]);
          ctx.check("897-byte DMA command truncates and leaves the stream out of step", status.every((s) => s === "00,OK") && bytes.equals(expectedBytes) && snapshotLength === 892 && firstSnapshot?.length === 888 && firstSnapshot.every((b) => b === 0) && sentinel === 0, JSON.stringify({ forwarded: bytes.length, snapshotLength, sentinel, status }), ["NET-071", "UCI-048"]);
        } finally {
          for (const socket of proxySockets) socket.destroy();
          proxy.close();
        }
      }
    } finally {
      udp.close();
      for (const socket of sockets) socket.destroy();
      tcp.close();
    }
    if (dma === "Enabled" && !password) {
      const socket = net.createConnection({ host: HOSTS.u64, port: 64 });
      socket.setNoDelay(true);
      let socketError;
      socket.on("error", (error) => { socketError = error; });
      try {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("DMA connection timeout")), 3000);
          socket.once("connect", () => { clearTimeout(timer); resolve(); });
          socket.once("error", (error) => { clearTimeout(timer); reject(error); });
        });
        const visible = [], reads = [];
        await ctx.writemem(0xc100, [0]);
        for (let i = 0; i < 50; i++) {
          const value = i % 2 + 1;
          const start = process.hrtime.bigint();
          await new Promise((resolve, reject) => socket.write(Buffer.from([6, 255, 3, 0, 0, 193, value]), (error) => error ? reject(error) : resolve()));
          let found = false;
          for (let poll = 0; poll < 5; poll++) {
            const readStart = process.hrtime.bigint();
            const data = await ctx.readmem(0xc100, 1);
            reads.push(Number(process.hrtime.bigint() - readStart) / 1e6);
            if (data[0] === value) { found = true; break; }
          }
          visible.push(found ? Number(process.hrtime.bigint() - start) / 1e6 : null);
          if (socketError) throw socketError;
        }
        const visibleMedian = median(visible.filter((n) => n !== null));
        const readMinimum = Math.min(...reads);
        ctx.observe("dmaVisibleMs", { median: visibleMedian, readMinimum, visible, reads });
        ctx.check("one-byte DMA writes visible at documented host latency", visible.every((n) => n !== null) && inNetworkRange(visibleMedian, 18.9, 18.9) && readMinimum >= 12.6 * 0.7, `${visibleMedian.toFixed(2)} ms median; ${readMinimum.toFixed(2)} ms minimum read`, "NET-075");
      } finally {
        socket.destroy();
      }
    } else {
      ctx.observe("dmaVisibleSkipped", "DMA service disabled or network password set");
    }
    if (dma === "Enabled" && !password) {
      await ctx.writemem(0xc110, [0, 0]);
      const idle = net.createConnection({ host: HOSTS.u64, port: 64, allowHalfOpen: true });
      let idleError;
      idle.on("error", (error) => { idleError = error.code ?? error.message; });
      try {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("DMA idle close timeout")), 4000);
          idle.once("end", () => { clearTimeout(timer); resolve(); });
          idle.once("error", (error) => { clearTimeout(timer); reject(error); });
        });
        const send = (addr) => new Promise((resolve) => {
          idle.write(Buffer.from([6, 255, 3, 0, addr, 193, 0x5a]), (error) => resolve(error?.code ?? "ok"));
        });
        const first = await send(0x10);
        // Let the peer's reset from the first write travel across the LAN before the next send.
        await ctx.sleep(100);
        const second = await send(0x11);
        const contents = await ctx.readmem(0xc110, 2);
        ctx.observe("dmaAfterClose", { first, second, idleError, contents: [...contents] });
        ctx.check("after idle close the first write is lost and the second breaks", first === "ok" && (second === "EPIPE" || idleError === "EPIPE") && contents.every((b) => b === 0), JSON.stringify({ first, second, idleError, contents: [...contents] }), "NET-063");
      } finally {
        idle.destroy();
      }
    }
    // c64_memory write sends PUT with data= up to 128 bytes and a binary POST above that (src/device.ts writeMemory).
    const timed = async (call) => {
      const samples = [];
      for (let i = 0; i < 50; i++) {
        const start = process.hrtime.bigint();
        await call(i);
        samples.push(Number(process.hrtime.bigint() - start) / 1e6);
      }
      return { median: median(samples), samples };
    };
    const put = await timed(async (i) => {
      const r = await ctx.rest("PUT", `/v1/machine:writemem?address=C000&data=${i.toString(16).padStart(2, "0")}`);
      if (r.status !== 200) throw new Error(`PUT writemem: HTTP ${r.status}`);
    });
    const post = await timed((i) => ctx.writemem(0xc000, [i]));
    ctx.observe("writememMs", { put, post });
    ctx.check("REST writemem medians for PUT data and POST body", inNetworkRange(put.median, 13, 13) && inNetworkRange(post.median, 54, 54), `PUT ${put.median.toFixed(2)} ms, POST ${post.median.toFixed(2)} ms`, "NET-132");
  },
};
