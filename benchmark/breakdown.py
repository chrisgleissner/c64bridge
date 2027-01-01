#!/usr/bin/env python3
"""Where tokens and time go in benchmark transcripts. Usage: breakdown.py <run dir>...

The size of a tool result is what it adds to the context: the context of the next request minus the context of this one minus the
output of this one. So images and tool references count what they really cost. Several results of one request share the growth:
texts by their length, images and tool references take the rest. Output per request: from the message_delta events of newer runs;
"~" marks older runs, where it is estimated from the text, the arguments and the thinking tokens that the CLI reports.
"carried" is the size times the number of later requests that contain it.
"""
import json, os, sys, datetime as D
from collections import defaultdict

CHARS = 3.0  # characters per token of C64 text and JSON, only for the split inside one request and for older runs


def stamp(d):
    t = d.get("timestamp")
    return d.get("_t") or (D.datetime.fromisoformat(t.replace("Z", "+00:00")).timestamp() if t else None)


def read(path):
    """Returns the requests in order: context, output tokens, results [(tool, text characters, other parts, seconds, argument characters)]."""
    req, by_id, calls, thinking, exact, current = [], {}, {}, 0, False, None
    for line in open(path):
        try:
            d = json.loads(line)
        except ValueError:
            continue
        kind, m = d.get("type"), d.get("message") or {}
        blocks = m.get("content") if isinstance(m.get("content"), list) else []
        if kind == "system" and d.get("subtype") == "thinking_tokens":
            thinking += d.get("estimated_tokens_delta") or 0
        elif kind == "stream_event":
            e = d["event"]
            if e["type"] == "message_start":
                current = e["message"]["id"]
            elif e["type"] == "message_delta" and current in by_id:
                by_id[current]["out"], exact = (e.get("usage") or {}).get("output_tokens", 0), True
        elif kind == "assistant":
            u = m.get("usage") or {}
            ctx = sum(u.get(k) or 0 for k in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"))
            r = by_id.get(m.get("id"))
            if r is None:
                r = by_id[m.get("id")] = {"ctx": ctx, "out": None, "guess": 0, "results": []}
                req.append(r)
            r["guess"] += thinking
            thinking = 0
            for b in blocks:
                if b.get("type") == "tool_use":
                    a = b.get("input") if isinstance(b.get("input"), dict) else {}
                    n = b["name"].replace("mcp__c64bridge__", "") + (f".{a['op']}" if a.get("op") else "")
                    calls[b["id"]] = (n, stamp(d), r, len(json.dumps(a)))
                    r["guess"] += len(json.dumps(a)) / CHARS
                elif b.get("type") == "text":
                    r["guess"] += len(b["text"]) / CHARS
        elif kind == "user":
            for b in blocks:
                if b.get("type") == "tool_result" and b.get("tool_use_id") in calls:
                    n, t0, r, args = calls[b["tool_use_id"]]
                    c = b.get("content")
                    parts = c if isinstance(c, list) else [{"type": "text", "text": c or ""}]
                    chars = sum(len(x.get("text", "")) for x in parts if x.get("type") == "text")
                    t = stamp(d)
                    r["results"].append((n, chars, sum(x.get("type") != "text" for x in parts), t - t0 if t and t0 else 0, args))
    return req, exact


def main():
    for run in sys.argv[1:]:
        req, exact = read(os.path.join(run, "transcript.jsonl"))
        if not req:
            print(run, "has no requests"); continue
        size, carried, num, wait, args = (defaultdict(float) for _ in range(5))
        lost = 0
        for i, r in enumerate(req):
            out = r["guess"] if r["out"] is None else r["out"]
            grow = req[i + 1]["ctx"] - r["ctx"] - out if i + 1 < len(req) else None
            if grow is not None and grow < 0:
                lost += -grow
                grow = 0
            chars, other = sum(x[1] for x in r["results"]), sum(x[2] for x in r["results"])
            for n, c, o, w, a in r["results"]:
                if grow is None:
                    tokens = 0  # no later request carries it
                elif other:
                    texts = min(grow, chars / CHARS)
                    tokens = (texts * c / chars if chars else 0) + (grow - texts) * o / other
                else:
                    tokens = grow * c / chars if chars else grow / len(r["results"])
                size[n] += tokens; carried[n] += tokens * (len(req) - 1 - i); num[n] += 1; wait[n] += w; args[n] += a
        total = sum(r["ctx"] for r in req)
        print(f"\n{os.path.basename(os.path.normpath(run))}: requests {len(req)}, first context {req[0]['ctx']}, peak {max(r['ctx'] for r in req)}, sum {total}, "
              f"start share {100 * req[0]['ctx'] * len(req) // max(1, total)}%, tool wait {sum(wait.values()):.0f}s (calls at the same time count each)"
              + ("" if exact else "  ~output estimated") + (f", {lost:.0f} tokens of growth not explained" if lost else ""))
        for k in sorted(num, key=lambda k: -carried[k])[:11]:
            print(f"  {k:36} n={num[k]:3.0f} result tokens {size[k]:7.0f} carried {carried[k]:9.0f} arg chars {args[k]:6.0f} wait {wait[k]:6.0f}s")


if __name__ == "__main__":
    main()
