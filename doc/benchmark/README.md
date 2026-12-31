# Benchmark: with and without C64 Bridge

## Summary

<!-- AUTO-GENERATED:BENCHMARK-SUMMARY-START -->

> **Interim results of a development version, one run per task and side. The Opus series was stopped after three tasks because a fault in C64 Bridge was found and fixed; both of its picture runs ended at the time limit of 40 minutes. A new series on the repaired version will replace these figures.** <!-- A:TOOL-999 -->

Over all compared models and tasks, an agent with C64 Bridge used 1.3x more tokens and 1.5x less time for the same task. <!-- A:TOOL-999 -->
It solved 9 of 12 runs with C64 Bridge and 8 of 12 without. <!-- A:TOOL-999 -->
24 runs, 1 per task and side, 2026-12-31, C64 Bridge 1.11.0 (commit 9a7a72db), Claude models in Claude Code, GPT models in Codex CLI. <!-- A:TOOL-999 -->
0 of these runs were taken over from an earlier series. <!-- A:TOOL-999 -->

No advantage or a disadvantage:

- GPT-6 Luna: trainer (1.2x more tokens, 1.1x more time); find-faults (1.4x more tokens, 1.1x more time); speed-up (3.5x more tokens, 1.4x more time); raster (2.1x more tokens, 1.3x more time); hardware-config (2.4x more tokens); disk-tool (10.7x more tokens, 1.8x more time) <!-- A:TOOL-999 -->
- Opus 5.6: picture (2.2x more tokens, the same time); song (1.1x more tokens, the same time) <!-- A:TOOL-999 -->

<!-- AUTO-GENERATED:BENCHMARK-SUMMARY-END -->

## Tasks

| Task | What the agent has to do |
| --- | --- |
| greeting | Print one line of text and return to BASIC. It is trivial and shows where the fixed cost of the server is not repaid. |
| picture | Show a given picture on the C64 as closely as the machine can. |
| song | Compose and deliver a piece of SID music with given tempo, key, voices and length. |
| trainer | Find the lives counter in a game without source and make a version with unlimited lives. |
| find-faults | Find and repair three faults in the source of a game. |
| speed-up | Make a slow routine faster by a stated factor. |
| raster | Write a demo with raster-stable colour zones, a scroller and music. |
| hardware-config | Change settings of an Ultimate 64 (a mock device) through its REST API, run a program and restore the settings. |
| disk-tool | Write a disk utility with file input, output and error handling. |

## The two sides

The model, the task text, the effort level (high) and the computer are the same. Each run is a fresh headless process of the agent, Claude Code for the Claude models and Codex CLI for the GPT models, and neither side is told that there is another one. <!-- A:TOOL-999b -->

- **Without C64 Bridge:** a shell, Python and Node.js, VICE with its text and binary monitor, 64tass, petcat, c1541 and the VICE and 64tass manuals. The agent may write its own scripts. <!-- A:TOOL-999b -->
- **With C64 Bridge:** all of the above, and the C64 Bridge MCP server. <!-- A:TOOL-999b -->

## Isolation

Every run lives in a sandbox (bubblewrap) with its own network namespace, an empty home folder and only the listed folders. The only way out is a proxy to the model API. <!-- A:TOOL-999b -->
Each run is limited to 2 processors and 8 GB of memory, and each task has its own limits of time and turns. <!-- A:TOOL-999b -->
`benchmark/prove.py` checks the isolation of both sides without a model call, including that the side without C64 Bridge finds no file of it. <!-- A:TOOL-999b -->

## How a run is judged

A checker that the agent cannot see runs the delivered files in VICE after the run has ended and tests their behaviour: screen, memory, frames and sound registers, or the requests to the mock device. The agent's own report does not count. <!-- A:TOOL-999b -->
"Solved" is the checker's verdict. A run that ended with an API error or a usage limit says nothing about either side; it is not counted and is repeated. <!-- A:TOOL-999b -->

## Limits

- There are few runs per task and side, so a single figure can move a lot when a run is repeated.
- Two agents (Claude Code and Codex CLI) and their models only. Other agents and models may behave differently.
- Tokens are the sum of input, cached input and output, as each agent reports them. The two agents count and cache differently, so compare the two sides of one model, not two models.
- Other work ran on the computer at the same time, so times are rough.
- The author of C64 Bridge wrote the tasks and the checkers.
- The tasks trainer, find-faults, raster and speed-up were seen during the development of C64 Bridge. After a first run of picture and song, the picture converter was rewritten and sound recording was added for VICE, both for any picture and any program; all runs shown here were made after that. hardware-config and disk-tool were not used for development.
- Both sides of a pair started at the same moment, so that they met the same load on the computer.

## Repeat it

The harness is in [`benchmark/`](../../benchmark/README.md). The tasks speed-up and disk-tool are not published, so only the other seven can be repeated.

The figures on this page, in the README and on the project page come from [`results.json`](results.json). `node scripts/benchmark-report.mjs --import <results>.jsonl ...` replaces that file and rewrites them. <!-- A:TOOL-999 -->

## Results

<!-- AUTO-GENERATED:BENCHMARK-TABLES-START -->

### Per task

Medians. "Factor" is without divided by with, written as what C64 Bridge needed. <!-- A:TOOL-999 -->

| Model | Task | Solved with | Solved without | Tokens with | Tokens without | Factor | Time with | Time without | Factor |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| GPT-6 Luna | greeting | 1/1 | 1/1 | 242k | 383k | 1.6x fewer | 54 s | 2.3 min | 2.6x less |
| GPT-6 Luna | picture | 1/1 | 0/1 | 518k | 1.8M | 3.4x fewer | 62 s | 7.7 min | 7.5x less |
| GPT-6 Luna | song | 0/1 | 0/1 | 542k | 2.3M | 4.3x fewer | 4.4 min | 14.3 min | 3.3x less |
| GPT-6 Luna | trainer | 1/1 | 1/1 | 784k | 641k | 1.2x more | 4.9 min | 4.3 min | 1.1x more |
| GPT-6 Luna | find-faults | 1/1 | 1/1 | 270k | 196k | 1.4x more | 74 s | 66 s | 1.1x more |
| GPT-6 Luna | speed-up | 1/1 | 1/1 | 1.1M | 302k | 3.5x more | 5.8 min | 4.1 min | 1.4x more |
| GPT-6 Luna | raster | 0/1 | 0/1 | 1.5M | 750k | 2.1x more | 8.3 min | 6.4 min | 1.3x more |
| GPT-6 Luna | hardware-config | 1/1 | 1/1 | 246k | 104k | 2.4x more | 41 s | 45 s | 1.1x less |
| GPT-6 Luna | disk-tool | 0/1 | 0/1 | 1.1M | 104k | 10.7x more | 4.6 min | 2.6 min | 1.8x more |
| Opus 5.6 | picture | 1/1 | 1/1 | 3.8M | 1.7M | 2.2x more | 40.0 min | 40.0 min | the same |
| Opus 5.6 | song | 1/1 | 1/1 | 998k | 897k | 1.1x more | 16.0 min | 16.0 min | the same |
| Opus 5.6 | trainer | 1/1 | 1/1 | 248k | 308k | 1.2x fewer | 2.3 min | 14.1 min | 6.0x less |

### Every run

All valid runs, also those of tasks that do not yet have both sides. Cost is what Claude Code reports; Codex reports none. "Defects" are quality defects that the hidden checker found in a delivery. <!-- A:TOOL-999 -->

| Model | Task | Side | Run | Solved | Defects | Tokens | Seconds | Turns | Tool calls | USD | Date | Earlier series |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| GPT-6 Luna | greeting | with | 1 | yes | 0 | 241,936 | 54 | 12 | 8 |  | 2026-12-31 |  |
| GPT-6 Luna | greeting | without | 1 | yes | 0 | 383,474 | 140 | 22 | 15 |  | 2026-12-31 |  |
| GPT-6 Luna | picture | with | 1 | yes | 0 | 517,930 | 62 | 13 | 10 |  | 2026-12-31 |  |
| GPT-6 Luna | picture | without | 1 | no | 0 | 1,767,116 | 465 | 48 | 44 |  | 2026-12-31 |  |
| GPT-6 Luna | song | with | 1 | no | 0 | 542,473 | 263 | 19 | 15 |  | 2026-12-31 |  |
| GPT-6 Luna | song | without | 1 | no | 0 | 2,338,004 | 860 | 63 | 45 |  | 2026-12-31 |  |
| GPT-6 Luna | trainer | with | 1 | yes | 0 | 784,112 | 294 | 23 | 18 |  | 2026-12-31 |  |
| GPT-6 Luna | trainer | without | 1 | yes | 0 | 640,630 | 259 | 28 | 26 |  | 2026-12-31 |  |
| GPT-6 Luna | find-faults | with | 1 | yes | 0 | 269,878 | 74 | 10 | 8 |  | 2026-12-31 |  |
| GPT-6 Luna | find-faults | without | 1 | yes | 0 | 196,497 | 66 | 11 | 10 |  | 2026-12-31 |  |
| GPT-6 Luna | speed-up | with | 1 | yes | 0 | 1,057,138 | 346 | 31 | 23 |  | 2026-12-31 |  |
| GPT-6 Luna | speed-up | without | 1 | yes | 0 | 302,203 | 244 | 15 | 14 |  | 2026-12-31 |  |
| GPT-6 Luna | raster | with | 1 | no | 2 | 1,540,784 | 498 | 40 | 36 |  | 2026-12-31 |  |
| GPT-6 Luna | raster | without | 1 | no | 2 | 749,698 | 385 | 30 | 21 |  | 2026-12-31 |  |
| GPT-6 Luna | hardware-config | with | 1 | yes | 0 | 245,987 | 41 | 12 | 10 |  | 2026-12-31 |  |
| GPT-6 Luna | hardware-config | without | 1 | yes | 0 | 103,958 | 45 | 7 | 6 |  | 2026-12-31 |  |
| GPT-6 Luna | disk-tool | with | 1 | no | 1 | 1,103,506 | 278 | 30 | 29 |  | 2026-12-31 |  |
| GPT-6 Luna | disk-tool | without | 1 | no | 0 | 103,585 | 153 | 8 | 9 |  | 2026-12-31 |  |
| Opus 5.6 | picture | with | 1 | yes | 0 | 3,846,675 | 2400 | 39 | 57 |  | 2026-12-31 |  |
| Opus 5.6 | picture | without | 1 | yes | 0 | 1,749,963 | 2400 | 24 | 35 |  | 2026-12-31 |  |
| Opus 5.6 | song | with | 1 | yes | 0 | 997,828 | 961 | 26 | 25 | 1.46 | 2026-12-31 |  |
| Opus 5.6 | song | without | 1 | yes | 0 | 897,406 | 961 | 21 | 20 | 1.62 | 2026-12-31 |  |
| Opus 5.6 | trainer | with | 1 | yes | 0 | 248,462 | 140 | 19 | 18 | 0.41 | 2026-12-31 |  |
| Opus 5.6 | trainer | without | 1 | yes | 0 | 307,667 | 845 | 11 | 10 | 0.57 | 2026-12-31 |  |

<!-- AUTO-GENERATED:BENCHMARK-TABLES-END -->
