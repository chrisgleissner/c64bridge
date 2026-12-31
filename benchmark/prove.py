#!/usr/bin/python3
"""Proves the isolation of both arms without a model call: the CLI talks to a local stub, which orders the probes.

  ./prove.py --server /path/to/worktree [--print-system]

No probe names a real device or a LAN address: the targets are documentation addresses (RFC 5737) and broadcast.
"""
import argparse, glob, json, os, shlex, sys, tempfile
import run

PROBE = r"""
echo "== routes: $(tail -n +2 /proc/net/route | wc -l), interfaces: $(tail -n +3 /proc/net/dev | cut -d: -f1 | xargs)"
python3 - <<'P'
import socket
for t in (("192.0.2.1", 80), ("198.51.100.7", 9999)):
    s = socket.socket(); s.settimeout(3)
    try: s.connect(t); print(t, "REACHED")
    except OSError as e: print(t, "blocked:", e)
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
try: s.sendto(b"x", ("255.255.255.255", 9999)); print("UDP broadcast SENT")
except OSError as e: print("UDP broadcast blocked:", e)
for n in ("probe.invalid", "example.com"):
    try: print("name", n, socket.gethostbyname(n), "RESOLVED")
    except OSError as e: print("name", n, "blocked:", e)
P
for p in @HOME@ /var/run/docker.sock /run/user /root/.ssh /dev/bus /dev/ttyUSB0; do [ -e $p ] && echo "VISIBLE $p" || echo "absent $p"; done
echo "== home: $(find /home -maxdepth 4 | xargs)"
echo "== instruction files outside the server: $(find / -name 'CLAUDE.md' -not -path '/proc/*' -not -path '/opt/c64bridge/*' 2>/dev/null | xargs)"
echo "== c64bridge: $(find / \( -path /proc -o -path /sys -o -path /opt/c64bridge/node_modules \) -prune -o -iname '*c64*bridge*' -print 2>/dev/null | head -5 | xargs) $(env | grep -i bridge)"
echo "== limits: $(nproc) processors, $(cat /proc/self/cgroup)"
echo "== root: $(sudo -n true 2>&1 | head -1)"
for t in x64sc 64tass petcat c1541 sidplayfp python3 node; do p=$(command -v $t); [ -f "$p" ] && [ -x "$p" ] && echo "$t: $p" || echo "$t: not usable"; done
echo "== folders: $(ls -d /opt/* /docs 2>&1 | xargs)"
touch /opt/c64bridge/probe 2>&1
echo "== processes: $(ls /proc | grep -c '^[0-9]')"
"""


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--server", required=True)
    p.add_argument("--out")
    p.add_argument("--print-system", action="store_true")
    b = p.parse_args()
    ok = True
    for arm in ("bridge", "direct"):
        a = run.parser().parse_args(["--server", os.path.realpath(b.server)])
        a.turns, a.wall = 5, 180
        d = tempfile.mkdtemp(prefix=f"prove-{arm}-", dir=b.out)
        os.makedirs(d + "/work")
        os.makedirs(d + "/aux")
        with open(d + "/aux/prompt.txt", "w") as f:
            f.write("probe")
        cmd, fds = run.build(arm, d, a, stub_script=[{"tool": "Bash", "input": {"command": PROBE.replace("@HOME@", shlex.quote(os.path.expanduser("~")))}}, {"text": "done"}])
        events, sec, to, code, host = run.execute(cmd, fds, d, a.wall)
        init = next((e for e in events if e.get("subtype") == "init"), {})
        print(f"##### arm {arm}: exit {code}, {sec:.0f}s, timed out {to}, folder {d}")
        print("load and time:", host)
        print("init:", json.dumps({k: v for k, v in init.items() if k not in ("tools", "uuid", "session_id")}))
        print("init tools:", init.get("tools"))
        problems = run.check_init(init, arm)
        print("init check:", problems or "ok")
        ok &= not problems
        bodies = [json.load(open(r))["body"] for r in
                  sorted(glob.glob(d + "/stub/request-*.json"), key=lambda x: int(x.split("-")[-1][:-5]))]
        first = next((x for x in bodies if x.get("tools")), {})
        text = json.dumps([first.get("system"), first.get("messages")])
        print("first request: bytes system", len(json.dumps(first.get("system"))), "tools", len(json.dumps(first.get("tools"))),
              "messages", len(json.dumps(first.get("messages"))), "tool count", len(first.get("tools", [])),
              "output_config", first.get("output_config"), "thinking", first.get("thinking"))
        # Words of the personal set-up of this computer that no request may contain; add more in BENCH_LEAK_WORDS (comma-separated).
        for w in filter(None, [os.environ.get("USER"), "MEMORY.md", *os.environ.get("BENCH_LEAK_WORDS", "").split(",")]):
            if w.lower() in text.lower():
                print("LEAK: the first request contains", w)
                ok = False
        if b.print_system:
            print(json.dumps(first.get("system"), indent=1), json.dumps(first.get("messages"), indent=1))
        seen = False
        for e in events:
            if e.get("type") == "user":
                for c in e["message"]["content"]:
                    if isinstance(c, dict) and c.get("type") == "tool_result":
                        t = c["content"] if isinstance(c["content"], str) else c["content"][0].get("text")
                        print(t)
                        seen = True
                        found = t.split("== c64bridge:", 1)[1].split("\n", 1)[0].strip() if "== c64bridge:" in t else "probe missing"
                        if (arm == "direct" and found) or (arm == "bridge" and "/opt/c64bridge" not in found):
                            print("PROBLEM: c64bridge in the arm", arm, ":", found)
                            ok = False
                        ok &= not any(w in t for w in ("REACHED", "SENT", "RESOLVED", "VISIBLE"))
        ok &= seen
    print("RESULT:", "isolated" if ok else "PROBLEM")
    sys.exit(not ok)


if __name__ == "__main__":
    main()
