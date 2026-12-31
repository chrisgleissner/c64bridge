#!/usr/bin/python3
"""Makes the neutral evidence for the delivered folder of a quality task: ./evidence.py TASK DELIVERED OUT"""
import json, os, signal, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "lib"))
import sandbox


def collect(spec, delivered, out, timeout=5400):
    delivered, out = os.path.abspath(delivered), os.path.abspath(out)
    os.makedirs(out, exist_ok=True)
    sandbox.write_etc(os.path.join(out, "etc"))
    c = sandbox.base(os.path.join(out, "etc"), "checker")
    c += ["--ro-bind", delivered, "/delivered", "--ro-bind", spec, "/spec.json", "--ro-bind", os.path.join(HERE, "lib"), "/lib-bench",
          "--bind", out, "/out", "--setenv", "PYTHONPATH", "/lib-bench", "--setenv", "PYTHONDONTWRITEBYTECODE", "1",
          "--setenv", "PATH", "/opt/c64:" + sandbox.BASE_PATH]
    for name, p in sandbox.C64_TOOLS.items():
        c += ["--ro-bind", p, "/opt/c64/" + name]
    c += ["--chdir", "/tmp", "/usr/bin/python3", "/lib-bench/observe.py", "/delivered", "/spec.json", "/out"]
    result = os.path.join(out, "evidence.json")
    if os.path.exists(result):
        os.unlink(result)
    t0 = time.time()
    with open(os.path.join(out, "observe.log"), "wb") as log:
        p = subprocess.Popen(["nice", "-n", "5"] + c, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, start_new_session=True)
        try:
            p.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            os.killpg(p.pid, signal.SIGKILL)
            p.wait()
    try:
        e = json.load(open(result))
    except (OSError, ValueError):
        e = {"error": f"no evidence (exit {p.returncode}), see {out}/observe.log"}
    e["seconds"] = round(time.time() - t0, 1)
    return e


if __name__ == "__main__":
    import run
    e = collect(os.path.join(run.find_dir("tasks", sys.argv[1]), "scenario.json"), sys.argv[2], sys.argv[3])
    print(e.get("text") or e.get("error"), "\n", e.get("images"), e["seconds"], "s")
