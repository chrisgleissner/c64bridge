// Does a gate-on written to the Socket 1 window also reach Socket 2? (data/ultimate/multisid.md, Detection, MSID-044), in
// the 10-SID map. A 6510 program presets voice 3 of both sockets (attack 0, sustain 15, gate off, volume 15), so a gate-on
// that reaches Socket 2 shows as ENV3 $FF there. The 6510 program writes the gate-on to Socket 1 ($D452), reads ENV3 of
// both sockets a few frames later, writes the gate-off and waits for the release, once per trial. The host does the same
// by REST. Measured on a C64 Ultimate 1.2.1: no crosstalk for about 15 s after the program started, then every gate-on
// to Socket 1 also gates Socket 2 (a reset of the C64 clears it).
import { BASIC_STUB, HOSTS } from '../device.mjs';
import { captureAudio, stereoLevels } from '../audio.mjs';

/** Where a series of Socket 2 ENV3 readings (0 or not) turns on: index of the first non-zero reading, transitions, readings after. */
export function leakProfile(values) {
  const first = values.findIndex((v) => v !== 0);
  let transitions = 0;
  for (let i = 1; i < values.length; i++) if ((values[i] !== 0) !== (values[i - 1] !== 0)) transitions++;
  const after = first < 0 ? [] : values.slice(first);
  return { trials: values.length, first, transitions, afterCount: after.length, afterAllSet: after.every((v) => v === 0xff), leaks: values.filter((v) => v !== 0).length };
}

const preset = [0xd440, 0xd460].map(a => [[0x12, 0x20], [0x13, 0x00], [0x14, 0xf0], [0x0e, 0xff], [0x0f, 0x3f], [0x18, 0x0f]]
  .map(([o, v]) => ` lda #$${v.toString(16)}\n sta $${(a + o).toString(16)}`).join('\n')).join('\n');

const frames = (n, tag) => ` ldx #${n}
${tag}1: lda $d012
 bne ${tag}1
 lda $d011
 bmi ${tag}1
${tag}2: lda $d012
 beq ${tag}2
 dex
 bne ${tag}1`;

/**
 * Presets both sockets; with `trials`, runs that many 6510 trials and stores four bytes per trial at $C000 + 4 i: ENV3 of
 * Socket 1 and Socket 2 before the gate-on write, and ENV3 of both three frames after the write. `gate` is the address
 * of the voice 3 control register that gets the gate-on write ($D452 Socket 1, $D472 Socket 2), or null for no write.
 */
export function socketProgram(trials = 0, gate = 0xd452, wait = 3, initial = 5) {
  const g = gate ? gate.toString(16) : null;
  return `${BASIC_STUB}
start: sei
 lda #0
 sta $cfff
${preset}
${frames(initial, 'f0')}
${trials ? ` lda #0
 sta $fb
 lda #$c0
 sta $fc
 lda #${trials & 255}
 sta $fd
 lda #${trials >> 8}
 sta $fe
trial: ldy #0
 lda $d45c
 sta ($fb),y
 iny
 lda $d47c
 sta ($fb),y
${g ? ` lda #$21
 sta $${g}` : ''}
${frames(wait, 'f1')}
 ldy #2
 lda $d45c
 sta ($fb),y
 iny
 lda $d47c
 sta ($fb),y
${g ? ` lda #$20
 sta $${g}` : ''}
${frames(wait, 'f2')}
 clc
 lda $fb
 adc #4
 sta $fb
 bcc nc
 inc $fc
nc: lda $fd
 bne dec1
 dec $fe
dec1: dec $fd
 lda $fd
 ora $fe
 bne trial` : ''}
 lda #$a5
 sta $cfff
hold: jmp hold
`;
}

const FRAME_HZ = 985248 / (63 * 312); // PAL: 50.125 Hz
const HOLD_TRIALS = 600, WAIT = 1, INITIAL = 5;
const frameOfTrial = (i) => INITIAL + 2 * WAIT * i; // frames from the start of the program to the gate-on of trial i

export default {
  assertions: ['A:MSID-044'],
  targets: ['c64u'],
  needs: ['config:SID Addressing', 'streams'],
  description: `Gate-on to Socket 1 against Socket 2 ENV3 and sound: ${HOLD_TRIALS} 6510 trials in each direction and REST trials over 30 s`,
  timeoutMs: 400000,
  async run(ctx) {
    await ctx.configSet('U64 Specific Settings', 'Turbo Control', 'Off');
    const map = { 'Auto Address Mirroring': 'Disabled', 'UltiSID Range Split': '1/4 (A7,A8)', 'UltiSID 1 Address': '$D400', 'UltiSID 2 Address': '$D420', 'Ext DualSID Range Split': 'Off', 'SID Socket 1 Address': '$D440', 'SID Socket 2 Address': '$D460' };
    for (const [item, value] of Object.entries(map)) await ctx.configSet('SID Addressing', item, value);
    for (const n of [1, 2]) await ctx.configSet('SID Sockets Configuration', `SID Socket ${n}`, 'Enabled');
    const detected = [await ctx.configGet('SID Sockets Configuration', 'SID Detected Socket 1'), await ctx.configGet('SID Sockets Configuration', 'SID Detected Socket 2')];
    ctx.observe('socketsDetected', detected);
    if (!detected.every(d => d && d !== 'None')) { ctx.notApplicable('MSID-044', `needs a SID in both sockets; detected ${detected.join(', ')}`); return; }
    const out = {};
    ctx.observe('trials', out);

    // 6510 trials, gate-on to Socket 1, then to Socket 2.
    const cpuRun = async (gate) => {
      await ctx.runPrg(socketProgram(HOLD_TRIALS, gate, WAIT, INITIAL));
      await ctx.waitByte(0xcfff, b => b === 0xa5, { firstDelayMs: Math.ceil(frameOfTrial(HOLD_TRIALS) / FRAME_HZ) * 1000 + 2000, timeoutMs: 60000 });
      const raw = await ctx.readmem(0xc000, 4 * HOLD_TRIALS);
      const col = (k) => Array.from({ length: HOLD_TRIALS }, (_, i) => raw[4 * i + k]);
      return { idle1: col(0), idle2: col(1), post1: col(2), post2: col(3) };
    };
    const s1 = await cpuRun(0xd452);
    const profile = leakProfile(s1.post2);
    const onsetFrames = frameOfTrial(profile.first), onsetSeconds = onsetFrames / FRAME_HZ;
    out.gateSocket1 = { socket1On: s1.post1.filter(v => v === 0xff).length, profile, onsetFrames, onsetSeconds: +onsetSeconds.toFixed(1), idleLeaks: s1.idle2.filter(v => v !== 0).length };
    const s2 = await cpuRun(0xd472);
    out.gateSocket2 = { socket2On: s2.post2.filter(v => v === 0xff).length, socket1Leaks: s2.post1.filter(v => v !== 0).length };

    // REST trials from the start of a program that only presets the sockets.
    const env3 = async () => [...await ctx.readmem(0xd45c, 1), ...await ctx.readmem(0xd47c, 1)];
    await ctx.runPrg(socketProgram(0));
    await ctx.waitByte(0xcfff, b => b === 0xa5, { firstDelayMs: 500, timeoutMs: 20000 });
    const t0 = Date.now(), times = [], rest = [], idles = [];
    while (Date.now() - t0 < 32000) {
      idles.push((await env3())[1]);
      await ctx.writemem(0xd44e, Buffer.from([0xff, 0x3f, 0x00, 0x00, 0x21]));
      await ctx.sleep(60);
      const [e1, e2] = await env3();
      times.push(Date.now() - t0);
      rest.push([e1, e2]);
      await ctx.writemem(0xd452, Buffer.from([0x20]));
      await ctx.sleep(30);
    }
    const restProfile = leakProfile(rest.map(p => p[1]));
    out.rest = { trials: rest.length, socket1On: rest.filter(p => p[0] === 0xff).length, profile: restProfile, onsetSeconds: restProfile.first < 0 ? null : +(times[restProfile.first] / 1000).toFixed(1), idleLeaks: idles.filter(v => v !== 0).length };

    // Sound: the leak is in force now; Socket 1 muted in the mixer, Socket 2 audible.
    const host = HOSTS[ctx.target];
    for (const item of ['Vol Sampler L', 'Vol Sampler R', 'Vol Drive 1', 'Vol Drive 2', 'Vol Tape Read', 'Vol Tape Write', 'Vol Socket 1']) await ctx.configSet('Audio Mixer', item, 'OFF');
    await ctx.configSet('Audio Mixer', 'Vol Socket 2', ' 0 dB');
    await ctx.configSet('Audio Mixer', 'Pan Socket 2', 'Center');
    await ctx.writemem(0xd452, Buffer.from([0x20]));
    await ctx.sleep(200);
    const quiet = stereoLevels((await captureAudio(ctx, host, 500)).pcm).left;
    await ctx.writemem(0xd44e, Buffer.from([0xff, 0x3f, 0x00, 0x00, 0x21]));
    const loud = stereoLevels((await captureAudio(ctx, host, 500)).pcm).left;
    await ctx.writemem(0xd452, Buffer.from([0x20]));
    out.sound = { gateOff: Math.round(quiet), gateOnSocket1: Math.round(loud) };
    for (const a of [0xd452, 0xd472, 0xd458, 0xd478]) await ctx.writemem(a, Buffer.from([0x00]));

    const g = out.gateSocket1, p = g.profile;
    ctx.check('precondition: every gate-on raised Socket 1 ENV3 to $FF by 6510 and by REST, and Socket 2 ENV3 read 0 before each trial', g.socket1On === HOLD_TRIALS && out.gateSocket2.socket2On === HOLD_TRIALS && out.rest.socket1On === out.rest.trials && g.idleLeaks === 0 && out.rest.idleLeaks === 0, JSON.stringify(out));
    ctx.check('precondition: the REST series continues at least 10 trials past the onset', out.rest.profile.afterCount >= 10, JSON.stringify(out.rest));
    // Onset 761-767 frames (15.2 s) in three runs with different trial lengths; 50 frames (1 s) tolerance covers the 2-12 frame trial
    // granularity and the start-up of the program. The pattern is deterministic: one transition from 0 to $FF, nothing before, everything after.
    ctx.check('6510: no Socket 2 crosstalk until 760 +- 50 frames (15.2 s) after the program start, then every gate-on to Socket 1 gates Socket 2 (one transition)', p.first > 0 && p.transitions === 1 && p.afterAllSet && Math.abs(onsetFrames - 760) <= 50, JSON.stringify(g), 'MSID-044');
    ctx.check('6510: a gate-on to Socket 2 never reaches Socket 1', out.gateSocket2.socket1Leaks === 0, JSON.stringify(out.gateSocket2), 'MSID-044');
    // REST: the clock starts when run_prg returns and the program had 500 ms to start; the onset is within +-4 s of 15 s (boot of the C64 after the reset).
    ctx.check('REST: no crosstalk at first, then every gate-on to Socket 1 gates Socket 2, about 15 s (11 to 19 s) after the program start', restProfile.first > 0 && restProfile.transitions === 1 && restProfile.afterAllSet && out.rest.onsetSeconds >= 11 && out.rest.onsetSeconds <= 19, JSON.stringify(out.rest), 'MSID-044');
    ctx.check('with the crosstalk in force a gate-on to Socket 1 is audible on Socket 2 (RMS above 1000) and its gate-off silences it (below 100)', out.sound.gateOnSocket1 > 1000 && out.sound.gateOff < 100, JSON.stringify(out.sound), 'MSID-044');
  },
};
