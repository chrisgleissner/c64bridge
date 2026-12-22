---
name: cross-platform-demo
description: Use when the user wants a greeting or smoke test on more than one backend, or with screenshot or text verification, on VICE, C64U or U2.
---

## Intent

Use this skill for greetings and smoke tests on more than one backend, or when a screenshot or verification is wanted. A one-line text greeting on the active backend without either goes to `.github/skills/hello-world/SKILL.md`.

## Inputs

- Target backends: `vice`, `c64u`, `u2` or a combination; with `platforms` omitted the greeting runs on every configured backend (`u2` gives no screenshot, and an explicit `captureScreenshot: true` is refused when `u2` is among the requested backends: pass `platforms` without `u2`, or keep `verify: true` and omit `captureScreenshot`).
- Optional message template when the default greeting is not sufficient.

## Execution

0. Grouped MCP tools always require `op`. Do not call `c64_program` without it.
1. Execute `c64_program` with `op: "cross_platform_greeting"`.
2. Pass `verify: true` and `captureScreenshot: true` when the user wants confirmation: a single-backend VICE request otherwise takes the no-probe fast path (`fastPath: "visible_vice_no_probe"`, used when `VICE_VISIBLE` is not `0`, `false` or `no`, `FORCE_XVFB` is not `1`, `true` or `yes` and the call has none of the keys `verify`, `captureScreenshot` and `outputPath`, even with a false value; the configuration key `visible` and a missing display are not considered) and returns no text match or screenshot. On every other path `verify` and `captureScreenshot` default to true, so a greeting on `c64u` also writes an output directory and starts a video stream when none runs; read-only mode refuses `cross_platform_greeting` altogether, because it is a write operation; `verify: false` with `captureScreenshot: false` avoids that. The greeting is a direct screen write, not a BASIC program. <!-- A:MEM-047 -->
3. Without `platforms` the greeting runs on every configured backend (not only the active one) and switches backends between them; pass `platforms` when the user wants a subset or pins one backend.
4. Pass `messageTemplate` only when the user explicitly wants custom text.
5. On local machines with a graphical session, assume VICE renders in a real visible emulator window by default (`VICE_VISIBLE` defaults to true). VICE runs without a window with `VICE_VISIBLE=false`, `visible: false` in the `vice` profile or when no graphical session is detected, and with a window on Xvfb with `FORCE_XVFB=1` (the launcher accepts only the exact value `1`; `true` and `yes` switch off the greeting fast path but do not move VICE to Xvfb). Precedence: `FORCE_XVFB=1` wins over everything else (also over `DISABLE_XVFB=1`); `DISABLE_XVFB=1` keeps the window on the current display for `visible: false` and for a missing graphical session; `VICE_VISIBLE` in the environment overrides `visible` in the profile (`VICE_VISIBLE=true` makes a profile `visible: false` visible); `VICE_HEADLESS=1` bypasses this choice. <!-- A:TOOL-995 -->

## Validation

1. Trust the workflow's structured verification first.
2. Summarize the reported text match results and screenshot paths, if the call returned any.
3. Fall back to `.github/skills/basic-program/SKILL.md` only when the user needs custom program flow beyond a simple greeting, not merely because they want to see VICE render live.

## Safety

- Warn if a running session may be overwritten by the demo.
- Do not add manual reset steps unless the workflow fails and the user confirms recovery actions.
