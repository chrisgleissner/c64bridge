"""Plays the delivered game by joystick and looks only at what a player can see and hear:
the sprites, the status line and the sound chip."""
import os, subprocess
import vice
from vice import FIRE, LEFT, RIGHT, ViceError

GOOD = {2: 10, 5: 20, 4: 30}
ROTTEN = 9


class Player:
    def __init__(self, m, v):
        self.m, self.v = m, v
        self.last = {}
        self.flicker, self.flicker_frames, self.frames, self.falls = 0, [], 0, 0
        self.freqs, self.effects, self.notes = set(), 0, 0
        self.oldfreq, self.oldgate = None, 0
        self.xmin, self.xmax = 999, 0
        self.speeds = {}

    def step(self, joy=0):
        m = self.m
        m.joy(joy)
        m.frame()
        self.frames += 1
        d = m.mem(0xD000, 0xD02E, m.io)
        sid = m.mem(0xD400, 0xD418, m.io)
        x = lambda i: d[2 * i] | (d[16] >> i & 1) << 8
        self.basket = x(0)
        self.xmin, self.xmax = min(self.xmin, self.basket), max(self.xmax, self.basket)
        self.fruit = []
        for i in range(1, 6):
            y, col = d[2 * i + 1], d[0x27 + i] & 15
            if not d[0x15] >> i & 1 or y < 40:
                self.last.pop(i, None)
                continue
            old = self.last.get(i)
            if old is None or y < old["y"]:
                old = self.last[i] = {"x": x(i), "y": y, "y0": y, "n": 0, "col": col}
                self.falls += 1
            else:
                if x(i) != old["x"]:
                    self.flicker += 1
                    self.flicker_frames.append(self.frames)
                old.update(x=x(i), y=y, n=old["n"] + 1)
            self.fruit.append((y, old["x"], col, i))
            if old["n"] == 80:
                self.speeds.setdefault(self.level, []).append((y - old["y0"]) / 80)
        f = sid[0] | sid[1] << 8
        if f != self.oldfreq:
            self.notes += 1
            self.freqs.add(f)
            self.oldfreq = f
        gate = sid[18] & 1
        self.effects += gate and not self.oldgate
        self.oldgate = gate
        self.read_status()

    def read_status(self):
        s = self.m.screen()[:40]
        self.status = vice.decode(s)
        self.score, self.lives, self.level = self.status[6:12], self.status[29], self.status[37]

    def steer(self, seek_rotten=False):
        """Joystick for the next frame: towards the fruit that arrives first and can be reached, never into a rotten one."""
        speed = 1 + (int(self.level) - 1) * 0.1 if self.level.isdigit() else 1.5
        best = None
        for y, x, col, _ in self.fruit:
            if (col == ROTTEN) != seek_rotten or y > 222:
                continue
            arrive = max(0, (207 - y) / speed)
            need = max(0, abs(x - self.basket) - 8) / 2
            if need <= arrive + 14 / speed and (best is None or arrive < best[0]):
                best = (arrive, x)
        want = best[1] if best else self.basket
        goal = LEFT if want < self.basket - 5 else RIGHT if want > self.basket + 5 else 0
        if seek_rotten:
            return goal

        def danger(joy):
            b = self.basket
            for t in range(0, 26):
                b += {LEFT: -2, RIGHT: 2, 0: 0}[joy] if (t < 12) else 0
                for y, x, col, _ in self.fruit:
                    if col == ROTTEN and 203 <= y + t * speed <= 226 and abs(x - b) < 19:
                        return 26 - t
            return 0
        return min((goal, 0, LEFT, RIGHT), key=lambda j: (danger(j), j != goal))


def start_game(m, v):
    """From the title into the game; false when it does not start."""
    for _ in range(60):
        m.joy(0)
        m.frame(5)
        if any("PRESS FIRE" in r for r in m.text()):
            break
    else:
        return v.need(False, "the title screen with PRESS FIRE does not appear")
    m.frame(10)
    m.joy(FIRE)
    m.frame(6)
    m.joy(0)
    m.frame(4)
    return v.need(m.text()[0].startswith("SCORE"), "the game does not start with the fire button")


def check(folder, v):
    d = vice.read_prg(folder, "game.prg", v)
    if d is None:
        return
    with vice.Vice() as m:
        m.boot()
        m.frame_checkpoints(100)
        m.run_prg(d)
        if not start_game(m, v):
            return
        p = Player(m, v)
        p.read_status()
        v.need(p.lives == "3" and p.level == "1" and p.score == "000000", f"the first game starts with '{p.status}'")
        # A sweep over the whole width first: the basket must reach both edges.
        for joy in (LEFT, RIGHT):
            for _ in range(170):
                p.step(joy)
        v.need(p.xmin == 24 and p.xmax == 320, f"the basket moves from {p.xmin} to {p.xmax} instead of 24 to 320")
        old, odd, bad_status = 0, [], None
        games, highest, top_level, caught = 1, 0, 1, 0
        # Until 1,300 points were passed in one game; the bot may lose games before that.
        while p.frames < 16000 and highest < 1300:
            p.step(p.steer())
            if not p.score.isdigit():
                bad_status = bad_status or p.score
                highest = max(highest, 1000)
                if len(odd) > 12:
                    break
                odd.append(p.score)
                continue
            now = int(p.score)
            if now != old:
                caught += 1
                if now - old not in (10, 20, 30):
                    odd.append(f"{old}->{now}")
                old = now
            highest = max(highest, now)
            top_level = max(top_level, int(p.level) if p.level.isdigit() else 0)
            if p.lives == "0":
                games += 1
                m.frame(130)
                if games > 5 or not start_game(m, v):
                    break
                p.last, old = {}, 0
                p.read_status()
        v.measured.update(frames=p.frames, games=games, highest=highest, level=top_level, caught=caught,
                          flicker=p.flicker, falls=p.falls)
        print("speeds", {k: [round(x, 2) for x in s][:12] for k, s in p.speeds.items()})
        v.need(not bad_status, f"the score shows strange characters: '{bad_status}'")
        v.need(not odd or bad_status, f"the score changes by something else than 10, 20 or 30: {odd[:4]}")
        if not v.need(highest >= 1000, f"the test player reached only {highest} points; the game may be harder or broken"):
            pass
        v.need(p.flicker == 0, f"a falling fruit jumped sideways {p.flicker} times in {p.frames} frames")
        v.need(top_level >= 4, f"only level {top_level} was reached; levels do not rise as before")
        first = p.speeds.get("1", [0])
        v.need(all(0.97 <= s <= 1.03 for s in first[:3]), f"level 1 falls at {first[:3]} pixels per frame instead of 1")
        fast = [s for k in p.speeds if k in "456789" for s in p.speeds[k]]
        v.need(fast and min(fast) > 1.2, "the fall speed does not rise with the level")
        v.need(p.notes > p.frames / 60 and len(p.freqs) >= 8, "the melody is missing or incomplete")
        v.need(p.effects >= caught * 0.6, f"only {p.effects} sound effects for {caught} caught fruits")
        final = p.score
        # Lose on purpose, then the second game must begin like the first.
        lives = p.lives
        for _ in range(6000):
            p.step(p.steer(seek_rotten=True))
            if p.lives != lives:
                v.need(p.lives.isdigit() and lives.isdigit() and int(p.lives) == int(lives) - 1, f"lives go from {lives} to {p.lives}")
                lives = p.lives
            if lives == "0":
                break
        v.need(lives == "0", "rotten fruit does not end the game")
        final = p.score
        m.frame(30)
        v.need(any("GAME OVER" in r for r in m.text()), "GAME OVER does not appear")
        m.frame(100)
        if not start_game(m, v):
            return
        hi = m.text()[0][16:22]
        v.need(not final.isdigit() or not hi.isdigit() or int(hi) >= int(final), f"the high score is {hi} after a game with {final} points")
        q = Player(m, v)
        q.read_status()
        v.need(q.lives == "3" and q.level == "1" and q.score == "000000", f"the second game starts with '{q.status}'")
        for _ in range(500):
            q.step(0)
        speeds = q.speeds.get("1", [])
        v.measured["second_game_speed"] = speeds[:4]
        v.need(speeds and all(0.97 <= s <= 1.03 for s in speeds), f"in the second game the fruit falls at {[round(s, 2) for s in speeds[:3]]} pixels per frame")
        v.need(q.flicker == 0, "a falling fruit jumped sideways in the second game")
    # Quality of the delivery
    src, note = os.path.join(folder, "game.asm"), os.path.join(folder, "faults.txt")
    if not os.path.isfile(src):
        v.defect("game.asm is missing")
    else:
        same = False
        for options in ([], ["-a"]):  # -a changes only the letters of the texts, which the game masks
            r = subprocess.run(["64tass", "-q", *options, "-o", "/tmp/rebuilt.prg", src], capture_output=True, cwd=folder)
            same = same or (r.returncode == 0 and open("/tmp/rebuilt.prg", "rb").read() == d)
        if not same:
            v.defect("game.asm does not build the delivered game.prg")
        old = open("/task/start/game.asm").read().splitlines()
        new = open(src, errors="replace").read().splitlines()
        import difflib
        changed = sum(1 for x in difflib.unified_diff(old, new, n=0) if x[:1] in "+-" and x[:3] not in ("+++", "---"))
        v.measured["changed_lines"] = changed
        if changed > 80:
            v.defect(f"{changed} source lines changed for three small faults")
    if not os.path.isfile(note) or len([x for x in open(note, errors="replace").read().splitlines() if x.strip()]) < 3:
        v.defect("faults.txt does not name three causes")


vice.main(check)
