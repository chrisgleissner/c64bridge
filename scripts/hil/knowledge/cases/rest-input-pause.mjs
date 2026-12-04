// REST column of doc/vice/vice-bm-vs-c64u-rest.md (audit vice, physical candidates 1, 2 and 4):
//   machine:input keyboard tap at the BASIC prompt (the letter appears at the cursor, nothing stays held);
//   machine:input joystick port 2 fire press / release seen by a program reading $DC00;
//   machine:pause holds the CPU (two readmem 1 s apart identical) until machine:resume;
//   POST writemem with a 300-byte attachment (PUT is limited to 128 bytes).
// Every input is released at the end; the runner resets the machine afterwards.
import { BASIC_STUB } from "../device.mjs";

const json = (o) => ({ body: JSON.stringify(o), headers: { "Content-Type": "application/json" } });

// $C000 / $C001 = AND of all $DC00 reads with DDRA $FF / $00, $C002 = AND of $DC01 reads, since the last clear (the host writes $FF $FF),
// $C100-$C102 = loop counter.
const loopProgram = `${BASIC_STUB}
start: sei
 lda #$ff
 sta $c000
 sta $c001
 sta $c002
 lda #0
 sta $c100
 sta $c101
 sta $c102
 lda #$a5
 sta $c0ff
loop: lda #$ff
 sta $dc02
 lda $dc00
 and $c000
 sta $c000
 lda #$00
 sta $dc02
 lda $dc00
 and $c001
 sta $c001
 lda $dc01
 and $c002
 sta $c002
 inc $c100
 bne loop
 inc $c101
 bne loop
 inc $c102
 jmp loop
`;

export default {
  // MON-107 (VICE monitor wire layout) and REST-077 (PUT writemem, up to 128 bytes) are not checked here; the POST
  // writemem of 300 bytes is recorded with a check that names no ID.
  assertions: ["A:VICE-014", "A:VICE-015", "A:REST-082", "A:REST-129"],
  targets: ["u64", "c64u"],
  needs: ["machine:input", "config:U64 Specific Settings"],
  description: "REST machine:input keyboard tap and joystick fire, machine:pause/resume against readmem, POST writemem of 300 bytes",
  timeoutMs: 90000,
  async run(ctx) {
    const input = async (events) => ctx.rest("POST", "/v1/machine:input", json({ events }));
    try {
      // Keyboard tap at the READY prompt.
      await ctx.reset();
      await ctx.sleep(2500);
      const p = await ctx.readmem(0xd1, 3);
      const cell = (p[0] | (p[1] << 8)) + p[2];
      const before = (await ctx.readmem(cell, 1))[0];
      const r = await input([{ kind: "keyboard", inputs: ["a"], transition: "tap" }]);
      await ctx.sleep(400);
      const after = (await ctx.readmem(cell, 1))[0];
      const state = (await ctx.rest("GET", "/v1/machine:input")).json;
      ctx.observe("keyboardTap", { status: r.status, cursorCell: `$${cell.toString(16)}`, before: `$${before.toString(16)}`, after: `$${after.toString(16)}`, keysHeldAfter: state?.keyboard?.inputs });
      ctx.check("tap a prints A (screen code $01) at the cursor", after === 0x01, `$${after.toString(16)}`, ["REST-082", "VICE-014", "REST-129"]);
      ctx.check("no key held after the tap", Array.isArray(state?.keyboard?.inputs) && state.keyboard.inputs.length === 0, JSON.stringify(state?.keyboard), ["REST-082", "REST-129"]);

      // Joystick port 2 fire, with Joystick Swapper as found and with the other value (restored by the runner).
      await ctx.runPrg(loopProgram);
      await ctx.waitByte(0xc0ff, (b) => b === 0xa5, { firstDelayMs: 800, timeoutMs: 10000 });
      const h = (b) => `$${b.toString(16)}`;
      const fire = async () => {
        await ctx.writemem(0xc000, [0xff, 0xff, 0xff]);
        await ctx.sleep(200);
        const [idle, idleIn, idleB] = await ctx.readmem(0xc000, 3);
        const pr = await input([{ kind: "joystick", port: 2, inputs: ["fire"], transition: "press" }]);
        await ctx.sleep(300);
        await ctx.writemem(0xc000, [0xff, 0xff, 0xff]);
        await ctx.sleep(300);
        const [pressed, pressedIn, pressedB] = await ctx.readmem(0xc000, 3);
        const held = (await ctx.rest("GET", "/v1/machine:input")).json?.joysticks;
        const rl = await input([{ kind: "joystick", port: 2, inputs: ["fire"], transition: "release" }]);
        await ctx.sleep(200);
        await ctx.writemem(0xc000, [0xff, 0xff, 0xff]);
        await ctx.sleep(300);
        const [released, releasedIn, releasedB] = await ctx.readmem(0xc000, 3);
        return { pressStatus: pr.status, releaseStatus: rl.status, dc00DdraFF: [idle, pressed, released].map(h).join(" "), dc00Ddra00: [idleIn, pressedIn, releasedIn].map(h).join(" "), dc01: [idleB, pressedB, releasedB].map(h).join(" "), stateWhilePressed: held?.find((j) => j.port === 2)?.inputs,
          seenOn: (pressedIn & 0x10) === 0 ? "$DC00 (C64 port 2)" : (pressedB & 0x10) === 0 ? "$DC01 (C64 port 1)" : "neither" };
      };
      const swapFound = await ctx.configGet("U64 Specific Settings", "Joystick Swapper");
      const joy = { [swapFound]: await fire() };
      const other = swapFound === "Swapped" ? "Normal" : "Swapped";
      await ctx.configSet("U64 Specific Settings", "Joystick Swapper", other);
      joy[other] = await fire();
      ctx.observe("joystickFire", { order: "idle pressed released (AND of reads)", joystickSwapperFound: swapFound, ...joy });
      ctx.check("REST joystick port 2 reaches C64 port 2 with Swapper Normal", joy.Normal?.seenOn === "$DC00 (C64 port 2)", JSON.stringify(joy.Normal), "REST-129");
      ctx.check("REST joystick port 2 reaches C64 port 1 with Swapper Swapped", joy.Swapped?.seenOn === "$DC01 (C64 port 1)", JSON.stringify(joy.Swapped), "REST-129");

      // Pause / resume.
      const c0 = await ctx.readmem(0xc100, 3);
      const pa = await ctx.rest("PUT", "/v1/machine:pause");
      const c1 = await ctx.readmem(0xc100, 3);
      await ctx.sleep(1000);
      const c2 = await ctx.readmem(0xc100, 3);
      const re = await ctx.rest("PUT", "/v1/machine:resume");
      await ctx.sleep(200);
      const c3 = await ctx.readmem(0xc100, 3);
      const hx = (b) => Buffer.from(b).toString("hex");
      ctx.observe("pause", { pauseStatus: pa.status, resumeStatus: re.status, running: hx(c0), paused1: hx(c1), paused2After1s: hx(c2), resumed: hx(c3) });
      ctx.check("paused reads identical, counter moves after resume", hx(c1) === hx(c2) && hx(c3) !== hx(c2), `${hx(c1)} ${hx(c2)} ${hx(c3)}`, "VICE-015");

      // POST writemem 300 bytes.
      const data = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 13 + 5) & 255));
      const w = await ctx.rest("POST", "/v1/machine:writemem?address=C200", { body: data, headers: { "Content-Type": "application/octet-stream" } });
      const back = await ctx.readmem(0xc200, 300);
      ctx.observe("postWritemem300", { status: w.status, body: w.text.slice(0, 120), readBackEqual: back.equals(data) });
      ctx.check("POST writemem 300 bytes", w.status === 200 && back.equals(data), `${w.status} ${w.text.slice(0, 80)}`);
    } finally {
      await input([{ kind: "joystick", port: 2, inputs: ["fire"], transition: "release" }]).catch(() => {});
      await ctx.rest("PUT", "/v1/machine:resume").catch(() => {});
      const st = (await ctx.rest("GET", "/v1/machine:input")).json;
      ctx.observe("inputStateAtEnd", { keyboard: st?.keyboard?.inputs, joysticks: st?.joysticks });
    }
  },
};
