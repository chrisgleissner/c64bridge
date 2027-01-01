// The mock Ultimate of a device task, run on the host behind a Unix socket: node device.mjs <checkout> <socket> <record> <probe.prg>
// It loads an uploaded PRG as the device does, plays the effect of probe.prg (the unit's ID at $C000) and records every request.
import http from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
const [checkout, socket, record, probeFile] = process.argv.slice(2);
const { startMockC64Server } = await import(`${checkout}/scripts/mockC64Server.mjs`);
const { state, baseUrl } = await startMockC64Server({ profile: "u64-ea0ec543" });
const flash = structuredClone(state.configs);
state.flashSnapshot = structuredClone(flash);
Object.assign(state.configs["Audio Mixer"], { "Vol Socket 1": "-3 dB", "Pan UltiSID 1": "Right 1", "Pan UltiSID 2": "Left 2" });
state.configs["SID Addressing"]["UltiSID 2 Address"] = "$DE00";
const initial = structuredClone(state.configs);
const serial = randomBytes(16), log = [];
const sha = (b) => createHash("sha256").update(b).digest("hex");
const probe = sha(readFileSync(probeFile));
const save = () => writeFileSync(record, JSON.stringify({ serial: serial.toString("hex"), probe, initial, flash, configs: state.configs, flashNow: state.flashSnapshot, log }));
save();
http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  const entry = { method: req.method, url: req.url };
  // PUT /v1/configs/<category>/<item>/<value> is the same as ...?value=<value>; the mock knows the second form only.
  const url = req.method === "PUT" ? req.url.replace(/^(\/v1\/configs\/[^/?]+\/[^/?]+)\/([^/?]+)$/, "$1?value=$2") : req.url;
  if (req.method === "POST" && url.startsWith("/v1/runners:run_prg")) {
    let prg = body;
    const type = req.headers["content-type"] ?? "";
    if (type.startsWith("multipart/")) {
      const part = [...(await new Response(body, { headers: { "content-type": type } }).formData()).values()].find((p) => typeof p !== "string");
      prg = Buffer.from(part ? await part.arrayBuffer() : []);
    }
    // The device resets the machine before it loads the program, and the KERNAL then clears $0200-$03FF.
    state.memory.fill(0, 0x0200, 0x0400);
    if (prg.length > 2) state.memory.set(prg.subarray(2, 2 + 0x10000 - prg.readUInt16LE(0)), prg.readUInt16LE(0));
    entry.prg = sha(prg);
    entry.configs = structuredClone(state.configs);
    if (entry.prg === probe) state.memory.set(serial, 0xc000);
  }
  const forward = http.request(baseUrl + url, { method: req.method, headers: req.headers }, (answer) => {
    entry.status = answer.statusCode;
    log.push(entry);
    save();
    res.writeHead(answer.statusCode, answer.headers);
    answer.pipe(res);
  });
  forward.on("error", () => res.destroy());
  forward.end(body);
}).listen(socket, () => console.log("ready"));
