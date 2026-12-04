# Fast Path Workflows

Use these routing shortcuts when the user wants a quick visible or audible result and does not need a bespoke workflow.

## Quick Visible Demo

- Route greetings and smoke tests that need more than one backend, a screenshot or verification to `.github/skills/cross-platform-demo/SKILL.md`. <!-- A:MEM-126 -->
- Use the custom BASIC path only when the user needs logic beyond a simple demo.

## Ultra-Fast Hello World

- Route a one-line text greeting or smoke test on the active backend, with no screenshot or verification wanted, to `.github/skills/hello-world/SKILL.md`. <!-- A:MEM-116 -->
- On local machines with a graphical session, assume VICE renders in a real visible emulator window (`VICE_VISIBLE` defaults to true). <!-- A:TOOL-099 -->
- The single-backend VICE greeting skips screenshot and verification only when `VICE_VISIBLE` is not `0`, `false` or `no` and `FORCE_XVFB` is not `1`, `true` or `yes`; other spellings such as `off` are not recognised there although the VICE launcher reads `off` as false, and `FORCE_XVFB=true` counts there but starts no Xvfb (the launcher accepts only `1`). The configuration key `visible` and a missing display are not considered there, so in those cases VICE runs under Xvfb without a visible window; pass `verify: true` and `captureScreenshot: true`. The path is not taken either when the call has a `verify`, `captureScreenshot` or `outputPath` key, whatever its value (`verify: false` included). <!-- A:MEM-047 -->
- VICE runs under Xvfb only with `FORCE_XVFB=1`, with `VICE_VISIBLE=false` (or the configuration key `visible` set to false), or when no graphical session is detected; `DISABLE_XVFB=1` suppresses Xvfb in the last two cases, but not with `FORCE_XVFB=1`. <!-- A:TOOL-099 -->

## Backend-Pinned BASIC Fast Path

- When the prompt already pins the backend with prefixes such as `vice:` or `c64u:` and asks for a tiny static greeting or hello-world style BASIC output, route directly to `.github/skills/hello-world/SKILL.md`. <!-- A:MEM-116 -->
- Treat requests such as `vice: write a small BASIC program that clears the screen and prints HELLO VICE` as unambiguous; do not spend extra turns re-reading README sections, MCP manifests, or BASIC references before executing.
- Fall back to `.github/skills/basic-program/SKILL.md` only when the user asks for custom program logic, hardware-specific behavior, or deeper debugging. <!-- A:MEM-127 -->

## Game Development

- Route requests to write, port or extend a C64 game to `.github/skills/game-development/SKILL.md`; read `c64://gamedev/index` first (modern Ultimate by default, or stock C64) and only the resources it lists. <!-- A:MEM-042 -->

## Quick Music Demo

- Route recognizable demo-tune requests to `.github/skills/sid-music/SKILL.md`. <!-- A:MEM-128 -->
- `play_preset` plays `chiptune_drive` when no preset is given; `fuer_elise` is the Für Elise arrangement. <!-- A:MEM-114 -->
- A legacy preset alias is normalised to `fuer_elise` instead of failing. <!-- A:MEM-115 -->

Example:

Call tool `c64_sound` with:

```json
{
  "op": "play_preset",
  "preset": "fuer_elise"
}
```

## Longer Interactive Sessions

- Use the dedicated skill for the underlying task when the user needs a pinned backend, custom program logic, or deeper debugging.

## Verification Order

1. Trust the verification defined by the selected skill first.
2. Use captured artifacts or follow-up inspection only when the selected skill indicates that extra verification is needed.
