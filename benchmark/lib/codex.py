"""Runs a gpt- model in Codex CLI instead of a claude- model in Claude Code: same sandbox, tasks, notes and checkers.

Codex works in the outer sandbox (bubblewrap), so its own sandbox and its questions are off. The only reachable host is chatgpt.com.
"""
import base64, glob, json, os, shutil, time

ALLOWED = {("chatgpt.com", 443)}


def package():
    """The folder of the native programs behind the npm launcher; Codex needs its helper beside it."""
    launcher = os.path.realpath(shutil.which("codex") or "codex")
    found = glob.glob(os.path.join(os.path.dirname(launcher), "../node_modules/@openai/codex-*/vendor/*/bin/codex"))
    if not found:
        raise SystemExit("no native Codex package behind " + launcher)
    return os.path.dirname(os.path.dirname(os.path.realpath(found[0])))


def login_json(home, min_seconds):
    """The login without its refresh token: a run can neither renew nor revoke it."""
    d = json.load(open(os.path.join(home, ".codex/auth.json")))
    part = d["tokens"]["access_token"].split(".")[1]
    left = json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))["exp"] - time.time()
    if left < min_seconds:
        raise RuntimeError(f"the Codex login is valid for {left / 60:.0f} more minutes; use codex once to renew it, then start again")
    d["tokens"]["refresh_token"] = ""
    return json.dumps(d).encode()


def config(note, server):
    """config.toml: the note, no web search, and c64bridge in the bridge arm. JSON strings are valid TOML strings."""
    lines = [f"developer_instructions = {json.dumps(note)}", 'web_search = "disabled"', "check_for_update_on_startup = false",
             "[analytics]", "enabled = false", "[features]", "apps = false", "plugins = false", "memories = false", "[agents]", "enabled = false"]
    if server:
        lines += ["[mcp_servers.c64bridge]", f"command = {json.dumps(server['command'])}", f"args = {json.dumps(server['args'])}",
                  "startup_timeout_sec = 120", "tool_timeout_sec = 600", "[mcp_servers.c64bridge.env]"]
        lines += [f"{k} = {json.dumps(v)}" for k, v in server["env"].items()]
    return "\n".join(lines) + "\n"


def command(model, effort):
    return ["exec", "--json", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox", "-C", "/work",
            "-m", model, "--effort", effort, "-"]


def rollout(sessions):
    files = glob.glob(os.path.join(sessions, "**/*.jsonl"), recursive=True)
    events = []
    for f in files:
        for line in open(f, errors="replace"):
            try:
                events.append(json.loads(line))
            except ValueError:
                pass
    return events


def summarise(events, sessions):
    """The same record as for Claude Code. Codex counts cached input inside input_tokens; it reports no cost."""
    calls, usage, text, error, done = {}, None, None, None, False
    for e in events:
        item = e.get("item") or {}
        if e.get("type") == "item.completed":
            if item.get("type") == "mcp_tool_call":
                name = f"mcp__{item.get('server')}__{item.get('tool')}"
            elif item.get("type") == "command_execution":
                name = "Bash"
            else:
                name = item.get("type") if item.get("type") not in ("agent_message", "reasoning", "error", "todo_list", "tool_call") else None
            if name:
                calls[name] = calls.get(name, 0) + 1
            if item.get("type") == "agent_message":
                text = item.get("text")
        elif e.get("type") == "turn.completed":
            usage, done = e.get("usage"), True
        elif e.get("type") in ("turn.failed", "error"):
            error = str(e.get("error") or e.get("message"))
    requests, context = 0, None
    for e in rollout(sessions):
        p = e.get("payload") or {}
        if e.get("type") == "turn_context":
            context = p
        if p.get("type") == "token_count" and p.get("info"):
            requests += 1
            if not done:
                usage = p["info"].get("total_token_usage")
    u = usage or {}
    cached = u.get("cached_input_tokens", 0)
    tokens = {"input": u.get("input_tokens", 0) - cached, "cache_creation": 0, "cache_read": cached, "output": u.get("output_tokens", 0)}
    tokens["total"] = sum(tokens.values())
    return {"tokens": tokens, "usage_source": "result" if done else "session", "turns": requests, "cost_usd": None, "tool_calls": calls,
            "tool_call_count": sum(calls.values()), "stop": "success" if done else "error", "is_error": not done, "final_text": text or error,
            "session_model": (context or {}).get("model"), "session_effort": (context or {}).get("effort")}


def check(s, arm):
    """Only c64bridge may appear as an MCP server, and only in the bridge arm."""
    foreign = [n for n in s["tool_calls"] if n.startswith("mcp__") and not (arm == "bridge" and n.startswith("mcp__c64bridge__"))]
    return [f"tools {foreign}"] if foreign or "web_search" in s["tool_calls"] else []
