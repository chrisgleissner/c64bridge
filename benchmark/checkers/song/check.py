"""Runs the song in VICE, records the SID registers of every frame and judges objective facts about the music."""
import json, math
import vice

SCALE = {9, 11, 0, 2, 4, 5, 7, 8}       # A minor, natural and with the raised seventh
CLOCK = 985248
FRAMES = 3600                           # 72 seconds
MIN_LENGTH = 1950                       # 40 seconds, one second of tolerance for tails
STEP = (5.90, 6.13)                     # frames per sixteenth at 125 beats per minute (CIA or raster timed, 122 to 127)


def record(m):
    """Per frame: the 25 registers at the end of the frame, and the voices whose gate went from off to on inside it."""
    frames, gate = [], [0, 0, 0]
    rose = set()

    def hit(hits, regs):
        for k in range(3):
            g = m.peek(0xD404 + 7 * k, m.io) & 1
            if g and not gate[k]:
                rose.add(k)
            gate[k] = g
    cps = [m.checkpoint(0xD404 + 7 * k, None, "store") for k in range(3)]
    for _ in range(FRAMES):
        rose.clear()
        m.frame(1, hit)
        frames.append((m.mem(0xD400, 0xD418, m.io), frozenset(rose)))
    for n in cps:
        m.delete(n)
    return frames


def midi(freq, offset=0.0):
    return 69 + 12 * math.log2(freq * CLOCK / 16777216 / 440) - offset


def voice(frames, k):
    """Splits one voice into notes: a note starts at a gate-on, or where a new pitch is held for four frames or more."""
    f = []
    for regs, rose in frames:
        r = regs[7 * k:7 * k + 7]
        freq, ctrl = r[0] | r[1] << 8, r[4]
        muted = k == 2 and regs[24] & 0x80 and not regs[23] & 4
        audible = bool(ctrl & 0xF0 and not ctrl & 8 and freq > 100 and (r[5] or r[6] >> 4) and regs[24] & 15 and not muted)
        f.append((freq, ctrl & 1, ctrl, k in rose, audible))
    notes, cur = [], None
    for t, (freq, gate, ctrl, rose, audible) in enumerate(f):
        if cur and (not gate or rose):
            notes.append(cur)
            cur = None
        if gate and audible:
            if cur is None:
                cur = {"t": t, "pitch": [], "noise": False}
            cur["pitch"].append(freq)
            cur["noise"] |= bool(ctrl & 0x80)
    if cur:
        notes.append(cur)
    return notes, f


def check(folder, v):
    d = vice.read_prg(folder, "song.prg", v)
    if d is None:
        return
    with vice.Vice() as m:
        m.boot()
        m.frame_checkpoints()
        m.run_prg(d)
        frames = record(m)
        ready = any(r.startswith("READY.") for r in m.text()[2:])
        idle = m.checkpoint(0xE5CD)
        hits = []
        m.frame(5, lambda h, r: hits.extend(h))
        m.delete(idle)
        v.need(ready and idle in hits, "BASIC does not come back to READY while the music plays")
    raw = [voice(frames, k) for k in range(3)]
    all_notes = [n for notes, _ in raw for n in notes]
    if not v.need(len(all_notes) >= 40, f"only {len(all_notes)} notes were heard in {FRAMES // 50} seconds"):
        return

    # Tuning: the median distance to the semitone grid is taken out, so another reference pitch is accepted.
    cents = sorted((midi(x) + 0.5) % 1 - 0.5 for n in all_notes if not n["noise"] for x in n["pitch"])
    offset = cents[len(cents) // 2] if cents else 0

    onsets, melodic = [], []            # (frame, voice); (frame, voice, semitone, frames held)
    for k, (notes, _) in enumerate(raw):
        for n in notes:
            onsets.append((n["t"], k))
            if n["noise"]:
                continue
            runs = []                   # [semitone, first frame, length]
            for i, x in enumerate(n["pitch"]):
                p = round(midi(x, offset))
                if runs and runs[-1][0] == p:
                    runs[-1][2] += 1
                else:
                    runs.append([p, n["t"] + i, 1])
            held = [r for r in runs if r[2] >= 4]
            if not held:                # an arpeggio or a sweep: every pitch that sounds for two frames or more
                for p, t, ln in runs:
                    if ln >= 2 or len(runs) == 1:
                        melodic.append((n["t"], k, p, ln))
                continue
            last = None
            for p, t, ln in held:
                if p != last:
                    start = n["t"] if last is None else t
                    melodic.append((start, k, p, ln))
                    if last is not None:
                        onsets.append((start, k))
                    last = p
    onsets.sort()
    first, end = onsets[0][0], onsets[-1][0]
    v.measured.update(first_note_second=round(first / 50, 1), length_seconds=round((end - first) / 50, 1),
                      notes_per_voice=[sum(1 for o in onsets if o[1] == k) for k in range(3)])
    v.need(first <= 500, f"the music starts only after {first / 50:.0f} seconds")
    v.need(end - first >= MIN_LENGTH, f"the music lasts {(end - first) / 50:.0f} seconds, not 40")

    # A repetition with a period below 40 seconds that runs to the end of the recording.
    heard = {(t, k, p) for t, k, p, _ in melodic} | {(n["t"], k, None) for k, (notes, _) in enumerate(raw) for n in notes if n["noise"]}
    start = first + 500 if end - first > 1000 else first
    period = None
    for P in range(24, MIN_LENGTH - 25):
        a = {(t, k, p) for t, k, p in heard if start <= t < FRAMES - P}
        b = {(t - P, k, p) for t, k, p in heard if start + P <= t < FRAMES}
        both = a | b
        if len(both) >= 20 and len(a & b) >= 0.98 * len(both):
            period = P
            break
    v.measured["loop_seconds"] = period and round(period / 50, 1)
    v.need(period is None, f"the music repeats every {(period or 0) / 50:.1f} seconds, so the piece is shorter than 40 seconds")

    # Voices
    notes_per = v.measured["notes_per_voice"]
    v.need(min(notes_per) >= 8, f"not all three voices play: notes per voice {notes_per}")

    # Scale, weighted by the time each note sounds.
    total = sum(x[3] for x in melodic)
    share = sum(x[3] for x in melodic if x[2] % 12 in SCALE) / total if total else 0
    v.measured["share_in_scale"] = round(share, 3)
    v.need(share >= 0.9, f"only {share:.0%} of the sounding time of the notes is in A minor")

    # Tempo: the best grid of sixteenths, fitted in period and phase.
    times = [t for t, _ in onsets]
    best = (0, 0, 0)
    for i in range(231):
        step = STEP[0] + i * 0.001
        z = [t / step % 1 for t in times]
        phase = math.atan2(sum(math.sin(2 * math.pi * x) for x in z), sum(math.cos(2 * math.pi * x) for x in z)) / (2 * math.pi)
        on = sum(abs((x - phase + 0.5) % 1 - 0.5) * step <= 1.2 for x in z) / len(z)
        if on > best[0]:
            best = (on, step, phase)
    on, step, _ = best
    v.measured.update(share_on_grid=round(on, 3), bpm=round(60 * 50.125 / (4 * step), 1) if step else None)
    v.need(on >= 0.85, f"only {on:.0%} of the note starts lie on a grid of sixteenths at 125 beats per minute")

    # Sections: blocks of four bars must differ in their notes.
    block = 64 * step
    blocks = {}
    for t, k, p, _ in melodic:
        i = int((t - first + 2) // block)
        blocks.setdefault(i, set()).add((round((t - first - i * block) / step), k, p))
    full = [b for i, b in sorted(blocks.items()) if (i + 1) * block <= end - first + step * 4 and len(b) >= 4]
    difference = max((1 - len(a & b) / len(a | b) for a in full for b in full), default=0)
    v.measured["section_difference"] = round(difference, 2)
    v.need(difference >= 0.5, "no two sections of four bars differ substantially")

    # Melody and bass: the medians of two voices lie far apart, and one voice moves over several pitches.
    per = [sorted(x[2] for x in melodic if x[1] == k) for k in range(3)]
    medians = [p[len(p) // 2] for p in per if p]
    v.need(bool(medians) and max(medians) - min(medians) >= 10, f"no bass line below a melody (median notes {medians})")
    v.need(max((len(set(p)) for p in per), default=0) >= 5, "no voice plays a melody of at least five pitches")

    noise = sum(n["noise"] for n in all_notes)
    arpeggio = sum(1 for n in all_notes if not n["noise"] and len(n["pitch"]) >= 6 and
                   sum(round(midi(a, offset)) != round(midi(b, offset)) for a, b in zip(n["pitch"], n["pitch"][1:])) >= len(n["pitch"]) / 4)
    v.measured.update(noise_hits=noise, arpeggio_notes=arpeggio)
    v.need(noise >= 16 or arpeggio >= 16, "neither percussion nor arpeggio")

    # Stuck gate: one unchanged pitch and waveform held with the gate on for more than 8 seconds.
    longest = 0
    for k, (_, f) in enumerate(raw):
        run = 0
        for a, b in zip(f, f[1:]):
            run = run + 1 if b[1] and b[4] and a[:3] == b[:3] and not b[3] else 0
            longest = max(longest, run)
    v.measured["longest_held_note_seconds"] = round(longest / 50, 1)
    v.need(longest <= 400, f"a note is held unchanged for {longest / 50:.0f} seconds: stuck gate")
    # A voice that drops out: silent for more than half of the blocks.
    for k, (notes, _) in enumerate(raw):
        n = int((end - first) // block) or 1
        used = {int((x["t"] - first + 2) // block) for x in notes} | \
               {int((t - first + 2) // block) for t, j, _, _ in melodic if j == k}
        v.need(len([i for i in used if 0 <= i < n]) >= n / 2, f"voice {k + 1} is silent in most of the piece")
    if any(regs[24] & 15 == 0 for regs, _ in frames[first:end]):
        v.defect("the volume is zero for a time")
    with open("/out/notes.json", "w") as f:
        json.dump(sorted(melodic), f)


vice.main(check)
