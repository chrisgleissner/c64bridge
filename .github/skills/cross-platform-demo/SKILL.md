---
name: cross-platform-demo
description: Use when the user wants a quick visible greeting or smoke test on VICE and/or C64U with screenshot or text verification.
---

## Intent

Use this skill for quick greetings, smoke tests, and visible confirmation that one or more backends are responding.

## Inputs

- Target backends: `vice`, `c64u`, `u2` or a combination; with `platforms` omitted the greeting runs on every configured backend (`u2` gives no screenshot).
- Optional message template when the default greeting is not sufficient.

## Execution

0. Grouped MCP tools always require `op`. Do not call `c64_program` without it.
1. Execute `c64_program` with `op: "cross_platform_greeting"`.
2. Pass `verify: true` and `captureScreenshot: true` when the user wants confirmation: a single visible VICE request otherwise takes the no-probe fast path (`fastPath: "visible_vice_no_probe"`) and returns no text match or screenshot.
3. Pass `platforms` only when the user wants a subset of the configured backends.
4. Pass `messageTemplate` only when the user explicitly wants custom text.
5. On local machines with a graphical session, assume VICE renders in a real visible emulator window by default (`VICE_VISIBLE` defaults to true). VICE runs under Xvfb only with `VICE_VISIBLE=false`, `FORCE_XVFB=1` or when no graphical session is detected. <!-- A:TOOL-099 -->

## Validation

1. Trust the workflow's structured verification first.
2. Summarize the reported text match results and screenshot paths, if the call returned any.
3. Fall back to `.github/skills/basic-program/SKILL.md` only when the user needs custom program flow beyond a simple greeting, not merely because they want to see VICE render live.

## Safety

- Warn if a running session may be overwritten by the demo.
- Do not add manual reset steps unless the workflow fails and the user confirms recovery actions.
