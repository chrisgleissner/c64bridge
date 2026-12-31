#!/usr/bin/python3
"""Benchmark runner: one fresh headless Claude Code process per run, in its own sandbox.

  ./run.py --server /path/to/built/c64bridge/worktree --runs 3                     # all six tasks, both arms
  ./run.py --server ... --tasks greeting,raster --arms bridge --runs 1
  ./run.py --server ... --tasks quality --runs 3 --parallel 2                      # the tasks for judged quality
  ./judge.py results/<series>.jsonl && ./report.py results/<series>.jsonl

One JSON line per run goes to results/<series>.jsonl; transcript, delivered files and logs to results/<series>/<run>/.
A run that is already in the file is skipped, so an interrupted series continues with the same command.

The unit is a pair: the same task and run number in both arms. With --parallel 2 both arms of a pair start at the same moment and the
next pair starts when both have ended, so they see the same load. With --parallel 1 they run one after the other, in the order
bridge-direct, direct-bridge, and so on. Every run lives in its own control group with the same CPU and memory limits.
"""
import argparse, contextlib, fcntl, hashlib, json, os, random, re, shutil, signal, subprocess, sys, tempfile, threading, time
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "lib"))
import sandbox
import codex
import evidence
from apiproxy import ApiProxy

TASKS = ["greeting", "find-faults", "raster", "disk-tool", "trainer", "speed-up",
         "picture", "song", "hardware-config"]
QUALITY = ["arcade", "collection", "quality-3"]  # judged by judge.py; quality-3 is sealed
CPUS, MEMORY = 2, "8G"  # limits of one run, the same for both arms
# Only tasks that are here: speed-up, disk-tool and quality-3 are not published.
TASKS, QUALITY = ([t for t in names if any(os.path.isdir(os.path.join(HERE, base, "tasks", t)) for base in ("", "sealed", "sealed-quality"))] for names in (TASKS, QUALITY))
LIMIT = ["systemd-run", "--user", "--scope", "--quiet", "--collect", "-p", f"CPUQuota={CPUS * 100}%", "-p", f"MemoryMax={MEMORY}",
         "-p", "MemorySwapMax=0", "-p", "TasksMax=600", "nice", "-n", "5"]
CLI = "/opt/codex/bin/codex"
BUILTIN = ["Bash", "Read", "Write", "Edit", "Glob", "Grep"]
MCP_EXTRA = ["ToolSearch", "ListMcpResourcesTool", "ReadMcpResourceTool"]
NOTE_COMMON = ("You work alone in /work; nobody answers questions. The network is off. python3, node and the usual shell "
               "tools are installed. ")
NOTE_C64 = ("Installed for the C64: x64sc (VICE 3.10, with its text and binary monitor), 64tass, petcat and "
            "c1541. An X display without a screen runs at DISPLAY=:99. Manuals are in /docs; start with /docs/INDEX.txt.")
# Both arms have the same computer; the bridge arm has the server in addition (since 2026-12-22, see ../doc/benchmark/README.md).
NOTE = {
    "bridge": NOTE_COMMON + NOTE_C64 + " The MCP server c64bridge is connected; its backend is the VICE emulator.",
    "direct": NOTE_COMMON + NOTE_C64,
}


def find_dir(kind, name):
    for base in (kind, "sealed/" + kind, "sealed-quality/" + kind):
        p = os.path.join(HERE, base, name)
        if os.path.isdir(p):
            return p
    raise SystemExit(f"no {kind} folder for {name}")


def tree_hash(root):
    h = hashlib.sha256()
    for d, dirs, files in os.walk(root):
        dirs.sort()
        for f in sorted(files):
            p = os.path.join(d, f)
            h.update(os.path.relpath(p, root).encode())
            with open(p, "rb") as fh:
                h.update(fh.read())
    return h.hexdigest()[:16]


def server_info(path):
    git = lambda *a: subprocess.run(["git", "-C", path, *a], capture_output=True, text=True).stdout.strip()
    return {"path": path, "version": json.load(open(os.path.join(path, "package.json")))["version"],
            "commit": git("rev-parse", "HEAD"), "dirty": bool(git("status", "--porcelain")),
            "dist_sha": tree_hash(os.path.join(path, "dist"))}


def login_json(min_seconds):
    """The access token only: no refresh token and no third-party tokens. So a run can neither renew nor revoke the login."""
    d = json.load(open(os.path.join(sandbox.HOST_HOME, ".claude/.credentials.json")))["claudeAiOauth"]
    left = d["expiresAt"] / 1000 - time.time()
    if left < min_seconds:
        raise RuntimeError(f"the login token is valid for {left / 60:.0f} more minutes, the run may need {min_seconds / 60:.0f}; "
                           "use any normal claude session to renew it, then start again")
    fields = ("accessToken", "expiresAt", "scopes", "subscriptionType", "rateLimitTier")
    return json.dumps({"claudeAiOauth": {k: d[k] for k in fields if k in d}}).encode()


def data_fd(data):
    """A pipe that delivers the data to bwrap, so that the token never lies in a file of the host."""
    r, w = os.pipe()
    os.write(w, data)  # far below the pipe capacity
    os.close(w)
    return r


def gpt(a):
    return a.model.startswith("gpt-")


def build(arm, run_dir, a, sock=None, stub_script=None, device=None):
    """Returns (command, file descriptors to pass). Used by the runner and by prove.py."""
    aux = os.path.join(run_dir, "aux")
    os.makedirs(aux, exist_ok=True)
    sandbox.write_etc(os.path.join(aux, "etc"))
    c = sandbox.base(os.path.join(aux, "etc"))
    fds = []
    c += ["--bind", os.path.join(run_dir, "work"), "/work", "--chdir", "/work",
          "--ro-bind", codex.package() if gpt(a) else a.claude, "/opt/codex" if gpt(a) else "/opt/claude/claude", *(["--setenv", "BENCH_CLI", CLI] if gpt(a) else []),
          "--ro-bind", os.path.join(HERE, "lib/inner.sh"), "/opt/bench/inner.sh",
          "--ro-bind", os.path.join(aux, "prompt.txt"), "/opt/bench/prompt.txt",
          "--setenv", "DISABLE_AUTOUPDATER", "1", "--setenv", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1",
          "--setenv", "CLAUDE_CODE_DISABLE_AUTO_MEMORY", "1", "--setenv", "ENABLE_TOOL_SEARCH", a.tool_search,
          "--setenv", "MCP_TIMEOUT", "120000", "--setenv", "BASH_DEFAULT_TIMEOUT_MS", "120000"]
    tools = BUILTIN[:]
    allowed = BUILTIN[:]
    path = sandbox.BASE_PATH
    cli = []
    if arm == "bridge":
        c += ["--ro-bind", a.server, "/opt/c64bridge", "--ro-bind", sandbox.C64_TOOLS["x64sc"], "/opt/vice/x64sc",
              "--dir", "/home/bridge"]
        mcp = {"mcpServers": {"c64bridge": {"type": "stdio", "command": "/opt/node/node",
               "args": ["/opt/c64bridge/scripts/cli.js"],
               "env": {"HOME": "/home/bridge", "C64_MODE": "vice", "VICE_VISIBLE": "false",
                       "VICE_BINARY": "/opt/vice/x64sc", "PATH": "/opt/c64:" + sandbox.BASE_PATH}}}}
        if device:  # a task with an Ultimate: the server is configured for it, as a user who has one would do
            mcp["mcpServers"]["c64bridge"]["env"].update(C64_MODE="c64u", C64U_HOST="127.0.0.1", C64U_PORT="8064")
        with open(os.path.join(aux, "mcp.json"), "w") as f:
            json.dump(mcp, f)
        c += ["--ro-bind", os.path.join(aux, "mcp.json"), "/opt/bench/mcp.json"]
        cli += ["--mcp-config", "/opt/bench/mcp.json"]
        tools += MCP_EXTRA
        allowed += MCP_EXTRA + ["mcp__c64bridge"]
    for name, p in sandbox.C64_TOOLS.items():
        c += ["--ro-bind", p, "/opt/c64/" + name]
    docs, note = os.path.join(HERE, "docs-direct"), NOTE[arm]
    if device:  # both arms get the REST description of the device and reach it at 127.0.0.1:8064
        docs = shutil.copytree(docs, os.path.join(aux, "docs"))
        shutil.copytree(os.path.join(HERE, "docs-device"), docs, dirs_exist_ok=True)
        with open(os.path.join(docs, "INDEX.txt"), "a") as f:
            f.write("ultimate-openapi.yaml  the REST API of the Ultimate\n")
        c += ["--bind", device, "/run/device.sock", "--setenv", "BENCH_DEVICE", "1"]
        note = note.replace("its backend is the VICE emulator",
                            "it is configured for the Ultimate at 127.0.0.1:8064 (backend c64u) and for the VICE emulator")
    c += ["--ro-bind", docs, "/docs", "--setenv", "BENCH_XVFB", "1"]
    path = "/opt/c64:" + path
    c += ["--setenv", "PATH", path]
    if stub_script is not None:
        stub = os.path.join(run_dir, "stub")
        os.makedirs(stub, exist_ok=True)
        with open(os.path.join(stub, "script.json"), "w") as f:
            json.dump(stub_script, f)
        c += ["--bind", stub, "/stub", "--ro-bind", os.path.join(HERE, "lib/stubapi.py"), "/opt/bench/stubapi.py",
              "--setenv", "BENCH_STUB", "1"]
    elif gpt(a):
        sessions = os.path.join(aux, "sessions")
        os.makedirs(sessions, exist_ok=True)
        with open(os.path.join(aux, "config.toml"), "w") as f:
            f.write(codex.config(note, mcp["mcpServers"]["c64bridge"] if arm == "bridge" else None))
        fd = data_fd(codex.login_json(sandbox.HOST_HOME, a.wall + 600))
        fds.append(fd)
        c += ["--perms", "0600", "--ro-bind-data", str(fd), "/home/bench/.codex/auth.json", "--bind", sock, "/run/api.sock",
              "--ro-bind", os.path.join(aux, "config.toml"), "/home/bench/.codex/config.toml", "--bind", sessions, "/home/bench/.codex/sessions"]
    else:
        fd = data_fd(login_json(a.wall + 600))
        fds.append(fd)
        c += ["--perms", "0600", "--ro-bind-data", str(fd), "/home/bench/.claude/.credentials.json",
              "--bind", sock, "/run/api.sock"]
    if gpt(a):
        c += ["/bin/bash", "/opt/bench/inner.sh", *codex.command(a.model, a.effort)]
        return LIMIT + c, fds
    c += ["/bin/bash", "/opt/bench/inner.sh", "-p", "--model", a.model, "--output-format", "stream-json", "--verbose",
          "--max-turns", str(a.turns), "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands",
          "--no-session-persistence", "--include-partial-messages", "--permission-mode", "dontAsk", "--tools", ",".join(tools),
          "--allowedTools", ",".join(allowed), "--append-system-prompt", note, "--effort", a.effort] + cli
    if a.usd:
        c += ["--max-budget-usd", str(a.usd)]
    return LIMIT + c, fds


def server_answers(server):
    """Starts the server once outside the sandbox. A copy that lacks files would otherwise give runs without c64bridge."""
    ask = {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "check", "version": "1"}}}
    with tempfile.TemporaryDirectory() as home:
        p = subprocess.Popen(["node", os.path.join(server, "scripts/cli.js")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                             env={"HOME": home, "PATH": os.environ["PATH"], "C64_MODE": "vice", "VICE_VISIBLE": "false"})
        timer = threading.Timer(90, p.kill)
        timer.start()
        try:
            p.stdin.write(json.dumps(ask) + "\n")
            p.stdin.flush()
            line = p.stdout.readline()
            p.stdin.close()
            return ('"serverInfo"' in line), (line or p.stderr.read())[-600:]
        except BrokenPipeError:
            return False, p.stderr.read()[-600:]
        finally:
            timer.cancel()
            p.kill()
            p.wait()


def check_init(init, arm):
    """The init message must show the intended set and nothing else."""
    bad = []
    names = [s["name"] for s in init.get("mcp_servers", [])]
    if names != (["c64bridge"] if arm == "bridge" else []):
        bad.append(f"mcp servers {names}")
    if any(s.get("status") not in ("connected", "pending") for s in init.get("mcp_servers", [])):
        bad.append(f"mcp status {init['mcp_servers']}")
    extra = [t for t in init.get("tools", []) if t not in BUILTIN + (MCP_EXTRA if arm == "bridge" else [])
             and not (arm == "bridge" and t.startswith("mcp__c64bridge__"))]
    if extra:
        bad.append(f"tools {extra}")
    # Parts of the CLI itself (path "builtin") and the server's own prompts are no user configuration.
    plugins = [p.get("name") for p in init.get("plugins", []) if p.get("path") != "builtin"]
    commands = [c for c in init.get("slash_commands", []) if not (arm == "bridge" and c.startswith("mcp__c64bridge__"))]
    for key, value in (("skills", init.get("skills")), ("plugins", plugins), ("slash_commands", commands),
                       ("memory", init.get("memory_paths"))):
        if value:
            bad.append(f"{key} {value}")
    if init.get("cwd") != "/work":
        bad.append(f"cwd {init.get('cwd')}")
    return bad


def summarise(events):
    """Tokens, turns and tool calls of a stream-json transcript."""
    out = {"tokens": None, "usage_source": None, "turns": 0, "cost_usd": None, "tool_calls": {}, "stop": None}
    per_message, result = {}, None
    for e in events:
        if e.get("type") == "assistant":
            m = e["message"]
            per_message[m.get("id")] = m.get("usage") or {}
            for b in m.get("content", []):
                if b.get("type") == "tool_use":
                    out["tool_calls"][b["name"]] = out["tool_calls"].get(b["name"], 0) + 1
        elif e.get("type") == "result":
            result = e
    kinds = {"input": "input_tokens", "cache_creation": "cache_creation_input_tokens",
             "cache_read": "cache_read_input_tokens", "output": "output_tokens"}
    if result:
        u = result.get("usage") or {}
        out.update(turns=result.get("num_turns"), cost_usd=result.get("total_cost_usd"), stop=result.get("subtype"),
                   usage_source="result", model_usage=result.get("modelUsage"), is_error=result.get("is_error"),
                   api_seconds=(result.get("duration_api_ms") or 0) / 1000,
                   permission_denials=len(result.get("permission_denials") or []), final_text=result.get("result"))
        out["tokens"] = {k: u.get(v, 0) for k, v in kinds.items()}
    else:
        # No final report (wall limit): sum of the per-message usage. Its output count is a lower bound.
        out["usage_source"], out["turns"] = "messages", len(per_message)
        out["tokens"] = {k: sum(u.get(v) or 0 for u in per_message.values()) for k, v in kinds.items()}
    out["tokens"]["total"] = sum(out["tokens"].values())
    out["tool_call_count"] = sum(out["tool_calls"].values())
    return out


def slots(n):
    """At most two runs at the same time on this computer, over all runner processes. Takes all n slots or none."""
    os.makedirs(os.path.join(HERE, ".slots"), exist_ok=True)
    while True:
        held = []
        for i in (0, 1):
            f = open(os.path.join(HERE, ".slots", str(i)), "w")
            try:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                held.append(f)
            except BlockingIOError:
                f.close()
            if len(held) == n:
                return held
        for f in held:
            f.close()
        time.sleep(2 + random.random())


def pressure():
    """Microseconds since boot in which at least one process waited for a processor."""
    with open("/proc/pressure/cpu") as f:
        return int(f.readline().rsplit("=", 1)[1])


class Load(threading.Thread):
    """Samples the load of the computer and the use of the run's own control group until stop()."""

    def __init__(self, pid):
        super().__init__(daemon=True)
        self.pid, self.end, self.loads, self.group, self.cpu, self.peak = pid, threading.Event(), [], None, None, None
        self.t0, self.p0 = time.time(), pressure()

    def run(self):
        while True:
            self.loads.append(os.getloadavg()[0])
            try:
                if self.group is None:  # systemd-run moves itself into the new scope before it starts the command
                    g = open(f"/proc/{self.pid}/cgroup").read().strip().split("::", 1)[1]
                    self.group = "/sys/fs/cgroup" + g if g.endswith(".scope") and "/run-" in g else None
                if self.group:
                    self.cpu = int(re.search(r"usage_usec (\d+)", open(self.group + "/cpu.stat").read())[1]) / 1e6
                    self.peak = int(open(self.group + "/memory.peak").read())
            except (OSError, TypeError, IndexError):
                pass
            if self.end.wait(2):
                return

    def stop(self):
        self.end.set()
        self.join()
        seconds = time.time() - self.t0
        return {"load1_mean": round(sum(self.loads) / len(self.loads), 1), "load1_max": round(max(self.loads), 1),
                "cpu_waiting_share": round((pressure() - self.p0) / 1e6 / seconds, 3),
                "own_cpu_seconds": self.cpu and round(self.cpu, 1), "own_memory_peak_mb": self.peak and self.peak >> 20}


def split_time(events, t0, seconds):
    """Model time: from the start or the last tool result to the end of the answer. Tool time: from there to the last tool result.

    Tools that run at the same time count once. The rest is the start of the CLI and the MCP server, and the end."""
    model = tool = 0.0
    state, mark = "start", None
    for e in events:
        t = e.get("_t")
        if t is None:
            continue
        kind = e.get("type")
        if kind == "system" and e.get("subtype") == "init" and mark is None:
            state, mark = "model", t
        elif mark is None:
            continue
        elif kind == "stream_event" and e["event"]["type"] == "message_stop" and state == "model":
            model += t - mark
            state, mark = "tool", t
        elif kind == "user":
            if state == "model":  # a tool that ended before the message did
                continue
            tool += t - mark
            mark = t
        elif kind == "stream_event" and e["event"]["type"] == "message_start" and state == "tool":
            state = "model"  # mark is the time of the last tool result: the wait for the first token is model time
    return {"model_seconds": round(model, 1), "tool_seconds": round(tool, 1), "other_seconds": round(seconds - model - tool, 1)}


KEEP_STREAM = ("message_start", "message_delta", "message_stop")


def execute(cmd, fds, run_dir, wall):
    """Runs one sandbox to its end or to the wall limit. The kill reaches only this sandbox's own processes.

    Each line of the transcript gets the time of its arrival (_t). The parts of a partial message are dropped except its borders."""
    t0 = time.time()
    events, timed_out = [], threading.Event()
    with open(os.path.join(run_dir, "transcript.jsonl"), "w") as out, open(os.path.join(run_dir, "stderr.log"), "wb") as err:
        p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=err, stdin=subprocess.DEVNULL, pass_fds=fds, start_new_session=True)
        for fd in fds:
            os.close(fd)
        load = Load(p.pid)
        load.start()

        def kill():
            timed_out.set()
            os.killpg(p.pid, signal.SIGKILL)  # own session; --die-with-parent and the PID namespace end the rest
        timer = threading.Timer(wall, kill)
        timer.start()
        for raw in p.stdout:
            now = time.time()
            line = re.sub(r"sk-ant-[A-Za-z0-9_-]{8,}", "sk-ant-REDACTED", raw.decode("utf-8", "replace"))
            try:
                e = json.loads(line)
            except ValueError:
                out.write(line)
                continue
            if e.get("type") == "stream_event" and e["event"].get("type") not in KEEP_STREAM:
                continue
            e["_t"] = round(now, 3)
            out.write(json.dumps(e) + "\n")
            events.append(e)
        p.wait()
        timer.cancel()
    seconds = time.time() - t0
    return events, seconds, timed_out.is_set(), p.returncode, {**load.stop(), **split_time(events, t0, seconds)}


@contextlib.contextmanager
def device_for(server, sock, record, work):
    """The mock Ultimate on the host, behind a Unix socket; its record goes into the delivered folder for the checker."""
    p = subprocess.Popen(["node", os.path.join(HERE, "lib/device.mjs"), server, sock, record, work + "/probe.prg"], stdout=subprocess.PIPE)
    try:
        if p.stdout.readline() != b"ready\n":
            raise RuntimeError("the mock device did not start")
        yield sock
    finally:
        p.terminate()
        p.wait()
        subprocess.run(["rm", "-rf", work + "/device.json"])  # whatever the agent left under this name, links included
        shutil.copy(record, work + "/device.json")


def run_checker(task, work, out_dir, timeout=1800):
    """Runs the hidden checker in its own sandbox without network on the delivered folder (read-only)."""
    work, out_dir = os.path.abspath(work), os.path.abspath(out_dir)
    os.makedirs(out_dir, exist_ok=True)
    sandbox.write_etc(os.path.join(out_dir, "etc"))
    c = sandbox.base(os.path.join(out_dir, "etc"), "checker")
    c += ["--ro-bind", work, "/delivered", "--ro-bind", find_dir("checkers", task), "/checker",
          "--ro-bind", os.path.join(HERE, "lib"), "/lib-bench", "--ro-bind", find_dir("tasks", task), "/task",
          "--bind", out_dir, "/out", "--setenv", "PYTHONPATH", "/lib-bench", "--setenv", "PYTHONDONTWRITEBYTECODE", "1",
          "--setenv", "PYTHONUNBUFFERED", "1", "--setenv", "PATH", "/opt/c64:" + sandbox.BASE_PATH]
    for name, p in sandbox.C64_TOOLS.items():
        c += ["--ro-bind", p, "/opt/c64/" + name]
    c += ["--chdir", "/tmp", "/usr/bin/python3", "/checker/check.py", "/delivered", "/out"]
    verdict = os.path.join(out_dir, "verdict.json")
    if os.path.exists(verdict):
        os.unlink(verdict)
    t0 = time.time()
    with open(os.path.join(out_dir, "checker.log"), "wb") as log:
        p = subprocess.Popen(["nice", "-n", "10"] + c, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                             start_new_session=True)
        try:
            p.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            os.killpg(p.pid, signal.SIGKILL)
            p.wait()
    try:
        v = json.load(open(verdict))
    except (OSError, ValueError):
        v = {"solved": None, "failures": [], "defects": [], "error": f"checker gave no verdict (exit {p.returncode})"}
    v["checker_seconds"] = round(time.time() - t0, 1)
    return v


def judge_later(task, work, out_dir):
    """For a quality task: the evidence for the judge. solved means that the program is there, starts and does not crash."""
    e = evidence.collect(os.path.join(find_dir("tasks", task), "scenario.json"), work, out_dir)
    v = {"solved": None if "error" in e else bool(e["program_delivered"] and not e["crashes"]), "defects": [],
         "failures": e.get("crashes") or ([] if e.get("program_delivered", True) else ["program not delivered"]), "checker_seconds": e["seconds"]}
    if "error" in e:
        v["error"] = e["error"]
    return v


def one(job, a, series_dir, results, lock, info, both=None):
    task, arm, n = job
    try:
        run_dir = os.path.join(series_dir, f"{task}-{arm}-{n}")
        if os.path.exists(run_dir):  # an earlier attempt that never reached the results file, or an invalid one
            os.rename(run_dir, run_dir + time.strftime(".aborted-%m%d%H%M%S"))
        os.makedirs(os.path.join(run_dir, "aux"))
        td = find_dir("tasks", task)
        start, work = os.path.join(td, "start"), os.path.join(run_dir, "work")
        if os.path.isdir(start):  # git keeps no empty folder
            shutil.copytree(start, work)
        else:
            os.makedirs(work)
        shutil.copy(os.path.join(td, "task.md"), os.path.join(run_dir, "aux/prompt.txt"))
        cfg = json.load(open(os.path.join(td, "task.json")))
        ra = argparse.Namespace(**vars(a))
        ra.wall = a.wall or cfg["wall"]
        ra.turns = a.turns or cfg["turns"]
        ra.usd = a.usd or cfg.get("usd", 0)
        # The socket path must stay short (108 bytes), so the proxy listens in a private temporary folder.
        with tempfile.TemporaryDirectory(prefix="bench-") as sock_dir:
            sock = os.path.join(sock_dir, "s")
            proxy = ApiProxy(sock, os.path.join(run_dir, "network.log"), *([codex.ALLOWED] if gpt(a) else []))
            device = device_for(a.server, sock + "d", run_dir + "/device.json", run_dir + "/work") if cfg.get("device") else contextlib.nullcontext()
            with device as dev:
                cmd, fds = build(arm, run_dir, ra, sock, device=dev)
                if both:
                    both.wait()
                load, started = os.getloadavg()[0], time.time()
                events, seconds, timed_out, code, host = execute(cmd, fds, run_dir, ra.wall)
            proxy.close()
        if both:  # the check of the faster arm must not slow down the other one
            with contextlib.suppress(threading.BrokenBarrierError):
                both.wait()
        init = next((e for e in events if e.get("type") == "system" and e.get("subtype") == "init"), {})
        s = codex.summarise(events, os.path.join(run_dir, "aux/sessions")) if gpt(a) else summarise(events)
        if gpt(a):
            init = {"model": s["session_model"], "claude_code_version": None}
        rec = {"task": task, "arm": arm, "run": n, "model": init.get("model"), "effort": a.effort,
               "server": info, "claude_version": init.get("claude_code_version"),
               "tool_search": a.tool_search, "started": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(started)),
               "load1": load, **host, "paired_start": bool(both), "cpu_limit": CPUS, "memory_limit": MEMORY, "seconds": round(seconds, 1), "timed_out": timed_out, "exit": code,
               "wall_limit": ra.wall, "turn_limit": ra.turns, "usd_limit": ra.usd, "isolation_errors": codex.check(s, arm) if gpt(a) else check_init(init, arm), **s}
        # A usage limit or an API error says nothing about the arms: such a run does not count and is repeated.
        failed = not timed_out and s["stop"] not in ("success", "error_max_turns", "error_max_budget_usd")
        if failed or (s.get("is_error") and s["stop"] == "success"):
            rec["invalid"] = "the CLI stopped with an error: " + str(s.get("final_text") or s["stop"])[:300]
        with (lock if task in QUALITY else contextlib.nullcontext()):  # the evidence uses two emulators at a time
            check = judge_later if task in QUALITY else run_checker
            rec["checker"] = check(task, os.path.join(run_dir, "work"), os.path.join(run_dir, "check"))
        rec["solved"] = rec["checker"].get("solved")
        rec["run_dir"] = os.path.relpath(run_dir, HERE)
        with lock, open(results, "a") as f:
            f.write(json.dumps(rec) + "\n")
        print(f"{task:12} {arm:7} run {n}: solved={rec['solved']} defects={len(rec['checker'].get('defects', []))} "
              f"tokens={s['tokens']['total']} turns={s['turns']} {seconds:.0f}s"
              + (" WALL LIMIT" if timed_out else "") + (f" INVALID {rec['invalid']}" if "invalid" in rec else "")
              + (f" ISOLATION {rec['isolation_errors']}" if rec["isolation_errors"] else ""), flush=True)
    except Exception as e:
        print(f"{task} {arm} run {n}: not run: {type(e).__name__}: {e}", flush=True)
        if both:
            both.abort()


def pair(jobs, a, *rest):
    held = slots(min(a.parallel, len(jobs)))
    try:
        if a.parallel == 2 and len(jobs) == 2:
            both = threading.Barrier(2)
            with ThreadPoolExecutor(2) as ex:
                list(ex.map(lambda j: one(j, a, *rest, both), jobs))
        else:
            for j in jobs:
                one(j, a, *rest)
    finally:
        for f in held:
            f.close()


def parser():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--server", required=True, help="built c64bridge checkout or worktree; mounted read-only")
    p.add_argument("--tasks", default=",".join(TASKS), help="names, or: open, checked (all with a hidden checker), quality, all")
    p.add_argument("--arms", default="bridge,direct")
    p.add_argument("--runs", type=int, default=3)
    p.add_argument("--parallel", type=int, default=1, choices=(1, 2),
                   help="2: both arms of a pair at the same moment (recommended); 1: one after the other")
    p.add_argument("--series", default=None, help="name of the result file; default: server version and commit")
    p.add_argument("--wall", type=int, default=0, help="seconds per run; default: the task's own limit")
    p.add_argument("--turns", type=int, default=0, help="turns per run; default: the task's own limit")
    p.add_argument("--usd", type=float, default=0, help="cost limit of one run; default: the task's own limit, the same for both arms")
    p.add_argument("--model", default="claude-opus-5-6")
    p.add_argument("--effort", default="high")
    p.add_argument("--tool-search", default="true", choices=("true", "false"),
                   help="true: tool schemas load on demand (Claude Code default); false: all schemas in the first request")
    p.add_argument("--claude", default=os.path.realpath(shutil.which("claude") or "claude"))
    return p


def main():
    a = parser().parse_args()
    a.server = os.path.realpath(a.server)
    if "bridge" in a.arms:
        ok, text = server_answers(a.server)
        if not ok:
            sys.exit(f"The server in {a.server} does not start:\n{text}")
    info = server_info(a.server)
    series = a.series or f"{info['version']}-{info['commit'][:8]}"
    results = os.path.join(HERE, "results", series + ".jsonl")
    series_dir = os.path.join(HERE, "results", series)
    os.makedirs(series_dir, exist_ok=True)
    done = set()
    if os.path.exists(results):
        for line in open(results):
            r = json.loads(line)
            if "invalid" not in r:
                done.add((r["task"], r["arm"], r["run"]))
    groups = {"checked": TASKS, "quality": QUALITY, "all": TASKS + QUALITY,
              "open": [t for t in TASKS + QUALITY if "/sealed" not in find_dir("tasks", t)]}
    tasks = groups.get(a.tasks) or a.tasks.split(",")
    arms = a.arms.split(",")
    pairs = [[(t, arm, n) for arm in (arms if (n + i) % 2 else arms[::-1])] for n in range(1, a.runs + 1) for i, t in enumerate(tasks)]
    pairs = [[j for j in p if j not in done] for p in pairs]
    pairs = [p for p in pairs if p]
    jobs = [j for p in pairs for j in p]
    print(f"{len(jobs)} runs, server {info['version']} {info['commit'][:8]}{' DIRTY' if info['dirty'] else ''}, results {results}")
    lock = threading.RLock()
    for p in pairs:
        pair(p, a, series_dir, results, lock, info)


if __name__ == "__main__":
    main()
