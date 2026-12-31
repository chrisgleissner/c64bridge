# Benchmark: with and without C64 Bridge

## Summary

<!-- AUTO-GENERATED:BENCHMARK-SUMMARY-START -->

The benchmark is running; no task has results both with and without C64 Bridge yet. <!-- A:TOOL-999 -->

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

### Every run

All valid runs, also those of tasks that do not yet have both sides. Cost is what Claude Code reports; Codex reports none. "Defects" are quality defects that the hidden checker found in a delivery. <!-- A:TOOL-999 -->

| Model | Task | Side | Run | Solved | Defects | Tokens | Seconds | Turns | Tool calls | USD | Date | Earlier series |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Haiku 5.5 | greeting | without | 1 | yes | 0 | 567,640 | 231 | 25 | 24 | 0.02 | 2026-12-31 | yes |
| Sonnet 5.6 | greeting | without | 1 | yes | 0 | 157,817 | 253 | 13 | 12 | 0.12 | 2026-12-31 | yes |
| Sonnet 5.6 | trainer | without | 1 | yes | 0 | 598,401 | 1624 | 21 | 20 | 0.35 | 2026-12-31 | yes |
| Sonnet 5.6 | find-faults | without | 1 | yes | 0 | 501,036 | 716 | 14 | 13 | 0.41 | 2026-12-31 | yes |
| Sonnet 5.6 | speed-up | without | 1 | yes | 0 | 483,922 | 1554 | 16 | 15 | 0.37 | 2026-12-31 | yes |
| Sonnet 5.6 | raster | without | 1 | no | 1 | 1,691,349 | 658 | 33 | 32 | 0.92 | 2026-12-31 | yes |

<!-- AUTO-GENERATED:BENCHMARK-TABLES-END -->
