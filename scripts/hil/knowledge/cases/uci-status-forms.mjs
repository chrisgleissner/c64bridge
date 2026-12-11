// Status strings and codes (data/ultimate/uci.md "Status strings"): the forms of the DOS, Network and Control targets,
// bare text for DOS file system failures, one code with two meanings (82 on DOS and Network), the Network codes that a
// server on this host can provoke (01, 02, 11, 82, 84), and the independence of DOS instances 1 and 2.
import { HOSTS } from "../device.mjs";
import { ascii } from "../uci-asm.mjs";
import { mismatch, runGroup } from "../uci-lab.mjs";
import { closedPort, hostAddressFor, startTcpServer } from "../hostserver.mjs";

const nm = (s) => [...ascii(s), 0];
const patch = (cmd, to) => ` ldy #16\n lda (outp),y\n sta cmd${cmd}+${to}\n`;
const e = (label, bytes, exp, after) => ({ label, bytes, exp, after });

export const commands = (ip, port, closed, port2) => [
  e("net.count", [3, 2], { status: "00,OK", respCount: 1 }),
  e("net.open", [3, 7, port & 255, port >> 8, ...ascii(ip)], { status: "00,OK", respCount: 1 }, [2, 3, 4].map((i) => patch(i, 2)).join("")),
  e("net.read.empty", [3, 0x10, 0, 0x10, 0x00], { status: /^02,NO DATA/ }),
  e("net.read.range", [3, 0x10, 0, 0xc1, 0x05], { status: /^82,PARAMETER/ }),
  e("net.close", [3, 9, 0], { status: "00,OK" }),
  e("net.refused", [3, 7, closed & 255, closed >> 8, ...ascii(ip)], { status: /^11,ERROR ON CONNECT: \d+/ }),
  e("net.nohost", [3, 7, 80, 0, ...ascii("h6-nohost.invalid")], { status: /^84,UNRESOLVED HOST/ }),
  e("net.open.closing", [3, 7, port2 & 255, port2 >> 8, ...ascii(ip)], { status: "00,OK" }, patch(8, 2)),
  e("net.read.closed", [3, 0x10, 0, 0x10, 0x00], { status: /^01,CONNECTION CLOSED BY HOST/ }),
  e("dos.stat.missing", [1, 8, ...nm("/Temp/kc-nofile.bin")], { status: /^82,FILE NOT FOUND/ }),
  e("dos.create.nodir", [1, 2, 6, ...nm("/Temp/kc-nodir/x.bin")], { status: /^[^0-9]/ }),
  e("dos2.cd", [2, 0x11, ...nm("/Temp")], { status: "00,OK" }),
  e("dos1.cd", [1, 0x11, ...nm("/")], { status: "00,OK" }),
  e("dos1.path", [1, 0x12], { resp: "/", status: "00,OK" }),
  e("dos2.path", [2, 0x12], { resp: /^\/Temp\/?$/, status: "00,OK" }),
];

/** Compare a slot with the expectation; mismatch() handles status and respCount, resp may be a RegExp. */
export function problems(slots, list) {
  const out = {};
  for (const x of list) { const bad = mismatch(slots[x.label], x.exp); if (bad.length) out[x.label] = bad; }
  return out;
}

/** Checks from the slots and the mismatches `bad` of `problems`. */
export function statusChecks(slots, bad) {
  const ok = (...l) => l.every((k) => !bad[k]);
  return [
    ["a DOS file system failure answers bare text (first character not a digit)", ok("dos.create.nodir"), JSON.stringify(bad["dos.create.nodir"] ?? slots["dos.create.nodir"].status), "UCI-071"],
    ["code 82 means FILE NOT FOUND on DOS and PARAMETER(S) OUT OF RANGE on Network", ok("dos.stat.missing", "net.read.range"), JSON.stringify([slots["dos.stat.missing"].status, slots["net.read.range"].status]), "UCI-072"]  /* the two expected texts differ, so no separate inequality is needed */,
    ["Network: 02,NO DATA with nothing waiting, 82 for a READ_SOCKET above 1472 bytes, 84 for an unresolved host, 11,ERROR ON CONNECT for a closed port, 01 when the server closed the connection", ok("net.read.empty", "net.read.range", "net.nohost", "net.refused", "net.read.closed", "net.open", "net.open.closing"), JSON.stringify(bad), "UCI-075"],
    ["DOS instance 2 keeps its own current directory when instance 1 changes to the root", ok("dos2.cd", "dos1.cd", "dos1.path", "dos2.path"), JSON.stringify(bad), "UCI-077"],
  ];
}

export default {
  assertions: ["A:UCI-071", "A:UCI-072", "A:UCI-075", "A:UCI-077"],
  targets: ["u64", "c64u", "u2"],
  description: "UCI status strings: bare text of a DOS failure, 82 on DOS and Network, Network codes 01, 02, 11, 82, 84, DOS instances 1 and 2",
  timeoutMs: 180000,
  async run(ctx) {
    const ip = hostAddressFor(HOSTS[ctx.target]);
    const a = await startTcpServer(ip), b = await startTcpServer(ip, { closeNow: true });
    const closed = await closedPort();
    await ctx.configSet("C64 and Cartridge Settings", "Command Interface", "Enabled");
    try {
      const list = commands(ip, a.port, closed, b.port);
      const slots = await runGroup(ctx, list);
      const bad = problems(slots, list);
      ctx.observe("slots", Object.fromEntries(list.map((x) => [x.label, { status: slots[x.label].status, resp: slots[x.label].resp.slice(0, 20) }])));
      for (const [k, v, d, id] of statusChecks(slots, bad)) ctx.check(k, v, d, id);
    } finally {
      await a.close();
      await b.close();
    }
  },
};
