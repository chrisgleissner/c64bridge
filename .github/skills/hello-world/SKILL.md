---
name: hello-world
description: Use when the user asks for the fastest hello-world, greeting or smoke test, for example 'print HELLO WORLD on VICE' or 'run this on hardware'.
---

## Intent

Use this skill when the user wants the shortest hello-world, greeting, or smoke-test workflow.

## Inputs

- Target backends: `vice`, `c64u`, `u2` or a combination; with `platforms` omitted the greeting runs on every configured backend (`u2` gives no screenshot).
- Optional greeting text or message template. Treat explicitly requested on-screen text such as `HELLO WORLD` as literal output to preserve.

## Execution

0. Grouped MCP tools always require `op`. Do not call `c64_program` without it.
1. If `c64_program` is exposed in the current tool set, execute it immediately with `op: "cross_platform_greeting"`.
2. If the current tool set does not expose `c64_program`, immediately delegate the same request to the `C64` agent instead of inspecting repository files, README sections, or MCP manifests.
3. Pass `platforms` only when the user pins a backend or wants a subset of the configured backends.
4. For a single visible VICE greeting, prefer the no-probe fast path: do not request screenshots or monitor-based verification unless the user explicitly asks for them (then pass `verify: true` and `captureScreenshot: true`).
5. Pass `messageTemplate` whenever the user specifies the exact text that should appear on screen, including simple phrases such as `HELLO WORLD`. Do not substitute the workflow's default greeting when the prompt implies literal output.
6. On local machines with a graphical session, assume VICE renders in a real visible emulator window (`VICE_VISIBLE` defaults to true). VICE runs under Xvfb only with `VICE_VISIBLE=false`, `FORCE_XVFB=1` or when no graphical session is detected. <!-- A:TOOL-099 -->
7. Do not re-read README sections, MCP manifests, or BASIC references before executing unless the request is ambiguous or the workflow fails.
8. Fall back to `.github/skills/basic-program/SKILL.md` only when the user needs custom BASIC logic beyond a static greeting.

## Validation

1. Trust the workflow's structured verification first.
2. For local visible VICE runs (not when no graphical session exists: VICE then runs under Xvfb, the fast path still skips verification, so pass `verify: true`), treat the emulator window as the primary confirmation and summarize any reported text matches or screenshot artifacts.
3. Fall back to manual `read_screen` checks only when the user asks for explicit verification or the workflow fails.

## Safety

- Warn if a running session may be overwritten by the demo.
- Do not add manual reset steps unless the workflow fails and the user confirms recovery actions.
