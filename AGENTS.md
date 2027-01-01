# Agent Guide for Contributors

c64bridge is an MCP server that lets LLM agents drive a C64 Ultimate, Ultimate 64, Ultimate II-family cartridge or the VICE emulator.
This file is for agents that change this repository; agents that use the server get their guidance from `tools/list`, the server instructions, the skills and the `c64://` resources.

Read [CONTRIBUTING.md](CONTRIBUTING.md) before you write code, open an issue or open a pull request; it holds the full rules. Use the issue forms in `.github/ISSUE_TEMPLATE/`. `CLAUDE.md` imports this file for Claude Code.

## Decision records

The important decisions of the project are in [doc/adr/](doc/adr/README.md). They bind every language model, subagents included.

- Read all records before you propose, write or review a change, and put this rule into the brief of every subagent.
- If a change conflicts with a record, stop, name the record and ask the maintainer. Do not work around the record, and do not change a record to fit the change.
- Proposed records are treated the same way until the maintainer decides on them. Only the maintainer accepts, rejects or supersedes a record.
- Answer [Check a change](doc/adr/README.md#check-a-change) for every change. A change that touches a record needs a neutral review with PASS before it is merged or called a success.

## Commands

| Command | Purpose |
| --- | --- |
| `npm ci` | Install the locked dependencies (Node.js 24+, Bun 1.3+). |
| `npm run build` | Compile to `dist/`; run it before tests and after switching branches. |
| `npm test` | Full suite on Bun. |
| `npm run test:node` | Full suite on Node; must be green. `node scripts/run-tests.mjs <files>` runs single test files. |
| `npm run knowledge:check` | Validate assertion markers, registry rows and evidence; must be ok. |
| `npm run knowledge:status` / `npm run knowledge:trace` | Open evidence work; every occurrence of an assertion ID. |
| `npm run hil` | Hardware-in-the-loop release gate (`scripts/hil/README.md`); needs a device. |
| `npm run hil:knowledge` | HIL cases that record knowledge evidence in `evidence/ledger.jsonl`. |
| `npm run check:package` | Check the npm package contents. |
| `npm run rag:rebuild` | Rebuild the RAG index after changing indexed documents. |

To try the server by hand: `npm run build`, then `C64_MODE=vice npm start` for VICE, or `C64_MODE=c64u C64U_HOST=<host> npm start` for a device (configuration: README, "Configuration").

## Repository map

- `src/tools/registry/` and `src/tools/*.ts`: the MCP tool surface (descriptions, schemas, effects, platforms).
- `src/`: server (`mcp-server.ts`, including the server instructions), REST and VICE clients, tasks, RAG, SIDSource integration.
- `data/`: knowledge served as `c64://` resources and indexed for RAG.
- `.github/skills/*/SKILL.md`: the workflows, served as skills and `c64://skills/<name>`; execution steps live only there. Prompts in `.github/prompts/` and `src/prompts/registry.ts` only route to skills.
- `doc/adr/`: the decision records, their templates and the questions for every change.
- `doc/knowledge/`: assertion registry (`assertions/*.tsv`), `conventions.md`, sources.
- `scripts/hil/`: hardware-in-the-loop cases and gate.
- `test/knowledge/`: tests that check documented facts against the code or an independent oracle.

## Binding rules (details in CONTRIBUTING.md)

- Test first: write the test, see it fail without the change, then make it pass. Tests call the production code.
- Tool descriptions have byte budgets: at most 450 bytes per new operation, 900 bytes for a new tool's remainder, `tools/list` below 36,000 bytes; `mcpServerToolsSuite.mjs` enforces them. Shorten text instead of editing the baseline fixture.
- A changed technical fact in `data/`, a skill, the README or this file follows [doc/knowledge/conventions.md](doc/knowledge/conventions.md): an `<!-- A:XXX-nnn -->` marker, a registry row with real evidence and, where practical, a test. A removed statement retires its row; IDs are never reused.
- Merge a pull request that adds `evidence/ledger.jsonl` rows with a merge commit, so the ledger's code blobs stay reachable; other pull requests are squash-merged.
- Logs go to stderr; stdout is reserved for the MCP protocol.

## Hardware safety when testing

- Do not write flash: no firmware flashing and no `save_flash`, unless the change is about exactly that.
- Restore every configuration change (`c64_config` `snapshot` before, `restore` after), and remove test files.
- Leave no Ultimate menu open.
- `poweroff` does not restore power by software; README, "Operation and file access", says how each model comes back. Do not switch power unless the change is about it.
