// SIDSOURCE playback on an Ultimate 64 (doc/sidsource-cookbook.md, "Verification on an Ultimate 64"). Each run starts music
// the way c64_sound `play` does (the compiled PRG through C64Client.playSidSource, or the SID file through the firmware's SID
// player), reads the RAM of the player over REST several times and compares it with an offline 6502 emulation of the same
// player (sidsourcePlayer.mjs): the RAM must equal the emulated RAM after a whole number of play calls, or, when the DMA read
// stopped the CPU inside a play call, after some store of that call. The call counts of two snapshots give the call rate.
// Voice 3 activity (SWV-285) is the envelope readback $D41C, which is nonzero while the emulated player holds the voice 3 gate on.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import YAML from 'yaml';
import { REPO } from '../../session.mjs';
import { BASIC_STUB, HOSTS } from '../device.mjs';
import { loadModules } from '../../../lib/ultimateAudioStream.mjs';
import { countMatches, dynamicAddresses, imageOf, matchCalls, matchInsideCall, pollCalls, voice3Gates, voice3Silent } from '../sidsourcePlayer.mjs';

const DOC = path.join(REPO, 'doc/sidsource-cookbook.md');
const MIDI = path.join(REPO, 'examples/pulse-guard/convert/harbour_lights.mid');
const MOD = path.join(REPO, 'examples/pulse-guard/convert/tin_robot.mod');
const SHOWCASE = path.join(REPO, 'examples/pulse-guard/pulse_guard.yaml');
// The scores that the case plays: SIDSource 1.7 files made once with composer 2 (chiptune, root C3, PAL; seed 65 cut to 8 bars, seed 3
// at its full 32 bars); how each was produced is in its header comment. The case does not generate music.
const CHIPTUNE = path.join(REPO, 'scripts/hil/knowledge/fixtures/sidsource/chiptune-seed65.sidsource.yaml');
const CHIPTUNE_SEED3 = path.join(REPO, 'scripts/hil/knowledge/fixtures/sidsource/chiptune-seed3.sidsource.yaml');
const SNAPSHOTS = 8;
const GAP_MS = 1200;
// PAL: 985248 cycles per second / (63 cycles x 312 lines) per frame (sidsourceFrameRate).
export const PAL_HZ = 985248 / (63 * 312);
export const COUNTERS = 0x7f00;
export const FIRE_LOG = 0x7f10;

/**
 * The rate that two snapshots allow. A snapshot is taken at some instant inside its request (from `sent` to `received`,
 * host clock, ms); the calls n1 < n2 lie between the instants, so the rate lies between n/(longest gap) and n/(shortest gap).
 */
export function rateInterval(first, last, calls, slack = 0) {
  const shortest = (last.sent - first.received) / 1000, longest = (last.received - first.sent) / 1000;
  if (!(shortest > 0)) throw new Error('the snapshots overlap');
  // `slack`: calls that a located count may be off by at each end, because consecutive calls can leave the same state.
  return { low: Math.max(0, calls - slack) / longest, high: (calls + slack) / shortest };
}

/**
 * True when a one-byte frame counter that read `before` in a request from `t0.sent` to `t0.received` (ms) and `after` in a
 * request from `t1.sent` to `t1.received` advanced by the frames of the time between the reads at `hz` frames per second:
 * between hz x (t1.sent - t0.received) and hz x (t1.received - t0.sent), each widened by one frame for the frame under way,
 * modulo 256 (unambiguous while the upper bound is below 255).
 */
export function frameAdvanceWithin(before, after, t0, t1, hz) {
  const lo = hz * (t1.sent - t0.received) / 1000 - 1, hi = hz * (t1.received - t0.sent) / 1000 + 1;
  const advance = (after - before) & 255;
  return hi < 255 && advance >= lo && advance <= hi;
}

/**
 * For each snapshot (bytes of [spec.from, spec.to)), the number of play calls completed in the emulation when it equals the
 * snapshot: after a whole number of calls (`inside` false) or, when none does, after some store inside the next call (`inside`
 * true). Each search starts at the previous result, because the music only moves forward. null when nothing matches.
 */
export function locateSnapshots(spec, snapshots, highest) {
  const dynamic = dynamicAddresses(spec, highest);
  let lowest = 0;
  return snapshots.map((bytes) => {
    let hit = matchCalls(spec, bytes, dynamic, { lowest, highest });
    let inside = false;
    if (!hit) { hit = matchInsideCall(spec, bytes, dynamic, { lowest, highest }); inside = hit !== null; }
    if (hit) lowest = hit.calls;
    return hit ? { calls: hit.calls, inside, staticEqual: hit.staticEqual } : null;
  });
}

/**
 * The test program of the coin scenario: music from the SIDSOURCE game build (`symbols` is its ACME symbol file), the play
 * routine called `sidsource_play_calls_per_frame` times in every raster interrupt, and `sidsource_fx_pickup` started when the
 * joystick 2 fire button goes down. RAM: $7F00 play calls so far (16 bit), $7F02 number of presses, $7F03 previous fire
 * state, $7F04 1 when the last effect call was rejected, $7F10 the play call count of each press (16 bit, at most 8).
 */
export function coinProgram(symbols) {
  return `${BASIC_STUB}${symbols}
calls = $7f00
fired = $7f02
prev = $7f03
rejected = $7f04
fire_log = $7f10
start: sei
 lda #$7f
 sta $dc0d
 sta $dd0d
 lda $dc0d
 lda $dd0d
 lda #$ff
 sta $dc00
 lda #0
 sta calls
 sta calls+1
 sta fired
 sta rejected
 lda #$10
 sta prev
 lda #0
 ldx #0
 jsr sidsource_init
 lda #<irq
 sta $0314
 lda #>irq
 sta $0315
 lda #$01
 sta $d01a
 lda #250
 sta $d012
 lda $d011
 and #$7f
 sta $d011
 lda #$ff
 sta $d019
 cli
hold: jmp hold
count: inc calls
 bne cdone
 inc calls+1
cdone: rts
irq: lda #$01
 sta $d019
 ldx #sidsource_play_calls_per_frame
plp: txa
 pha
 jsr sidsource_play
 jsr count
 pla
 tax
 dex
 bne plp
 lda $dc00
 and #$10
 beq pressed
 sta prev
 jmp $ea81
pressed: lda prev
 beq out
 lda #0
 sta prev
 ldx fired
 cpx #8
 bcs out
 txa
 asl
 tax
 lda calls
 sta fire_log,x
 lda calls+1
 sta fire_log+1,x
 lda #sidsource_fx_pickup
 ldy #$ff
 jsr sidsource_sfx
 lda #0
 rol
 sta rejected
 inc fired
out: jmp $ea81
`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lines = (screen) => screen.split('\n').map((l) => l.trimEnd()).filter(Boolean);

/**
 * A nonzero envelope readback shows that voice 3 sounds, however long a request took. For a score whose emulated gate never turns
 * on, every reading must be 0, so one nonzero reading refutes the silence and the request times do not matter.
 */
export const voice3Agrees = (v) => (v.expected === 'sounds' ? v.nonzero >= 1 : v.expected === 'silent' && v.nonzero === 0);

/** The line of the document that carries the marker of an assertion; a table row is preferred over a list item. */
export const rowOf = (doc, id) => {
  const lines = doc.split('\n').filter((l) => l.includes(`<!-- A:${id} `) || l.includes(`<!-- A:${id}-->`) || new RegExp(`<!--[^>]*A:${id}[ -]`).test(l));
  return lines.find((l) => l.startsWith('|')) ?? lines[0] ?? '';
};

/** The numbers and words of a document row that a check compares with a measurement; null entries mean "not found". */
export function readRow(row, patterns) {
  return Object.fromEntries(Object.entries(patterns).map(([k, re]) => { const m = re.exec(row); return [k, m ? m.slice(1) : null]; }));
}

export function checkAgainstDocument(ctx, doc, runs) {
  const located = (r) => r.calls.length === SNAPSHOTS && r.calls.every((c) => c !== null) && r.staticEqual.every(Boolean);
  const names = ['midi', 'mod', 'score', 'twoVoices', 'harbour', 'sid', 'fiveSongs'];
  const bad = (list, test) => list.filter((n) => !test(runs[n])).join(' ') || 'none';
  // Voice 3 as the emulated player gates it: nonzero envelope readings when it sounds, none when its gate stays off (voice3Agrees).
  const voice3Ok = voice3Agrees;
  const active = (r) => voice3Ok(r.voice3);

  // SWV-130: the call rate between the first and the last whole-call snapshot lies in the interval that the request times allow. The interval is
  // exact (see rateInterval), so it contains the frame rate unless the player runs at another rate. Its width must be below 10 % of the rate, which excludes the NTSC rate (19 % higher) and a half or double rate; the span between the two snapshots depends on the request times and is not checked. The
  // Pulse Guard scenario is left out: its title song changes few bytes, so its call counts are not identified (see SWV-137).
  const r130 = readRow(rowOf(doc, 'SWV-130'), { rate: /\(PAL ([\d.]+) per second/, count: /in (\d+) scenarios/ });
  ctx.check('the document gives the PAL frame rate and the number of scenarios', Math.abs(Number(r130.rate?.[0]) - PAL_HZ) < 0.005 && Number(r130.count?.[0]) === names.length, `document ${JSON.stringify(r130)}, ${PAL_HZ}, ${names.length}`, 'SWV-130');
  ctx.check('call rate interval contains the frame rate in every scenario', names.every((n) => {
    const r = runs[n];
    return r.rate && r.rate.high - r.rate.low < 0.1 * r.hz && r.rate.low <= r.hz && r.hz <= r.rate.high;
  }), names.map((n) => `${n} ${runs[n].rate ? `${runs[n].rate.low.toFixed(2)}..${runs[n].rate.high.toFixed(2)} of ${runs[n].hz.toFixed(2)} over ${runs[n].rate.seconds} s` : 'none'}`).join('; '), 'SWV-130');

  // SWV-132: PRG players. All snapshots equal the emulation; the interrupt vector points to the handler; voice 3 as the score says.
  const prg = ['midi', 'mod', 'score', 'twoVoices'];
  ctx.check('RAM equals the emulation in every snapshot (MIDI, module, score, two-voice control)', prg.every((n) => located(runs[n])), `not matched: ${bad(prg, located)}`, 'SWV-132');
  ctx.check('$0314 points to the SIDSOURCE interrupt handler', prg.every((n) => runs[n].irq.installed === runs[n].irq.expected), JSON.stringify(prg.map((n) => runs[n].irq)), 'SWV-132');
  ctx.check('voice 3 envelope readback agrees with the emulated gate of voice 3 (the two-voice control has none)', prg.every((n) => active(runs[n])) && runs.twoVoices.voice3.expected === 'silent' && ['midi', 'mod', 'score'].every((n) => runs[n].voice3.expected === 'sounds'), prg.map((n) => `${n} ${JSON.stringify(runs[n].voice3)}`).join('; '), 'SWV-132');

  // SWV-133: the SID file played by the firmware.
  const sid = runs.sid;
  const field = (screen, name) => (screen.find((l) => l.startsWith(name)) ?? '').slice(name.length).replace(/^\s*:/, '');
  const letters = (t) => t.toLowerCase().replace(/[^a-z0-9]/g, '');
  const clock = (screen) => { const m = /(\d\d):(\d\d)\s+(\d\d):(\d\d)/.exec(screen.join('\n')); return m ? { elapsed: Number(m[1]) * 60 + Number(m[2]), total: `${m[3]}:${m[4]}` } : null; };
  const t1 = clock(sid.screen), t2 = clock(sid.screenLater);
  ctx.check('SID player shows title, author and song 1 of 1', letters(field(sid.screen, 'TITLE')) === letters(sid.header.name) && letters(field(sid.screen, 'AUTHOR')) === letters(sid.header.author) && /SONG\s*:\s*1 \/ 1/.test(sid.screen.join('\n')), sid.screen.join('|'), 'SWV-133');
  // Two reads 2 s apart: the display counts whole seconds and a read takes up to 0.1 s, so the difference is 1 to 4.
  ctx.check('SID player shows a play time that advances', t1 && t2 && t2.elapsed - t1.elapsed >= 1 && t2.elapsed - t1.elapsed <= 4 && /\d\d:\d\d/.test(t1.total), `${JSON.stringify(t1)} ${JSON.stringify(t2)}`, 'SWV-133');
  ctx.check('the file data is in RAM and the player state matches in every snapshot; voice 3 plays', located(sid) && active(sid) && sid.voice3.expected === 'sounds', `${sid.calls} ${sid.staticEqual} voice3 ${JSON.stringify(sid.voice3)}`, 'SWV-133');

  // SWV-134: song 3 of 5.
  const five = runs.fiveSongs;
  ctx.check('SID player shows song 3 of 5', five.header.songs === 5 && /SONG\s*:\s*3 \/ 5/.test(five.screen.join('\n')), five.screen.join('|'), 'SWV-134');
  ctx.check('player state matches song 3 and does not match song 4', located(five) && five.nextSongCalls.every((c) => c === null), `song 3 ${five.calls}, song 4 ${five.nextSongCalls}`, 'SWV-134');
  ctx.check('voice 3 plays in song 3', active(five) && five.voice3.expected === 'sounds', JSON.stringify(five.voice3), 'SWV-134');

  // SWV-135: prompt 1.
  const h = runs.harbour;
  const r135 = readRow(rowOf(doc, 'SWV-135'), { loop: /([\d.]+) s loop/, voices: /(\d+) voices/, loss: /(\d+) loss/ });
  const lossCount = h.losses.reduce((n, l) => n + Number(l.split(' ').at(-1)), 0);
  ctx.check('loop length, voices and losses of the document', Number(r135.loop?.[0]) === h.compiled.seconds && Number(r135.voices?.[0]) === h.compiled.voices && Number(r135.loss?.[0]) === lossCount, `${JSON.stringify(r135)} against ${JSON.stringify(h.compiled)} and ${h.losses}`, 'SWV-135');
  ctx.check('PRG, interrupt vector and player state of prompt 1; voice 3 plays', located(h) && h.irq.installed === h.irq.expected && active(h) && h.voice3.expected === 'sounds', `${h.calls} ${JSON.stringify(h.irq)} voice3 ${JSON.stringify(h.voice3)}`, 'SWV-135');

  // SWV-290: the chiptune score with two effects.
  const c = runs.coin;
  const hexNum = (t) => parseInt(t, 16);
  const r136 = readRow(rowOf(doc, 'SWV-290'), { player: /Player `\$([0-9A-F]+)`-`\$([0-9A-F]+)`/, vars: /variables `\$([0-9A-F]+)`-`\$([0-9A-F]+)`/, worst: /worst play call of (\d+) cycles/, bound: /upper bound (\d+)/ });
  ctx.check('player, variable range and cycle figures of the document equal the build', r136.player && r136.vars && hexNum(r136.player[0]) === c.build.player[0] && hexNum(r136.player[1]) === c.build.player[1] && hexNum(r136.vars[0]) === c.build.variables[0] && hexNum(r136.vars[1]) === c.build.variables[1] && Number(r136.worst?.[0]) === c.build.worstCycles && Number(r136.bound?.[0]) === c.build.upperBound, `${JSON.stringify(r136)} against ${JSON.stringify(c.build)}`, 'SWV-290');
  const snaps = c.phases.flatMap((p) => p.snapshots);
  ctx.check('player state matches in every snapshot, without a press and after each of two presses', c.phases.length === 3 && snaps.length === 3 * SNAPSHOTS && snaps.every((x) => x.matched), snaps.map((x) => `${x.calls}${x.matched ? '' : '!'}`).join(' '), 'SWV-290');
  ctx.check('one effect call per press, started at one play call, never rejected', c.phases.every((p, i) => p.snapshots.every((x) => x.fired === i && x.rejected === 0 && x.log.join() === p.snapshots[0].log.join())) && c.phases[2].snapshots[0].log.length === 2 && c.phases[1].snapshots[0].log[0] > 0 && c.phases[2].snapshots[0].log[1] > c.phases[2].snapshots[0].log[0], JSON.stringify(c.phases.map((p) => p.snapshots[0].log)), 'SWV-290');
  ctx.check('the test program installed its interrupt', (c.vector[0] | (c.vector[1] << 8)) === c.irq, `${c.vector} ${c.irq}`, 'SWV-290');

  // SWV-137: Pulse Guard.
  const g = runs.pulseGuard;
  const r137 = readRow(rowOf(doc, 'SWV-137'), { title: /itle screen text `([^`]+)`/, hud: /status lines `([^`]+)` and `([^`]+)`/ });
  const text = (screen) => screen.join('\n').toUpperCase();
  ctx.check('title screen text', r137.title && g.titleGapMs <= 600 && g.titleScreens.some((sc) => text(sc).includes(r137.title[0].toUpperCase())), `${r137.title} in ${g.titleScreens.length} reads, longest gap ${g.titleGapMs} ms, first ${g.titleScreen.slice(0, 3)}`, 'SWV-137');
  ctx.check('the game interrupt is installed', g.irq.installed === g.irq.expected, JSON.stringify(g.irq), 'SWV-137');
  // The frame counter (one byte, one count per frame at 50.12 per second) advances between two reads by the frames of the time
  // between them: at least rate x (time from the end of the first request to the start of the second), at most rate x (time from
  // the start of the first to the end of the second), each with one frame of margin for the frame under way; modulo 256, which
  // is unambiguous below 5.1 s between the reads.
  const within = (i) => frameAdvanceWithin(g.frames[i - 1], g.frames[i], g.frameTimes[i - 1], g.frameTimes[i], PAL_HZ);
  ctx.check('the frame counter advances by the frames of the time between the reads', g.frames.length === 6 && [1, 2, 3, 4, 5].every(within), `${g.frames} at ${g.frameTimes.map((t) => t.sent % 100000)}`, 'SWV-137');
  ctx.check('the title song player state matches in every snapshot; the count is not unique', located(g) && g.statesEqualToFirst > 1, `${g.calls} ${g.staticEqual}; ${g.statesEqualToFirst} counts give the first state`, 'SWV-137');
  ctx.check('fire changes the game from the title to play and draws the status lines', g.state === 0 && g.stateAfterFire === 1 && r137.hud && r137.hud.every((w) => text(g.playScreen).includes(w.toUpperCase())), `${g.state} -> ${g.stateAfterFire}; ${r137.hud}`, 'SWV-137');
  ctx.check('voice 3 plays in the title song and in the flight song', active(g) && g.voice3.expected === 'sounds' && voice3Ok(g.flight) && g.flight.expected === 'sounds' && g.stateAtEnd === 1, `title ${JSON.stringify(g.voice3)}; flight ${JSON.stringify(g.flight)}`, 'SWV-137');
  // SWV-285: voice 3 activity in every scenario agrees with the emulated gate, and both outcomes occurred (the two-voice control is silent).
  const v3 = [...names.map((n) => runs[n].voice3), runs.pulseGuard.voice3, runs.pulseGuard.flight];
  ctx.check('voice 3 envelope readback agrees with the emulated gate in every scenario, with sounding and silent cases', v3.every(voice3Ok) && v3.some((v) => v.expected === 'sounds') && v3.some((v) => v.expected === 'silent'), JSON.stringify(v3), 'SWV-285');
}

export default {
  assertions: ['A:SWV-130', 'A:SWV-132', 'A:SWV-133', 'A:SWV-134', 'A:SWV-135', 'A:SWV-290', 'A:SWV-137', 'A:SWV-285'],
  targets: ['u64'],
  description: 'SIDSOURCE playback on the Ultimate 64: RAM of the running player against an offline emulation, call rate, voice 3 activity, SID player screen, coin effect on fire, Pulse Guard',
  timeoutMs: 900000,
  async run(ctx) {
    const host = HOSTS[ctx.target];
    const m = await loadModules(['c64Client', 'sidsource', 'sidsourceCompiler', 'audio/sidsourceFidelity'], { preferDist: false });
    const sidsource = await import('sidsource');
    const sidFile = await import('sidsource/sid-file');
    const doc = fs.readFileSync(DOC, 'utf8');
    const client = new m.C64Client(`http://${host}`);
    const results = {};
    const kept = {};
    const snapshot = {};
    for (const cat of ['SID Addressing', 'SID Sockets Configuration', 'Audio Mixer']) {
      const r = await ctx.rest('GET', `/v1/configs/${encodeURIComponent(cat)}`);
      snapshot[cat] = r.json?.[cat] ?? `HTTP ${r.status}`;
    }
    ctx.observe('configuration', snapshot);
    ctx.observe('versions', { sidsource: JSON.parse(fs.readFileSync(path.join(REPO, 'node_modules', 'sidsource', 'package.json'), 'utf8')).version, node: process.version });
    ctx.observe('runs', results);

    /**
     * Polls the voice 3 envelope readback ($D41C, one byte per request) and compares it with the emulated player. The gate of
     * voice 3 ($D412 bit 0) after each play call comes from the emulation; the song position when the poll starts lies between
     * calls `lo` and `hi`. A run of at least `minRun` calls (100 ms) with the gate on lasts at least 2 poll gaps of 50 ms, so a
     * poll that runs until the first nonzero reading and is long enough for the next such run from any start in [lo, hi] must
     * find one. The poll stops at the first nonzero reading. The envelope is 0 without a gate, so a score whose gate stays off
     * is polled for 1.5 s and must give no nonzero reading. A nonzero reading is positive evidence and
     * is accepted whatever the request times. The silent control has no gate-on run, so its readings are 0 at any request time.
     * The poll for a sounding score can fail only if the song position is outside [lo, hi].
     */
    const voice3Poll = async (spec, hz, lo, hi) => {
      const minRun = Math.ceil(hz * 0.1);
      const gates = voice3Gates(spec, hi + Math.ceil(hz * 40));
      const calls = pollCalls(gates, lo, hi, minRun);
      const silent = voice3Silent(gates, lo);
      const out = { expected: silent ? 'silent' : calls === null ? 'undecided' : 'sounds', pollCalls: calls, lo, hi };
      if (out.expected === 'undecided') return out;
      const seconds = silent ? 1.5 : 1.1 * calls / hz + 0.5;
      out.pollSeconds = Number(seconds.toFixed(1));
      const end = Date.now() + seconds * 1000;
      let last = Date.now(), maxGap = 0, nonzero = 0;
      while (Date.now() < end) {
        const value = (await ctx.readmem(0xd41c, 1))[0];
        const now = Date.now();
        maxGap = Math.max(maxGap, now - last);
        last = now;
        if (value) { nonzero++; if (!silent) break; }
      }
      return { ...out, nonzero, maxGapMs: maxGap };
    };
    const press = async (ms) => {
      await client.sendInputEvents({ events: [{ kind: 'joystick', port: 2, inputs: ['fire'], transition: 'press' }] });
      try { await sleep(ms); } finally { await client.sendInputEvents({ events: [{ kind: 'joystick', port: 2, inputs: ['fire'], transition: 'release' }] }); }
    };

    /** Starts the music, reads the RAM of the player SNAPSHOTS times and locates each snapshot in the emulation. */
    async function verify(name, { start, spec, hz, extra }) {
      await ctx.reset();
      await ctx.sleep(3000);
      const t0 = Date.now();
      await start();
      const startedAt = Date.now();
      const out = { name };
      results[name] = out;
      await sleep(1500);
      const snaps = [];
      for (let i = 0; i < SNAPSHOTS; i++) {
        const sent = Date.now();
        const bytes = await ctx.readmem(spec.from, spec.to - spec.from);
        snaps.push({ sent, received: Date.now(), bytes });
        if (i < SNAPSHOTS - 1) await sleep(GAP_MS);
      }
      const highest = Math.ceil(hz * 1.1 * ((snaps.at(-1).received - t0) / 1000)) + 60;
      const found = locateSnapshots(spec, snaps.map((s) => s.bytes), highest);
      out.calls = found.map((f) => f?.calls ?? null);
      out.inside = found.map((f) => f?.inside ?? null);
      out.staticEqual = found.map((f) => f?.staticEqual ?? null);
      out.requestMs = snaps.map((s) => s.received - s.sent);
      // The rate from the first and the last snapshot that matched after a whole number of calls.
      const whole = found.map((f, i) => ({ f, i })).filter(({ f }) => f && !f.inside);
      if (whole.length >= 2 && whole.at(-1).f.calls > whole[0].f.calls) {
        const a = whole[0], b = whole.at(-1);
        out.rate = { ...rateInterval(snaps[a.i], snaps[b.i], b.f.calls - a.f.calls, 1), seconds: (snaps[b.i].sent - snaps[a.i].received) / 1000 };
      }
      out.hz = hz;
      // How many call counts give the state of the first snapshot: 1 when the state identifies the count.
      out.statesEqualToFirst = countMatches(spec, snaps[0].bytes, dynamicAddresses(spec, highest), highest);
      out.vector = [...await ctx.readmem(0x0314, 2)];
      const now = Date.now();
      // The player started between t0 and startedAt. The song position at the poll start is bounded by 0.97 x rate x time since
      // startedAt and 1.03 x rate x time since t0. The 3 % covers the half width of the measured call rate interval, which was at
      // most 1.1 % of the rate in the runs of 2026-12-11 (2.7 times that).
      out.voice3 = await voice3Poll(spec, hz, Math.max(0, Math.floor(hz * 0.97 * ((now - startedAt) / 1000))), Math.ceil(hz * 1.03 * ((now - t0) / 1000)));
      kept[name] = { snaps: snaps.map((x) => x.bytes), spec, highest };
      if (extra) await extra(out);
      return out;
    }

    const prgSpec = (compiled) => ({
      image: imageOf(compiled.prg.subarray(2), compiled.loadAddress), init: compiled.initAddress, initA: 0, play: compiled.playAddress,
      from: compiled.loadAddress, to: compiled.endAddress,
    });
    const playScore = async (name, scoreText) => {
      const parsed = m.parseSidSource(scoreText);
      const compiled = m.compileSidSourceToPrg(parsed, {});
      const out = await verify(name, {
        start: async () => { const r = await client.playSidSource(parsed, compiled); if (!r.success) throw new Error(`${name}: playback did not start`); },
        spec: prgSpec(compiled), hz: compiled.framesPerSecond,
      });
      out.irq = { expected: compiled.irqAddress, installed: out.vector[0] | (out.vector[1] << 8) };
      out.prg = { from: compiled.loadAddress, to: compiled.endAddress, bytes: compiled.prg.length - 2 };
      out.compiled = { seconds: Number(compiled.durationSeconds.toFixed(1)), voices: parsed.voices?.length, framesPerSecond: Number(compiled.framesPerSecond.toFixed(2)) };
      return out;
    };
    const convertToScore = async (bytes, inputName, from, options = {}) => {
      const r = await sidsource.convert(bytes, { inputName, to: 'sidsource', from, mode: 'PAL', ...options });
      return { text: Buffer.from(r.output).toString('utf8'), losses: r.losses };
    };

    // SWV-132: a MIDI file, a ProTracker module and a score; a control without voice 3.
    const preset = fs.readFileSync(CHIPTUNE, 'utf8');
    const midiBytes = (await sidsource.convert(Buffer.from(preset), { inputName: 'preset.sidsource.yaml', to: 'midi', from: 'sidsource' })).output;
    const midi = await convertToScore(midiBytes, 'preset.mid', 'midi');
    const mod = await convertToScore(fs.readFileSync(MOD), 'tin_robot.mod', 'mod');
    await playScore('midi', midi.text);
    await playScore('mod', mod.text);
    await playScore('score', preset);
    const twoVoices = await convertToScore(fs.readFileSync(MIDI), 'harbour_lights.mid', 'midi', { voices: 2 });
    await playScore('twoVoices', twoVoices.text);
    // SWV-135: the MIDI file of prompt 1.
    const harbour = await convertToScore(fs.readFileSync(MIDI), 'harbour_lights.mid', 'midi');
    (await playScore('harbour', harbour.text)).losses = harbour.losses.map((l) => `${l.code} ${l.count}`);

    // SWV-133 and SWV-134: SID files that the firmware plays.
    const playSid = async (name, text, song) => {
      const parsed = m.parseSidSource(text);
      const compiled = m.compileSidSourceToPrg(parsed, {});
      const { sid } = m.compileSidSourceToSid(parsed, compiled.prg);
      const file = sidFile.parseSidFile(sid);
      const spec = { image: imageOf(file.payload, file.loadAddress), init: file.initAddress, initA: song - 1, play: file.playAddress, from: file.loadAddress, to: file.loadAddress + file.payload.length };
      const out = await verify(name, {
        start: async () => { const r = await client.sidplayAttachment(sid, song > 1 ? { songnr: song } : undefined); if (!r.success) throw new Error(`${name}: SID playback did not start`); },
        spec, hz: compiled.framesPerSecond,
        async extra(o) {
          o.screen = lines(await client.readScreen());
          await sleep(2000);
          o.screenLater = lines(await client.readScreen());
        },
      });
      out.header = { name: file.name, author: file.author, songs: file.songs, startSong: file.startSong, song };
      // The same snapshots against the next song number: they must not match.
      const next = locateSnapshots({ ...spec, initA: song }, kept[name].snaps, kept[name].highest);
      out.nextSongCalls = next.map((f) => f?.calls ?? null);
      return out;
    };
    await playSid('sid', preset, 1);
    await playSid('fiveSongs', fs.readFileSync(SHOWCASE, 'utf8'), 3);

    // SWV-290: chiptune seed 3 with two effects, built for $8000, run by a test program that starts `pickup` on fire.
    {
      const effects = {};
      for (const name of ['jump', 'pickup']) Object.assign(effects, YAML.parse(fs.readFileSync(path.join(REPO, 'data/sound/sfx', `${name}.yaml`), 'utf8')).effects);
      const parsed = m.parseSidSource({ ...YAML.parse(fs.readFileSync(CHIPTUNE_SEED3, 'utf8')), effects });
      const music = sidsource.compileSidSource(parsed, { target: 'game', origin: 0x8000, symbols: ['acme'] });
      const program = await ctx.assemble(coinProgram(music.symbols.acme));
      const symbol = (n) => { const v = program.symbols.get(n); if (v === undefined) throw new Error(`no symbol ${n}`); return v; };
      const end = 0x8000 + music.combined.length;
      if (program.prg.length - 2 > COUNTERS - 0x0801) throw new Error('the test program reaches the counters');
      const prg = new Uint8Array(2 + end - 0x0801);
      prg.set(program.prg, 0);
      prg.set(music.combined, 2 + 0x8000 - 0x0801);
      const base = { image: imageOf(prg.subarray(2), 0x0801), init: symbol('sidsource_init'), initA: 0, initX: 0, play: symbol('sidsource_play'), from: 0x8000, to: end };
      const out = {
        build: { player: [0x8000, symbol('sidsource_ram') - 1], variables: [symbol('sidsource_ram'), symbol('sidsource_ram_end') - 1], worstCycles: music.cycles.withEffects?.worst ?? music.cycles.worst, upperBound: music.cycles.estimatedWorst, callsPerFrame: symbol('sidsource_play_calls_per_frame'), effects: Object.keys(effects) },
        phases: [],
      };
      results.coin = out;
      await ctx.reset();
      await ctx.sleep(3000);
      await ctx.runPrg(Buffer.from(prg));
      await sleep(2500);
      const phase = async (label) => {
        const reads = [];
        for (let i = 0; i < SNAPSHOTS; i++) {
          reads.push(await ctx.readmem(COUNTERS, end - COUNTERS));
          if (i < SNAPSHOTS - 1) await sleep(700);
        }
        const rows = reads.map((full) => {
          const calls = full[0] | (full[1] << 8), fired = full[2];
          const log = Array.from({ length: fired }, (_, k) => full[0x10 + 2 * k] | (full[0x11 + 2 * k] << 8));
          const spec = { ...base, sfx: log.map((at) => ({ at, call: symbol('sidsource_sfx'), a: symbol('sidsource_fx_pickup') })) };
          const music = full.subarray(0x8000 - COUNTERS);
          // The counters and the player RAM come from one read. The counter is the number of completed calls, or one less when
          // the read stopped the CPU between a play call and the increment, so the emulation runs to it (or one call further).
          const dynamic = dynamicAddresses(spec, calls + 1);
          let hit = matchCalls(spec, music, dynamic, { lowest: calls, highest: calls });
          let inside = false;
          if (!hit) hit = matchCalls(spec, music, dynamic, { lowest: calls + 1, highest: calls + 1 });
          if (!hit) { hit = matchInsideCall(spec, music, dynamic, { lowest: calls, highest: calls + 1 }); inside = hit !== null; }
          return { calls, fired, log, rejected: full[4], matched: hit !== null && hit.staticEqual, inside };
        });
        out.phases.push({ label, snapshots: rows });
      };
      await phase('no press');
      for (const label of ['first press', 'second press']) {
        await press(300);
        await sleep(500);
        await phase(label);
      }
      out.vector = [...await ctx.readmem(0x0314, 2)];
      out.irq = symbol('irq');
    }

    // SWV-137: the Pulse Guard game on the title screen, then after a fire press.
    {
      const { buildGame } = await import(pathToFileURL(path.join(REPO, 'examples/pulse-guard/build.mjs')).href);
      const game = await buildGame({ quiet: true, dir: ctx.workDir });
      for (const f of ['pulse_guard.prg', 'pulse_guard.labels.json', 'pulse_guard.build.json']) fs.rmSync(path.join(ctx.workDir, f), { force: true });
      const L = game.labels;
      const end = game.info.player.end + 1;
      const pgSpec = { image: imageOf(game.prg.subarray(2), 0x0801), init: L.sidsource_init, initA: L.SONG_TITLE ?? 0, initX: 0, play: L.sidsource_play, from: L.sidsource_init, to: end };
      const out = await verify('pulseGuard', {
        start: () => ctx.runPrg(Buffer.from(game.prg)),
        spec: pgSpec,
        hz: PAL_HZ,
        async extra(o) {
          // The prompt line is on for 32 frames (0.64 s) and off for 32 frames (pulse_guard.asm, title_update). Screens are read
          // for 1.4 s, longer than the 1.28 s period; if no two reads are more than 0.6 s apart, one read falls into an on phase.
          o.titleScreens = [];
          o.titleReads = [];
          for (const end = Date.now() + 1400; Date.now() < end;) { o.titleReads.push(Date.now()); o.titleScreens.push(lines(await client.readScreen())); await sleep(100); }
          o.titleScreen = o.titleScreens[0];
          o.titleGapMs = Math.max(...o.titleReads.slice(1).map((t, i) => t - o.titleReads[i]), 0);
          const frames = [];
          const times = [];
          for (let i = 0; i < 6; i++) { const sent = Date.now(); frames.push((await ctx.readmem(L.frame, 1))[0]); times.push({ sent, received: Date.now() }); await sleep(120); }
          o.frames = frames;
          o.frameTimes = times;
          o.state = (await ctx.readmem(L.state, 1))[0];
          const pressedAt = Date.now();
          await press(600);
          const until = Date.now() + 4000;
          while (Date.now() < until && (await ctx.readmem(L.state, 1))[0] === 0) await sleep(150);
          await sleep(500);
          o.stateAfterFire = (await ctx.readmem(L.state, 1))[0];
          o.playScreen = lines(await client.readScreen());
          // The flight song (song 1) starts when the game leaves the title, between the press and the state change.
          o.flight = await voice3Poll({ ...pgSpec, initA: L.SONG_FLIGHT ?? 1 }, PAL_HZ, 0, Math.ceil(PAL_HZ * 1.03 * ((Date.now() - pressedAt) / 1000)));
          o.stateAtEnd = (await ctx.readmem(L.state, 1))[0];
        },
      });
      out.irq = { expected: L.irq, installed: out.vector[0] | (out.vector[1] << 8) };
      out.labels = { irq: L.irq, state: L.state, frame: L.frame };
    }

    checkAgainstDocument(ctx, doc, results);
  },
};
