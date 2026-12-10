// ULT-080 (data/ultimate/hardware.md): the ACIA emulates a network modem. It dials out with `ATDT host:port` and listens
// for incoming TCP connections on `Listening Port` (default 3000), answering with RING and CONNECT.
//   listen: a 6551 program at $DE00 answers RING with ATA; the host connects to the U64 on the listening port.
//   dial:   the program sends ATDT <host ip>:<port>; the host listens on that port and accepts.
// Each program stores the received bytes at $C300 (count at $C103); the host reads them back by REST.
import net from "node:net";
import { execFileSync } from "node:child_process";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { FRAMES_50 } from "../uci-asm.mjs";

const ACIA_INIT = ` lda #0\n sta $de01\n lda #$0b\n sta $de02\n lda #$1f\n sta $de03\n`;
const text = (bytes) => Buffer.from(bytes).toString("latin1");

/** The host's address as seen from the device (route to the device). */
function localAddress(host) {
  const m = / src (\d+\.\d+\.\d+\.\d+)/.exec(execFileSync("ip", ["route", "get", host], { encoding: "utf8" }));
  if (!m) throw new Error("no LAN source address");
  return m[1];
}

/** Receive loop shared by both programs: bytes go to $C300+, the count to $C103. `onByte` runs with the byte in A. */
function program(initial, onByte) {
  return `${BASIC_STUB}
start: sei
${FRAMES_50}
${ACIA_INIT}
 lda #0
 sta $c103
 sta $c104
${initial}
main: lda $de01
 and #$08
 beq main
 lda $de00
 ldy $c103
 sta $c300,y
 inc $c103
${onByte}
 jmp main
tx: pha
txw: lda $de01
 and #$10
 beq txw
 pla
 sta $de00
 rts
`;
}

/** Answers: after the G of RING sends ATA<CR> once ($C104 counts the answers). */
const answerProgram = program("", ` cmp #$47
 bne skip
 lda $c104
 bne skip
 inc $c104
 ldx #0
al: lda ata,x
 jsr tx
 inx
 cpx #4
 bne al
skip:
 jmp main
ata: .byte $41, $54, $41, $0d`);

const dialProgram = (cmd) => program(` ldx #0
dl: lda dial,x
 jsr tx
 inx
 cpx #${cmd.length}
 bne dl
 jmp main
dial: .byte ${[...Buffer.from(cmd, "latin1")].map((b) => `$${b.toString(16)}`).join(", ")}`, "");

export default {
  assertions: ["A:ULT-080"],
  targets: ["u64"],
  description: "ACIA modem: RING and CONNECT for a connection to the Listening Port, ATDT to a host listener",
  timeoutMs: 180000,
  async run(ctx) {
    const device = HOSTS.u64;
    const hostIp = localAddress(device);
    const sockets = new Set();
    const restart = async () => {
      await ctx.configSet("Modem Settings", "ACIA (6551) Mapping", "Off");
      await ctx.sleep(1500);
      await ctx.configSet("Modem Settings", "ACIA (6551) Mapping", "DE00/IRQ");
      await ctx.sleep(3000);
    };
    const received = async () => {
      const n = (await ctx.readmem(0xc103, 1))[0];
      if (n === 0) return "";
      return text(await ctx.readmem(0xc300, Math.min(n, 255)));
    };
    const until = async (pred, timeoutMs) => {
      const end = Date.now() + timeoutMs;
      for (;;) {
        const t = await received();
        if (pred(t)) return t;
        if (Date.now() > end) return t;
        await ctx.sleep(200);
      }
    };
    try {
      const cfg = (await ctx.rest("GET", "/v1/configs/Modem%20Settings/Listening%20Port")).json?.["Modem Settings"]?.["Listening Port"];
      const port = Number(cfg?.current ?? 3000);
      ctx.observe("listeningPort", cfg);
      await ctx.configSet("Modem Settings", "ACIA (6551) Mapping", "DE00/IRQ");
      await ctx.sleep(3000);

      // Listen: the host connects to the listening port; the C64 program sees RING, answers ATA and sees CONNECT.
      await ctx.runPrg((await ctx.assemble(answerProgram)).prg);
      await ctx.sleep(2500);
      const sock = await new Promise((resolve, reject) => {
        const s = net.createConnection({ host: device, port });
        sockets.add(s);
        s.once("connect", () => resolve(s));
        s.once("error", reject);
      });
      const answered = await until((t) => /RING[\s\S]*CONNECT/.test(t), 15000);
      sock.write("HELLO-FROM-HOST");
      const data = await until((t) => t.includes("HELLO-FROM-HOST"), 10000);
      sock.destroy();
      sockets.delete(sock);
      ctx.observe("listen", { port, received: answered, afterData: data });
      ctx.expect("listen", `a connection to port ${port} gives RING, then CONNECT after ATA, and the host's bytes reach the ACIA`);
      ctx.check("Listening Port default is 3000", cfg?.default === 3000 || cfg?.default === "3000", JSON.stringify(cfg), "ULT-080");
      ctx.check("a connection to the Listening Port is answered with RING and CONNECT", /RING[\s\S]*CONNECT/.test(answered) && data.includes("HELLO-FROM-HOST"), JSON.stringify({ answered, data }), "ULT-080");

      // Dial: the host listens, the C64 program sends ATDT <host>:<port>.
      await restart();
      const server = net.createServer();
      const accepted = new Promise((resolve) => server.once("connection", (s) => { sockets.add(s); resolve(s); }));
      await new Promise((resolve) => server.listen(0, "0.0.0.0", resolve));
      const dialPort = server.address().port;
      await ctx.runPrg((await ctx.assemble(dialProgram(`ATDT${hostIp}:${dialPort}\r`))).prg);
      const peer = await Promise.race([accepted, ctx.sleep(20000).then(() => null)]);
      let dialed = "";
      if (peer) {
        peer.write("HELLO-FROM-PEER");
        dialed = await until((t) => t.includes("CONNECT") && t.includes("HELLO-FROM-PEER"), 10000);
        peer.destroy();
      }
      server.close();
      ctx.observe("dial", { dialPort, accepted: Boolean(peer), received: dialed });
      ctx.check("ATDT host:port opens a TCP connection to the host, CONNECT appears and data arrives", Boolean(peer) && /CONNECT/.test(dialed) && dialed.includes("HELLO-FROM-PEER"), JSON.stringify({ accepted: Boolean(peer), dialed }), "ULT-080");
    } finally {
      for (const s of sockets) s.destroy();
    }
  },
};
