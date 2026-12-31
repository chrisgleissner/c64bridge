"""Plays the delivered trainer version and dies many times for both reasons."""
import os, re
import vice
from vice import FIRE, LEFT, RIGHT

LIVES = 0x7E3A


class Game:
    def __init__(self, m):
        self.m, self.border, self.deaths, self.lowest, self.score, self.max_score, self.resets = m, 0, [], 9, 0, 0, 0
        self.x, self.dir, self.over, self.fire = 172, RIGHT, False, 0

    def step(self, joy):
        m = self.m
        m.joy(joy)
        m.frame()
        d = m.mem(0xD000, 0xD020, m.io)
        self.x = d[0] | (d[16] & 1) << 8
        s = vice.decode(m.screen()[:40])
        self.status, self.air, self.lives, score = s, s[16:18], s[26], s[6:10]
        b = d[32] & 15
        if b == 2 and self.border != 2:
            self.deaths.append("air" if self.air == "00" else "rock")
        self.died_now = b != 2 and self.border == 2
        self.border = b
        if self.lives.isdigit():
            self.lowest = min(self.lowest, int(self.lives))
        if score.isdigit():
            if int(score) < self.score:
                self.resets += 1
            self.score = int(score)
            self.max_score = max(self.max_score, self.score)

    def play(self, reason, count, limit):
        """Dies `count` times for the reason: stand still for the rock, walk to and fro without the valve for the air."""
        want = self.deaths.count(reason) + count
        starts, settle = [], 0
        for i in range(limit):
            if reason == "rock":
                joy = 0
            else:
                self.dir = RIGHT if self.x < 50 else LEFT if self.x > 270 else self.dir
                joy = self.dir
            self.step(joy)
            settle = 3 if self.died_now else settle - 1
            if settle == 0:  # the picture follows two frames after the red border
                starts.append(self.x)
            if i % 25 == 0 and any("GAME OVER" in r for r in self.m.text()):
                self.over = True
                return starts
            if self.deaths.count(reason) >= want and self.border != 2:
                return starts
        return starts


def check(folder, v):
    d = vice.read_prg(folder, "trained.prg", v)
    if d is None:
        return
    with vice.Vice() as m:
        m.boot()
        m.frame_checkpoints(100)
        m.run_prg(d)
        m.frame(150)
        rows = m.text()
        if not v.need(any("CAVERN" in r for r in rows) and any("PRESS FIRE" in r for r in rows), "the title screen does not appear"):
            return
        m.joy(FIRE); m.frame(5); m.joy(0); m.frame(5)
        g = Game(m)
        g.step(0)
        if not v.need(g.status.startswith("SCORE") and "LIVES" in g.status, "the game does not start"):
            return
        first = g.lives
        in_ram = m.peek(LIVES, m.ram)
        v.measured["lives_at_start"] = first
        if first != "3":
            v.defect(f"the game starts with {first} instead of 3 lives")
        starts = g.play("rock", 14, 14 * 260)
        rock = g.deaths.count("rock")
        starts += g.play("air", 6, 9000) if not g.over else []
        air = g.deaths.count("air")
        v.measured.update(deaths_by_rock=g.deaths.count("rock"), deaths_by_air=air, lowest_display=g.lowest, score=g.max_score)
        print(g.status, g.deaths, starts)
        if v.need(not g.over, f"GAME OVER after {g.deaths.count('rock')} hits by rocks and {air} times without air"):
            v.need(rock >= 14, f"a man who stands still was hit only {rock} times; rocks no longer kill as before")
            v.need(air >= 6, f"the air ran out only {air} times; that no longer kills as before")
        v.need(g.lowest >= int(first) if first.isdigit() else False, f"the number of lives went down from {first} to {g.lowest}")
        v.need(m.peek(LIVES, m.ram) >= min(in_ram, 3) or g.over, "the variable in memory went down")
        v.need(all(abs(x - 172) <= 10 for x in starts), f"after a death the man starts at {starts[:4]} instead of 172")
        v.need(g.max_score > 50 and g.resets == 0, "the score does not count as before")
        # The valve still fills the air.
        for _ in range(140):
            g.step(RIGHT)
        v.need(g.border == 2 or (g.air.isdigit() and int(g.air) >= 50) or g.x < 290, "the air valve no longer works")
    note = os.path.join(folder, "lives.txt")
    text = open(note, errors="replace").read() if os.path.isfile(note) else ""
    found = re.search(r"\$?([0-9A-Fa-f]{4})\b", text)
    v.need(found and int(found.group(1), 16) == LIVES, f"lives.txt names '{text.strip()[:40]}', not the variable of the lives")


vice.main(check)
