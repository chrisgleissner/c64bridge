#!/usr/bin/python3
"""Prints every run, the medians and the ratios of a result file.

  ./report.py results/<series>.jsonl [another.jsonl ...]

When judge.py has written results/<series>.judge.jsonl, the report adds the quality of the programs and the three criteria for
"twice as good". A ratio is always direct/bridge, so above 1 is good for c64bridge.

"work" = input + cache creation + output: tokens that are processed anew. "total" adds the cache reads, which count every
turn's context again. The median of tokens covers all valid runs, solved or not; a ratio above 1 means that the bridge needs less.
"""
import json, math, os, random, statistics, sys
import run

ORDER = run.TASKS + run.QUALITY


def med(rows, f):
    x = [f(r) for r in rows if f(r) is not None]
    return statistics.median(x) if x else None


def fmt(x):
    return "-" if x is None else f"{x:,.0f}" if abs(x) >= 100 else f"{x:.2f}"


def num(x):
    return f"{'-' if x is None else format(x, '.0f'):>6}"


def main():
    rows = [json.loads(line) for p in sys.argv[1:] for line in open(p)]
    if not rows:
        sys.exit("no runs; usage: report.py results/<series>.jsonl")
    invalid = [r for r in rows if "invalid" in r]
    rows = [r for r in rows if "invalid" not in r]
    work = lambda r: r["tokens"]["total"] - r["tokens"]["cache_read"]
    metrics = [("total tokens", lambda r: r["tokens"]["total"]), ("work tokens", work), ("output tokens", lambda r: r["tokens"]["output"]),
               ("cost USD", lambda r: r["cost_usd"]), ("turns", lambda r: r["turns"]), ("tool calls", lambda r: r["tool_call_count"]),
               ("seconds", lambda r: r["seconds"]), ("model seconds", lambda r: r.get("model_seconds", r.get("api_seconds"))),
               ("tool seconds", lambda r: r.get("tool_seconds")), ("own CPU s", lambda r: r.get("own_cpu_seconds"))]
    versions = sorted({(r["server"]["version"], r["server"]["commit"][:8]) for r in rows if r.get("server")})
    print("server", versions, "model", sorted({str(r["model"]) for r in rows}), "effort", sorted({r["effort"] for r in rows}),
          "CLI", sorted({str(r["claude_version"]) for r in rows}))
    if len(versions) > 1:
        print("WARNING: several server versions in one report")
    head = f"{'task':12}{'arm':8}{'run':>4} {'solved':7}{'defects':>7}{'input':>9}{'c.write':>9}{'c.read':>11}{'output':>8}{'total':>11}{'USD':>7}{'turns':>6}{'calls':>6}{'sec':>6}{'model':>6}{'tools':>6}{'load':>6}{'wait%':>6}  notes"
    print(head + "\n" + "-" * len(head))
    ratios = {}
    for task in ORDER:
        arms = {}
        for arm in ("bridge", "direct"):
            sel = sorted((r for r in rows if r["task"] == task and r["arm"] == arm), key=lambda r: r["run"])
            arms[arm] = sel
            for r in sel:
                t, notes = r["tokens"], []
                if r["timed_out"]:
                    notes.append("wall limit, output is a lower bound")
                if r["stop"] == "error_max_turns":
                    notes.append("turn limit")
                if r["stop"] == "error_max_budget_usd":
                    notes.append("cost limit")
                if r["solved"] is None:
                    notes.append("checker error: " + r["checker"].get("error", ""))
                if r.get("paired_start") is False and task in run.QUALITY:
                    notes.append("not at the same time as the other arm")
                if r["isolation_errors"]:
                    notes.append(f"ISOLATION {r['isolation_errors']}")
                failures = r["checker"].get("failures", [])[:1]
                notes += ["failed (sealed task, no details)"] if failures and "/sealed" in run.find_dir("tasks", task) else failures
                print(f"{task:12}{arm:8}{r['run']:>4} {str(r['solved']):7}{len(r['checker'].get('defects', [])):>7}{t['input']:>9,}"
                      f"{t['cache_creation']:>9,}{t['cache_read']:>11,}{t['output']:>8,}{t['total']:>11,}{fmt(r['cost_usd']):>7}"
                      f"{r['turns'] or 0:>6}{r['tool_call_count']:>6}{r['seconds']:>6.0f}{num(r.get('model_seconds', r.get('api_seconds')))}{num(r.get('tool_seconds'))}"
                      f"{num(r.get('load1_mean', r.get('load1')))}{num(100 * r['cpu_waiting_share'] if 'cpu_waiting_share' in r else None)}  {'; '.join(notes)[:110]}")
        if not any(arms.values()):
            continue
        print(f"{task:12}solved: " + ", ".join(f"{a} {sum(r['solved'] is True for r in s)}/{len(s)}" for a, s in arms.items()))
        for name, f in metrics:
            b, d = med(arms["bridge"], f), med(arms["direct"], f)
            if b and d:
                ratios.setdefault(name, []).append(d / b)
            print(f"{'':12}median {name:14} bridge {fmt(b):>12}  direct {fmt(d):>12}  direct/bridge {fmt(d / b) if b and d else '-':>7}")
        print()
    if ratios:
        print("over all tasks with both arms: geometric mean of the ratios direct/bridge of the medians (each task counts the same)")
        for name, x in ratios.items():
            print(f"{'':12}{name:21} {math.exp(statistics.fmean(map(math.log, x))):6.2f}   single tasks: " + " ".join(f"{v:.2f}" for v in x))
        print()
    judged = [json.loads(line) for p in sys.argv[1:] if os.path.exists(p.removesuffix(".jsonl") + ".judge.jsonl")
              for line in open(p.removesuffix(".jsonl") + ".judge.jsonl")]
    if judged:
        quality(rows, judged)
    for r in invalid:
        print(f"not counted: {r['task']} {r['arm']} run {r['run']}: {r['invalid'][:150]}")



# --- quality ---------------------------------------------------------------------------------------------------------------
LIMIT_FAULTS, LIMIT_DISTANCE, LIMIT_WINS = 0.5, 0.5, 0.8  # fixed before the first measurement
MIN_FAULTS = 6  # with fewer faults that count in the direct arm, "half" is decided by chance


def criteria(progs, pairs):
    """progs: {arm: {task: [(score, fault points, number)]}}, pairs: {task: [won: 1, 0.5, 0]}. Every task counts the same. Returns the three ratios."""
    mean = lambda arm, i: statistics.fmean(statistics.fmean(x[i] for x in v) for v in progs[arm].values() if v)
    faults = mean("bridge", 1) / mean("direct", 1) if mean("direct", 1) else math.inf
    distance = (10 - mean("bridge", 0)) / (10 - mean("direct", 0)) if mean("direct", 0) < 10 else math.inf
    wins = statistics.fmean(statistics.fmean(x == 1 for x in v) for v in pairs.values() if v) if any(pairs.values()) else math.nan
    return faults, distance, wins


def quality(rows, judged):
    single = {}
    for j in judged:
        if j["kind"] == "single":
            single.setdefault(j["program"], []).append(j)
    fault = {j["program"]: j for j in judged if j["kind"] == "faults"}
    print("QUALITY, judged blind; rubric", sorted({j["rubric"] for j in judged}), f"judge cost {sum(j['cost_usd'] for j in judged):.2f} USD")
    progs, table = {"bridge": {}, "direct": {}}, {}
    for task in run.QUALITY:
        rs = sorted((r for r in rows if r["task"] == task), key=lambda r: (r["arm"], r["run"]))
        worst = max([fault[k]["points"] for k in fault if k.startswith(task + "/")], default=0)
        for r in rs:
            key = f"{task}/{r['arm']}/{r['run']}"
            js = single.get(key, [])
            if js and key in fault:
                score, pts, n = statistics.fmean(j["total"] for j in js), fault[key]["points"], fault[key]["real"]
                asp = {a: statistics.fmean(j["scores"][a] for j in js) for a in js[0]["scores"]}
                note = "two judgements " + " / ".join(f"{j['total']:.1f}" for j in js)
            elif r["checker"].get("failures") == ["program not delivered"]:
                score, pts, n, asp, note = 0.0, worst + 4, 1, {}, "no program: score 0, one severe fault more than the worst program of the task"
            else:
                print(f"{key}: NOT JUDGED YET")
                continue
            table[key] = score
            progs[r["arm"]].setdefault(task, []).append((score, pts, n))
            print(f"{key:24} score {score:5.2f}  fault points {pts:2} ({n} faults; {fault[key]['confirmed'] if key in fault else 0} with the small ones)  " + " ".join(f"{a} {v:.1f}" for a, v in asp.items()) + f"  [{note}]")
    votes, second = {}, 0
    pj = [j for j in judged if j["kind"] == "pair"]
    for j in pj:
        b, d = sorted((j["first"], j["second"]), key=lambda k: "/direct/" in k)
        votes.setdefault((b, d), []).append(1 if j["winner"] == b else 0 if j["winner"] == d else 0.5)
    pairs = {}
    for (b, d), v in sorted(votes.items()):
        won = 1 if sum(v) >= 0.75 * len(v) else 0 if sum(v) <= 0.25 * len(v) else 0.5
        pairs.setdefault(b.split("/")[0], []).append(won)
        print(f"pair {b} against {d}: {'bridge' if won == 1 else 'direct' if won == 0 else 'open'} (votes for bridge {sum(v):g} of {len(v)})")
    for t in run.QUALITY:  # a pair with one missing program is lost by the arm that delivered nothing
        for r in rows:
            k, o = f"{t}/bridge/{r['run']}", f"{t}/direct/{r['run']}"
            if r["task"] == t and r["arm"] == "bridge" and k in table and o in table and (k, o) not in votes and (table[k] == 0) != (table[o] == 0):
                pairs.setdefault(t, []).append(int(table[k] > 0))
    print("\nagreement of the judge with itself:")
    two = [v for v in single.values() if len(v) == 2]
    if two:
        print(f"  two judgements of one program: mean difference {statistics.fmean(abs(a['total'] - b['total']) for a, b in two):.2f} points, "
              f"largest {max(abs(a['total'] - b['total']) for a, b in two):.2f}")
        good = [f for j in fault.values() for f in j["faults"] if f["verdict"] == "confirmed"]
        every = [f for j in fault.values() for f in j["faults"]]
        if every:
            print(f"  reported faults: {len(every)}, confirmed {len(good)}, of these found by both judgements {sum(len(f['found_by']) == 2 for f in good)}")
    reps = {}
    for j in pj:
        reps.setdefault((j["first"], j["second"]), []).append(j["winner"])
    same = [len(set(v)) == 1 for v in reps.values() if len(v) > 1]
    if pj:
        first = sum(j["winner"] == j["first"] for j in pj)
        last = sum(j["winner"] == j["second"] for j in pj)
        print(f"  pairs: {sum(same)} of {len(same)} orders with the same answer twice; the first program won {first}, the second {last}, equal {len(pj) - first - last}")
    if not all(progs.values()) or set(progs["bridge"]) != set(progs["direct"]) or not pairs:
        print("the criteria need both arms and the pairs of every task")
        return
    f, d, w = criteria(progs, pairs)
    total = sum(x[2] for v in progs["direct"].values() for x in v)
    # Bootstrap: runs are drawn again inside each task and arm, pairs inside each task.
    rnd, sims = random.Random(64), []
    for _ in range(5000):
        sims.append(criteria({a: {t: rnd.choices(v, k=len(v)) for t, v in x.items()} for a, x in progs.items()}, {t: rnd.choices(v, k=len(v)) for t, v in pairs.items()}))
    lo, hi = ([sorted(s[i] for s in sims)[k] for i in range(3)] for k in (249, 4749))
    every = [statistics.fmean([j["confirmed"] for k, j in fault.items() if f"/{a}/" in k] or [0]) for a in ("bridge", "direct")]
    number = [statistics.fmean(statistics.fmean(x[2] for x in v) for v in progs[a].values()) for a in ("bridge", "direct")]
    print('\n"twice as good" (three criteria fixed before the first measurement; range: 90 % bootstrap interval)')
    ok = [f <= LIMIT_FAULTS and total >= MIN_FAULTS, d <= LIMIT_DISTANCE, w >= LIMIT_WINS]
    sure = [hi[0] <= LIMIT_FAULTS and total >= MIN_FAULTS, hi[1] <= LIMIT_DISTANCE, lo[2] >= LIMIT_WINS]
    never = [lo[0] > LIMIT_FAULTS, lo[1] > LIMIT_DISTANCE, hi[2] < LIMIT_WINS]
    names = [f"fault points bridge/direct     {f:5.2f}  (at most 0.50)", f"distance to 10 bridge/direct   {d:5.2f}  (at most 0.50)", f"share of pairs won             {w:5.2f}  (at least 0.80)"]
    for i, n in enumerate(names):
        print(f"  {n}  range {lo[i]:.2f} to {hi[i]:.2f}  {'reached' if ok[i] else 'NOT reached'}")
    print(f"  faults that count in the direct arm: {total}" + ("" if total >= MIN_FAULTS else f"; fewer than {MIN_FAULTS}, so the first criterion cannot be decided and counts as not reached"))
    print(f"  for information, per program: faults that count, bridge {number[0]:.1f}, direct {number[1]:.1f}; all confirmed remarks, bridge {every[0]:.1f}, direct {every[1]:.1f}")
    for t in progs["bridge"]:
        f1, d1, w1 = criteria({a: {t: progs[a][t]} for a in progs}, {t: pairs.get(t, [])})
        print(f"  {t:12} fault points {f1:.2f}  distance {d1:.2f}  pairs {w1:.2f}   (n = {len(progs['bridge'][t])} and {len(progs['direct'][t])})")
    print("VERDICT:", "PROVEN: all three reached, each also at the bad end of its range" if all(sure) else
          "REACHED IN THIS SERIES, but the ranges include values that miss it" if all(ok) else
          "DISPROVED for this set-up: at least one criterion is missed over its whole range" if any(never) else "NOT REACHED, not disproved either")


if __name__ == "__main__":
    main()
