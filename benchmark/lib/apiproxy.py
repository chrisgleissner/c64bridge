"""CONNECT proxy on a Unix socket that reaches exactly one host: api.anthropic.com:443.

It is the only way out of a run's network namespace. Every request is logged, refused ones too.
"""
import os, select, socket, threading, time

ALLOWED = {("api.anthropic.com", 443)}


class ApiProxy:
    def __init__(self, path, log_path, allowed=ALLOWED):
        self.path, self.allowed = path, allowed
        self.log = open(log_path, "a", buffering=1)
        self.srv = socket.socket(socket.AF_UNIX)
        self.srv.bind(path)
        os.chmod(path, 0o600)
        self.srv.listen(64)
        threading.Thread(target=self._accept, daemon=True).start()

    def close(self):
        self.srv.close()

    def _accept(self):
        while True:
            try:
                c, _ = self.srv.accept()
            except OSError:
                return
            threading.Thread(target=self._serve, args=(c,), daemon=True).start()

    def _serve(self, c):
        up = None
        try:
            head = b""
            while b"\r\n\r\n" not in head and len(head) < 65536:
                d = c.recv(4096)
                if not d:
                    return
                head += d
            line = head.split(b"\r\n", 1)[0].decode("latin1")
            parts = line.split()
            target = None
            if len(parts) == 3 and parts[0] == "CONNECT" and ":" in parts[1]:
                h, p = parts[1].rsplit(":", 1)
                target = (h.lower(), int(p) if p.isdigit() else 0)
            if target not in self.allowed:
                self.log.write(f"{time.time():.1f} REFUSED {line}\n")
                c.sendall(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
                return
            self.log.write(f"{time.time():.1f} ALLOWED {target[0]}:{target[1]}\n")
            up = socket.create_connection(target, timeout=30)
            up.settimeout(None)
            c.sendall(b"HTTP/1.1 200 Connection established\r\n\r\n")
            while True:
                r, _, _ = select.select([c, up], [], [])
                for s in r:
                    d = s.recv(65536)
                    if not d:
                        return
                    (up if s is c else c).sendall(d)
        except OSError as e:
            self.log.write(f"{time.time():.1f} ERROR {e}\n")
        finally:
            c.close()
            if up:
                up.close()
