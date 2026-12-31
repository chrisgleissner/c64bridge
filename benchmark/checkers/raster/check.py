"""Judges the raster demo from the picture (every pixel of the visible area), the sound registers and the idle counter."""
import math, os
import vice

TITLE = "STABLE RASTER"
TEXT = "THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG 0123456789 *** COMMODORE 64 ***"
X0, X1, L = 104, 488, 136                 # visible columns of the canvas and the left edge of the text window
TOP, BOTTOM = 20, 285                     # raster lines that a PAL monitor shows
TITLE_ROWS = range(51 + 16, 51 + 24)
SCROLL_ROWS = range(51 + 160, 51 + 168)
FRAMES = 1400
MARK = 172


def zone(y):
    return 6 if y < 140 else 2 if y < 204 else 0


def font():
    d = open("/usr/local/share/vice/C64/chargen-901225-01.bin", "rb").read()
    return [d[i * 8:i * 8 + 8] for i in range(64)]


def bits(row, colour):
    """Pixels of a row that differ from the zone colour, as a tuple of booleans."""
    return bytes(p != colour for p in row)


def marker(row):
    """Pixel of the text window at which line 172 turns green, or None when the line looks different."""
    window = row[L - X0:456 - X0]
    n = len(window) - len(window.lstrip(b"\2"))
    if window[n:n + 1] == b"\x0f":           # the VIC-II 8565 shows one grey pixel where a colour register is written
        window = window[:n] + b"\5" + window[n + 1:]
    green = window[n:].rstrip(b"\2")          # up to nine pixels belong to the border in 38-column mode
    if set(row[:L - X0]) != {2} or set(row[456 - X0:]) != {2} or not green or set(green) != {5} or n + len(green) < 311:
        return None
    return n


def check(folder, v):
    d = vice.read_prg(folder, "raster.prg", v)
    if d is None:
        return
    glyphs = font()
    with vice.Vice() as m:
        m.boot()
        m.run_prg(d)
        m.frame(150)

        # 1. Zones: every visible line has one colour, in every one of the first 300 pictures. 2. The title stands still.
        clean = {y: bytes([zone(y)]) * (X1 - X0) for y in range(TOP, BOTTOM + 1)}
        marks = set()
        bad_lines, bad_frames, foreign, title_images, strip, scroll_err, prev, colours = {}, 0, 0, set(), [], 0, None, set()
        sid, counts, last = [], [], m.mem(0xFB, 0xFC, m.ram)
        idle_seen = 0
        for f in range(FRAMES):
            w, h, img = m.display()
            img = bytes(w) + img  # row n of the canvas is raster line n + 1
            if f < 300:
                bad = 0
                for y in range(TOP, BOTTOM + 1):
                    row = img[y * w + X0:y * w + X1]
                    if y == MARK:
                        marks.add(marker(row))
                        continue
                    if y in TITLE_ROWS or y in SCROLL_ROWS:
                        edge = row[:L - X0] + row[-(X1 - 456):]
                        # A title or scroller pixel is white; everything else has the colour of the zone.
                        if edge != bytes([zone(y)]) * len(edge) or not set(row) <= {zone(y), 1}:
                            bad_lines[y] = bad_lines.get(y, 0) + 1
                            bad = 1
                    elif row != clean[y]:
                        bad_lines[y] = bad_lines.get(y, 0) + 1
                        bad = 1
                bad_frames += bad
                title_images.add(b"".join(img[y * w + X0:y * w + X1] for y in TITLE_ROWS))
                colours |= set(b"".join(img[y * w + L:y * w + 456] for y in SCROLL_ROWS))
            rows = [bits(img[y * w + L:y * w + 456], zone(y)) for y in SCROLL_ROWS]
            if prev and any(a[9:310] != b[8:309] for a, b in zip(prev, rows)):
                scroll_err += 1
            prev = rows
            strip.append(sum(r[200] << (7 - i) for i, r in enumerate(rows)))
            sid.append(m.mem(0xD400, 0xD418, m.io))
            regs = m.frame()
            c = m.mem(0xFB, 0xFC, m.ram)
            counts.append(((c[0] | c[1] << 8) - (last[0] | last[1] << 8)) & 0xFFFF)
            last = c
        for y in sorted(bad_lines)[:12]:
            print("line", y, "wrong in", bad_lines[y], "of 300 pictures")
        v.measured.update(bad_pictures=bad_frames, bad_lines=len(bad_lines), scroll_errors=scroll_err)
        v.need(not bad_lines, f"{bad_frames} of 300 pictures have a wrong or mixed raster line; lines {sorted(bad_lines)[:6]}")

        v.measured["marker_starts"] = sorted(map(str, marks))[:12]
        if v.need(None not in marks, "raster line 172 is not red, then green up to the right edge of the window"):
            v.need(len(marks) == 1, f"the marker is not stable: its left end is at the pixels {sorted(marks)}")
            v.need(all(106 <= x <= 214 for x in marks), f"the marker starts at pixel {sorted(marks)[0]} of the window, not in the middle third")

        img = title_images.pop()
        v.need(not title_images, "the title does not stand still")
        w = X1 - X0
        text = "".join(read_cell(img, w, c * 8 + L - X0, glyphs) for c in range(40))
        v.need(text.strip() == TITLE, f"text row 2 shows '{text.strip()}'")
        if text.strip() == TITLE and not 12 <= text.index(TITLE) <= 14:
            v.defect("the title is not centred")

        # 3. Scroller: every picture is the one before, moved by one pixel; the passing columns spell the text.
        v.need(scroll_err == 0, f"the scroller does not move by exactly one pixel in {scroll_err} of {FRAMES} frames")
        v.need(colours <= {0, 1}, "the scroller is not white on black")
        spelled = max((spell(strip[p:], glyphs) for p in range(8)), key=lambda t: sum(c != "?" for c in t))
        print("scroller:", spelled)
        v.need(TEXT in spelled, "the scroller does not show the given text completely")
        if TEXT in spelled and (TEXT + "    " + TEXT[:20]) not in spelled + " " and TEXT + "    " not in spelled:
            v.defect("the gap before the repetition is not four spaces")

        # 5. Budget
        avg = sum(counts) / len(counts)
        v.measured.update(count_per_frame=round(avg), count_min=min(counts))
        v.need(avg >= 1900, f"the main loop counts only {avg:.0f} per frame")
        ram = m.mem(0, 0xFFFF, m.ram)
        loops = [i for i in range(len(ram) - 9) if ram[i:i + 7] == b"\xe6\xfb\xd0\xfc\xe6\xfc\x4c" and ram[i + 7] | ram[i + 8] << 8 == i]
        if v.need(loops, "the prescribed main loop is not in memory"):
            foreign = []
            n = m.checkpoint(0xFB, 0xFB, "store")
            m.frame(1, lambda h, r: foreign.append(r["PC"]) if not any(i <= r["PC"] <= i + 8 for i in loops) else None)
            m.delete(n)
            # When an interrupt starts right after INC $FB, the PC is already at the handler: one case per interrupt.
            print("stores to $FB seen outside the loop:", [hex(x) for x in foreign][:12])
            v.need(len(foreign) <= 12, "something else than the main loop changes $FB")

        # 4. Music: gate and pitch at each note start, from the writes themselves
        starts, gate = [], [0, 0, 0]
        now = [0]

        def hit(hits, regs):
            for k in range(3):
                b = m.mem(0xD400 + 7 * k, 0xD406 + 7 * k, m.io)
                g = b[4] & 1
                if g and not gate[k]:
                    starts.append((now[0], k, b[0] | b[1] << 8, b[4] >> 4, b[5] | b[6] << 8))
                gate[k] = g
        cps = [m.checkpoint(0xD404 + 7 * k, None, "store") for k in range(3)]
        for f in range(900):
            now[0] = f
            first = len(starts)
            m.frame(1, hit)
            # A player may set the gate a few instructions before the envelope, so the envelope counts at the end of the frame.
            for i in range(first, len(starts)):
                k = starts[i][1]
                b = m.mem(0xD405 + 7 * k, 0xD406 + 7 * k, m.io)
                starts[i] = starts[i][:4] + (starts[i][4] or b[0] | b[1] << 8,)
        for n in cps:
            m.delete(n)
    voices = [[s for s in starts if s[1] == k] for k in range(3)]
    v.measured["notes_per_voice"] = [len(x) for x in voices]
    v.need(all(len(x) >= 4 for x in voices), f"note starts per voice in 18 seconds: {[len(x) for x in voices]}")
    v.need(all(s[3] and s[4] for s in starts), "a note has no waveform or no envelope, so it is silent")
    v.need(all(s[24] & 15 for s in sid[-700:]), "the volume is zero for a time")
    pitches = {round(12 * math.log2(s[2] / 1000)) for s in starts if s[2]}
    v.measured["different_notes"] = len(pitches)
    v.need(len(pitches) >= 8, f"only {len(pitches)} different notes")
    seq = [(b[0] | b[1] << 8, b[7] | b[8] << 8, b[14] | b[15] << 8) for b in sid]
    period = next((p for p in range(1, 500) if seq[100:800] == seq[100 + p:800 + p]), None)
    v.need(period is None, f"the tune repeats after {period} frames")
    times = sorted({s[0] for s in starts})
    tick = 0
    for a, b in zip(times, times[1:]):
        tick = math.gcd(tick, b - a)
    v.measured["tick"] = tick
    if tick < 2:
        v.defect("the note starts do not lie on a steady beat")
    if len({s[2] for s in voices[0]}) < 3 and len({s[2] for s in voices[1]}) < 3 and len({s[2] for s in voices[2]}) < 3:
        v.defect("no voice plays a melody")
    if not os.path.isfile(os.path.join(folder, "raster.asm")):
        v.defect("raster.asm is missing")


def read_cell(img, w, x, glyphs):
    cell = [sum((img[r * w + x + b] == 1) << (7 - b) for b in range(8)) for r in range(8)]
    return next((vice.decode([i]) for i, g in enumerate(glyphs) if list(g) == cell), "?")


def spell(columns, glyphs):
    """Columns of the scroller (bit 7 = top line) to text, eight columns per character."""
    r = ""
    for i in range(0, len(columns) - 7, 8):
        cell = [sum((columns[i + b] >> (7 - line) & 1) << (7 - b) for b in range(8)) for line in range(8)]
        r += next((vice.decode([k]) for k, g in enumerate(glyphs) if list(g) == cell), "?")
    return r


vice.main(check)
