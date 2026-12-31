#!/usr/bin/python3
"""Validates the hidden checkers: every ref-* case must be solved, start and every wrong-* case must not.

  ./validate.py [task ...]        sealed tasks print counts only; details go to results/validation/
"""
import os, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
import run


def main():
    ok = True
    for task in sys.argv[1:] or run.TASKS:
        cdir = run.find_dir("checkers", task)
        sealed = "/sealed/" in cdir
        subprocess.run(["/usr/bin/python3", os.path.join(cdir, "make_cases.py")], check=True)
        good = {"ref": [0, 0], "start": [0, 0], "wrong": [0, 0]}
        def one(case):
            return case, run.run_checker(task, os.path.join(cdir, "cases", case), os.path.join(run.HERE, "results/validation", task, case))
        with ThreadPoolExecutor(2) as ex:
            for case, v in ex.map(one, sorted(os.listdir(os.path.join(cdir, "cases")))):
                kind = case.split("-")[0]
                right = v["solved"] is (kind == "ref") and "error" not in v
                good[kind][0] += right
                good[kind][1] += 1
                if not sealed:
                    print(f"{'ok ' if right else 'BAD'} {task:12} {case:24} solved={v['solved']} {v['checker_seconds']:.0f}s "
                          f"{'; '.join(v['failures'])[:230] or v.get('error', '')}"
                          f"{' | defects: ' + '; '.join(v['defects'])[:200] if v['defects'] else ''}", flush=True)
        print(f"{task}: " + ", ".join(f"{k} {a}/{b} as expected" for k, (a, b) in good.items()), flush=True)
        ok &= all(a == b and b for a, b in good.values()) and good["wrong"][1] >= 2
    print("RESULT:", "all checkers valid" if ok else "PROBLEM")
    sys.exit(not ok)


if __name__ == "__main__":
    main()
