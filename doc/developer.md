# Developer Guide

Focused reference for maintainers and contributors. User-facing setup lives in [README.md](../README.md); persona guidance lives in [AGENTS.md](../AGENTS.md).

## 1. Environment

- **Node.js** ≥ 24 (declared in `engines` of [`package.json`](../package.json); npm only warns about a mismatch, nothing enforces it) <!-- A:TOOL-811 -->
- **Bun** ≥ 1.3, required to build and test (repo `packageManager`): `npm run build`, `npm test` and `npm pack` (via `prepack`) call `scripts/invoke-bun.mjs`, which fails with `Unable to start Bun` when `bun` is missing. Running the published server needs Node only. <!-- A:TOOL-812 -->
- **Optional**: [`naudiodon`](https://www.npmjs.com/package/naudiodon) when working on SID audio capture

Install once:

```bash
./build install      # install via the project build helper
# or directly:
npm install          # reliable everywhere
bun install          # faster workflow (uses bun.lock; keep it in step with package-lock.json)
```

These client configurations in the checkout run your local sources:

- **VS Code:** [`.vscode/mcp.json`](../.vscode/mcp.json), plus the [C64 custom agent](../.github/agents/c64.agent.md) for the project's C64 workflows.
- **Claude Code:** [`.mcp.json`](../.mcp.json). Approve the project server when prompted.

## 2. Core Workflows

Most day-to-day tasks are run through the [`./build`](../build) helper at the project root. It wraps every `npm run` script behind a consistent, self-documented interface.

```bash
./build --help       # full command reference
```

| Task | Command |
| --- | --- |
| Install, build, and run the full test matrix | `./build` |
| Launch MCP server (TS-aware) | `npm start` | <!-- A:TOOL-813 -->
| Run TypeScript entry directly | `npm run mcp` (Bun) · `npm run mcp:node` (dist only) | <!-- A:TOOL-814 -->
| Build + refresh generated docs | `./build build` | <!-- A:TOOL-815 -->
| Tests (c64u mock leg only without flags) | `./build test` | <!-- A:TOOL-816 -->
| Tests against hardware | `./build test --real [--base-url http://host]` | <!-- A:TOOL-817 -->
| Full test matrix | `./build test:matrix` | <!-- A:TOOL-818 -->
| Coverage report | `./build coverage` (merged matrix LCOV in `coverage/lcov.info`) | <!-- A:TOOL-819 -->
| End-to-end smoke (local/npm) | `./build check:run-local` · `./build check:run-npm` | <!-- A:TOOL-820 -->
| Node-only sanity | `./build check:node-compat` | <!-- A:TOOL-821 -->
| VICE smoke (readiness + HELLO) | `./build vice:smoke` | <!-- A:TOOL-822 -->

`scripts/invoke-bun.mjs` delegates the build, generator and test scripts to Bun. Without Bun, only the scripts that run plain Node work (`npm start` falls back to `dist/`, `npm run check:node-compat` needs Bun too, because `npm pack` runs the build).

### Test Matrix

| Platform | Target | Command | Environment |
| --- | --- | --- | --- |
| c64u | mock | `./build test --platform c64u --target mock` | `C64_MODE=c64u C64_TEST_TARGET=mock` | <!-- A:TOOL-823 -->
| c64u | device | `./build test --platform c64u --target device --base-url http://c64u` | `C64_MODE=c64u C64_TEST_TARGET=real C64_TEST_BASE_URL=http://c64u` | <!-- A:TOOL-824 -->
| vice | mock | `./build test --platform vice --target mock` | `C64_MODE=vice VICE_TEST_TARGET=mock` | <!-- A:TOOL-825 -->
| vice | device | `./build test --platform vice --target device` | `C64_MODE=vice VICE_TEST_TARGET=vice` | <!-- A:TOOL-826 -->
| mixed | aggregate (no real c64u) | `./build test:matrix` | see individual rows | <!-- A:TOOL-827 -->

The runner still accepts legacy flags (`--mock`, `--real`) for c64u workflows, but the explicit matrix keeps cross-platform runs symmetrical.

`./build coverage` executes the same three matrix legs, then merges the resulting LCOV reports while filtering to the same source scope configured in `.c8rc.json`. Use `./build coverage:single --platform <p> --target <t>` for a one-leg Bun report when debugging a local coverage regression.

> **Note**: Only suites that explicitly opt-in touch real hardware. Today that is `test/device.test.mjs` (real VICE via `target=device`) and the "C64Client against real C64" block in `test/c64Client.test.mjs` when `C64_TEST_TARGET=real`; all other tests continue to run against mocks even under a hardware matrix leg.

Subsequent `./build build` invocations reuse the incremental cache stored in `dist/.tsbuildinfo`; delete that file (or `dist/`) for a fully clean rebuild when needed.

## 3. Repository Layout (Essentials)

| Path | Notes |
| --- | --- |
| [`src/index.ts`](../src/index.ts) | Runtime entrypoint (loaded by [`scripts/start.mjs`](../scripts/start.mjs)) |
| [`src/mcp-server.ts`](../src/mcp-server.ts) | Server wiring using [`@modelcontextprotocol/server`](https://www.npmjs.com/package/@modelcontextprotocol/server) |
| `6502-toolkit` (dependency) | Assembler, disassembler, PETSCII and I/O range helpers from the standalone sidsource repository. `src/petscii.ts`, `src/ioRange.ts` and `src/tools/translation/{assembler,disassembler,opcodeInventory}.ts` re-export it. Both packages come from npm. To try unreleased packages, `node scripts/sidsource-dependency.mjs tarballs` points `package.json` at local tarballs, and `scripts/sidsource-dependency.mjs registry` switches back to registry versions. |
| `sidsource` (dependency) | SIDSource parser, compiler, linter, generator, converter, reconstruction and analysis, with the specification, schema and example scores. `data/sound` holds the files generated by `node scripts/sync-sidsource-data.mjs`: copies of the schema and examples, and the specification composed with the MCP guidance in [`scripts/sidsource-spec-mcp.md`](../scripts/sidsource-spec-mcp.md). Edit that file, not `data/sound/sidsource.md`. |
| [`src/tools/`](../src/tools/) | Tool implementations; registries under [`src/tools/registry/`](../src/tools/registry/) |
| [`src/prompts/`](../src/prompts/) | Prompt templates mirroring personas in [AGENTS.md](../AGENTS.md) |
| [`src/rag/`](../src/rag/) & [`data/`](../data/) | RAG builder, indices, and corpora |
| [`scripts/`](../scripts/) | Automation (launchers, tests, RAG, release, README refresh) |
| [`test/`](../test/) | Bun test harness, mock Ultimate server, suites |
| [`generated/`](../generated/) | REST clients from [`doc/c64u/c64-openapi.yaml`](c64u/c64-openapi.yaml) and [`doc/u2/u2-openapi.yaml`](u2/u2-openapi.yaml) |
| [`doc/`](../doc/) | Project documentation (setup, troubleshooting, REST references) |

## 4. Extending the Server

- **Tools**: Implement under `src/tools/<domain>/`, export from [`src/tools/registry/index.ts`](../src/tools/registry/index.ts). Share helpers via [`src/tools/registry/utils.ts`](../src/tools/registry/utils.ts). Add coverage in [`test/`](../test/).
- **Prompts**: Author in [`src/prompts/`](../src/prompts/), register via [`src/prompts/registry.ts`](../src/prompts/registry.ts), mirror description updates in [AGENTS.md](../AGENTS.md) and `.github/prompts/`.
- **REST surface**: Keep [`doc/c64u/c64-openapi.yaml`](c64u/c64-openapi.yaml) current. Regenerate the typed client with `./build api:generate` when endpoints change.
- **Docs**: `npm run build` regenerates the README contents and both reference sections via [`scripts/update-readme.ts`](../scripts/update-readme.ts). The package check in CI verifies the generated output is committed.

## 5. Configuration & Backends

The server uses the first readable JSON configuration from `C64BRIDGE_CONFIG`, the working directory, the home directory, or the package directory. An invalid explicit path fails at startup. Keep the `c64u`, `u2`, and `vice` profiles together in that file. For secured Ultimate firmware, set `networkPassword` in the matching hardware profile to send `X-Password` on REST requests. [Backend configuration](../README.md#configuration)

The [VICE support guide](vice/support-matrix.md) points to the generated compatibility tables. Update platform declarations in the tool registry and regenerate the tables when the runtime contract changes.

Key env flags:

- `C64_MODE=c64u|u2|vice` — force backend <!-- A:TOOL-828 -->
- `LOG_LEVEL=debug` — verbose logging (stderr)
- `C64BRIDGE_DIAGNOSTICS_DIR=/path` — persistent NDJSON crash and request diagnostics (default: `diagnostics/` in the state directory, `~/.c64bridge` unless `C64BRIDGE_STATE_DIR` is set) <!-- A:TOOL-829 -->
- `C64BRIDGE_DISABLE_DIAGNOSTICS=1` — disable persistent diagnostics if they interfere with a constrained environment <!-- A:TOOL-830 -->
- `C64_TEST_TARGET` / `C64_TEST_BASE_URL` — influence test harness
- `VICE_TEST_TARGET=mock|vice` — test selection for VICE (default: auto-detect real VICE; set `mock` to run against the BM stub during tests) <!-- A:TOOL-831 -->

Managed VICE launch is currently Linux/X11-oriented. The launcher and smoke workflow assume Unix facilities such as `Xvfb`, `/tmp/.X11-unix`, and `/dev/null`; on other hosts, connect to an already running Binary Monitor endpoint or use the mock backend instead of assuming supervised startup will work.

For MCP stability work, always check the latest file under `diagnostics/` in the state directory (`~/.c64bridge/diagnostics/` by default) before assuming a VS Code or Copilot crash came from repository logic. The file captures MCP request flow plus VICE/Xvfb stderr tails, which is usually enough to separate a repo fault from an editor or extension-host crash.

Public VICE support excludes mock-only behaviors. If a capability only works in the BM stub or an internal backend experiment, keep it out of grouped tool support tables until it is explicitly promoted in [doc/vice/support-matrix.md](vice/support-matrix.md).

## 6. RAG Maintenance

- Indices live under [`data/embeddings_*.json`](../data/)
- Rebuild: `./build rag:rebuild`
- Fetch external sources: `./build rag:fetch` (writes to [`external/`](../external/))
- Discover sources (experimental): `./build rag:discover` with `GITHUB_TOKEN`

Environment knobs: `RAG_EMBEDDINGS_DIR`, `RAG_BUILD_ON_START`, `RAG_REINDEX_INTERVAL_MS`, `RAG_DOC_FILES`. <!-- A:TOOL-832 -->

## 7. Optional Services

- **HTTP bridge**: Disabled by default; enable with `npm start -- --http [port]` for manual curl experiments: POST only, `Host` and `Origin` must be loopback, and `Authorization: Bearer <C64BRIDGE_HTTP_TOKEN>` is required when that variable is set (the MCP server start is not managed by `./build`). Details in [`doc/troubleshooting-mcp.md`](troubleshooting-mcp.md). <!-- A:TOOL-833 -->
- **Docker image**: [`Dockerfile`](../Dockerfile) builds Ubuntu 24.04 + Node 24 + Bun for reproducible environments. <!-- A:TOOL-834 -->
- **Audio pipeline**: SID analysis uses [`naudiodon`](https://www.npmjs.com/package/naudiodon); see [`src/audio/`](../src/audio/) and tests like [`test/audioAnalysis.test.mjs`](../test/audioAnalysis.test.mjs).
- **Ultimate turbo benchmark**: `npm run bench:turbo -- --host <ip> --suite quick|full --out <dir>` assembles the programs in [`data/ultimate/bench/`](../data/ultimate/bench/), runs them on an Ultimate 64 or C64U over REST, decodes the result block and restores every configuration item it changed (it reports `RESTORE VERIFIED` or `RESTORE DIFF`). It needs `npm run build` first. Use `--probe` to list the Turbo Control, CPU Speed and Badline Timing values the device offers, and `--collect` to merge a run directory into `data/ultimate/bench/results/`. It never writes flash or power-cycles a device. Method, result layout and the MCP-only rerun recipe are in [`data/ultimate/bench/README.md`](../data/ultimate/bench/README.md); measured values are in [`data/ultimate/bench/results/summary.md`](../data/ultimate/bench/results/summary.md). <!-- A:TOOL-835 -->

## 8. Release & Packaging

- `./build check` — builds, then runs the c64u mock leg only (`npm run check` is `npm run build && npm test`); use `./build test:matrix` for the three legs c64u/mock, vice/mock and vice/device
- `./build changelog` — update CHANGELOG draft
- `./build release --version <version>` — bump version, refresh [`mcp.json`](../mcp.json) and [`server.json`](../server.json), prepend changelog notes <!-- A:TOOL-837 -->
- The published package contains the paths listed in the `files` field of [`package.json`](../package.json): `dist/`, `data/`, `mcp/`, `generated/**/*.js`, `.github/skills/` and the prompts under `.github/prompts/` (without the developer-only `steer` and `pr-converge` prompts and the `pr-converge` skill), `examples/starfall/`, `mcp.json`, `server.json`, `AGENTS.md`, `README.md`, `LICENSE`, the documents `doc/developer.md`, `doc/troubleshooting-mcp.md`, `doc/hardening-behavior.md`, `doc/sidsource-cookbook.md` and `doc/{c64u,u2,vice}/`, and a fixed list of files under `scripts/` <!-- A:TOOL-836 -->

Tagging a release through the GitHub release UI triggers [`.github/workflows/release.yaml`](../.github/workflows/release.yaml), which publishes the npm package and then publishes the same version to the MCP Registry.

- npm publication now uses trusted publishing over GitHub OIDC rather than an `NPM_TOKEN` secret
- One-time npm setup is required in the package settings for `c64bridge`: provider `GitHub Actions`, repository `chrisgleissner/c64bridge`, workflow `.github/workflows/release.yaml`, and allowed action `npm publish`
- No dedicated MCP Registry secret is required for the GitHub-driven flow; the workflow uses `mcp-publisher login github-oidc`
- The release workflow must grant `id-token: write` so GitHub Actions can mint the short-lived OIDC tokens used by both npm trusted publishing and `mcp-publisher`
- Keep [`package.json`](../package.json) `mcpName` aligned with [`server.json`](../server.json) `name` <!-- A:TOOL-838 -->
- The root [`server.json`](../server.json) is the MCP Registry manifest; [`mcp/server.json`](../mcp/server.json) remains generated MCP interface output

## 9. Troubleshooting Cheatsheet

- Missing entrypoint? Ensure dev deps are installed or run `./build build` so [`dist/index.js`](../dist/index.js) exists.
- Tool not exposed? Confirm registry wiring (`src/tools/registry/index.ts`) and rebuild.
- Real-device tests flaky? Verify `C64_TEST_BASE_URL` reachability; replay curl probes while the HTTP bridge is active.
- Empty RAG answers? Rebuild embeddings (`./build rag:rebuild`) and confirm `RAG_EMBEDDINGS_DIR` points at committed data.
- Logs quiet? Remember all server logs emit to stderr to keep stdout dedicated to MCP.

Stay in lockstep with the [README](../README.md) and [`AGENTS.md`](../AGENTS.md) when introducing features so external docs remain accurate.

### VICE smoke test (Binary Monitor)

Quick sanity that VICE is reachable and BASIC readiness + simple run works end‑to‑end.

```bash
./build vice:smoke
```

Env knobs:

- `VICE_BINARY=/path/to/x64sc` — pick emulator binary on Unix-like hosts
- `VICE_VISIBLE=1` — show the VICE window (recommended during dev)
- `VICE_WARP=0` — disable warp so you can observe visible output
- `VICE_KEEP_OPEN=1` — keep window open after success
  (The smoke test registers exit/signal handlers and tears down spawned processes; with `VICE_KEEP_OPEN=1` only your visible VICE is left running.)
- `VICE_TEST_TARGET=mock` — run the smoke test against the BM stub instead of launching VICE (useful on CI or platforms without VICE installed)
- `FORCE_XVFB=1` — give VICE a window on Xvfb even if a display is detected; without it, a VICE that nobody sees runs in console mode
- `DISABLE_XVFB=1` — use the current `$DISPLAY` also with `VICE_VISIBLE=false`, instead of the console mode
- `VICE_XVFB_DISPLAY=:nn` — override the Xvfb display number (defaults to `:99`) <!-- A:TOOL-839 -->

### VICE soak test (long-running, real VICE)

`npm run test:vice:soak -- --duration 10m --out /tmp/vice-soak` starts the built MCP server (`npm run build` first) with a real `x64sc` on a free port and drives it through tool calls: steady load, idle gaps, a held `c64_system` pause, a long keyboard feed, debugger cycles (checkpoints, stepping, overlapping calls) and recovery when VICE is killed or its port is taken.
The duration can also be set with `C64BRIDGE_SOAK_DURATION` (for example `90s` or `10m`, default 2 minutes); scenario shares scale with it. <!-- A:TOOL-840 -->
It writes `ops.jsonl` (one line per call) and `summary.json` (counts, latency p50/p95/max, resources) to `--out`, and exits non-zero on any tool error, failed check, leaked checkpoint, or growth of server RSS or open file descriptors above `C64BRIDGE_SOAK_MAX_RSS_GROWTH_MB` (80) or `C64BRIDGE_SOAK_MAX_FD_GROWTH` (8).
It needs a VICE binary and is not part of `npm test`; only the VICE processes it started are killed on exit, including on SIGINT.

Implementation tip: programmatic shutdown

- The internal `ViceClient` supports a graceful emulator quit via the Binary Monitor `0xBB Quit` command (`await client.quit()`), and a monitor exit (`0xAA`) if needed. Prefer this over sending signals when integrating VICE control into production code; retain a short SIGTERM fallback.

What it does:

- Launches VICE with the Binary Monitor, waits for the port (≤4s), connects. <!-- A:TOOL-841 -->
- Resets the machine and waits until BASIC pointers are initialised at $0801 and READY. is visible.
- Injects a small BASIC program (`PRINT "HELLO"`), RUNs it, and polls the screen for HELLO.
