# C64 Bridge

**Give your coding agent a C64 it can test on.**

[![npm](https://img.shields.io/npm/v/c64bridge.svg)](https://www.npmjs.com/package/c64bridge)
[![Build](https://img.shields.io/github/actions/workflow/status/chrisgleissner/c64bridge/ci.yaml)](https://github.com/chrisgleissner/c64bridge/actions/workflows/ci.yaml)
[![codecov](https://codecov.io/github/chrisgleissner/c64bridge/graph/badge.svg?token=AS9D41Y5EG)](https://codecov.io/github/chrisgleissner/c64bridge)
[![License: GPL v2](https://img.shields.io/badge/License-GPL%20v2-blue.svg)](https://www.gnu.org/licenses/old-licenses/gpl-2.0.en.html)
[![Platform](https://img.shields.io/badge/platform-Linux%20%7C%20macOS%20%7C%20Windows-forestgreen)](https://github.com/chrisgleissner/c64bridge/releases)

C64 Bridge is a Model Context Protocol (MCP) server that connects coding agents such as Claude Code and Codex to the VICE emulator or to Ultimate hardware.

<!-- AUTO-GENERATED:BENCHMARK-HEADLINE-START -->
<!-- AUTO-GENERATED:BENCHMARK-HEADLINE-END -->

![Logo](./doc/img/logo.png)

Your agent can:

- **Run and debug.** Start a program, read the screen or RAM, set breakpoints in VICE, and use the results to fix the program.
- **Drive real hardware.** Upload programs, mount disks and change settings on a C64 Ultimate, Ultimate 64 or U2 cartridge.
- **Make SID music.** Compose, convert, analyse and play C64 music with [SIDSource](https://chrisgleissner.github.io/sidsource/), a standalone music toolkit for composers and game developers, and integrate music and sound effects into games.
- **Look things up.** Search a built-in knowledge base on C64 programming and hardware.

**Watch the showcase video (9 minutes):** see what an AI coding agent can do with a C64 through C64 Bridge, how a request reaches VICE or Ultimate hardware, and how to install it.

[![Watch the C64 Bridge showcase video on YouTube](./doc/img/video-poster.jpg)](https://www.youtube.com/watch?v=jA33ZkNf-ho)

<!-- AUTO-GENERATED:BENCHMARK-START -->
<!-- AUTO-GENERATED:BENCHMARK-END -->

## Measured benefit

Each pair of runs gave one request to the same model: once with C64 Bridge, and once with only a shell, VICE and an assembler. <!-- A:TOOL-996f -->

| Work | Model | Pairs of runs | Token cost with C64 Bridge | Average time with | Average time without |
| --- | --- | --- | --- | --- | --- |
| Songs | Haiku 5.5 | 4 | 79% less | 61 s | 554 s |
| Songs | Opus 5.6 | 4 | 70% less | 74 s | 764 s |
| Songs | GPT-6 Luna | 4 | 26% less | 52 s | 117 s |
| Sprites and tiles | Haiku 5.5 | 8 | 59% less | 45 s | 137 s |
| Sprites and tiles | GPT-6 Luna | 8 | 14% less | 47 s | 86 s |
| Programming and debugging | Sonnet 5.6 | 5 | 26% less | 217 s | 961 s |

In the programming and debugging tasks, hidden tests accepted all 5 programs that were made with C64 Bridge and 4 of the 5 made without it. <!-- A:TOOL-996f -->

The table shows series in which C64 Bridge saved tokens and time. They are small, and the benefit depends on the model and the task: see [all results, method and limits](doc/benchmark/development-results.md).

## Contents

<!-- AUTO-GENERATED:TOC-START -->

- [Measured benefit](#measured-benefit)
- [Quick start](#quick-start)
- [Project showcases](#project-showcases)
- [Configuration](#configuration)
- [Protocol support, skills and tasks](#protocol-support-skills-and-tasks)
- [HTTP invocation](#http-invocation)
- [Build and test](#build-and-test)
- [Contributing](#contributing)
- [Documentation](#documentation)
- [Runtime environment variable reference](#runtime-environment-variable-reference)
- [MCP API Reference](#mcp-api-reference)

<!-- AUTO-GENERATED:TOC-END -->

## Quick start

You need Node.js 24 or later <!-- A:TOOL-082 --> with npm, an MCP client, and either VICE or a reachable Ultimate device. [Node.js downloads](https://nodejs.org/en/download)

Install C64 Bridge by registering it with your client. The client launches `npx -y c64bridge@latest`, which fetches the npm package as needed and starts the local server over stdio.

### 1. Choose a target

| Target | Requirements |
| --- | --- |
| **C64 Ultimate / Ultimate 64** | Device reachable at hostname `c64u` (port 80). [C64 Ultimate](https://www.commodore.net/) · [Ultimate 64](https://ultimate64.com/) |
| **U2 / U2+ / U2+L** | Cartridge reachable at hostname `u2` (port 80). [Setup guide](https://1541u-documentation.readthedocs.io/en/latest/quick_guide.html) |
| **VICE** | VICE with C64 ROMs installed, or an existing Binary Monitor endpoint. [VICE](https://vice-emu.sourceforge.io/) |

The installation examples assume these hostnames. If your hardware uses a different hostname or IP address, set `C64U_HOST` or `U2_HOST` accordingly in your MCP configuration. For password-protected devices, also set `C64U_PASSWORD` or `U2_PASSWORD`.

### 2. Install and start

Choose the setup for your client and target.

#### Installation shortcuts

[![Use with Claude Code](https://img.shields.io/badge/Use_with-Claude_Code-D97757?style=flat-square&logo=anthropic&logoColor=white)](#terminal-clients)
[![Install in Cursor](https://img.shields.io/badge/Install_in-Cursor-000000?style=flat-square&logoColor=white)](https://cursor.com/install-mcp?name=io.github.chrisgleissner%2Fc64bridge&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImM2NGJyaWRnZUBsYXRlc3QiXSwiZW52Ijp7IkM2NF9NT0RFIjoiYzY0dSIsIkM2NFVfSE9TVCI6ImM2NHUifX0%3D)
[![Install in Visual Studio](https://img.shields.io/badge/Install_in-Visual_Studio-C16FDE?style=flat-square&logo=visualstudio&logoColor=white)](https://vs-open.link/mcp-install?%7B%22name%22%3A%22c64bridge%22%2C%22type%22%3A%22stdio%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22c64bridge%40latest%22%5D%2C%22env%22%3A%7B%22C64_MODE%22%3A%22c64u%22%2C%22C64U_HOST%22%3A%22c64u%22%7D%7D)
[![Install in VS Code](https://img.shields.io/badge/Install_in-VS_Code-0098FF?style=flat-square&logo=visualstudiocode&logoColor=white)](https://vscode.dev/redirect/mcp/install?name=io.github.chrisgleissner%2Fc64bridge&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22c64bridge%40latest%22%5D%2C%22env%22%3A%7B%22C64_MODE%22%3A%22c64u%22%2C%22C64U_HOST%22%3A%22c64u%22%7D%7D)
[![Install in VS Code Insiders](https://img.shields.io/badge/Install_in-VS_Code_Insiders-24bfa5?style=flat-square&logo=visualstudiocode&logoColor=white)](https://insiders.vscode.dev/redirect/mcp/install?name=io.github.chrisgleissner%2Fc64bridge&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22c64bridge%40latest%22%5D%2C%22env%22%3A%7B%22C64_MODE%22%3A%22c64u%22%2C%22C64U_HOST%22%3A%22c64u%22%7D%7D&quality=insiders)

The editor installation badges configure **C64 Ultimate**. For other targets, adjust the installed configuration as described below.

#### Terminal clients

Copy the command matching your client and target:

| Client | C64 Ultimate | U2 / U2+ / U2+L | VICE |
| --- | --- | --- | --- |
| [Claude Code](https://code.claude.com/docs/en/mcp) | `claude mcp add c64bridge --scope user -e C64_MODE=c64u -- npx -y c64bridge@latest` | `claude mcp add c64bridge --scope user -e C64_MODE=u2 -e U2_HOST=u2 -- npx -y c64bridge@latest` | `claude mcp add c64bridge --scope user -e C64_MODE=vice -- npx -y c64bridge@latest` |
| [Codex CLI](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) | `codex mcp add c64bridge --env C64_MODE=c64u -- npx -y c64bridge@latest` | `codex mcp add c64bridge --env C64_MODE=u2 --env U2_HOST=u2 -- npx -y c64bridge@latest` | `codex mcp add c64bridge --env C64_MODE=vice -- npx -y c64bridge@latest` |
| [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers) | `copilot mcp add c64bridge --env C64_MODE=c64u -- npx -y c64bridge@latest` | `copilot mcp add c64bridge --env C64_MODE=u2 --env U2_HOST=u2 -- npx -y c64bridge@latest` | `copilot mcp add c64bridge --env C64_MODE=vice -- npx -y c64bridge@latest` |

Verify with `claude mcp list`, `codex mcp list`, or `copilot mcp list`. The `copilot mcp add` syntax and the precedence statement below come from the client documentation links, which were not re-read for this release (not verified).

Claude Code commands use `--scope user` for availability across projects. Omit it for the current project only.

This repository's `.mcp.json` launches the local checkout and takes precedence over Copilot CLI's user-level configuration.

#### Editor and desktop clients

Configure C64 Bridge as a local **stdio** server with command `npx`, arguments `-y` and `c64bridge@latest`, and the appropriate environment variables:

| Target | Environment |
| --- | --- |
| C64 Ultimate | `C64_MODE=c64u` |
| U2 / U2+ / U2+L | `C64_MODE=u2`, `U2_HOST=u2` |
| VICE | `C64_MODE=vice` |

| Client | Setup |
| --- | --- |
| [Claude Desktop](https://modelcontextprotocol.io/docs/develop/connect-local-servers) | **Settings → Developer → Edit Config**. Update `claude_desktop_config.json` and restart. |
| [Cursor](https://cursor.com/docs/mcp) | Use the badge above or **Customize → MCP**. Alternatively, edit `.cursor/mcp.json` (project) or `~/.cursor/mcp.json` (global). |
| [GitHub Copilot app](https://docs.github.com/en/copilot/how-tos/github-copilot-app/customize-github-copilot-app) | Uses MCP servers configured for Copilot CLI or the current repository. Alternatively, select **Customize → MCP → Add custom server**. |
| [Visual Studio](https://learn.microsoft.com/en-us/visualstudio/ide/mcp-servers?view=visualstudio) | Use the badge above or **Copilot Agent mode → Tools → + → Add custom MCP server**. |
| [VS Code / VS Code Insiders](https://code.visualstudio.com/docs/agent-customization/mcp-servers) | Use the badge above or **Chat: Open Customizations → MCP Servers → Add Server → Command (stdio)**. Select **Copilot Global** for use across compatible Copilot clients on the same machine. |

For manual JSON configuration in Claude Desktop or Cursor, use:

```json
{
  "mcpServers": {
    "c64bridge": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "c64bridge@latest"],
      "env": {
        "C64_MODE": "c64u"
      }
    }
  }
}
```

Change the `env` values according to the target table above. If your client cannot find `npx`, use its absolute path.

### 3. Run Hello World

Open your coding agent and give it a target, a task, and a result to check.

> Use C64 Bridge on VICE. Run a short BASIC program that clears the screen, prints HELLO VICE, and reads the text screen back to confirm it.

For a C64 Ultimate or Ultimate 64, ask for the `c64u` backend. For a U2-family cartridge, ask for `u2`. You can change the greeting to match.

![VICE text screen displaying HELLO VICE](doc/img/backend-switch/hello-vice.png)

The agent should report seeing `HELLO VICE` on the emulated screen. The bridge runs the program and returns the observed text. The same run-and-check loop lets the agent catch a wrong value in RAM or confirm that a game reacts to input. It works the same way on hardware: [C64 Ultimate greeting screenshot](doc/img/backend-switch/hello-c64u.png).

If the tools are missing, check that your client has enabled `c64bridge` and can find Node.js 24 or later. If a call fails, check the active backend in `c64://platform/status`. [Troubleshooting](doc/troubleshooting-mcp.md)

### 4. Name C64 Bridge in your requests

Write "Use C64 Bridge" in a request, or put this line into the `CLAUDE.md` or `AGENTS.md` of your project, so that the model chooses these tools before it writes its own scripts:

```text
Use C64 Bridge for everything on the C64: graphics, sprites, fonts, tiles, music, building, running and debugging.
```

## Project showcases

Try one of these after your Hello World run. Each example gives the agent a concrete task and a way to inspect the result.

### Develop a game

Tell your agent whether you are targeting a stock PAL or NTSC C64, or an Ultimate with features such as turbo mode and a RAM Expansion Unit (REU). It can use the bundled game development manual to plan the frame budget, memory layout and asset loading.

Start with a small 6510 routine, or bring a PRG and its symbol file. In VICE, the agent can break at your labels, step through code, send joystick input and inspect RAM. Switch to hardware to check raster timing and Ultimate features. [Program tools](#c64_program) · [VICE debugger](#c64_debug)

> Run my PRG in VICE with its symbol file. Break at the player update routine, then resume and check whether pressing fire spawns a projectile.

#### Pulse Guard: a game built by an agent

[![Pulse Guard: title screen, gameplay and the Iron Moth boss](doc/img/pulse-guard.gif)](https://github.com/chrisgleissner/c64bridge/releases/download/1.5.0/sidwave-showcase-pulse-guard.mp4)

Pulse Guard is a vertical shooter for the PAL C64 with five songs and nine sound effects, all in one [SIDSource](#compose-for-the-sid-with-sidsource) score. An AI coding agent (Claude Sonnet) wrote the code, graphics and music, and later review passes fixed defects.

[Video with sound](https://github.com/chrisgleissner/c64bridge/releases/download/1.5.0/sidwave-showcase-pulse-guard.mp4) (1 minute) · [Download the PRG](https://github.com/chrisgleissner/c64bridge/releases/download/1.5.0/sidwave-showcase-pulse-guard.prg) (joystick in port 2) · [Source and build instructions](examples/pulse-guard/README.md)

<details>
<summary>The prompt that created it</summary>

These are items 1, 2 and 5 of the work list in the brief the agent received, quoted word for word. The full brief also asked for audio clips and a video, and set working rules, such as using only original or public-domain material. Another Claude agent wrote the brief from the maintainer's request for release material.

```text
1. A small showcase game with original music and sound effects (SIDSource effects engine with
   priorities), built with `sidsource compile --target game` and an assembler include or symbols, in
   `examples/pulse-guard/`: source, score(s), a build script, the PRG, a short README with the
   measured player cycle cost. It must be fun for at least a minute and look presentable (title
   screen, readable graphics). Extend the existing example programs if that is the fastest route to
   good quality.

2. Two or three original demo tunes in clearly different styles (for example driving chiptune,
   atmospheric, boss fight), written as SIDSource scores, musically careful: structure with intro,
   themes and variation, working bass and drums, no wrong notes against the harmony. Plus
   self-authored or clearly public-domain source material for a conversion demo: one MIDI file and
   one tracker file authored by you.

5. Verify the game in VICE: screenshots at key states, input via the monitor or joystick emulation,
   no crash over a 3 minute run, music and effects audible in the sound dump.
```

</details>

### Compose for the SID with SIDSource

[SIDSource](https://chrisgleissner.github.io/sidsource/) is a text format and compiler for SID music. Give your agent an idea, a score, a MIDI tune or a ProTracker module. It can compose, convert, play and render music, and lists what each conversion lost. For games, it builds music and sound effects for 64tass, ACME or ca65, within your cycle limit. [Sound tools](#c64_sound)

> In VICE: play my MIDI file harbour_lights.mid on the C64's SID and tell me what was lost in the conversion.

- **Listen:** [in-game music](https://github.com/chrisgleissner/c64bridge/releases/download/1.5.0/sidwave-showcase-pulse-guard.mp3), [MIDI before and after](https://github.com/chrisgleissner/c64bridge/releases/download/1.5.0/sidwave-showcase-midi-before-after.mp3) and a [video](https://github.com/chrisgleissner/c64bridge/releases/download/1.5.0/sidwave-showcase-pulse-guard.mp4) of [Pulse Guard](#pulse-guard-a-game-built-by-an-agent).
- **What your agent reads:** the SIDSource [quick card](data/sound/sidsource-quick.md) first, and the [language specification](data/sound/sidsource.md) only for details. Both come from the [sidsource project](https://chrisgleissner.github.io/sidsource/); C64 Bridge adds notes on its tools to the specification. <!-- A:SWV-012 -->
- **Learn the format yourself:** the [eight-lesson tutorial](https://github.com/chrisgleissner/sidsource/blob/main/sidsource/doc/tutorial.md) builds a score step by step. Then try the [prompt cookbook](doc/sidsource-cookbook.md), the [example scores](data/sound/examples/) and the [audio downloads](https://github.com/chrisgleissner/c64bridge/releases/tag/1.5.0).
- **Sound:** A VICE started by C64 Bridge is silent unless you set, for example, `VICE_ARGS=-sounddev pulse` (Linux). <!-- A:TOOL-901 -->
- **Recover a tune:** `reconstruct` with `audible: true` writes a score that aims at the sound of a SID file, samples included. <!-- A:SWV-305 -->
  `compare` with `audible: true` then calculates how much of it sounds different from the original, and where. <!-- A:SWV-306 -->
- **Limits:** SID file reconstruction is experimental. It is approximate, as are ABC and some tracker imports. More than three SIDs require PRG output. The comparison uses hearing thresholds and has not been checked with listeners.
- **Hardware:** Playback was checked only on an Ultimate 64 Elite (3.15a build 7dfaa155a, 2026-12-12 UTC), by reading its memory and capturing its audio. Nobody listened. <!-- A:SWV-130 --> [Details](doc/sidsource-cookbook.md#verification-on-an-ultimate-64)

### Use Ultimate hardware

Tell your agent what you want the machine to do. It can use the hardware manuals to check what your program needs to detect and which settings to inspect before a run. [Configuration tools](#c64_config)

| Feature | What you can build |
| --- | --- |
| Turbo and REU | Use more CPU time per frame or transfer level data and graphics into C64 RAM. |
| Ultimate Command Interface (UCI) | Load files, save high scores, or use the network from your C64 program. |
| UPIC | Draw full-colour graphics into the border with timed colour changes. |

> Add REU level loading to my game. Check for the REU at startup and test the loader on my C64 Ultimate.

You can also upload PRGs, launch CRTs, mount disks, and capture video or stereo audio on C64U/U64. Check the tool tables for platform support. [Programs](#c64_program) · [Disks](#c64_disk) · [Streaming](#c64_stream)

## Configuration

### Configuration files and overrides

The bridge uses the first readable, parseable JSON configuration in this order: <!-- A:TOOL-004 -->

1. The file named by `C64BRIDGE_CONFIG`.
2. `.c64bridge.json` in the server process's working directory.
3. `~/.c64bridge.json`.
4. A legacy `.c64bridge.json` next to the package or source checkout.

Keep all JSON backend profiles in the same file. An explicitly named file must exist and parse, or startup fails. <!-- A:TOOL-005 -->

Environment variables override their corresponding JSON settings, with built-in defaults filling in the rest. See the [runtime environment variable reference](#runtime-environment-variable-reference) for the available settings.

The following config makes both Ultimate profiles and VICE available. Omit any unused profile. Replace the hosts as needed, and add `"networkPassword": "your-password"` to a hardware profile only if network protection is enabled.

```json
{
  "c64u": { "host": "c64u", "port": 80 },
  "u2": { "host": "u2", "port": 80 },
  "vice": {}
}
```

Hardware settings can also come from `C64U_HOST`, `C64U_PORT`, and `C64U_PASSWORD`, or their `U2_` counterparts. Give each device its own profile when using both hardware families.

Without a `u2` section, the U2 backend can use C64U settings. If you supply a separate `U2_HOST`, supply that device’s password with `U2_PASSWORD` as needed.

### Initial target and runtime switching

`C64_MODE` pins the initial target. <!-- A:TOOL-072 -->
Without it, the server prefers configured backends in this order: `c64u`, `u2`, `vice`. <!-- A:TOOL-073 -->
With none configured, it probes the default Ultimate endpoint at `c64u:80` (1.5 s, `GET /v1/version`; any HTTP answer counts as reachable) and selects VICE if the probe fails. A non-empty `C64U_HOST`, `C64U_PORT`, `C64U_PASSWORD` or `U2_*` variable counts as configuration, so no probe runs and an unreachable device is reported as unreachable. <!-- A:TOOL-074 -->

Use `c64_select_backend` to switch among the available backends without restarting. Include the target in each prompt when switching, for example `u2: list drives` or `c64u: run this PRG`. The `c64://platform/status` resource shows which backend is active and which are available. A running call finishes on the backend it started on; a switch is refused while a batch, a program start or a capture of another call runs. <!-- A:TOOL-556b A:TOOL-556c -->

### VICE setup

C64 Bridge reuses a running Binary Monitor at the configured endpoint if one is available. For a local endpoint, it can launch VICE itself. The default Binary Monitor address is `127.0.0.1:6502`. <!-- A:TOOL-075 -->
VICE starts or connects on first use by default. <!-- A:TOOL-003 --> Set `VICE_PREWARM=1` to do that in the background during startup.

For managed launches, the bridge looks for `x64sc` or `x64` and tries to discover the resource directory.

Set `VICE_BINARY` and `VICE_DIRECTORY` (or `vice.exe` and `vice.directory` in JSON) when using a custom install. If an explicit executable cannot be found, managed startup reports an error.

Use `VICE_HOST` and `VICE_PORT` to select an existing monitor at another address. The Binary Monitor accepts one client at a time. [VICE Binary Monitor guide](data/vice/vice-binary-monitor-spec.md) · [Supported operations](doc/vice/support-matrix.md)

| Window mode | Environment settings |
| --- | --- |
| Desktop window | `VICE_VISIBLE=true`. Warp defaults to off. |
| Minimized desktop window | `VICE_VISIBLE=true` and `VICE_ARGS=-minimized`. Restore the window whenever you want to inspect it. | <!-- A:TOOL-902 -->
| Headless | `VICE_VISIBLE=false`. On Linux, the managed launch runs VICE in console mode, without a window and without Xvfb. When VICE crashes in it, it is started again with a window on Xvfb, which must then be installed. Warp defaults to on. |

`VICE_WARP` overrides the default for any mode. On Linux, VICE runs without a window with `VICE_VISIBLE=false` and when no graphical session exists. `DISABLE_XVFB=1` makes it use the current display in both cases, and `FORCE_XVFB=1` gives it a window on Xvfb in every case, also with `DISABLE_XVFB=1`. The software renderer of Xvfb slows VICE down. <!-- A:TOOL-998 -->
`VICE_HEADLESS=1` skips Xvfb and passes no extra option; use it only with a VICE built with the headless UI (`configure --enable-headlessui`), which needs no display. VICE 3.11 has no `-headless` command-line option (an unknown option is reported and VICE exits; measured on the installed 3.11, which has no headless UI). <!-- A:TOOL-899 -->

### Ultimate firmware support

Read `c64://platform/status` before relying on a native firmware endpoint. The server can probe `machine:input` safely. It can confirm `machine:menu_screen` while the Ultimate menu is visible.

- **Physical input** uses `machine:input` for keyboard matrix events, held-input state, release, and hardware joystick. It needs C64U firmware 1.2.1 (earlier versions not checked) or U64 firmware 3.15+. <!-- A:TOOL-076 -->
  For ordinary text input on other firmware, use `c64_input` with `key` or `write_text`.
- **Menu capture** uses `machine:menu_screen` and needs C64U firmware 1.2.1 (earlier versions not checked) or U64/U2 firmware 3.15+. <!-- A:TOOL-077 -->
  C64U and Ultimate 64 Elite II `power_cycle` uses this endpoint to verify Tool Menu navigation; the Ultimate 64 Elite (MK1) has no Power Cycle menu item, so the operation stops with an error there. The U2 operation uses REST reboot, and VICE starts a fresh emulator session.
- **Screenshots** of one frame use the `machine:screenshot` call where the firmware has it, and a short video stream otherwise. <!-- A:TOOL-763b -->
- **Streams over Wi-Fi** and `machine:screenshot` need the firmware of pull request GideonZ/1541ultimate#1223 (open, in no release) and its FPGA image. Update the firmware of the Wi-Fi module of the device too if packets are lost. <!-- A:STRM-036 -->
- **U2-family cartridges** expose the shared REST subset. The [MCP API reference](#mcp-api-reference) shows availability per operation. Physical input, debug registers, power-off, and streaming are unavailable on U2 (power-off not run). <!-- A:TOOL-007 -->

### Ethernet or Wi-Fi for streams

Every operation that receives video or sound from a C64U or Ultimate 64 uses Ethernet when the device reaches this computer over it, and Wi-Fi otherwise. <!-- A:TOOL-764b -->
You need no setting for that. Pictures are the same on both, pixel for pixel, and so is stereo sound at 48 kHz; each result names the `interface` that carried the stream. <!-- A:TOOL-764c -->
To choose yourself, pass `interface: "ethernet"` or `"wifi"` in a call, or set a default. The other settings apply to Wi-Fi, except `palette`, which applies to video on both: <!-- A:TOOL-764d -->

```json
{
  "c64u": {
    "host": "c64u",
    "stream": { "interface": "auto", "channelMode": "auto", "sampleRate": 48000, "frameInterval": 1, "palette": false }
  }
}
```

| Setting | Values | Effect |
| --- | --- | --- |
| `interface` | `auto` (default), `ethernet`, `wifi` | How the device sends video and sound. |
| `channelMode` | `auto` (default), `stereo`, `mono` | `auto` sends one channel while left and right are practically the same. `stereo` is exact. |
| `sampleRate` | `48000` (default), `24000` | Half the rate needs about half the data. |
| `frameInterval` | 1 (default) to 255 | `c64_stream` `start` only: send at most one frame in this many. Captures take every frame. |
| `palette` | `false` (default), `true` | `c64_stream` `start` only: also send the VIC palette. |

Sound that is lost over Wi-Fi is replaced by similar sound of the same length. The result then has `packetsLost`, `filledMs` and the positions; `exact: true` in `c64_sound` `capture_samples` makes the call fail instead. <!-- A:TOOL-766b -->
The device can send each stream to one receiver over Ethernet and to another one over Wi-Fi at the same time. C64 Bridge uses the link that is free and does not interrupt a stream in use. When no link is free, the call starts nothing and names the receivers. `C64BRIDGE_STREAM_TAKEOVER=1` lets it replace a stream in that case; a capture gives the stream back. Firmware without a stream list cannot tell who receives a stream. <!-- A:TOOL-766c -->

### Operation and file access

Set `C64BRIDGE_ACCESS` to control which operations a client can call.

- `full` (default) allows every operation. <!-- A:TOOL-016 -->
- `no-destructive` allows regular writes and blocks destructive operations. <!-- A:TOOL-016 -->
- `read-only` limits calls to read operations. Unknown values fall back to this mode. <!-- A:TOOL-016 -->

The server checks each batch command and checks a background task’s operation when it starts. <!-- A:TOOL-067 -->
The active mode appears in `c64://platform/status`.

Host paths refer to files on the machine running C64 Bridge. Tools can use the server working directory (except the home or filesystem root), `~/.c64bridge`, the configured state directory, and the system temporary directory. <!-- A:TOOL-011 -->

- Most reads are capped at 16 MiB, with 64 MiB for disk images. <!-- A:TOOL-079 -->
- The server resolves symlinks, blocks hidden path components by default, and protects internal configuration and state files. <!-- A:TOOL-013 -->
- Add roots with `C64BRIDGE_ALLOWED_DIRS`. Separate entries with `:` on Linux/macOS or `;` on Windows. A lone `*` disables the root restriction. <!-- A:TOOL-014 --> [Hardening behavior](doc/hardening-behavior.md)

`c64_program` `run_js` is for tests that the client writes itself. The test is JavaScript and runs on the host, not on the C64: it lets a C64 program in VICE go on frame by frame, reads its memory and screen, moves the joystick, calls single routines and counts their cycles, and returns what it found. The code runs in a Node.js process of its own, started with `--permission` and without rights for files, other processes, worker threads and native add-ons, and in a context that has no modules, no network and no timers. The run ends after 5 minutes, or earlier when the code lets no frame pass for 10 seconds or needs more than 256 MB for objects or, on Linux, 1 GB in all. <!-- A:TOOL-120 -->
The permissions of Node.js 24 do not cover the network, so only the context keeps the code away from it. Node.js describes neither of the two as a protection against malicious code. `C64BRIDGE_ACCESS=read-only` blocks the operation. <!-- A:TOOL-121 -->

After `poweroff` on C64U/U64, the machine returns through the power button; on the Ultimate 64 Elite II also through a Wi-Fi magic packet when `Wake On Wi-Fi` is `Enabled` (source-based, not verified on the C64U); or at the outlet, where restoring power starts the C64U only when `Power On After Power Loss` is `On`. <!-- A:TOOL-069 A:TOOL-903 -->
The C64 Ultimate and the Ultimate 64 Elite II (source only, not measured) start automatically only if the setting "Power On After Power Loss" (U64 Specific Settings) is `On`; the default is `Off`. `Last State` restarts only a machine that was on when power was lost, and `poweroff` counts as off (source-based from the Ultimate 64 Elite II control module, not measured on the C64U), so do not rely on it after `poweroff`. Read the item back first (`c64_config` `get`, category "U64 Specific Settings", item "Power On After Power Loss"; the control module can refuse a set, which restores the previous value); if it is missing or cannot be set to `On`, do not rely on an outlet restart. <!-- A:TOOL-069 A:TOOL-903 -->
The Ultimate 64 Elite (MK1) has no such setting, and its behaviour after `poweroff` is not verified. <!-- A:TOOL-900 -->

## Protocol support, skills and tasks

The server speaks MCP 2026-07-28 and earlier revisions (2025-11-25 and older) on stdio and on the stateless HTTP transport. <!-- A:TOOL-080 --> Each request is served according to the protocol version it carries. Pre-2026 clients receive the same tools, resources and results as before.

**Skills.** The packaged skills are served through the MCP Skills extension (`skills/list`, `skills/get`, `skill://<name>/SKILL.md`) and as the resources `c64://skills/<name>`, from one catalogue. Clients that do not implement the extension read the resources. Claude Code documents MCP skills; VS Code Copilot documents them as an experimental setting without naming the wire protocol; Codex CLI does not document them (client documentation not verified for this release). <!-- A:TOOL-083 -->

**Long operations.** A call to `c64_memory` (`wait_until`, `wait_for_text`), `c64_debug` (`wait_for_state`, `profile_frame`), `c64_sound` (`capture_samples`, `pipeline`), `c64_sidsource` (`convert`, `reconstruct`, `render`, `analyze_music`, `compare`), `c64_graphics` (`capture_frame`, `record`, `capture_sequence`, `analyze_motion`), `c64_program` (`batch_run`, `bundle_run`), `c64_test` (`run_scenario`, `replay`, `record`, `fuzz`, `matrix`) or `c64_disk` (`upload`) that does not finish within the inline window (`C64BRIDGE_TASK_INLINE_MS`, default one second) can run as a task. <!-- A:TOOL-064 -->

- With native Tasks support (the `io.modelcontextprotocol/tasks` extension, which a client declares on each request), the server returns a task handle and the client polls `tasks/get` or cancels with `tasks/cancel`. <!-- A:TOOL-065 -->
  Claude Code documents MCP 2026-07-28 and tasks; Codex CLI and VS Code Copilot do not document them (client documentation not verified for this release). <!-- A:TOOL-083 -->
- Any client can use the fallback: `c64_system` `start_task` with `operation: "c64_memory.wait_until"` (or another allowlisted `tool.op`) and `arguments`, then `task_result` with `waitMs` (0-60000) to collect the result. <!-- A:TOOL-066 -->

Native task handles are held in memory only and are not resumed after a restart. Every task started with `start_task`, whether interval or allowlisted one-shot, is recorded in `tasks.json`; one that was working at a restart is marked cancelled. <!-- A:TOOL-084 --> See [hardening behavior](doc/hardening-behavior.md).

**Waiting for a condition.** `c64_memory` `wait_until` waits for a memory value, a screen text change or a VICE checkpoint, with a mandatory `timeoutMs`. Use it instead of polling `read` in a loop.

## HTTP invocation

Use the optional loopback HTTP transport for manual inspection. Start it with `npx -y c64bridge@latest --http 3000` or `npm start -- --http 3000` from a checkout.

The default HTTP port is 3000, and the bridge listens on `127.0.0.1` with loopback-only Host and Origin checks. <!-- A:TOOL-017 -->

Set `C64BRIDGE_HTTP_TOKEN` and send `Authorization: Bearer <token>` to require authentication. Without a token, local processes that can reach the port can call the tools allowed by the access mode. <!-- A:TOOL-017 -->

Send MCP JSON-RPC requests to `/mcp`. Pass the operation as `params.arguments.op` in a `tools/call` request. Responses arrive as server-sent events.

```bash
curl -s http://127.0.0.1:3000/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"c64_memory","arguments":{"op":"read_screen"}}}'
```

To discover tools, send `{"jsonrpc":"2.0","id":2,"method":"tools/list"}` with the same headers. Set `C64BRIDGE_VERBOSE_SCHEMA=1` to include the full per-operation schemas. <!-- A:TOOL-019 -->

## Build and test

From a checkout with Bun 1.3 or later <!-- A:TOOL-086 -->, use the build wrapper to install dependencies, compile, and run the test suite.

```bash
./build --skip-tests  # install and build
npm start             # launch the local stdio server
```

| Task | Command |
| --- | --- |
| Install, build, and run the full test matrix | `./build` |
| Run mock-backed tests | `./build test` |
| Run the VICE mock test leg | `./build test --platform vice --target mock` |
| Test against Ultimate hardware | `./build test --real --base-url http://c64u` |

See `./build --help` for coverage, RAG rebuilds, package checks, and release commands. To run a local npm installation, use `npx c64bridge` from the project where you installed it.

The checkout also includes client configuration that runs your local sources:

- **VS Code:** [`.vscode/mcp.json`](.vscode/mcp.json), plus the [C64 custom agent](.github/agents/c64.agent.md) for the project's C64 workflows.
- **Claude Code:** [`.mcp.json`](.mcp.json). Approve the project server when prompted.

To start a stdio session by hand, run `npm start` from the checkout, or `npx -y c64bridge@latest` for the published package. The server then waits for MCP requests on stdin.

`npm run build` regenerates the contents list, the two reference sections below, and the static MCP interface. Commit the updated files together with your MCP server changes. The package check in CI fails if they are stale. [Developer guide](doc/developer.md)

## Contributing

Contributions are welcome: bug reports, feature ideas, fixes, tests and documentation. Please read the [contributing guide](CONTRIBUTING.md) before you start. Questions, early ideas and things you made with C64 Bridge are welcome in [Discussions](https://github.com/chrisgleissner/c64bridge/discussions). In short:

- **Open an issue first** for anything bigger than a small fix, using the bug report or feature request form, and agree the approach before you write most of the code.
- **Keep the tool surface small.** Most users of this server are AI agents, so a new capability is normally a new `op` on an existing tool, with its effect and backends declared. The guide lists the MCP practices the project follows.
- **Work test first.** For any change to behaviour, write the tests before the code, show in the pull request that they fail without your change, and keep the full test matrix green with line coverage at 90% or more. Changes to behaviour on Ultimate hardware also need a hardware-in-the-loop test on an Ultimate 64, C64 Ultimate or Ultimate-II+L, with the evidence in the pull request.
- **AI-assisted development is strongly encouraged.** The project is developed with AI coding agents under human design and review, and the same tests and checks apply to every change. For changes that need an issue, use a top-tier model (Opus 5.5, Fable 5.2 or Sol 6.2, high reasoning effort) for requirements and design and Sonnet 5.5 or better for implementation. Every AI-assisted change to code or tests needs at least one adversarial review in a fresh session before the pull request. Name the models in the description. Point your agent at [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md).

## Documentation

### Setup and troubleshooting

- **First run** · Choose a target, connect your client, and run a greeting. [Quick start](#quick-start)
- **Startup and connection issues** · Check the session logs in `~/.c64bridge/diagnostics/`. Set `LOG_LEVEL=debug` for more detail. [Troubleshooting guide](doc/troubleshooting-mcp.md)

### Bundled manuals

Your agent can consult these manuals through MCP while it works. The links below are there for when you want to look up a detail yourself.

- **Game development** · [Reading plan by game type](data/gamedev/index.md) · [Frame timing and memory layout](data/gamedev/architecture.md) · [Toolchains](data/gamedev/toolchain.md)
- **SID composition** · [SIDSource quick card](data/sound/sidsource-quick.md) · [SIDSource language specification](data/sound/sidsource.md) · [SID registers](data/sound/sid-spec.md) · [Multi-SID layouts](data/ultimate/multisid.md)
- **Ultimate hardware** · [Turbo and board settings](data/ultimate/hardware.md) · [REU](data/ultimate/reu.md) · [UCI](data/ultimate/uci.md) · [UPIC](data/ultimate/upic.md) · [Networking](data/ultimate/networking.md) · [Sampled audio and picture streaming](data/ultimate/streaming.md)
- **VICE debugging** · [Binary Monitor](data/vice/vice-binary-monitor-spec.md)

### Integration and internals

- **Decisions** · What the project has decided and what every change is checked against. [Decision records](doc/adr/README.md)
- **Agent setup** · [Integration guide](AGENTS.md) · [Agent primer](data/context/bootstrap.md)
- **MCP interface** · [Interface files](mcp/) · [MCP manifest](mcp.json) · [MCP Registry](https://registry.modelcontextprotocol.io/?q=c64bridge)
- **Ultimate REST APIs** · [C64U/U64 specification](doc/c64u/c64-openapi.yaml) · [U2 specification](doc/u2/u2-openapi.yaml)
- **Server architecture** · [DeepWiki overview](https://deepwiki.com/chrisgleissner/c64bridge)

## Runtime environment variable reference

<!-- AUTO-GENERATED:ENV-VARS-START -->

Every runtime environment variable documented in `mcp.json` can be set in your MCP client configuration, including `.vscode/mcp.json` under `servers.c64bridge.env`.

#### Server Runtime

| Variable | Default | JSON Config Key | Description |
| --- | --- | --- | --- |
| `C64_MODE` | auto | — | Pin the initial backend to c64u, u2, or vice. When unset, select from configuration or probe the default hardware endpoint |
| `C64_TASK_STATE_FILE` | auto | — | Override the path used to persist MCP background-task state |
| `C64BRIDGE_ACCESS` | full | — | Access mode limiting which operations may be called (full, no-destructive, read-only) |
| `C64BRIDGE_ALLOW_HIDDEN_PATHS` |  | — | Set to 1 to allow hidden host path components; protected configuration and task-state files remain inaccessible |
| `C64BRIDGE_ALLOWED_DIRS` |  | — | Additional directories allowed for host file paths in tool arguments, separated by the path delimiter; * disables the check |
| `C64BRIDGE_CONFIG` |  | config path | Explicit configuration JSON path. When unset, search the working directory, home directory, then package directory |
| `C64BRIDGE_DIAGNOSTICS_DIR` | ~/.c64bridge/diagnostics | — | Override the directory where persistent MCP diagnostics files are written |
| `C64BRIDGE_DIAGNOSTICS_KEEP` | 200 | — | Number of diagnostics files kept at startup; files older than 30 days are always removed |
| `C64BRIDGE_DISABLE_DIAGNOSTICS` | 0 | — | Set to 1 to disable persistent diagnostics logging |
| `C64BRIDGE_HTTP_TOKEN` |  | — | Bearer token required by the optional HTTP transport (--http) |
| `C64BRIDGE_MAX_RESULT_CHARS` | 4000 | — | Characters of the text of one tool result (500 or more); a longer text goes to a file below C64BRIDGE_STATE_DIR/runs, and the result has its beginning, its end and the path; 0 returns every text complete, for a client that cannot read files of the server |
| `C64BRIDGE_POLL_INTERVAL_MS` | 200 | — | Interval between screen polls during program-output validation in normal runtime mode (30 under NODE_ENV=test or C64_TEST_TARGET=mock) |
| `C64BRIDGE_POLL_MAX_MS` | 2000 | — | Maximum time to poll for program-output validation before timing out in normal runtime mode (100 under NODE_ENV=test or C64_TEST_TARGET=mock) |
| `C64BRIDGE_POLL_STABILIZE_MS` | 100 | — | Extra settle time after a successful poll match before considering output stable |
| `C64BRIDGE_SKILLS_PAGE_SIZE` | 100 | — | Skills returned per skills/list page (integer, 1 or more) |
| `C64BRIDGE_STATE_DIR` | ~/.c64bridge | — | Root directory for task state, run artifacts and diagnostics |
| `C64BRIDGE_STREAM_TAKEOVER` |  | — | Set to 1 to let a capture or a stream start replace a stream that another program receives when no link is free; a capture gives it back afterwards. By default such a call is refused |
| `C64BRIDGE_STRUCTURED_CONTENT` |  | — | Set to 1 to add the data of a tool result as structuredContent, for scripts that read fields; the text of a result states every fact |
| `C64BRIDGE_TASK_INLINE_MS` | 1000 | — | Time in ms a task-capable call waits for its result before it moves to the background (0-600000) |
| `C64BRIDGE_TASK_TTL_MS` | 600000 | — | Time in ms a finished task and its result are kept (0-86400000) |
| `C64BRIDGE_VERBOSE_SCHEMA` |  | — | Set to 1 to include full per-operation schemas in tools/list and every document in resources/list |
| `LOG_LEVEL` | info | — | Logger verbosity (debug, info, warn, error) |

#### C64 Ultimate

| Variable | Default | JSON Config Key | Description |
| --- | --- | --- | --- |
| `C64U_HOST` | c64u | c64u.host | Override the C64 Ultimate host name or IP address |
| `C64U_PASSWORD` |  | c64u.networkPassword | Override the C64 Ultimate network password sent as X-Password |
| `C64U_PORT` | 80 | c64u.port | Override the C64 Ultimate REST port |

#### U2-family

| Variable | Default | JSON Config Key | Description |
| --- | --- | --- | --- |
| `U2_HOST` |  | u2.host | Override the U2/U2+/U2+L host name or IP address |
| `U2_PASSWORD` |  | u2.networkPassword | Override the U2-family network password sent as X-Password |
| `U2_PORT` |  | u2.port | Override the U2-family REST port |

#### VICE Runtime

| Variable | Default | JSON Config Key | Description |
| --- | --- | --- | --- |
| `DISABLE_XVFB` | 0 | — | Set to 1 to use the current display also for VICE_VISIBLE=false and when no graphical session is detected, instead of a VICE without a window; `FORCE_XVFB=1` still starts Xvfb |
| `FORCE_XVFB` | 0 | — | Set to 1 to force managed VICE launches to use Xvfb even when a graphical session is detected |
| `VICE_ARGS` |  | vice.args | Extra command-line arguments forwarded to managed VICE launches, such as -minimized for a visible window that starts iconified |
| `VICE_BINARY` | x64sc | vice.exe | VICE executable for managed sessions and audio capture. A missing executable at an explicit setting prevents a managed launch |
| `VICE_DIRECTORY` | auto-detect | vice.directory | Override the VICE resource directory used for ROM and UI asset discovery; automatic search is used only when this override is missing or invalid |
| `VICE_HEADLESS` | 0 | — | Set to 1 to skip Xvfb and pass no extra option; only for a VICE built with the headless UI (configure --enable-headlessui) |
| `VICE_HOST` | 127.0.0.1 | vice.host | Override the VICE Binary Monitor host |
| `VICE_PORT` | 6502 | vice.port | Override the VICE Binary Monitor port |
| `VICE_PREWARM` | 0 | vice.prewarm | Set to 1 to start/connect VICE in the background during MCP startup; disabled by default so VICE starts lazily on first use |
| `VICE_VISIBLE` | true | vice.visible | Launch VICE as a desktop window when true; without a window when false |
| `VICE_WARP` | false when visible, true when headless | vice.warp | Enable warp mode for managed VICE sessions |
| `VICE_XVFB_DISPLAY` | :99 | — | Display number to use when managed VICE launches under Xvfb |

#### SID Playback

| Variable | Default | JSON Config Key | Description |
| --- | --- | --- | --- |
| `SIDPLAY_BINARY` | sidplayfp | — | sidplayfp binary to launch when generating audio |
| `SIDPLAY_LIMIT_CYCLES` | 120000000 | — | Maximum CPU cycles to render when sidplayfp generates audio |
| `SIDPLAY_MODE` | ntsc | — | Default SID playback mode (ntsc\|pal) |
| `SIDPLAYFP_BINARY` |  | — | Legacy alias for SIDPLAY_BINARY (sidplayfp executable name) |

#### RAG

| Variable | Default | JSON Config Key | Description |
| --- | --- | --- | --- |
| `GITHUB_TOKEN` |  | — | Personal access token used for optional RAG discovery against GitHub |
| `RAG_BUILD_ON_START` | 0 | — | Set to 1 to rebuild embeddings on server start |
| `RAG_DISCOVER_FORCE_REFRESH` | 0 | — | Set to 1 to ignore cached discovery results when fetching external docs |
| `RAG_DOC_FILES` |  | — | Comma-separated extra docs to include in RAG |
| `RAG_EMBEDDINGS_DIR` | data | — | Directory containing RAG embedding JSON files |
| `RAG_REINDEX_INTERVAL_MS` | 0 | — | Periodic reindex interval in ms (0 disables) |

#### Testing

| Variable | Default | JSON Config Key | Description |
| --- | --- | --- | --- |
| `C64_TEST_TARGET` |  | — | Overrides integration tests to hit mock or real hardware (mock\|real) |

<!-- AUTO-GENERATED:ENV-VARS-END -->

## MCP API Reference

<!-- AUTO-GENERATED:MCP-DOCS-START -->

This MCP server exposes **20 tools**, **75 resources** (plus one `c64://skills/<name>` resource per skill), and **11 prompts** for controlling your Commodore 64.

See the [hardening behavior guide](doc/hardening-behavior.md) for host path restrictions, argument limits, task retention, cancellation and verification semantics.

### Tools

_Address range convention: `address` + `length` means start address plus byte count; `startAddress` + `endAddress` means inclusive bounds._

#### c64_batch

Execute multiple c64bridge tool calls in a single request. Reduces latency for multi-step workflows.

_No operations defined._

#### c64_config

Grouped entry point for configuration reads/writes, diagnostics, and snapshots.

| Operation | Description | Required Inputs | Optional Inputs | C64U | U2 | VICE |
| --- | --- | --- | --- | --- | --- | --- |
| `apply_profile` | Apply a machine profile (turbo, REU, UCI, SIDs, video); returns the snapshot to restore and the unsupported entries. | `machine` | — | ✅ | ✅ | ✅ |
| `batch_update` | Apply several configuration updates at once. Pass `updates` as {category: {item: value}}. | — | `updates` | ✅ | ✅ | ✅ |
| `diff` | Compare configuration with a snapshot. | `path` | — | ✅ | ✅ | ✅ |
| `get` | Read a category or item (Ultimate: choices). | `category` | `item`, `includeSecretValues=false` | ✅ | ✅ | ✅ |
| `info` | Retrieve Ultimate hardware information and status. | — | — | ✅ | ✅ | ✅ |
| `list` | List configuration categories reported by the firmware. | — | — | ✅ | ✅ | ✅ |
| `load_flash` | Load configuration from flash. | — | `category` | ✅ | ✅ |  |
| `read_debugreg` | Read the Ultimate debug register ($D7FF). | — | — | ✅ |  |  |
| `reset_defaults` | Reset configuration to factory defaults. | — | `category` | ✅ | ✅ |  |
| `restore` | Restore configuration from a snapshot file. Writes only items that differ; a category the device refuses (e.g. 403 for a wrong network password) does not stop the others and is named in the error. | `path` | `applyToFlash=false` | ✅ | ✅ | ✅ |
| `save_flash` | Persist the configuration to flash. | — | `category` | ✅ | ✅ |  |
| `set` | Write a configuration value in the selected category. | `category`, `item`, `value` | — | ✅ | ✅ | ✅ |
| `shuffle` | Run each PRG/CRT found, optionally capturing the screen. | — | `root="/"`, `extensions=["prg","crt"]`, `durationMs=5000`, `captureScreen=true`, `maxPrograms=10`, `outputPath`, `resetDelayMs=100` | ✅ | ✅ |  |
| `snapshot` | To a file. | `path` | `overwrite=false` | ✅ | ✅ | ✅ |
| `version` | Fetch firmware version details. | — | — | ✅ | ✅ | ✅ |
| `write_cfg` | Write the sidecar .cfg next to an existing PRG for a machine profile; overwrite: true replaces an existing .cfg. | `machine`, `prgPath` | `overwrite=false` | ✅ | ✅ | ✅ |
| `write_debugreg` | Write a hex value to the Ultimate debug register ($D7FF). | `value` | — | ✅ |  |  |

#### c64_debug

Find why a program fails: name crashes, hangs and wrong behaviour on VICE (Ultimate hardware: from a crash record), trace who changes memory, try a routine, profile raster time, VICE breakpoints.

| Operation | Description | Required Inputs | Optional Inputs | C64U | U2 | VICE |
| --- | --- | --- | --- | --- | --- | --- |
| `continue_execution` | Exit the Binary Monitor and resume CPU execution (BM 0xAA Exit). | — | — |  |  | ✅ |
| `create_checkpoint` | Create a new checkpoint (breakpoint) in VICE. | `address` | `endAddress`, `stopOnHit=true`, `enabled`, `temporary=false`, `label`, `condition`, `waitMs`, `operations`, `memspace` |  |  | ✅ |
| `delete_checkpoint` | Remove by id; id 0: all. | `id` | — |  |  | ✅ |
| `diagnose` | Name the fault of a failing program; on hardware from crash_record. | — | `samples`, `sampleIntervalMs`, `codeRange`, `stackDepth`, `frameCounter`, `history`, `crashRecord` | ✅ | ✅ | ✅ |
| `get_checkpoint` | Fetch a single checkpoint by id. | `id` | — |  |  | ✅ |
| `get_monitor_state` | Read CPU registers and return the current monitor state. | — | `memspace` |  |  | ✅ |
| `get_registers` | Read register values, optionally filtered by name or id. | — | `memspace`, `registers` |  |  | ✅ |
| `list_checkpoints` | List all active VICE checkpoints (breakpoints). | — | — |  |  | ✅ |
| `list_registers` | List available registers (metadata). | — | `memspace` |  |  | ✅ |
| `nuclear_reset` | Kill and restart the VICE process (managed instances only). | — | — |  |  | ✅ |
| `profile_border` | Raster lines per $D020 marker colour; cycles approximate. | `markers`, `idleColor` | `frames`, `column`, `standard`, `interface` | ✅ |  | ✅ |
| `profile_frame` | Raster timeline and cycles per routine; frameClock: statistics. | — | `frameClock`, `frames`, `routines`, `mainLoop` |  |  | ✅ |
| `set_condition` | Attach a conditional expression to a checkpoint. | `id`, `expression` | — |  |  | ✅ |
| `set_registers` | Write register values. | `writes` | `memspace` |  |  | ✅ |
| `step` | Single-step CPU execution. | — | `count=1`, `mode` |  |  | ✅ |
| `step_return` | Continue execution until the current routine returns. | — | — |  |  | ✅ |
| `toggle_checkpoint` | Enable or disable a checkpoint by id. | `id`, `enabled` | — |  |  | ✅ |
| `trace` | Who writes, reads or runs an address (or several: "a,b"), by instruction, value, caller and raster cycle; the program runs on. | `address` | `length`, `access`, `condition`, `entry`, `frames`, `maxHits` |  |  | ✅ |
| `try_run` | Call a routine at address, or without it run the program on; report result, changed memory and faults; then restore. | — | `address`, `regs`, `set`, `frames`, `keep` |  |  | ✅ |
| `wait_for_state` | Wait until the CPU is stopped (checkpoint or step), at expectedPC if given, or time out. A running CPU never matches; set a checkpoint at expectedPC first. | — | `expectedPC`, `timeoutMs=5000`, `pollMs=100` |  |  | ✅ |

#### c64_disk

Grouped entry point for disk mounts, listings, image creation, and program discovery.

| Operation | Description | Required Inputs | Optional Inputs | C64U | U2 | VICE |
| --- | --- | --- | --- | --- | --- | --- |
| `build_image` | Write a host .d64 from files, or blank; .crt from ROMs in bank order (8, 16 KB, more: Magic Desk); .prg from one source. Compiles .bas and .asm. | `path` | `files`, `diskname="DISK"`, `overwrite=false` | ✅ | ✅ | ✅ |
| `create_image` | Create a blank disk image. Fails if the file already exists. | `format`, `path` | `diskname`, `tracks` | ✅ | ✅ |  |
| `file_info` | Inspect a file on the Ultimate filesystem. | `path` | — | ✅ | ✅ |  |
| `find_and_run` | Find a PRG/CRT by name substring and run the first match. | `nameContains` | `root="/"`, `extensions`, `caseInsensitive=true`, `sort="discovered"`, `waitMs=0`, `captureCandidates=10` | ✅ | ✅ |  |
| `find_paths` | Find Ultimate storage paths containing a name substring; runs nothing. | `nameContains` | `root="/"`, `extensions`, `maxResults=100`, `caseInsensitive=true` | ✅ | ✅ |  |
| `list_drives` | List drive slots and mounted images. | — | — | ✅ | ✅ | ✅ |
| `mount` | Mount disk. VICE readonly protects drive 8, later mounts too, until readwrite. Supports verification. | `drive`, `image` | `type`, `attachmentMode`, `location`, `driveMode`, `waitForLoad`, `verify=false`, `powerOnIfNeeded=true`, `resetAfterMount=true`, `maxRetries=2`, `retryDelayMs=500` | ✅ | ✅ | ✅ |
| `read_image` | Directory of a D64/D71/D81/G64/G71 on this host, or one file (name): bytes, or saved to outputPath. path defaults to the image mounted in VICE. | — | `path`, `name`, `outputPath`, `overwrite=false` | ✅ | ✅ | ✅ |
| `unmount` | Unmount the image from a drive slot. | `drive` | — | ✅ | ✅ |  |
| `upload` | Upload a host file/folder to SD or USB via FTP. Refuses /Flash, /Temp, disk images, empty files, existing names unless overwrite. Skips dot-files, symlinks. A failed transfer can leave a truncated file | `inputPath`, `path` | `overwrite=false` | ✅ | ✅ |  |

#### c64_drive

Grouped entry point for drive power, mode, reset, and ROM operations.

| Operation | Description | Required Inputs | Optional Inputs | C64U | U2 | VICE |
| --- | --- | --- | --- | --- | --- | --- |
| `load_rom` | Temporarily load a custom ROM into an Ultimate drive slot. | `drive`, `path` | — | ✅ | ✅ |  |
| `power_off` | Power off a specific Ultimate drive slot. | `drive` | — | ✅ | ✅ | ✅ |
| `power_on` | Power on a specific Ultimate drive slot. | `drive` | — | ✅ | ✅ | ✅ |
| `reset` | Issue an IEC reset for the selected drive slot. | `drive` | — | ✅ | ✅ | ✅ |
| `set_mode` | Set the emulation mode for a drive slot (1541/1571/1581). | `drive`, `mode` | — | ✅ | ✅ | ✅ |

#### c64_extract

Grouped entry point for sprite/charset extraction, memory dumps, filesystem stats, and firmware health checks.

| Operation | Description | Required Inputs | Optional Inputs | C64U | U2 | VICE |
| --- | --- | --- | --- | --- | --- | --- |
| `charset` | Locate and extract 2KB character sets from RAM. | — | `address`, `scanRange="common"`, `outputPath`, `overwrite=false`, `pauseDuringRead=true`, `minNonEmptyChars=32`, `minEntropy=0.3` | ✅ | ✅ | ✅ |
| `firmware_health` | Run firmware readiness checks and report status metrics. | — | — | ✅ | ✅ | ✅ |
| `fs_stats` | Per-extension size statistics for one directory (no recursion; at most one file per extension). | — | `root="/"`, `extensions`, `includeContainers=true`, `maxSamplesPerExtension=3` | ✅ | ✅ |  |
| `memory_dump` | Dump memory to a file with a manifest. | `address`, `length`, `outputPath` | `overwrite=false`, `format="hex"`, `chunkSize`, `pauseDuringRead=true`, `retries=1`, `bank` | ✅ | ✅ | ✅ |
| `sprites` | Scan RAM for sprites, optionally exporting .spr files. | `address`, `length` | `stride=64`, `maxSprites=16`, `minNonZeroRows=4`, `minSetBits=12`, `includeBase64=false`, `includeRows=false`, `outputDir`, `overwrite=false`, `pauseDuringRead=true` | ✅ | ✅ | ✅ |

#### c64_graphics

PNG screenshots (capture_frame with format png, count defaults to 1) on C64U/U64 or VICE. Convert host images to C64 asset files offline, or render PETSCII, sprites, and bitmaps.

| Operation | Description | Required Inputs | Optional Inputs | C64U | U2 | VICE |
| --- | --- | --- | --- | --- | --- | --- |
| `analyze_motion` | Task-capable. Rows that change, flicker, stand still or scroll; judder, stalls, tearing, sprite visibility. | `sequenceDir` | `sprites`, `scroll`, `region`, `detail` | ✅ | ✅ | ✅ |
| `capture_frame` | Capture frames: one with the screenshot call of the firmware, else from a running stream or one it starts (write). | — | `count=1`, `includePixels=false`, `format`, `encoding="base64"`, `area="canvas"`, `outputPath`, `overwrite`, `interface` | ✅ |  | ✅ |
| `capture_sequence` | Capture frames to numbered PNGs. Task-capable. | `frames`, `outputDir` | `contactSheet`, `gif`, `overwrite`, `area`, `interface` | ✅ |  | ✅ |
| `compare_frames` | Compare frame with golden image. | `goldenPath` | `framePath`, `capture`, `maskPath`, `tolerance` | ✅ | ✅ | ✅ |
| `convert_font` | 8x8 glyphs to a charset, screen-code order. Offline. | — | `inputPath`, `svg`, `pixels`, `mirror`, `preview`, `outputDir`, `name`, `overwrite`, `style`, `background` | ✅ | ✅ | ✅ |
| `convert_led` | C64U LED table. Offline; unverified. | `outputDir`, `name`, `target`, `effect` | `overwrite`, `colors`, `frames` | ✅ | ✅ | ✅ |
| `convert_sprites` | Sprite sheet to files. | — | `draw`, `inputPath`, `svg`, `pixels`, `mirror`, `preview`, `outputDir`, `name`, `overwrite`, `anim`, `mode`, `cellWidth`, `cellHeight`, `background`, `sharedColors`, `overlay`, `editor`, `fit`, `frames`, `count`, `movement`, `inputPaths` | ✅ | ✅ | ✅ |
| `convert_tiles` | Image to charset, tiles, map. | — | `draw`, `inputPath`, `svg`, `pixels`, `mirror`, `preview`, `outputDir`, `name`, `overwrite`, `anim`, `colorMode`, `animation`, `tileWidth`, `tileHeight`, `mode`, `background`, `sharedColors`, `parts`, `editor`, `fit`, `frames` | ✅ | ✅ | ✅ |
| `convert_upic` | Image to Upic data. Offline. | `inputPath`, `outputDir`, `name` | `overwrite`, `padColor` | ✅ | ✅ | ✅ |
| `get_display_state` | Read VIC-II and CIA2 registers to determine the current graphics mode and memory layout. | — | — | ✅ | ✅ | ✅ |
| `import` | Editor file to the asset files, offline: SpritePad .spd v1, Spritemate .spm, CharPad .ctm v5 hires, Tiled .tmx 1.x, Petmate v1-3, Koala, Art Studio. Maps and screens give a PNG. Checked against public format docs and Spritemate, not against files from the editors. | `inputPath`, `outputDir`, `name` | `overwrite` | ✅ | ✅ | ✅ |
| `record` | Record a GIF (max 30 s, 25 fps, 300 frames); reuses a running stream, else starts one. | — | `durationMs=5000`, `fps=10`, `outputPath`, `overwrite`, `interface` | ✅ |  |  |
| `render_bitmap` | Convert a picture file (imagePath) or your own drawing (svg, pixels) to a VIC-II bitmap with the best colours per cell or line (FLI), show it; .prg output is a runnable viewer. A drawing returns a preview. | — | `imagePath`, `svg`, `pixels`, `mirror`, `preview`, `format="auto"`, `bitmapAddress=8192`, `screenAddress=1024`, `borderColor`, `backgroundColor`, `preserveAspect=true`, `outputPath`, `fileFormat`, `display=true`, `dither`, `palette`, `overwrite` | ✅ | ✅ | ✅ |
| `render_petscii_art` | PETSCII art: draw or animate with chars or pixels, or from svg or imagePath as the closest 40x25 screen with preview and .prg; or from a prompt, text or bitmap. | — | `svg`, `pixels`, `mirror`, `chars`, `imagePath`, `outputPath`, `overwrite`, `preview`, `prompt`, `text`, `maxWidth`, `maxHeight`, `borderColor`, `backgroundColor`, `foregroundColor`, `dryRun=false`, `bitmap` | ✅ | ✅ | ✅ |
| `render_petscii_text` | Display PETSCII text with optional border and background colours. | `text` | `borderColor`, `backgroundColor` | ✅ | ✅ | ✅ |
| `render_sprite` | Display 63-byte sprite data at a position and colour (writes memory and VIC-II registers). | `sprite` | `index=0`, `x=100`, `y=100`, `color=1`, `multicolour=false`, `dataAddress` | ✅ | ✅ | ✅ |

#### c64_input

Cross-platform PETSCII typing plus native Ultimate keyboard and joystick events.

| Operation | Description | Required Inputs | Optional Inputs | C64U | U2 | VICE |
| --- | --- | --- | --- | --- | --- | --- |
| `joystick` | Simulate joystick input. On C64U/U64 this uses machine:input. On VICE it attaches the joyport simulation device: port 1 produces phantom keys, and before 3.11 lines 5-7 read low (port 2 reads $1E for up). Prefer port 2 on VICE and test bits 0-4. | `port`, `controls`, `action` | `durationMs=80` | ✅ |  | ✅ |
| `key` | Press one key one or more times, optionally with a delay. | `key` | `durationMs=0`, `count=1` | ✅ | ✅ | ✅ |
| `keyboard` | Send physical C64 keyboard matrix events through machine:input (needs firmware support; U64 3.15+). | `inputs`, `transition` | — | ✅ |  |  |
| `release_all` | Release every key and joystick control injected through machine:input. | — | — | ✅ |  |  |
| `state` | Read the keys and joystick controls held through machine:input. | — | — | ✅ |  |  |
| `write_text` | Send a text string to the keyboard buffer, with PETSCII token expansion. | `text` | `delayMs=0` | ✅ | ✅ | ✅ |

#### c64_memory

Grouped entry point for memory I/O, screen reads, and screen polling.

| Operation | Description | Required Inputs | Optional Inputs | C64U | U2 | VICE |
| --- | --- | --- | --- | --- | --- | --- |
| `compare_memory` | Compare two regions and report differences. | `address1`, `address2`, `length` | `maxDiffs=10`, `includeIo=false`, `bank` | ✅ | ✅ | ✅ |
| `copy_memory` | Copy memory to another address. | `source`, `dest`, `length` | `includeIo=false`, `bank` | ✅ | ✅ | ✅ |
| `disassemble` | Disassemble memory as 6510 instructions, with loaded labels. | `address` | `length=64`, `instructionCount`, `bank` | ✅ | ✅ | ✅ |
| `fill_memory` | Fill a memory range with a repeating byte pattern. | `address`, `length`, `pattern` | — | ✅ | ✅ | ✅ |
| `find_variable` | Find where a program keeps a value: start, let it change, then narrow the candidates down round by round. | `test` | `startAddress`, `endAddress` | ✅ | ✅ | ✅ |
| `list_basic` | List the BASIC program in memory as text. | — | — | ✅ | ✅ | ✅ |
| `read` | Read a range of bytes with address metadata. | `address` | `length=256`, `format="hex"`, `bank` | ✅ | ✅ | ✅ |
| `read_screen` | Return the 40x25 text screen as ASCII. | — | — | ✅ | ✅ | ✅ |
| `save_memory` | Save memory to a local file (optional PRG header). | `startAddress`, `endAddress`, `filePath` | `overwrite=false`, `asPrg=true`, `includeIo=false`, `bank` | ✅ | ✅ | ✅ |
| `search_memory` | Search memory for a byte pattern. | `startAddress`, `endAddress`, `pattern` | `maxResults=10`, `includeIo=false`, `bank` | ✅ | ✅ | ✅ |
| `wait_for_text` | Poll the screen for a substring or regex. | `pattern` | `isRegex=false`, `caseInsensitive=true`, `timeoutMs=3000`, `intervalMs=100` | ✅ | ✅ | ✅ |
| `wait_until` | Wait until a condition on memory, screen or a VICE checkpoint holds. Timeout/maxIterations: success with met false. A failed read ends it: communication_failure, with the data so far. Addresses and backend stay fixed. | `condition`, `timeoutMs` | `pollIntervalMs=250`, `maxIterations=10000`, `includeIo=false` | ✅ | ✅ | ✅ |
| `write` | Write hex bytes into RAM. Supports verification. | `address`, `bytes` | `verify=false`, `expected`, `mask`, `abortOnMismatch=true` | ✅ | ✅ | ✅ |

#### c64_printer

Grouped entry point for Commodore and Epson printing helpers. Jobs run unwatched; a memory or screen read while one prints can hang it.

| Operation | Description | Required Inputs | Optional Inputs | C64U | U2 | VICE |
| --- | --- | --- | --- | --- | --- | --- |
| `define_chars` | Define custom printer characters (Commodore DLL mode). | `firstChar`, `chars` | `secondaryAddress` | ✅ | ✅ |  |
| `print_bitmap` | Print a bitmap row (Commodore BIM or Epson ESC/P). | `printer="commodore"`, `columns` | `repeats`, `useSubRepeat`, `secondaryAddress`, `ensureMsb=true`, `mode`, `density`, `timesPerLine` | ✅ | ✅ |  |
| `print_text` | Generate BASIC that prints text to device 4. | `text` | `target="commodore"`, `secondaryAddress`, `formFeed` | ✅ | ✅ |  |

#### c64_program

Grouped entry point for program upload, execution, and batch workflows.

| Operation | Description | Required Inputs | Optional Inputs | C64U | U2 | VICE |
| --- | --- | --- | --- | --- | --- | --- |
| `batch_run` | Run multiple PRG/CRT programs with post-run assertions. | `programs` | `continueOnError=false`, `durationMs=2000`, `outputPath`, `resetDelayMs=100` | ✅ | ✅ | ✅ |
| `bundle_run` | Capture screen, memory and debug registers into a bundle. | `runId`, `outputPath` | `captureScreen=true`, `memoryRanges`, `captureDebugReg` | ✅ | ✅ | ✅ |
| `cross_platform_greeting` | Greet on the configured backends with screenshots and verification. Supports verification. | — | `platforms`, `messageTemplate="HAVE A GREAT DAY, {PLATFORM}!"`, `verify=true`, `captureScreenshot=true`, `outputPath`, `restoreActiveBackend=true`, `timeoutMs=1500`, `pollIntervalMs=100` | ✅ | ✅ | ✅ |
| `lint` | Static lint of game assembly: IRQ handlers, zero page, ROM, SEI/CLI, page-crossing timed branches. Findings carry file, line, rule, message. | — | `source`, `path`, `rules`, `cycles` | ✅ | ✅ | ✅ |
| `load_prg` | Load a PRG into memory without running it (Ultimate path, host path on VICE, or location host). | `path` | `location`, `symbolsFile` | ✅ | ✅ | ✅ |
| `run_and_check` | Build, start and check a program on VICE: plays script, runs frames (default 500), reports what became of it, faults and measurements by line, plus an image. | — | `program`, `path`, `symbolsFile`, `frames`, `script`, `cases`, `disk`, `pilot`, `watch`, `zoom`, `bothStandards` |  |  | ✅ |
| `run_crt` | Run a CRT cartridge image (Ultimate path; host path on VICE or with location host). | `path` | `location`, `symbolsFile` | ✅ | ✅ | ✅ |
| `run_js` | Test a C64 program with your JavaScript, which runs on this computer, not on the C64: it steps the program on VICE by frame, reads memory and screen, moves the joystick, and calls single routines and times them. | `code` | `program`, `path`, `symbolsFile`, `compare`, `disk`, `bothStandards` |  |  | ✅ |
| `run_prg` | Run a PRG: Ultimate path on c64u/u2 (location host uploads a host file), host path on VICE. machine applies a run profile that stays until c64_config restore (restoreHandle). Supports verification. | `path` | `location`, `symbolsFile`, `verify=false`, `machine` | ✅ | ✅ | ✅ |
| `upload_run_asm` | Assemble and run 6502/6510 (program or host path; ACME, ca65, 64tass syntax; .include/.incbin read host files). Supports verification. | — | `program`, `path`, `verify=false`, `listing` | ✅ | ✅ | ✅ |
| `upload_run_basic` | Tokenize BASIC v2 (program or host path), upload, run; verify:true reports errors with their line. Supports verification. | — | `program`, `path`, `verify=false`, `autoFix=true` | ✅ | ✅ | ✅ |

#### c64_project

Grouped entry point for game project builds.

| Operation | Description | Required Inputs | Optional Inputs | C64U | U2 | VICE |
| --- | --- | --- | --- | --- | --- | --- |
| `build` | Build; memory map check | `dir` | `listing` | ✅ | ✅ | ✅ |
| `init` | Create project | `dir`, `name` | `toolchain` | ✅ | ✅ | ✅ |
| `status` | Ledger and detected tools | `dir` | — | ✅ | ✅ | ✅ |

#### c64_rag

Grouped entry point for BASIC, assembly and curated-docs RAG lookups.

| Operation | Description | Required Inputs | Optional Inputs | C64U | U2 | VICE |
| --- | --- | --- | --- | --- | --- | --- |
| `asm` | Retrieve 6502/6510 assembly references from the local knowledge base. | `q` | `k=3` | ✅ | ✅ | ✅ |
| `basic` | Retrieve BASIC references and snippets from the local knowledge base. | `q` | `k=3` | ✅ | ✅ | ✅ |
| `docs` | Search all curated docs (hardware, Ultimate features, game development, specs) with no BASIC/assembly filter. | `q` | `k=3` | ✅ | ✅ | ✅ |

#### c64_select_backend

Switch the active backend between C64U/U64 hardware, U2-family cartridges, and the VICE emulator at runtime.

| Operation | Description | Required Inputs | Optional Inputs | C64U | U2 | VICE |
| --- | --- | --- | --- | --- | --- | --- |
| `select` | Switch the active runtime backend without restarting the MCP server. | `backend` | — | ✅ | ✅ | ✅ |

#### c64_sidsource

Write, check, convert, compile, render and analyse SIDSource scores and other music files on the host, without playing them (playback: c64_sound).

| Operation | Description | Required Inputs | Optional Inputs | C64U | U2 | VICE |
| --- | --- | --- | --- | --- | --- | --- |
| `analyze_music` | Musical analysis of a score or SID (key, form, techniques); audio check: analyze. | — | `sidsource`, `inputPath`, `song`, `durationSeconds` | ✅ | ✅ | ✅ |
| `compare` | Compare two scores or SIDs: register differences and verification level. audible: true rates how much of comparePath sounds different from the original in inputPath, and where (level T0: registers only, faster). | `comparePath` | `sidsource`, `inputPath`, `song`, `durationSeconds`, `level`, `ladder`, `audible` | ✅ | ✅ | ✅ |
| `compile` | Compile a score to PRG, SID or game files, without playing. | — | `sidsource`, `inputPath`, `output`, `outputPath`, `outputDir`, `overwrite`, `loop`, `song`, `origin`, `dataOrigin`, `zeroPage`, `symbols`, `assembler`, `relocation`, `maxCycles`, `forDevice` | ✅ | ✅ | ✅ |
| `complete` | Extend a score by action: continue (bars), harmonise (voice, target), accompany (bass, drums), fill-section (section). Supports verification. | `action` | `sidsource`, `inputPath`, `outputPath`, `overwrite`, `includeScore`, `bars`, `voice`, `target`, `bass`, `drums`, `section`, `after`, `at`, `seed`, `harmony`, `instrument`, `verify` | ✅ | ✅ | ✅ |
| `compose` | Compose a new score with form and harmony, without playing. | — | `style="chiptune"`, `profile`, `seed`, `system`, `root`, `cycleBudget`, `outputPath`, `overwrite`, `includeScore` | ✅ | ✅ | ✅ |
| `convert` | Convert music formats. Supports verification. | — | `sidsource`, `inputPath`, `to`, `from`, `outputPath`, `overwrite`, `strict`, `verify`, `song`, `voices`, `sids`, `grid`, `system`, `model`, `durationSeconds`, `includeScore`, `driverPath` | ✅ | ✅ | ✅ |
| `extract_instruments` | Save the instruments of a score or SID as an importable library. | — | `sidsource`, `inputPath`, `from`, `song`, `durationSeconds`, `name`, `licence`, `author`, `outputPath`, `overwrite`, `includeScore` | ✅ | ✅ | ✅ |
| `format` | Write a score in canonical form. | — | `sidsource`, `inputPath`, `outputPath`, `overwrite`, `includeScore` | ✅ | ✅ | ✅ |
| `formats` | List conversion formats. | — | `from` | ✅ | ✅ | ✅ |
| `inspect` | Detect and describe a music file. | — | `sidsource`, `inputPath`, `from` | ✅ | ✅ | ✅ |
| `lint` | List a score's musical and hardware problems. | — | `sidsource`, `inputPath`, `loop` | ✅ | ✅ | ✅ |
| `preserve` | Preservation bundle by action: create (default; from a SID, into outputDir) or verify (read-only; inputPath: the bundle folder). | `inputPath` | `action`, `outputDir`, `overwrite`, `song`, `durationSeconds`, `level`, `ladder`, `stilPath`, `hvscPath`, `hvscDir`, `includeOriginal`, `rightsPermitted` | ✅ | ✅ | ✅ |
| `reconstruct` | Experimental: approximate score from a SID file or register trace, with a verdict. audible: true aims at the sound instead of the exact register writes and also recovers samples; slower. | `inputPath` | `outputPath`, `overwrite`, `includeScore`, `song`, `durationSeconds`, `from`, `system`, `audible` | ✅ | ✅ | ✅ |
| `render` | Render WAV by action: mix (default), stems (not SID), solo or mute (voice). | — | `sidsource`, `inputPath`, `action`, `voice`, `from`, `song`, `durationSeconds`, `model`, `outputPath`, `outputDir`, `overwrite` | ✅ | ✅ | ✅ |
| `retarget` | Adapt a score to a clock, SID model, SID count or budget. | — | `sidsource`, `inputPath`, `outputPath`, `overwrite`, `includeScore`, `system`, `model`, `sids`, `budgetCycles`, `budgetBytes`, `allowChanges`, `forDevice` | ✅ | ✅ | ✅ |
| `sample_render` | Render a SIDSOURCE sample to WAV. | — | `definition`, `rate=4000`, `outputDir` | ✅ | ✅ | ✅ |
| `sid_edit` | Edit a copy by action: header (fields: name, author, released, clock, sidModel, startSong, ...) or songlength (durations "3:05 0:41" into a Songlengths database). | `inputPath`, `action` | `fields`, `durations`, `songlengthsPath`, `hvscDir`, `hvscPath`, `outputPath`, `overwrite` | ✅ | ✅ | ✅ |
| `sid_info` | SID header, song lengths, STIL notes and player. | `inputPath` | `songlengthsPath`, `stilPath`, `hvscDir`, `hvscPath`, `sidIdPath` | ✅ | ✅ | ✅ |
| `transform` | Edit a score by action: transpose (semitones), set_tempo (bpm), scale_tempo (factor), restructure (order), quantise (grid), humanise (seed, maxShift), substitute_instrument (from, to). | `action` | `sidsource`, `inputPath`, `outputPath`, `overwrite`, `includeScore`, `semitones`, `bpm`, `factor`, `order`, `grid`, `seed`, `maxShift`, `from`, `to`, `scope` | ✅ | ✅ | ✅ |
| `validate` | Check a score. | — | `sidsource`, `inputPath` | ✅ | ✅ | ✅ |

#### c64_sound

Play supported music files (op play, host file in inputPath). SID control, sound effects, presets, audio capture and analysis. Scores: c64_sidsource.

| Operation | Description | Required Inputs | Optional Inputs | C64U | U2 | VICE |
| --- | --- | --- | --- | --- | --- | --- |
| `analyze` | Check SID audio or a host WAV (musical structure: analyze_music). | — | `wavPath`, `request="analyze the SID output"`, `durationSeconds`, `expectedSidSource`, `interface`, `channelMode`, `sampleRate` | ✅ | ✅ | ✅ |
| `audition_sfx` | Play one game sound effect once; reports start and sfx cycles. | — | `sfxPreset`, `sidsource`, `inputPath`, `effect`, `voice`, `includeScore` | ✅ | ✅ | ✅ |
| `capture_samples` | Capture Ultimate stereo PCM. | — | `count=256`, `encoding="base64"`, `exact`, `interface`, `channelMode`, `sampleRate` | ✅ |  |  |
| `compile_play` | Compile and optionally play SIDSOURCE. | — | `configure`, `sidsource`, `cpg`, `format`, `output="prg"`, `dryRun=false`, `outputPath`, `overwrite=false` | ✅ | ✅ | ✅ |
| `convert_sample` | WAV to sampler PCM. Offline. | `inputPath`, `outputDir`, `name` | `overwrite`, `sampleRate`, `bits`, `channels`, `reuOffset`, `platform` | ✅ | ✅ | ✅ |
| `generate` | Compose and play a seeded SIDSOURCE PRG (replaces the program in memory). | — | `includeScore`, `configure`, `root="C4"`, `system`, `style="chiptune"`, `seed=65` | ✅ | ✅ | ✅ |
| `note_off` | Release a SID voice. | `voice` | — | ✅ | ✅ | ✅ |
| `note_on` | Start a SID voice. | — | `voice=1`, `note`, `frequencyHz`, `system`, `waveform="pulse"`, `pulseWidth=2048`, `attack=1`, `decay=1`, `sustain=15`, `release=3` | ✅ | ✅ | ✅ |
| `pipeline` | Compile, play and analyze SIDSOURCE. Supports verification. | — | `configure`, `sidsource`, `cpg`, `output="prg"`, `waitBeforeCaptureMs=500`, `analysisDurationSeconds=3`, `expectedSidSource`, `verifySilenceBefore=false`, `verifySilenceAfter=false`, `silenceDurationSeconds=1.5`, `silenceRmsThreshold=0.02`, `postSilenceWaitMs=200`, `silenceWaitMs=150` | ✅ | ✅ | ✅ |
| `play` | Play any music file (SIDSource, SID, MIDI, MOD, tracker and notation formats, PRG): converts, runs, reports losses. | — | `sidsource`, `inputPath`, `from`, `song`, `voices`, `sids`, `grid`, `system`, `durationSeconds`, `configure`, `outputDir` | ✅ | ✅ | ✅ |
| `play_mod_file` | Play an Ultimate MOD file. | `path` | — | ✅ | ✅ |  |
| `play_preset` | Compile and play a built-in SID preset. Supports verification. | — | `includeScore`, `configure`, `preset="chiptune_drive"`, `platforms`, `verify=false`, `analysisDurationSeconds=4`, `waitBeforeCaptureMs=400`, `restoreActiveBackend=true` | ✅ | ✅ | ✅ |
| `play_sid_file` | Play an Ultimate SID file. | `path` | `songnr` | ✅ | ✅ |  |
| `record_analyze` | Record and analyze the sound: Ultimate stream, VICE itself, host microphone on u2. | `durationSeconds` | `outputPath`, `overwrite=false`, `expectedSidSource`, `interface`, `channelMode`, `sampleRate` | ✅ | ✅ | ✅ |
| `reset` | Reset SID registers. | — | `hard=false` | ✅ | ✅ | ✅ |
| `set_volume` | Set SID volume ($D418). | `volume` | `filterMode` | ✅ | ✅ | ✅ |
| `silence_all` | Silence all SID voices. Supports verification. | — | `verify=false` | ✅ | ✅ | ✅ |

#### c64_stream

Grouped entry point for starting and stopping Ultimate streaming sessions.

| Operation | Description | Required Inputs | Optional Inputs | C64U | U2 | VICE |
| --- | --- | --- | --- | --- | --- | --- |
| `start` | Start an Ultimate streaming session. The device sends an unencrypted UDP stream to the target (IPv4 address or hostname, optional :port). | `stream`, `target` | `interface`, `channelMode`, `sampleRate`, `frameInterval`, `palette` | ✅ |  |  |
| `status` | Whether a video stream runs on the Stream VIC to group (listens only; newest packet older than 200 ms = stopped), and every stream the device sends, where the firmware lists them. | — | `listenMs=500` | ✅ |  |  |
| `stop` | Stop an active Ultimate streaming session. | `stream` | `interface`, `target` | ✅ |  |  |

#### c64_system

Power, reset, pause, and background tasks. Ultimate menu: toggle it, or read the visible menu's characters and colours (needs firmware support) on C64U/U64 or U2.

| Operation | Description | Required Inputs | Optional Inputs | C64U | U2 | VICE |
| --- | --- | --- | --- | --- | --- | --- |
| `delete_task` | Delete a finished task and its artifacts; stop running tasks first. | `name` | — | ✅ | ✅ | ✅ |
| `list_tasks` | List background tasks with status. | — | — | ✅ | ✅ | ✅ |
| `menu` | Toggle the Ultimate menu button. | — | — | ✅ | ✅ |  |
| `pause` | Pause the machine until resumed. | — | — | ✅ | ✅ | ✅ |
| `performance_report` | Summarize diagnostics spans and tool latencies of the current or latest session. | — | `scope="current"`, `includeTimeline=true`, `maxEntries=25` | ✅ | ✅ | ✅ |
| `power_cycle` | Return to a fresh state. C64U and Elite II use the Tool Menu (machine:menu_screen); Elite MK1 has no Power Cycle item; U2 reboots via REST. | — | `waitForReady=false`, `readyTimeoutMs=15000` | ✅ | ✅ | ✅ |
| `poweroff` | Shut down C64U/U64 or quit VICE; not U2. Restart by power button or outlet; outlet power starts it only if "Power On After Power Loss" is On, not Last State (U64-II builds; default Off). | — | — | ✅ |  | ✅ |
| `read_menu_screen` | Read the active Ultimate menu's raw character and colour matrix through machine:menu_screen (needs firmware support; U64/U2 3.15+). | — | — | ✅ | ✅ |  |
| `reboot` | Trigger a firmware reboot to recover from faults. | — | `waitForReady=false`, `readyTimeoutMs=15000` | ✅ | ✅ | ✅ |
| `reset` | Issue a soft reset without cutting power. | — | `waitForReady=false`, `readyTimeoutMs=15000` | ✅ | ✅ | ✅ |
| `resume` | Resume CPU execution after a pause. | — | — | ✅ | ✅ | ✅ |
| `start_task` | Start a named interval or one-shot task. | `name`, `operation` | `arguments={}`, `intervalMs=1000`, `maxIterations` | ✅ | ✅ | ✅ |
| `stop_all_tasks` | Stop all running tasks and persist state. | — | — | ✅ | ✅ | ✅ |
| `stop_task` | Stop a background task. | `name` | — | ✅ | ✅ | ✅ |
| `task_result` | Status and result of a task. | `name` | `waitMs=0` | ✅ | ✅ | ✅ |

#### c64_test

Test scenarios; mode: auto|exact|tolerance.

| Operation | Description | Required Inputs | Optional Inputs | C64U | U2 | VICE |
| --- | --- | --- | --- | --- | --- | --- |
| `fuzz` | Automated playtest | `program`, `frameClock`, `seed`, `runs`, `framesPerRun`, `stateHash`, `softlockFrames`, `outputDir` | `snapshot`, `policy`, `maxFailures`, `frameTimeoutMs` |  |  | ✅ |
| `matrix` | Scenario across machine configurations | `scenarioPath`, `program`, `frameClock`, `maxFrames`, `axes` | `diffEvery`, `mode` |  |  | ✅ |
| `record` | Record joystick input | `program`, `frameClock`, `frames`, `outputPath` | `overwrite`, `timeline` |  |  | ✅ |
| `replay` | Replay a recorded timeline | `program`, `frameClock`, `timelinePath`, `maxFrames` | `verbose` | ✅ |  | ✅ |
| `run_scenario` | Frame-synced test | `program`, `frameClock`, `maxFrames` | `snapshot`, `timeline`, `timelinePath`, `mode`, `server`, `hardReset`, `verbose`, `machine` | ✅ |  | ✅ |
| `unit` | Headless subroutine test | `entry`, `cases` | `source`, `path`, `prgPath`, `symbolsFile`, `defaultMaxCycles` | ✅ | ✅ | ✅ |

#### c64_vice

VICE resources, snapshots.

| Operation | Description | Required Inputs | Optional Inputs | C64U | U2 | VICE |
| --- | --- | --- | --- | --- | --- | --- |
| `resource_get` | Read a VICE configuration resource (safe prefixes only). | `name` | — |  |  | ✅ |
| `resource_set` | Write a VICE configuration resource (safe prefixes only). | `name`, `value` | — |  |  | ✅ |
| `snapshot_restore` | Restore snapshot. | `path` | — |  |  | ✅ |
| `snapshot_save` | Save snapshot. | `path` | — |  |  | ✅ |
| `version` | VICE version. | — | — |  |  | ✅ |

### Resources

| Name | Summary |
| --- | --- |
| `c64://platform/status` | Active backend, configured backends, access mode and what the active backend does not support. |
| `c64://guide/index` | Explains how to approach each knowledge bundle and when to consult it. |
| [`c64://guide/bootstrap`](data/context/bootstrap.md) | Step-by-step rules for safe automation, verification, and rollback on the C64. |
| [`c64://guide/fast-paths`](data/context/fast-paths.md) | Condensed routing guide for one-call demos, backend switching, and when to prefer orchestration over manual tool composition. |
| [`c64://gamedev/index`](data/gamedev/index.md) | Target decision, reading plan by game type, resource table with sizes, and the c64bridge dev loop for games. |
| [`c64://gamedev/architecture`](data/gamedev/architecture.md) | Frame-synchronous loop, state machine, frame and cycle budgets, memory-map templates for stock and REU-streaming games. |
| [`c64://gamedev/techniques`](data/gamedev/techniques.md) | Compact 6502 recipes for the techniques most C64 games need, each with reference projects to study. |
| [`c64://gamedev/toolchain`](data/gamedev/toolchain.md) | Assembler and compiler choice, Makefile build, Exomizer packing, VICE and hardware test loop, .cfg and REU image for modern releases. |
| [`c64://gamedev/references`](data/gamedev/references.md) | Modern Ultimate projects and classic C64 games mapped to techniques, with licence cautions for reuse. |
| [`c64://gamedev/tools`](data/gamedev/tools.md) | One default tool or library per job with facts (licence, tests, last release), the case for each alternative, and licence cautions. |
| [`c64://gamedev/crash-record`](data/gamedev/crash-record.md) | Layout of the crash_record block, BRK, NMI and watchdog handlers, how c64_debug diagnose decodes it, and an assembler fixture. |
| [`c64://gamedev/test-hook`](data/gamedev/test-hook.md) | Labels th_frame, th_mode, th_tape, th_halt, th_joy, th_poll; 3-byte tape runs; the portable-subset include. |
| [`c64://gamedev/workflow`](data/gamedev/workflow.md) | Calls and arguments to debug, measure, test, lint, add sound and set up a device for a game. |
| [`c64://gamedev/exemplar`](examples/starfall/README.md) | Starfall, a single-screen shooter: design, memory map, raster plan with measured headroom, scenarios; its files are c64://gamedev/exemplar/<path>. |
| [`c64://gamedev/genres`](data/gamedev/genres.md) | Two tracks per genre (modern Ultimate default, stock C64), 1 MHz timing that turbo keeps, budget terms with formulas, and a router to the genre sections. |
| [`c64://gamedev/genres-action`](data/gamedev/genres-action.md) | Per-genre design of real-time sprite and scroll games with sourced reference games and PAL cycle budgets. |
| [`c64://gamedev/genres-world`](data/gamedev/genres-world.md) | Per-genre design of data-heavy, turn-based, 3D and multiplayer games with sourced reference games and PAL cycle budgets. |
| [`c64://ultimate/hardware`](data/ultimate/hardware.md) | Turbo, SID layout, video and palette, REU/UCI presence, model detection and config settings, with fallbacks for stock machines. |
| [`c64://ultimate/leds`](data/ultimate/leds.md) | LED registers $D300 and $D200, key-to-LED and case light maps, firmware modes. |
| [`c64://ultimate/uci`](data/ultimate/uci.md) | UCI register protocol, command targets, file and REU loading, network, palette, safe use and detection. |
| [`c64://ultimate/reu`](data/ultimate/reu.md) | REU registers, tested level-load and detection routines, DMA behaviour, enabling and preloading an image, streaming levels, graphics and samples. |
| [`c64://ultimate/upic`](data/ultimate/upic.md) | Cycle-exact border-colour technique for 384x256 16-colour graphics, framebuffer, palette use and limits. |
| [`c64://ultimate/multisid`](data/ultimate/multisid.md) | Verified control recipe per owner configuration (8 SIDs, or 10 with a chip in each socket), address map, range split and mirroring, mixer and pan, UCI LOAD_CONFIG setup and restore, ENV3 detection, sound differences. |
| [`c64://ultimate/networking`](data/ultimate/networking.md) | Network paths at a glance with measured latency and throughput, UCI socket limits, port 64 frame format, modem emulation, and recipes for peer-to-peer, relay and host-fed programs. |
| [`c64://ultimate/streaming`](data/ultimate/streaming.md) | Ultimate Audio sampler data format and rates, ring buffer fed by LOAD_REU, picture file layout for Upic, animation file rules, per-frame scheduling of UCI commands. |
| [`c64://ultimate/converters`](data/ultimate/converters.md) | Arguments, accepted inputs and byte layouts of the sample, Upic picture and LED converters. |
| [`c64://ultimate/testserver`](data/ultimate/testserver.md) | Server argument of c64_test run_scenario, its line protocol and the request log. |
| [`c64://ultimate/bench`](data/ultimate/bench/README.md) | Benchmark programs, result block layout, decoding formulas and a step-by-step rerun recipe using only c64bridge tools. |
| [`c64://vice/binary-monitor-spec`](data/vice/vice-binary-monitor-spec.md) | Transport framing, single-client constraints, command semantics, and monitor side effects that shape all VICE-backed operations. |
| [`c64://basic/spec`](data/basic/basic-spec.md) | Token definitions, syntax rules, and device I/O guidance for BASIC v2. |
| [`c64://basic/pitfalls`](data/basic/basic-pitfalls.md) | Quickref covering quotation handling, line length, tokenization, variable names, and other BASIC traps. |
| [`c64://assembly/6510-spec`](data/assembly/assembly-spec.md) | Official opcode matrix, addressing modes, and zero-page strategy for the 6510 CPU. |
| [`c64://assembly/recipes`](data/assembly/recipes.md) | Tested routines for tools and text adventures: text input and output, memory and strings. |
| [`c64://sound/sid/spec`](data/sound/sid-spec.md) | Register map, waveform behaviour, and ADSR envelopes for expressive SID playback. |
| [`c64://sound/jobs`](data/sound/music-jobs.md) | One section for each job; read only that one. |
| [`c64://sound/sidsource/quick`](data/sound/sidsource-quick.md) | Rules, pattern syntax, instruments, form and a skeleton score in one page. |
| [`c64://sound/sidsource/spec`](data/sound/sidsource.md) | Every field, range, default and error of the SIDSOURCE format, for details the quick card does not cover. |
| [`c64://sound/examples`](data/sound/examples/) | Music presets with annotated SIDSOURCE scores. |
| [`c64://sound/examples/chiptune_drive`](data/sound/examples/chiptune_drive.yaml) | Chip arpeggios, gliding pulse lead and drum break |
| [`c64://sound/examples/ambient_filter`](data/sound/examples/ambient_filter.yaml) | Slow pads, filtered bass and ring modulated bells |
| [`c64://sound/examples/funk_bass`](data/sound/examples/funk_bass.yaml) | Syncopated filter bass, chord chops and sync accents |
| [`c64://sound/examples/acid_line`](data/sound/examples/acid_line.yaml) | Acid bass, resonance accents and slides over a four-on-the-floor kick |
| [`c64://sound/examples/arp_ballad`](data/sound/examples/arp_ballad.yaml) | Minor ballad with chord arpeggios and a connected PWM lead |
| [`c64://sound/examples/drum_and_bass`](data/sound/examples/drum_and_bass.yaml) | Breakbeats and a pair of detuned Reese bass oscillators |
| [`c64://sound/examples/digi_groove`](data/sound/examples/digi_groove.yaml) | CIA2 volume digis with syncopated synth bass and arpeggios |
| [`c64://sound/examples/metal_sync`](data/sound/examples/metal_sync.yaml) | Hard sync, ring modulation, double kick and power chords |
| [`c64://sound/examples/stereo_echo`](data/sound/examples/stereo_echo.yaml) | Two SIDs with stereo echo, ping-pong arpeggios and unison pads |
| [`c64://sound/examples/chamber_waltz`](data/sound/examples/chamber_waltz.yaml) | Three independent voices in 3/4 with no percussion |
| [`c64://sound/examples/title_fanfare`](data/sound/examples/title_fanfare.yaml) | Short filtered brass fanfare with timpani and a held cadence |
| [`c64://sound/examples/ultisid_orchestra`](data/sound/examples/ultisid_orchestra.yaml) | Eight SIDs with divided strings, twin echo leads, arps and a drum kit |
| [`c64://sound/examples/game_songs`](data/sound/examples/game_songs.yaml) | Songs: a title tune, an in-game loop and a game-over jingle that share one player |
| [`c64://sound/examples/wall_of_sid`](data/sound/examples/wall_of_sid.yaml) | Nine SIDs and a gradual build to a 27-voice finale |
| [`c64://sound/examples/fuer_elise`](data/sound/examples/fuer_elise.yaml) | Three-voice arrangement of Beethoven’s Bagatelle |
| [`c64://sound/sid/file-format`](data/sound/sid-file-structure.md) | Explains PSID/RSID headers, metadata blocks, and compatibility notes for imported music. |
| [`c64://sound/sid/best-practices`](data/sound/sid-programming-best-practices.md) | Captures proven waveforms, ADSR presets, phrasing, and verification workflow for pleasant SID music. |
| [`c64://graphics/vic/spec`](data/graphics/vic-spec.md) | Covers raster timing, sprite control, colour RAM, and bitmap modes on the VIC-II. |
| [`c64://graphics/drawing`](data/graphics/drawing.md) | Input formats, limits and results of the c64_graphics operations that turn drawings and pictures into C64 data. |
| [`c64://graphics/character-set`](data/graphics/character-set.csv) | Character code table mapping PETSCII codes to screen codes, glyphs, and keyboard input. |
| [`c64://graphics/petscii/style-guide`](data/graphics/petscii-style-guide.md) | Documents colour palette, readability presets, dithering patterns, and best practices for creating artistic and readable PETSCII displays. |
| [`c64://graphics/sprite-charset/best-practices`](data/graphics/sprite-charset-best-practices.md) | Documents sprite and charset workflows, memory layout, VIC-II configuration, common pitfalls, and proven techniques for hardware-accelerated graphics. |
| [`c64://memory/map`](data/memory/memory-map.md) | Page-by-page breakdown of the 64 KB address space with hardware, ROM, and RAM regions. |
| [`c64://memory/zero-page-and-workspace`](data/memory/low-memory-map.md) | Documents zero-page variables, BASIC pointers, and KERNAL workspace addresses. |
| [`c64://basic/rom-routines`](data/basic/rom-routines.md) | Maps BASIC ROM landmarks, reusable interpreter routines, numeric helpers, string helpers, and C64-specific BASIC continuation entries. |
| [`c64://basic/api`](data/api/basic-api-spec.md) | Entry address, registers in and out, and side effects of the BASIC ROM routines and the tokens. |
| [`c64://kernal/rom-routines`](data/kernal/rom-routines.md) | Maps KERNAL ROM vectors, jump table entries, internal routines, serial/tape/screen services, and reset handlers. |
| [`c64://kernal/api`](data/api/kernal-api-spec.md) | Call contract of the jump table: address, registers in and out, preconditions and error return. |
| [`c64://io/spec`](data/io/io-spec.md) | Covers VIC-II, SID, CIA, and system control registers with address ranges and usage notes. |
| [`c64://io/cia/spec`](data/io/cia-spec.md) | Details CIA 1/2 registers, timers, interrupts, and keyboard matrix layout. |
| [`c64://drive/spec`](data/drive/drive-spec.md) | Code for file access with its error checks, then the DOS commands, error codes and disk layout of the 1541, 1571 and 1581. |
| [`c64://printer/spec`](data/printer/printer-spec.md) | Covers device setup, control codes, and Ultimate 64 integration for printers. |
| [`c64://printer/commodore/text`](data/printer/printer-commodore.md) | Character sets, control codes, and formatting for Commodore MPS text output. |
| [`c64://printer/commodore/bitmap`](data/printer/printer-commodore-bitmap.md) | Details bitmap modes, graphics commands, and data layout for MPS bitmap printing. |
| [`c64://printer/epson/text`](data/printer/printer-epson.md) | Lists ESC/P control codes and formatting advice for Epson FX text output. |
| [`c64://printer/epson/bitmap`](data/printer/printer-epson-bitmap.md) | Explains bit-image modes, density options, and data packing for Epson bitmap jobs. |
| [`c64://printer/prompt-guide`](data/printer/printer-prompts.md) | Reusable prompt templates that drive complex printer jobs through the MCP server. |

### Skills

Served as `c64://skills/<name>` and through the MCP Skills extension: [assembly-program](.github/skills/assembly-program/SKILL.md) · [basic-program](.github/skills/basic-program/SKILL.md) · [cross-platform-demo](.github/skills/cross-platform-demo/SKILL.md) · [drive-manager](.github/skills/drive-manager/SKILL.md) · [game-development](.github/skills/game-development/SKILL.md) · [graphics-demo](.github/skills/graphics-demo/SKILL.md) · [hello-world](.github/skills/hello-world/SKILL.md) · [memory-debug](.github/skills/memory-debug/SKILL.md) · [printer-job](.github/skills/printer-job/SKILL.md) · [sid-music](.github/skills/sid-music/SKILL.md) · [software-launch](.github/skills/software-launch/SKILL.md) · [stream-control](.github/skills/stream-control/SKILL.md) · [system-control](.github/skills/system-control/SKILL.md).

### Prompts

| Name | Description |
| --- | --- |
| [`assembly-program`](.github/skills/assembly-program/SKILL.md) | Route requests for a routine, tool, disk utility, demo, network client, cartridge or C program to the assembly skill. |
| [`basic-program`](.github/skills/basic-program/SKILL.md) | Route bespoke Commodore BASIC v2 requests to the canonical BASIC skill. |
| [`cross-platform-demo`](.github/skills/cross-platform-demo/SKILL.md) | Route quick visible demo requests to the cross-platform demo skill. |
| [`drive-manager`](.github/skills/drive-manager/SKILL.md) | Route disk-image and drive-state requests to the canonical drive skill. |
| [`game-development`](.github/skills/game-development/SKILL.md) | Route requests to write, port or extend a C64 game to the game development skill and the c64://gamedev/index reading plan. |
| [`graphics-demo`](.github/skills/graphics-demo/SKILL.md) | Route graphics requests to the canonical graphics skill. |
| [`hello-world`](.github/skills/hello-world/SKILL.md) | Route ultra-fast hello-world and smoke-test requests to the canonical greeting skill. |
| [`memory-debug`](.github/skills/memory-debug/SKILL.md) | Route reversible memory inspection or patching work to the canonical memory skill. |
| [`preset-music-demo`](.github/skills/sid-music/SKILL.md) | Route quick recognizable tune requests to the SID music skill. |
| [`printer-job`](.github/skills/printer-job/SKILL.md) | Route printer work to the canonical printer skill. |
| [`sid-music`](.github/skills/sid-music/SKILL.md) | Route SID playback and composition work to the canonical SID skill. |

<!-- AUTO-GENERATED:MCP-DOCS-END -->
