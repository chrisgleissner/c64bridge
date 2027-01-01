# Benchmark harness: with and without C64 Bridge

This folder repeats the measurement of [doc/benchmark](../doc/benchmark/README.md): the same agent, task and computer, once with the C64 Bridge server and once without it. It runs on Linux and calls the model API, so a series costs money.

## Requirements

- Claude Code (`claude`), logged in, for `--model claude-...`, or Codex CLI (`codex`), logged in with ChatGPT, for `--model gpt-...`. A run gets the access token only.
- `bwrap` (bubblewrap), `socat`, `Xvfb`, `systemd-run --user`, Python 3 with Pillow, Node.js 24 or later.
- VICE 3.10 (`x64sc`, `petcat`, `c1541`) and 64tass. The variables `BENCH_X64SC`, `BENCH_PETCAT`, `BENCH_C1541`, `BENCH_64TASS` and `BENCH_VICE_SHARE` name other places than `/usr/local` and `~/.local/bin`.
- A built C64 Bridge checkout (`npm ci && npm run build`).

## Fill docs-direct

Both sides read the manuals from `docs-direct/`, which is not part of the repository. Create it with these files:

- `INDEX.txt`: a short list of the files.
- `vice/`: the VICE 3.10 manual as text, one file per chapter.
- `64tass-manual.txt`: the manual of 64tass as text.

The task with a device (hardware-config) also needs `docs-device/ultimate-openapi.yaml`, a copy of `../doc/c64u/c64-openapi.yaml`:

```bash
mkdir -p docs-device && cp ../doc/c64u/c64-openapi.yaml docs-device/ultimate-openapi.yaml
```

## Run

```bash
./validate.py                                  # the hidden checkers accept the good cases and reject the bad ones
./prove.py --server ..                         # isolation of both sides, without a model call
./run.py --server .. --tasks checked --runs 3 --parallel 2 --series mine --model claude-sonnet-5-6
./report.py results/mine.jsonl
node ../scripts/benchmark-report.mjs --import results/mine.jsonl    # rewrites the published figures
```

`run.py` continues an interrupted series with the same command. The tasks `speed-up`, `disk-tool` and one quality task are not published. `arcade` and `collection` have no checker here: they were judged by a model, and that judge is not part of this folder.
