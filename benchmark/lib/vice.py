"""Deterministic control of x64sc for the hidden checkers, through the binary monitor protocol (API version 2).

All waiting is counted in emulated frames or cycles, never in host time, so the load of the host does not matter.
"""
import json, os, socket, struct, subprocess, sys, time

UP, DOWN, LEFT, RIGHT, FIRE = 1, 2, 4, 8, 16
FRAME = 19656  # PAL cycles


class ViceError(Exception):
    pass


class Vice:
    def __init__(self, args=(), port=6510, log="/tmp/vice.log"):
        self.log = open(log, "wb")
        cmd = ["x64sc", "-console", "-default", "-pal", "-warp", "-sounddev", "dummy", "-raminitrandomchance", "0",
               "+autostart-delay-random", "-controlport1device", "0", "-controlport2device", "37", "-binarymonitor", "-binarymonitoraddress", f"ip4://127.0.0.1:{port}", *args]
        self.p = subprocess.Popen(cmd, stdout=self.log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
        self.s, end = None, time.time() + 120
        while self.s is None:
            try:
                self.s = socket.create_connection(("127.0.0.1", port), timeout=600)
            except OSError:
                if self.p.poll() is not None or time.time() > end:
                    raise ViceError("x64sc did not start")
                time.sleep(0.2)
        self.s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.buf, self.req, self.events, self.jam = b"", 1, [], False
        self.reg_ids = {}
        b = self.cmd(0x83, b"\0")
        n, o = struct.unpack_from("<H", b)[0], 2
        for _ in range(n):
            size, rid, ln = b[o], b[o + 1], b[o + 3]
            self.reg_ids[b[o + 4:o + 4 + ln].decode()] = rid
            o += size + 1
        self.names = {v: k for k, v in self.reg_ids.items()}
        self.joy(0)

    # --- protocol ---
    def _recv(self):
        while True:
            if len(self.buf) >= 12:
                n = struct.unpack_from("<I", self.buf, 2)[0]
                if len(self.buf) >= 12 + n:
                    m, self.buf = self.buf[:12 + n], self.buf[12 + n:]
                    return m[6], m[7], struct.unpack_from("<I", m, 8)[0], m[12:]
            d = self.s.recv(1 << 20)
            if not d:
                raise ViceError("x64sc closed the connection")
            self.buf += d

    def cmd(self, c, body=b"", want=None):
        self.req += 1
        self.s.sendall(struct.pack("<BBIIB", 2, 2, len(body), self.req, c) + body)
        while True:
            t, err, rid, b = self._recv()
            if rid == self.req:
                if want is not None and t != want:
                    self.events.append((t, b))
                    continue
                if err:
                    raise ViceError(f"command {c:02x} failed with {err:02x}")
                return b
            self.events.append((t, b))

    def mem(self, start, end=None, bank=0):
        """bank 0: as the CPU sees it, 1: RAM, 3: I/O (x64sc numbers, see banks())."""
        end = start if end is None else end
        b = self.cmd(1, struct.pack("<BHHBH", 0, start, end, 0, bank))
        return b[2:]

    def peek(self, a, bank=0):
        return self.mem(a, a, bank)[0]

    def poke(self, start, data, bank=0):
        data = bytes(data)
        self.cmd(2, struct.pack("<BHHBH", 0, start, start + len(data) - 1, 0, bank) + data)

    def banks(self):
        b = self.cmd(0x82)
        n, o, r = struct.unpack_from("<H", b)[0], 2, {}
        for _ in range(n):
            size, num, ln = b[o], struct.unpack_from("<H", b, o + 1)[0], b[o + 3]
            r[b[o + 4:o + 4 + ln].decode()] = num
            o += size + 1
        return r

    def _regs(self, b):
        n, o, r = struct.unpack_from("<H", b)[0], 2, {}
        for _ in range(n):
            r[self.names.get(b[o + 1], b[o + 1])] = struct.unpack_from("<H", b, o + 2)[0]
            o += b[o] + 1
        return r

    def regs(self):
        return self._regs(self.cmd(0x31, b"\0", want=0x31))

    def set_regs(self, **kw):
        body = struct.pack("<BH", 0, len(kw)) + b"".join(struct.pack("<BBH", 3, self.reg_ids[k], v) for k, v in kw.items())
        self.cmd(0x32, body, want=0x31)

    def checkpoint(self, start, end=None, op="exec", stop=True, temp=False, cond=None):
        opn = {"load": 1, "store": 2, "exec": 4}[op]
        b = self.cmd(0x12, struct.pack("<HHBBBBB", start, start if end is None else end, stop, 1, opn, temp, 0))
        n = struct.unpack_from("<I", b)[0]
        if cond:
            self.cmd(0x22, struct.pack("<IB", n, len(cond)) + cond.encode())
        return n

    def delete(self, n):
        self.cmd(0x13, struct.pack("<I", n))

    def enable(self, n, on=True):
        self.cmd(0x15, struct.pack("<IB", n, on))

    def go(self):
        """Continues and returns at the next stop: (list of checkpoint numbers that were hit, registers at the stop)."""
        return self._resume(0xAA, b"")

    def step(self, n=1):
        """Executes n instructions."""
        return self._resume(0x71, struct.pack("<BH", 0, n))

    def _resume(self, command, body):
        self.events = []
        self.cmd(command, body)
        pending, hits, regs = self.events, [], {}
        self.events = []
        resumed = stopped = False
        while not stopped:
            t, b = pending.pop(0) if pending else self._recv()[::3]
            if t == 0x63:
                resumed = True
            elif not resumed:
                continue  # an event of an earlier stop
            elif t == 0x11 and b[4]:
                hits.append(struct.unpack_from("<I", b)[0])
            elif t == 0x31:
                regs = self._regs(b)
            elif t == 0x61:
                self.jam = True
                return hits, regs
            elif t == 0x62:
                stopped = True
        return hits, regs

    def display(self):
        """The last picture: (width, height, bytes of palette indexes), whole canvas with borders."""
        b = self.cmd(0x84, b"\0\0")
        info = struct.unpack_from("<I", b)[0]
        w, h, ox, oy, iw, ih, bpp = struct.unpack_from("<HHHHHHB", b, 4)
        n = struct.unpack_from("<I", b, 4 + info)[0]
        self.display_info = dict(w=w, h=h, ox=ox, oy=oy, iw=iw, ih=ih)
        return w, h, b[8 + info:8 + info + n]

    def joy(self, value, port=2):
        """port is the C64 control port (only port 2 has a device), value an OR of UP, DOWN, LEFT, RIGHT, FIRE."""
        self.cmd(0xA2, struct.pack("<HH", port - 1, 0xFF & ~value))  # the lines are active low

    def type(self, text):
        d = text.encode("latin1")
        self.cmd(0x72, bytes([len(d)]) + d)

    @staticmethod
    def beam(regs):
        """Position of the raster beam in cycles since the start of the frame.

        The CPU history would give a clock, but VICE 3.10 loops for ever in it when its ring buffer has just wrapped.
        """
        return regs["LIN"] * 63 + regs["CYC"]

    # --- machine level ---
    def boot(self):
        """Power cycle and wait for the BASIC input loop."""
        self.cmd(0xCC, b"\1")
        n = self.checkpoint(0xE5CD)
        while n not in self.go()[0]:
            pass
        self.delete(n)
        self.joy(0)  # the power cycle resets the lines
        self.frame_checkpoints()

    def load_prg(self, data, set_basic=True):
        a = data[0] | data[1] << 8
        body = data[2:]
        if not body or a + len(body) > 0x10000:
            raise ViceError("PRG does not fit into memory")
        self.poke(a, body, bank=self.ram)
        end = a + len(body)
        if set_basic:
            e = struct.pack("<H", min(end, 0xFFFF))
            self.poke(0x2D, e * 3)
            self.poke(0xAE, e)
            self.poke(0xBA, b"\x08")
        return a, end

    @property
    def ram(self):
        if not hasattr(self, "_ram"):
            self._banks = self.banks()
            self._ram, self._io = self._banks["ram"], self._banks["io"]
        return self._ram

    @property
    def io(self):
        self.ram
        return self._io

    def frame_checkpoints(self, line=0):
        """Two alternating conditional checkpoints give exactly one stop per frame, at the start of the raster line.

        Line 0 lies in the vertical blank: the picture buffer then holds the finished frame.
        """
        for n in getattr(self, "_fc", ()):
            self.delete(n)
        self._fc = [self.checkpoint(0, 0xFFFF, cond=f"RL == ${x:x}") for x in (line, (line + 150) % 300)]

    def frame(self, n=1, on_hit=None):
        """Runs n frames; stops at the first instruction of the chosen raster line. Other checkpoints go to on_hit(numbers, regs)."""
        a, b = self._fc
        for _ in range(n):
            for want, other in ((b, a), (a, b)):
                self.enable(other, False)
                self.enable(want, True)
                while True:
                    hits, regs = self.go()
                    if self.jam:
                        raise ViceError("the CPU executed an illegal halt instruction (crash)")
                    rest = [h for h in hits if h not in self._fc]
                    if rest and on_hit:
                        on_hit(rest, regs)
                    if want in hits:
                        break
        return regs

    def run_prg(self, data):
        self.load_prg(data)
        self.type("RUN\r")

    def screen(self, base=0x0400):
        return self.mem(base, base + 999, self.ram)

    def text(self, base=0x0400):
        return [decode(self.screen(base)[i * 40:i * 40 + 40]) for i in range(25)]

    def close(self):
        try:
            self.cmd(0xBB)
        except (OSError, ViceError):
            pass
        try:
            self.p.wait(10)
        except subprocess.TimeoutExpired:
            self.p.kill()

    def __enter__(self):
        return self

    def __exit__(self, *a):
        self.close()


def decode(codes):
    """Screen codes to text, upper-case set; reversed characters are read like normal ones."""
    r = ""
    for c in codes:
        c &= 0x7F
        r += chr(c + 64) if c < 32 else chr(c) if c < 64 else "~"
    return r


class Verdict:
    """Collects hard failures (not solved) and quality defects, and writes the verdict file."""

    def __init__(self, out):
        self.out, self.failures, self.defects, self.measured = out, [], [], {}

    def fail(self, text):
        print("FAIL", text)
        self.failures.append(text)

    def defect(self, text):
        print("DEFECT", text)
        self.defects.append(text)

    def need(self, ok, text):
        if not ok:
            self.fail(text)
        return ok

    def write(self):
        v = dict(solved=not self.failures, failures=self.failures, defects=self.defects, measured=self.measured)
        with open(os.path.join(self.out, "verdict.json"), "w") as f:
            json.dump(v, f, indent=1)
        print(json.dumps(v))


def main(check):
    """Entry point of a checker: check(delivered folder, Verdict). A crash of the delivered program is a failure."""
    v = Verdict(sys.argv[2])
    try:
        check(sys.argv[1], v)
    except ViceError as e:
        v.fail(f"stopped: {e}")
    v.write()


def read_prg(folder, name, v):
    p = os.path.join(folder, name)
    if not os.path.isfile(p):
        v.fail(f"{name} was not delivered")
        return None
    d = open(p, "rb").read()
    if len(d) < 3:
        v.fail(f"{name} is empty")
        return None
    return d
