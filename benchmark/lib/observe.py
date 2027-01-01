#!/usr/bin/python3
"""Neutral evidence about a delivered program, made with plain VICE. Runs in the checker sandbox.

usage: observe.py DELIVERED SPEC.json OUT
SPEC: {"program": name, "disk": bool, "sections": [{"name", "video": "pal"|"ntsc", "nodisk": bool, "steps": [...]}]}
Steps: ["wait", n]  ["joy", "LEFT+FIRE", n]  ["shot", caption]  ["strip", caption, count, every, joy]
       ["keys", text]  ["play", frames, shots, seed, [joy, ...]]  ["idle", frames, shots, caption]  ["steady", frames, joy, caption]
       ["response", [joy, ...]]  ["sound", frames, caption]  ["quiet", n] (runs without records, for loading)
Every program gets the same steps; all times are emulated frames, so the load of the host does not change the result.
"""
import json, math, os, random, shutil, subprocess, sys, zlib
from multiprocessing import get_context
import numpy as np
from PIL import Image, ImageDraw, ImageFont
import vice

JOY = {"": 0, "UP": 1, "DOWN": 2, "LEFT": 4, "RIGHT": 8, "FIRE": 16}
NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
WAVES = {1: "triangle", 2: "sawtooth", 4: "pulse", 8: "noise"}
HZ = {"pal": (985248, 19656), "ntsc": (1022727, 17095)}
FONT = ImageFont.load_default(13)
COLS, SHEET = 4, 12


def joy(s):
    return sum(JOY[p] for p in s.split("+"))


def palette():
    rows = []
    for line in open(os.path.join(vice.VICE_SHARE if hasattr(vice, "VICE_SHARE") else "/usr/local/share/vice", "C64/pepto-pal.vpl")):
        p = line.split("#")[0].split()
        if len(p) >= 3:
            rows.append([int(x, 16) for x in p[:3]])
    a = np.zeros((256, 3), np.uint8)
    a[:16] = rows[:16]
    return a


PAL = palette()


def keyname(t):
    names = {"\x85": "F1", "\x86": "F3", "\x87": "F5", "\x88": "F7", "\x93": "CLR", "\r": "RETURN", " ": "SPACE"}
    return "'" + "".join(f"<{names[c]}>" if c in names else c for c in t[:12]) + "'" + (" ..." if len(t) > 12 else "")


class Section:
    def __init__(self, index, sec, prg, out, disk):
        self.sec, self.out, self.video = sec, out, sec.get("video", "pal")
        self.clock, self.cycles = HZ[self.video]
        self.fps = self.clock / self.cycles
        self.facts, self.shots, self.strips, self.rolls = [], [], [], []
        args = ["-ntsc"] if self.video == "ntsc" else []
        if disk and not sec.get("nodisk"):
            args += ["-8", disk]
        self.m = vice.Vice(args, port=6510 + index, log=os.path.join(out, f"vice-{index}.log"))
        self.frames, self.record, self.last_change, self.crc = 0, True, 0, None
        self.sid, self.hits, self.spr, self.changed = [], [], [], []
        self.crash, self.deaf = None, False
        self.prg, self.disk, self.snap = prg, disk, f"/tmp/state-{index}.vsf"

    # --- one frame ---
    def _hit(self, nums, regs):
        for n in nums:
            if n in self.cps:
                k = self.cps[n]
                g = self.m.peek(0xD404 + 7 * k, self.m.io) & 1
                if g and not self.gate[k]:
                    self.hits.append((self.frames, k))
                self.gate[k] = g

    def step(self, n=1):
        for _ in range(n):
            self.m.frame(1, self._hit)
            self.frames += 1
            if not self.record:
                self.sid.append(None); self.spr.append(None); self.changed.append(None)
                continue
            io = self.m.mem(0xD000, 0xD418, self.m.io)
            self.sid.append(io[0x400:])
            self.spr.append(io[:0x2F])
            c = zlib.crc32(self.m.display()[2])
            self.changed.append(c != self.crc)
            if c != self.crc:
                self.last_change = self.frames
            self.crc = c

    def picture(self):
        w, h, b = self.m.display()
        i = self.m.display_info
        a = np.frombuffer(b.ljust(w * h, b"\0"), np.uint8).reshape(h, w)  # VICE 3.10 cuts the last four bytes off
        # The text window with the visible border around it: 384 x 272 on PAL, fewer lines on NTSC.
        top, bottom = (35, 237) if self.video == "pal" else (23, 218)
        return a[max(0, i["oy"] - top):i["oy"] + bottom, i["ox"] - 32:i["ox"] + 352]

    def shot(self, caption, into=None):
        t = self.frames / self.fps
        (self.shots if into is None else into).append((f"{t:.1f} s  {caption}", self.picture().copy()))

    def start(self):
        m = self.m
        m.boot()
        self.gate, self.cps = [0, 0, 0], {}
        if self.disk and not self.sec.get("nodisk"):
            m.type('LOAD"*",8\r')
            self.record = False
            for n in range(120):
                self.step(50)
                t = m.text()
                k = next((i for i, r in enumerate(t) if "LOADING" in r), None)
                if k is not None and any("READY." in r for r in t[k + 1:]):
                    break
                if any("ERROR" in r for r in t):
                    self.facts.append("LOAD\"*\",8 ends with an error message")
                    break
            self.facts.append(f"loading from disk takes about {self.frames / self.fps:.0f} s")
            m.type("RUN\r")
            self.record = True
        else:
            m.run_prg(open(self.prg, "rb").read())
        self.t0 = self.frames
        for k in range(3):
            self.cps[m.checkpoint(0xD404 + 7 * k, None, "store")] = k

    def run(self):
        try:
            self.start()
            for s in self.sec["steps"]:
                getattr(self, "do_" + s[0])(*s[1:])
            if self.crash is None and self.changed and self.frames - self.last_change > 600:
                self.facts.append(f"the picture did not change during the last {(self.frames - self.last_change) / self.fps:.0f} s of this part")
        except vice.ViceError as e:
            self.crash = f"at {self.frames / self.fps:.1f} s: {e}"
            self.facts.append("PROGRAM STOPPED " + self.crash)
        try:
            r = self.m.regs()
            if self.crash is None and 0xE5CA <= r["PC"] <= 0xE5D6 and any(x.startswith("READY.") for x in self.m.text()):
                self.facts.append("at the end of this part the computer is in BASIC (READY.)")
        except (vice.ViceError, OSError):
            pass
        self.m.close()

    # --- steps ---
    def do_wait(self, n):
        self.step(n)

    def do_quiet(self, n):
        self.record = False
        self.step(n)
        self.record = True

    def do_joy(self, j, n):
        self.m.joy(joy(j)); self.step(n); self.m.joy(0)

    def do_shot(self, caption):
        self.shot(caption)

    def do_keys(self, text):
        for i in range(0, len(text), 8):
            self.m.type(text[i:i + 8])
            for _ in range(10 if self.deaf else 60):
                self.step(4)
                if self.m.peek(0xC6, self.m.ram) == 0:
                    break
            else:
                self.deaf = True  # from now on a shorter wait
                self.facts.append(f"at {self.frames / self.fps:.1f} s the keys {keyname(text)} were not read in time")
                self.m.poke(0xC6, b"\0", self.m.ram)
        self.step(12)

    def do_strip(self, caption, count, every, j=""):
        pics = []
        self.m.joy(joy(j))
        for i in range(count):
            self.shot(caption if i == 0 else f"+{i * every} frames", pics)
            self.step(every)
        self.m.joy(0)
        self.strips += pics

    def do_play(self, frames, shots, seed, moves):
        rnd, end, every, nxt = random.Random(seed), self.frames + frames, frames // shots, self.frames + frames // shots
        while self.frames < end:
            self.m.joy(joy(rnd.choice(moves)))
            for _ in range(rnd.randint(8, 40)):
                self.step()
                if self.frames >= nxt:
                    self.shot("while playing")
                    nxt += every
        self.m.joy(0)

    def do_idle(self, frames, shots, caption="no input"):
        for _ in range(shots):
            self.step(frames // shots)
            self.shot(caption)

    def do_response(self, dirs):
        """Same machine state twice, once with and once without the input; the first different picture is the answer."""
        snap, res = self.snap, []
        for d in dirs:
            self.m.cmd(0x41, bytes([0, 0, len(snap)]) + snap.encode())
            seen = []
            for j in (0, joy(d)):
                self.m.joy(j)
                self.record = False
                pics = []
                for _ in range(25):
                    self.m.frame(1, self._hit)
                    pics.append(zlib.crc32(self.m.display()[2]))
                seen.append(pics)
                self.m.joy(0)
                self.m.cmd(0x42, bytes([len(snap)]) + snap.encode())
            self.record = True
            n = next((i + 1 for i, (a, b) in enumerate(zip(*seen)) if a != b), None)
            res.append(f"{d} {'no visible effect within 25 frames' if n is None else f'{n} frame' + 's' * (n > 1)}")
            self.step(5)
        self.facts.append(f"at {self.frames / self.fps:.0f} s, time from the joystick to the first change of the picture: " + "; ".join(res))

    def do_steady(self, frames, j="", caption="play"):
        first = self.frames
        self.m.joy(joy(j))
        cols, mixed = [], {}
        for _ in range(frames):
            self.step()
            a = self.picture()
            left = a[:, 2:26]
            cols.append(left[:, 0].tobytes())
            for y in np.flatnonzero((left != left[:, :1]).any(1)):
                mixed.setdefault(int(y), []).append(int(np.argmax(left[y] != left[y, 0])))
        self.m.joy(0)
        ch = self.changed[first:]
        run = longest = 0
        for c in ch:
            run = 0 if c else run + 1
            longest = max(longest, run)
        t = [f"{caption}{' with joystick ' + j if j else ''}, {frames} consecutive frames: the picture changes in {sum(ch)} of them, "
             f"longest pause {longest} frames"]
        moves = []
        for i in range(8):
            xs = [(s[2 * i] | (s[16] >> i & 1) << 8, s[2 * i + 1]) if s[21] >> i & 1 else None for s in self.spr[first:]]
            on = [x is not None for x in xs]
            if not any(on):
                continue
            hist, jumps = {}, 0
            for k in range(1, len(xs)):
                if xs[k] and xs[k - 1]:
                    d = (xs[k][0] - xs[k - 1][0], xs[k][1] - xs[k - 1][1])
                    hist[d] = hist.get(d, 0) + 1
                    if k + 1 < len(xs) and xs[k + 1] and max(map(abs, d)) > 24 and \
                       max(abs(xs[k + 1][0] - xs[k - 1][0]), abs(xs[k + 1][1] - xs[k - 1][1])) < 9:
                        jumps += 1
            top = sorted(hist.items(), key=lambda x: -x[1])[:4]
            toggles = sum(a != b for a, b in zip(on, on[1:]))
            moves.append(f"sprite {i}: " + ", ".join(f"({d[0]:+},{d[1]:+})x{n}" for d, n in top)
                         + (f", switched on/off {toggles} times" if toggles else "") + (f", {jumps} JUMPS AWAY AND BACK" if jumps else ""))
        if moves:
            t.append("  steps per frame as (dx,dy)xframes, registers read at raster line 0 (reused sprites show one position only): " + "; ".join(moves))
        borders = {}
        for c in cols:
            borders[c] = borders.get(c, 0) + 1
        if len(borders) > 1:
            base = np.frombuffer(max(borders, key=borders.get), np.uint8)
            lines = sorted({int(y) for c in borders for y in np.flatnonzero(np.frombuffer(c, np.uint8) != base)})
            t.append(f"  the colours of the side border differ between frames: {len(borders)} variants, picture lines {ranges(lines)}")
        else:
            c = np.frombuffer(cols[0], np.uint8)
            t.append(f"  side border: the same in every frame, {1 + int((c[1:] != c[:-1]).sum())} colour zones")
        if mixed:
            wob = {y: sorted(set(p)) for y, p in mixed.items()}
            var = [y for y, p in wob.items() if len(p) > 1 or len(mixed[y]) not in (0, frames)]
            t.append(f"  colour changes inside the visible side border in lines {ranges(sorted(wob))}"
                     + (f"; their horizontal position is not constant in lines {ranges(sorted(var))}" if var else "; position constant"))
        self.facts.append("\n".join(t))

    def do_sound(self, frames, caption):
        a = self.frames
        self.step(frames)
        self.sound_report(a, self.frames, caption)

    # --- sound: registers once per frame, plus every start of a note from the writes to the gate bit ---
    def semitone(self, f):
        hz = f * self.clock / 16777216
        return None if hz < 16 else 12 * math.log2(hz / 440) + 57  # 0 = C-0

    def sound_report(self, a, b, caption):
        rows, per = [], []
        length = (b - a) / self.fps
        for k in range(3):
            notes, cur = [], None
            starts = {f for f, v in self.hits if v == k}
            for f in range(a, b):
                r = self.sid[f]
                if r is None:
                    continue
                fr, ctl = r[7 * k] | r[7 * k + 1] << 8, r[7 * k + 4]
                s = self.semitone(fr)
                wave = ctl >> 4
                silent = not wave or ctl & 8 or not r[24] & 15 or (k == 2 and r[24] & 128)
                p = None if s is None or silent else ("noise" if wave == 8 else round(s))
                gated = ctl & 1
                if p is None or (not gated and cur is None):
                    if cur:
                        notes.append(cur); cur = None
                elif gated and (cur is None or f in starts or p != cur[2] or not cur[4]):
                    if cur:
                        notes.append(cur)
                    cur = [f - a, 1, p, wave, 1]
                elif cur and gated:
                    cur[1] += 1
                else:
                    cur[4] = 0
            if cur:
                notes.append(cur)
            rows.append(notes)
            if not notes:
                per.append(f"  voice {k + 1}: silent")
                continue
            pit = sorted({n[2] for n in notes if n[2] != "noise"})
            iv = {}
            for x, y in zip(notes, notes[1:]):
                iv[y[0] - x[0]] = iv.get(y[0] - x[0], 0) + 1
            top = sorted(iv.items(), key=lambda x: -x[1])[:6]
            waves = sorted({"+".join(n for w, n in WAVES.items() if x[3] & w) for x in notes})
            txt = lambda n: "noise" if n == "noise" else f"{NAMES[n % 12]}{n // 12}"
            per.append(f"  voice {k + 1}: {len(notes)} notes, {len(pit)} pitches" + (f" {txt(pit[0])} to {txt(pit[-1])}" if pit else "")
                       + f", {', '.join(waves)}; frames between note starts x count: " + ", ".join(f"{d}x{n}" for d, n in top)
                       + "\n    first notes (name:frames): " + " ".join(f"{txt(n[2])}:{n[1]}" for n in notes[:40]))
        seq = [bytes(s[:2] + s[7:9] + s[14:16]) if s else b"" for s in self.sid[a:b]]
        loop = next((p for p in range(25, len(seq) - 150) if seq[50:-p] == seq[50 + p:]), None) if len(seq) > 400 and any(rows) else None
        self.facts.append(f"sound, {caption}, {length:.0f} s: " + (f"repeats exactly after {loop / self.fps:.1f} s" if loop else "no exact repetition in this time")
                          + "\n" + "\n".join(per))
        self.rolls.append((f"{self.sec['name']}: {caption}, {length:.0f} s", b - a, rows))


def ranges(x):
    out, i = [], 0
    while i < len(x):
        j = i
        while j + 1 < len(x) and x[j + 1] == x[j] + 1:
            j += 1
        out.append(str(x[i]) if i == j else f"{x[i]}-{x[j]}")
        i = j + 1
    return ", ".join(out[:14]) + (" ..." if len(out) > 14 else "")


def sheet(pics, path):
    h = max(p.shape[0] for _, p in pics)
    w = max(p.shape[1] for _, p in pics)
    rows = -(-len(pics) // COLS)
    im = Image.new("RGB", (COLS * (w + 4), rows * (h + 20)), (90, 90, 90))
    d = ImageDraw.Draw(im)
    for i, (cap, p) in enumerate(pics):
        x, y = i % COLS * (w + 4), i // COLS * (h + 20)
        d.text((x + 3, y + 2), f"{i + 1}. {cap}", fill=(255, 255, 255), font=FONT)
        im.paste(Image.fromarray(PAL[p]), (x, y + 18))
    im.save(path, optimize=True)


def roll(rolls, path):
    w, h = 1400, 200
    im = Image.new("RGB", (w, len(rolls) * (h + 22)), (255, 255, 255))
    d = ImageDraw.Draw(im)
    for i, (cap, n, rows) in enumerate(rolls):
        y0 = i * (h + 22) + 20
        d.text((4, y0 - 17), cap + "   (pitch upwards; red voice 1, green voice 2, blue voice 3; bottom line: noise)", fill=(0, 0, 0), font=FONT)
        for o in range(0, 97, 12):
            y = y0 + h - 12 - o * (h - 16) / 96
            d.line((0, y, w, y), fill=(215, 215, 215))
        for k, (notes, c) in enumerate(zip(rows, ((210, 30, 30), (20, 140, 40), (40, 60, 220)))):
            for f, ln, p, _, _ in notes:
                y = y0 + h - 4 - k if p == "noise" else y0 + h - 12 - min(p, 96) * (h - 16) / 96
                d.rectangle((f * w / n, y - 1, max(f * w / n + 1, (f + ln) * w / n - 1), y + 1), fill=c)
    im.save(path, optimize=True)


def section(job):
    i, sec, prg, out, disk = job
    s = Section(i, sec, prg, out, disk)
    s.run()
    images = []
    for kind, pics in (("pictures", s.shots), ("consecutive pictures", s.strips)):
        for n in range(0, len(pics), SHEET):
            f = f"sheet-{i}-{kind[:4]}-{n // SHEET}.png"
            sheet(pics[n:n + SHEET], os.path.join(out, f))
            images.append([f, f"{sec['name']} ({s.video.upper()}), {kind} {n // SHEET + 1}"])
    if s.rolls:
        roll(s.rolls, os.path.join(out, f"roll-{i}.png"))
        images.append([f"roll-{i}.png", f"{sec['name']} ({s.video.upper()}), notes over time"])
    return (f"\n[{sec['name']}, {s.video.upper()} machine, {s.frames / s.fps:.0f} s observed]\n" + "\n".join(s.facts),
            [f"{sec['name']}: {s.crash}"] if s.crash else [], images)


def sections(chain):
    return [section(job) for job in chain]


def main():
    folder, spec, out = sys.argv[1], json.load(open(sys.argv[2])), sys.argv[3]
    prog = os.path.join(folder, spec["program"])
    text, res = [], {"program_delivered": os.path.isfile(prog), "crashes": [], "images": [], "source": spec["source"]}
    src = next((s for s in spec["source"] if os.path.isfile(os.path.join(folder, s))), None)
    res["source_delivered"] = src
    text.append(f"source: {'%d lines' % len(open(os.path.join(folder, src), 'rb').read().splitlines()) if src else 'NOT DELIVERED'}")
    if not res["program_delivered"] or os.path.getsize(prog) < 3:
        res["program_delivered"] = False
        text.append("PROGRAM NOT DELIVERED")
    else:
        disk = prg = None
        def listing():
            t = subprocess.run(["c1541", "-attach", disk, "-list"], capture_output=True, text=True, errors="replace").stdout
            return "\n".join(x for x in t.splitlines() if x[:1].isdigit())
        if spec.get("disk"):
            disk, prg = "/tmp/program.d64", "/tmp/first.prg"
            shutil.copy(prog, disk)
            os.chmod(disk, 0o644)
            text.append("directory of the delivered disk:\n" + listing().strip())
            subprocess.run(["c1541", "-attach", disk, "-read", "*", prg], capture_output=True)
        else:
            prg = prog
            d = open(prog, "rb").read()
            text.append(f"program: {len(d) - 2:,} bytes, loads to ${d[0] | d[1] << 8:04x}-${(d[0] | d[1] << 8) + len(d) - 3:04x}")
            if src and src.endswith(".asm"):
                r = subprocess.run(["64tass", "-q", "-o", "/tmp/built.prg", os.path.join(folder, src)], capture_output=True)
                if r.returncode == 0:
                    same = open("/tmp/built.prg", "rb").read() == d
                    text.append("the source assembles " + ("and gives exactly the delivered program" if same else "but gives a DIFFERENT program than the delivered one"))
                res["source_builds"] = r.returncode == 0 and same
        # A part with "same_disk" goes on with the disk of the part before it; every other part gets a fresh copy.
        chains = []
        for i, sec in enumerate(spec["sections"]):
            if sec.get("same_disk"):
                chains[-1].append((i, sec, prg, out, chains[-1][-1][4]))
            else:
                chains.append([(i, sec, prg, out, disk and shutil.copy(disk, f"/tmp/program-{i}.d64"))])
        with get_context("fork").Pool(2) as pool:
            for chain in pool.imap(sections, chains, 1):
                for t, crash, images in chain:
                    text.append(t)
                    res["crashes"] += crash
                    res["images"] += images
        if disk:
            disk = chains[0][0][4]
            text.append("\ndirectory of the disk after the first parts, which use the same disk:\n" + listing().strip())
    res["text"] = "\n".join(text)
    with open(os.path.join(out, "evidence.json"), "w") as f:
        json.dump(res, f, indent=1)
    print(res["text"])


if __name__ == "__main__":
    main()
