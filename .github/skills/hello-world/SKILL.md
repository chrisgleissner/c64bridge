---
name: hello-world
description: Use when the user asks for a one-line text greeting or smoke test on VICE, without screenshot or verification, for example 'print HELLO WORLD on VICE' or 'run this on hardware'.
---

## Intent

Use this skill when the user wants a one-line text greeting or smoke test, with no screenshot or verification, which only a single-backend VICE greeting gets (see Execution step 4). The greeting is a direct screen write (screen RAM, colour RAM and VIC registers; the text is wrapped over up to 21 rows with a drawn `READY.` line), not a program: nothing is placed in BASIC memory, `LIST` and `list_basic` show nothing, and a running program is not stopped. A request for a BASIC program goes to `.github/skills/basic-program/SKILL.md`. For more than one backend, or when a screenshot or verification is wanted, use `.github/skills/cross-platform-demo/SKILL.md`.

## Inputs

- Target backends: `vice`, `c64u`, `u2` or a combination; with `platforms` omitted the greeting runs on every configured backend, not only the active one (`u2` gives no screenshot, and an explicit `captureScreenshot: true` is refused when `u2` is among the requested backends: pass `platforms` without `u2`, or keep `verify: true` and omit `captureScreenshot`).
- Optional greeting text or message template. Treat explicitly requested on-screen text such as `HELLO WORLD` as literal output to preserve.

## Execution

0. Grouped MCP tools always require `op`. Do not call `c64_program` without it.
1. If `c64_program` is exposed in the current tool set, execute it immediately with `op: "cross_platform_greeting"`.
2. If the current tool set does not expose `c64_program`, immediately delegate the same request to the `C64` agent instead of inspecting repository files, README sections, or MCP manifests.
3. Pass `platforms` only when the user pins a backend or wants a subset of the configured backends.
4. A single-backend VICE greeting takes the no-probe fast path (no screenshot, no verification) whenever `VICE_VISIBLE` is not `0`, `false` or `no`, `FORCE_XVFB` is not `1`, `true` or `yes` and the call has none of the keys `verify`, `captureScreenshot` and `outputPath` (even `verify: false` turns it off); the configuration key `visible` and a missing display are not considered there. On every other path `verify` and `captureScreenshot` default to true: a greeting on `c64u` (for example "run this on hardware" with `platforms: ["c64u"]`) verifies the screen, writes an output directory and starts a video stream when none runs; read-only mode refuses `cross_platform_greeting` altogether, because it is a write operation. Pass `verify: false` and `captureScreenshot: false` to avoid that; this does not give the VICE fast path, and a call with several backends and no `platforms` switches backends and writes to every one of them. Do not request screenshots or monitor-based verification unless the user explicitly asks for them (then pass `verify: true` and `captureScreenshot: true`, or use the cross-platform-demo skill). <!-- A:MEM-047 -->
5. Pass `messageTemplate` whenever the user specifies the exact text that should appear on screen, including simple phrases such as `HELLO WORLD`. Do not substitute the workflow's default greeting when the prompt implies literal output.
6. On local machines with a graphical session, assume VICE renders in a real visible emulator window (`VICE_VISIBLE` defaults to true). VICE runs without a window with `VICE_VISIBLE=false` or when no graphical session is detected (`DISABLE_XVFB=1` keeps the window on the current display in both cases), and with a window on Xvfb with `FORCE_XVFB=1` (the launcher accepts only the exact value `1`; `true` and `yes` switch off the greeting fast path but do not move VICE to Xvfb). <!-- A:TOOL-995 -->
7. Do not re-read README sections, MCP manifests, or BASIC references before executing unless the request is ambiguous or the workflow fails.
8. Fall back to `.github/skills/basic-program/SKILL.md` only when the user needs custom BASIC logic beyond a static greeting.

## Validation

1. Trust the workflow's structured verification first.
2. For local visible VICE runs (with `visible: false` or no graphical session VICE runs without a window while the fast path still skips verification, so pass `verify: true`), treat the emulator window as the primary confirmation and summarize any reported text matches or screenshot artifacts.
3. Fall back to manual `read_screen` checks only when the user asks for explicit verification or the workflow fails.

## Safety

- Warn if a running session may be overwritten by the demo.
- Do not add manual reset steps unless the workflow fails and the user confirms recovery actions.
