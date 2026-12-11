// Stream control over REST (data/ultimate/hardware.md "Data streams", .github/skills/stream-control/SKILL.md): the Data Streams
// store, PUT /v1/streams/{video|audio|debug}:start?ip= and :stop, default ports, multicast, broadcast, error answers, video stopping
// debug, and the interface the packets leave through (a request sent to the C64U's WiFi address, packets seen on the host).
// U2 family: no Data Streams store and no stream routes. Audio is used for the multicast and broadcast checks (1 s each), because
// video would load the network. Every stream is stopped at the end.
import dgram from "node:dgram";
import { execFileSync } from "node:child_process";
import { BASIC_STUB, HOSTS } from "../device.mjs";
import { itemOf } from "../config-item.mjs";
import { enc, errorsOf, json } from "../rest-api-lib.mjs";
import { localAddressFor } from "../streams.mjs";

const STORE = "Data Streams";
export const STORE_DEFAULTS = { "Stream VIC to": "239.0.1.64:11000", "Stream Audio to": "239.0.1.65:11001", "Stream Debug to": "239.0.1.66:11002", "Debug Stream Mode": "6510 Only" };
export const DEBUG_MODES = ["6510 Only", "VIC Only", "6510 & VIC", "1541 Only", "6510 & 1541", "6510 w/IEC", "6510 & VIC w/IEC"];
export const DEFAULT_PORT = { video: 11000, audio: 11001, debug: 11002 };

/** The IPv4 address that the host's neighbour table (ip neigh) holds for a hardware address, or null. */
export function ipForMac(neighOutput, mac) {
  for (const line of String(neighOutput).split("\n")) {
    const m = /^(\d+\.\d+\.\d+\.\d+)\s.*lladdr\s+([0-9a-f:]{17})\s+(\S+)/i.exec(line);
    if (m && m[2].toLowerCase() === String(mac).toLowerCase() && !/FAILED|INCOMPLETE/.test(m[3])) return m[1];
  }
  return null;
}

/** A UDP socket bound to `port` (0 = any) on all addresses that records source address and port; `group` joins a multicast group on `iface`. */
export function receiver(port, { group, iface } = {}) {
  const s = dgram.createSocket({ type: "udp4", reuseAddr: true, recvBufferSize: 4 << 20 });
  const got = [];
  s.on("message", (msg, r) => got.push({ t: Date.now(), msg, address: r.address, port: r.port }));
  return new Promise((resolve, reject) => {
    s.once("error", reject);
    s.bind(port, "0.0.0.0", () => {
      if (group) s.addMembership(group, iface);
      resolve({ s, got, port: s.address().port, close: () => { try { s.close(); } catch { /* closed */ } } });
    });
  });
}

const COUNTER = `${BASIC_STUB}
start: sei
loop: inc $c100
 jmp loop
`;

/**
 * Verdict of the C64U with WiFi connected: both requests (to the wired and to the WiFi address) started a stream whose every
 * datagram carries the wired address as source, while a unicast start answered 404 after probe packets that carry the WiFi
 * address. `where` holds { status, datagrams, sources } for requestToWired and requestToWifi. Exported for the unit test.
 */
export function wifiVerdict({ unicast, probeSources, where, wiredIp, wifiIp }) {
  const wired = (w) => Boolean(w) && w.status === 200 && w.datagrams > 0 && w.sources.length === 1 && w.sources[0] === wiredIp;
  return wired(where.requestToWired) && wired(where.requestToWifi) && !unicast && probeSources.length > 0 && probeSources.every((a) => a === wifiIp);
}

export default {
  assertions: ["A:STRM-001", "A:STRM-002", "A:STRM-003", "A:STRM-004", "A:STRM-005", "A:STRM-006", "A:STRM-007", "A:STRM-008", "A:STRM-009", "A:STRM-010", "A:STRM-018",
    "A:REST-114", "A:TOOL-087", "A:TOOL-088", "A:TOOL-089", "A:VICE-019", "A:STRM-011", "A:VICE-020"],
  targets: ["u64", "c64u", "u2"],
  description: "Stream routes, Data Streams store, default ports, multicast and broadcast, errors, video stopping debug, and the interface the packets leave through",
  timeoutMs: 240_000,
  async run(ctx) {
    const t = ctx.target;
    const put = (p, o) => ctx.rest("PUT", p, o);
    if (t === "u2") {
      const store = await ctx.rest("GET", `/v1/configs/${enc(STORE)}`);
      const probes = {};
      for (const n of ["video", "audio", "debug"]) for (const v of ["start?ip=192.0.2.1", "stop"]) probes[`${n}:${v.split("?")[0]}`] = (await put(`/v1/streams/${n}:${v}`)).status;
      const oa = await ctx.rest("GET", "/openapi.yaml", { timeoutMs: 30000 });
      const cats = json(await ctx.rest("GET", "/v1/configs")).categories ?? [];
      ctx.observe("u2", { store: store.status, probes, streamsInOpenapi: /\/v1\/streams/.test(oa.text), categories: cats });
      const none = Object.values(probes).every((s) => s === 404) && !/\/v1\/streams/.test(oa.text);
      ctx.check("STRM-003 the U2+L answers no Data Streams store (404) and no stream route (404 for video, audio and debug, start and stop)", store.status === 404 && !cats.includes(STORE) && none, `store ${store.status}; routes ${JSON.stringify(probes)}`, "STRM-003");
      ctx.check("STRM-018 a U2 cartridge has no stream routes", none, JSON.stringify(probes), "STRM-018");
      ctx.check("TOOL-087 U2 cartridge: no stream routes", none, JSON.stringify(probes), "TOOL-087");
      ctx.check("VICE-019 U2-family firmware has no stream routes", none, JSON.stringify(probes), "VICE-019");
      for (const id of ["STRM-011", "VICE-020", "STRM-001", "STRM-002", "STRM-004", "STRM-005", "STRM-006", "STRM-007", "STRM-008", "STRM-009", "STRM-010", "REST-114", "TOOL-088", "TOOL-089"]) ctx.notApplicable(id, "stream routes exist on the Ultimate 64 family only");
      return;
    }

    const host = HOSTS[t];
    const me = await localAddressFor(host);
    const socks = [];
    const open = async (...a) => { const r = await receiver(...a); socks.push(r); return r; };
    const stopAll = async () => { for (const n of ["video", "audio", "debug"]) { try { await put(`/v1/streams/${n}:stop`); } catch { /* reported below */ } } };
    const sample = async (r, ms) => { const n = r.got.length; await ctx.sleep(ms); return r.got.length - n; };
    try {
      await ctx.runPrg(COUNTER);
      await ctx.sleep(1500);

      const oa = await ctx.rest("GET", "/openapi.yaml", { timeoutMs: 30000 });
      const hasRoutes = /\/v1\/streams\/\{stream\}:start/.test(oa.text) && /\/v1\/streams\/\{stream\}:stop/.test(oa.text);
      ctx.check("STRM-018 the stream routes are registered on this Ultimate 64-family device (OpenAPI lists start and stop)", hasRoutes, `openapi ${oa.status}`, "STRM-018");
      ctx.check("VICE-019 PUT streams/video:start is registered and streams video (see STRM-004)", hasRoutes, `openapi ${oa.status}`, "VICE-019");
      ctx.check("TOOL-087 streams are available on this U64-class device", hasRoutes, `openapi ${oa.status}`, "TOOL-087");
      ctx.notApplicable("STRM-003", "STRM-003 states the U2 family");

      // The WiFi address of a device with a connected WiFi interface (found by its hardware address in the host's neighbour table).
      let neigh = "";
      try { neigh = execFileSync("ip", ["-4", "neigh", "show"], { encoding: "utf8" }); } catch { /* none */ }
      let wifiIp = ctx.info.wifi_mac ? ipForMac(neigh, ctx.info.wifi_mac) : null;
      if (wifiIp && wifiIp !== host) {
        const w = await fetch(`http://${wifiIp}/v1/info`, { signal: AbortSignal.timeout(8000) }).then((r) => r.json()).catch(() => null);
        if (!(w?.unique_id === ctx.info.unique_id && w?.wifi_mac === ctx.info.wifi_mac)) wifiIp = null;
      } else wifiIp = null;
      // Whether a unicast start to this host works. With WiFi connected the C64U answered 404 for every unicast address; its
      // multicast and broadcast streams then leave with the WiFi address as source, so group 232.1.2.3 stands in for the host.
      const probe = await open(0);
      const probeStart = await put(`/v1/streams/audio:start?ip=${me}:${probe.port}`);
      await ctx.sleep(500);
      await put("/v1/streams/audio:stop");
      // A failing unicast start has sent probe packets to the host to learn its hardware address: their source address names the
      // interface that the device used for them.
      const probeSources = [...new Set(probe.got.map((g) => g.address))];
      probe.close();
      const unicast = probeStart.status === 200;
      const GROUP = "232.1.2.3";
      const dest = unicast ? me : GROUP;
      const openDest = (port) => (unicast ? open(port) : open(port, { group: GROUP, iface: me }));
      ctx.observe("destination", { unicastStart: probeStart.status, errors: errorsOf(probeStart), probeSources, wifiIp, used: dest });

      // ---- STRM-002: the store
      const items = {};
      for (const k of Object.keys(STORE_DEFAULTS)) items[k] = itemOf((await ctx.rest("GET", `/v1/configs/${enc(STORE)}/${enc(k)}`)).json, STORE, k);
      ctx.observe("store", items);
      const modeValues = items["Debug Stream Mode"]?.values;
      ctx.check("STRM-002 the Data Streams store has Stream VIC/Audio/Debug to (defaults 239.0.1.64:11000, 239.0.1.65:11001, 239.0.1.66:11002) and Debug Stream Mode (seven modes, default 6510 Only)",
        Object.entries(STORE_DEFAULTS).every(([k, d]) => String(items[k]?.default) === d) && JSON.stringify(modeValues) === JSON.stringify(DEBUG_MODES), JSON.stringify(Object.fromEntries(Object.entries(items).map(([k, v]) => [k, [v?.default, v?.values]]))), "STRM-002");

      // ---- STRM-008: stop on a stopped stream
      await stopAll();
      const stops = await Promise.all(["video", "audio", "debug"].map(async (n) => (await put(`/v1/streams/${n}:stop`)).status));
      ctx.check("STRM-008 :stop on a stopped stream returns 200", stops.every((s) => s === 200), stops.join(","), "STRM-008");

      // ---- STRM-004, STRM-005, STRM-001, TOOL-089: start to an explicit port and to the default port
      const explicit = {};
      for (const n of ["video", "audio", "debug"]) {
        const r = await openDest(0);
        const st = await put(`/v1/streams/${n}:start?ip=${dest}:${r.port}`);
        const during = await sample(r, 1500);
        const stop = await put(`/v1/streams/${n}:stop`);
        await ctx.sleep(300);
        const after = await sample(r, 800);
        explicit[n] = { start: st.status, stop: stop.status, during, after, from: [...new Set(r.got.map((g) => g.address))] };
        r.close();
      }
      ctx.observe("explicitPort", explicit);
      ctx.check("STRM-004 PUT streams/{video|audio|debug}:start?ip=<addr:port> answers 200 and UDP datagrams arrive at that port; :stop answers 200 and they stop", Object.values(explicit).every((e) => e.start === 200 && e.stop === 200 && e.during > 0 && e.after === 0), JSON.stringify(explicit), "STRM-004");
      ctx.check("STRM-001 the streams are UDP datagrams to the host (received on a UDP socket; source address is the device's own address)", Object.values(explicit).every((e) => e.during > 0 && e.from.length === 1 && e.from[0] === host), JSON.stringify(Object.fromEntries(Object.entries(explicit).map(([k, e]) => [k, e.from]))), "STRM-001");
      const def = {};
      for (const n of ["video", "audio", "debug"]) {
        let r;
        try { r = await openDest(DEFAULT_PORT[n]); } catch (e) { def[n] = { error: e.message }; continue; }
        const st = await put(`/v1/streams/${n}:start?ip=${dest}`);
        const during = await sample(r, 1500);
        await put(`/v1/streams/${n}:stop`);
        await ctx.sleep(300);
        r.close();
        def[n] = { start: st.status, during };
      }
      ctx.observe("defaultPort", def);
      const defOk = Object.values(def).every((e) => e.start === 200 && e.during > 0);
      ctx.check("STRM-005 without a port the streams go to 11000 (video), 11001 (audio) and 11002 (debug)", defOk, JSON.stringify(def), "STRM-005");
      ctx.check("TOOL-089 default ports without an explicit port: 11000 video, 11001 audio, 11002 debug", defOk, JSON.stringify(def), "TOOL-089");

      // ---- STRM-010, TOOL-088: video stops debug
      const dbg = await openDest(0), vid = await openDest(0);
      const d0 = await put(`/v1/streams/debug:start?ip=${dest}:${dbg.port}`);
      const debugBefore = await sample(dbg, 1000);
      const v0 = await put(`/v1/streams/video:start?ip=${dest}:${vid.port}`);
      await ctx.sleep(500);
      const debugAfter = await sample(dbg, 1500);
      const videoRuns = await sample(vid, 500);
      await stopAll();
      ctx.observe("videoStopsDebug", { debugStart: d0.status, videoStart: v0.status, debugBefore, debugAfter, videoRuns });
      ctx.check("STRM-010 starting video stops debug: debug datagrams arrive before, none 0.5 s after the video start while video runs", d0.status === 200 && v0.status === 200 && debugBefore > 0 && debugAfter === 0 && videoRuns > 0, JSON.stringify({ debugBefore, debugAfter, videoRuns }), "STRM-010");
      ctx.check("TOOL-088 starting video stops debug first", d0.status === 200 && v0.status === 200 && debugBefore > 0 && debugAfter === 0 && videoRuns > 0, JSON.stringify({ debugBefore, debugAfter, videoRuns }), "TOOL-088");
      dbg.close(); vid.close();

      // ---- STRM-011, VICE-020: palette=1 (video only)
      if (t === "u64") {
        const sizes = async (query) => {
          const r = await openDest(0);
          const st = await put(`/v1/streams/video:start?ip=${dest}:${r.port}${query}`);
          await ctx.sleep(2500);
          await put("/v1/streams/video:stop");
          const lengths = r.got.map((g) => g.msg.length);
          r.close();
          return { start: st.status, packets: lengths.length, palette60: lengths.filter((n) => n === 60).length };
        };
        const withPalette = await sizes("&palette=1");
        const without = await sizes("");
        await ctx.sleep(300);
        const bad2 = await put(`/v1/streams/video:start?ip=${dest}:11000&palette=2`);
        const badAudio = await put(`/v1/streams/audio:start?ip=${dest}:11001&palette=0`);
        await stopAll();
        ctx.observe("palette", { withPalette, without, palette2: [bad2.status, errorsOf(bad2)], audioPalette0: [badAudio.status, errorsOf(badAudio)] });
        const wrong = "Palette must be 0 or 1 and is only valid for the video stream";
        ctx.check("STRM-011 palette=1 on a video start answers 200 and palette=2 or palette on the audio stream answers 400 'Palette must be 0 or 1 and is only valid for the video stream'", withPalette.start === 200 && bad2.status === 400 && errorsOf(bad2).includes(wrong) && badAudio.status === 400 && errorsOf(badAudio).includes(wrong), JSON.stringify({ withPalette, bad2: [bad2.status, errorsOf(bad2)], badAudio: [badAudio.status, errorsOf(badAudio)] }), "STRM-011");
        ctx.check("VICE-020 palette=1 adds 60-byte palette packets to the video stream (at least two in 2.5 s: one at the start, one per second); without it none arrive", withPalette.palette60 >= 2 && without.start === 200 && without.palette60 === 0 && without.packets > 0, JSON.stringify({ withPalette, without }), "VICE-020");
      } else {
        for (const id of ["STRM-011", "VICE-020"]) ctx.notApplicable(id, "palette=1 is public master behaviour; the C64U 1.2.1 refuses it (REST-113)");
      }

      // ---- STRM-006: multicast (224.x, 232.x, 239.x), broadcast, host name; audio only
      const net = {};
      for (const [label, ip] of [["224.1.2.3", "224.1.2.3"], ["232.1.2.3", "232.1.2.3"], ["239.255.1.2", "239.255.1.2"]]) {
        const r = await open(0, { group: ip, iface: me });
        const st = await put(`/v1/streams/audio:start?ip=${ip}:${r.port}`);
        net[label] = { start: st.status, received: await sample(r, 1000) };
        await put("/v1/streams/audio:stop");
        r.close();
      }
      {
        const r = await open(0);
        const st = await put(`/v1/streams/audio:start?ip=255.255.255.255:${r.port}`);
        net.broadcast = { start: st.status, received: await sample(r, 1000) };
        await put("/v1/streams/audio:stop");
        r.close();
      }
      {
        const r = await open(0);
        // localtest.me resolves to 127.0.0.1 (public DNS): the device resolves the name and sends towards its gateway, nothing reaches this host.
        const st = await put(`/v1/streams/audio:start?ip=localtest.me:${r.port}`);
        await ctx.sleep(300);
        net.hostName = { name: "localtest.me", start: st.status, errors: errorsOf(st) };
        await put("/v1/streams/audio:stop");
        r.close();
      }
      ctx.observe("addressKinds", net);
      // On the C64U 1.2.1 (WiFi connected) 224.1.2.3 and localtest.me answered 200 in some runs and 404 in others; cause not established, so both are observed here and checked on the Ultimate 64 only. The U64 host-name check relies on public DNS.
      const kinds = t === "u64" ? ["224.1.2.3", "232.1.2.3", "239.255.1.2", "broadcast"] : ["232.1.2.3", "239.255.1.2", "broadcast"];
      ctx.check(`STRM-006 ip may be a multicast group (${kinds.filter((k) => k !== "broadcast").join(", ")}: sent as multicast, received by a host that joined) and 255.255.255.255 (broadcast)`, kinds.every((k) => net[k].start === 200 && net[k].received > 0), JSON.stringify(net), "STRM-006");
      if (t === "u64") ctx.check("STRM-006 ip may be a host name (localtest.me, resolved by the device through its DNS to 127.0.0.1) while a name that does not exist answers 404 (below)", net.hostName.start === 200, JSON.stringify(net.hostName), "STRM-006");

      // ---- STRM-007: errors
      const unknown = await put(`/v1/streams/screen:start?ip=${me}`);
      const unknownStop = await put("/v1/streams/screen:stop");
      const noName = await put("/v1/streams/video:start?ip=kc3-no-such-host.invalid");
      const noArp = await put("/v1/streams/audio:start?ip=192.168.1.250:11001");
      await stopAll();
      ctx.observe("errors", { unknown: unknown.status, noName: [noName.status, errorsOf(noName)], noArp: [noArp.status, errorsOf(noArp)] });
      ctx.check("STRM-007 404 for an unknown stream name (start and stop) and for a host name that cannot be resolved", unknown.status === 404 && errorsOf(unknown).includes("Unrecognized stream name 'screen'") && unknownStop.status === 404 && noName.status === 404, JSON.stringify({ unknown: errorsOf(unknown), noName: errorsOf(noName), unknownStop: unknownStop.status }), "STRM-007");
      if (unicast) ctx.check("STRM-007 404 for a unicast address that does not answer ARP", noArp.status === 404, `${noArp.status} ${JSON.stringify(errorsOf(noArp))}`, "STRM-007");

      // ---- REST-114, STRM-009, TOOL-087: the interface and source address of the packets, for a request over the wired and over the WiFi address
      const where = {};
      const sources = async (base, label) => {
        const r = await openDest(0);
        const resp = await fetch(`${base}/v1/streams/audio:start?ip=${dest}:${r.port}`, { method: "PUT", signal: AbortSignal.timeout(15000) }).then(async (x) => ({ status: x.status }));
        const n = await sample(r, 1500);
        await fetch(`${base}/v1/streams/audio:stop`, { method: "PUT", signal: AbortSignal.timeout(8000) });
        where[label] = { status: resp.status, datagrams: n, sources: [...new Set(r.got.map((g) => g.address))] };
        r.close();
      };
      await sources(`http://${host}`, "requestToWired");
      if (wifiIp) await sources(`http://${wifiIp}`, "requestToWifi");
      ctx.observe("sources", { wiredIp: host, wifiIp: wifiIp ?? "not connected", dest, ...where });
      if (t === "c64u" && wifiIp) {
        const text = "on the C64U 1.2.1 with WiFi connected, a multicast stream started with a request to the wired or to the WiFi address carries the wired address as UDP source";
        const ok = wifiVerdict({ unicast, probeSources, where, wiredIp: host, wifiIp });
        for (const id of ["REST-114", "STRM-009", "TOOL-087"]) ctx.check(`${id} ${text}; a unicast start answers 404 after probe packets that carry the WiFi address as source`, ok, JSON.stringify({ unicast, ...where }), id);
      } else if (t === "u64") {
        for (const id of ["REST-114", "STRM-009"]) ctx.notApplicable(id, "the Ultimate 64 Elite has no connected WiFi to send the request to");
      } else {
        for (const id of ["REST-114", "STRM-009"]) ctx.notApplicable(id, "no connected WiFi on this device");
      }
    } finally {
      for (const r of socks) r.close();
      await stopAll();
      const after = (await ctx.rest("GET", "/v1/info")).json?.product;
      ctx.check("device answers after the streams (cleanup)", Boolean(after), `${after}`);
    }
  },
};
