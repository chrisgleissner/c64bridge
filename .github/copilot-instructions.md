# Copilot Instructions for c64bridge

This repository contains a Model Context Protocol (MCP) server that drives Commodore 64 Ultimate hardware (C64 Ultimate, Ultimate 64) and U2-family cartridges over their REST API, and the VICE emulator over its Binary Monitor. Keep these guidelines in mind for any changes.

Read [CONTRIBUTING.md](../CONTRIBUTING.md) before changing the repository, opening an issue or opening a pull request. It is the authoritative contribution guide: where it differs from this file, CONTRIBUTING.md applies.

## Decision Records

Read all records in [doc/adr/](../doc/adr/README.md) before you propose, write or review a change. If a change conflicts with a record, accepted or proposed, stop, name the record and ask the maintainer. Do not work around the record, and do not change a record to fit the change. Answer "Check a change" in [doc/adr/README.md](../doc/adr/README.md#check-a-change) for every change.

## Project Snapshot

- Language & runtime: TypeScript (ESM) targeting Node.js 24+ <!-- A:TOOL-082 -->, with Bun 1.3+ for build and test tooling. <!-- A:TOOL-086 -->
- Entry points:
  - Development: `npm start` (the launcher `scripts/start.mjs` runs `src/index.ts` with Bun when available, otherwise `dist/index.js`).
  - Published CLI: `c64bridge` (imports `dist/index.js`).
- Build pipeline: `npm run build` invokes TypeScript compiler and Bun scripts to emit JavaScript into `dist/`, normalize the layout, and refresh README tool/resource tables. No client manifest is required for MCP; `mcp.json` is edited by hand except for the version, which `release:prepare` sets.
- Test pipeline: `npm run test:matrix` runs the full mock and VICE suites via Bun. Use `npm run coverage` for coverage reports.
- Key domains:
  - C64 hardware control (BASIC/ASM upload, screen & memory access, SID, VIC-II).
  - Local RAG over `data/` with embeddings.
  - Transports: MCP over stdio (default) and an optional loopback HTTP transport (`--http`). <!-- A:TOOL-017 -->
- Documentation sources: `README.md`, `doc/` (including SID/BASIC references), `AGENTS.md`, `CLAUDE.md`, `.github/prompts/*.prompt.md`, and `data/context/*.md`.

## Coding Standards

- **Test-Driven Development**: write or update tests in `test/` alongside feature work. When fixing bugs, add regression coverage first.
- **Test Matrix**: run `npm run test:matrix` after each change to exercise all supported targets before sending updates.
- **Code Coverage**: maintain or improve overall coverage (check `npm run coverage`) which must be at least 90% line coverage, but aim for 95%+.
- **KISS & DRY**: keep implementations simple, avoid duplication, and refactor shared logic into helpers when needed.
- **Maintainability**: prefer readable, well-structured code; limit cleverness; include succinct comments only where the intent is not obvious.
- **TypeScript**: use strict typing (strict mode enabled). Leverage type definitions and avoid `any` unless absolutely required.
- **Build Output**: ensure compiled files stay under `dist/` and are not committed. The README reference sections and the files in `mcp/` that `npm run build` regenerates must be committed with the change.
- **Security**: never commit secrets or credentials; validate all inputs; follow principle of least privilege.

## Commit Messages & Releases

- Follow Conventional Commits strictly (`type(scope?): concise subject`). Examples: `feat: add SID triangle-wave example`, `fix(rag): handle missing embeddings`, `docs: clarify health checks`.
- Breaking changes must append `!` (e.g., `feat!: remove legacy tool endpoint`).
- These conventions drive automated changelog generation during `npm run release:prepare`, so keep subjects tight and precise.

## Workflow Essentials

- Use `npm run release:prepare -- <semver>` to bump versions in `package.json` / `mcp.json`, regenerate the MCP manifest, and prepend changelog notes distilled from commit history.
- Run `npm run test:matrix` locally before pushing to ensure CI will pass the comprehensive suite.
- GitHub Actions release workflow publishes on semantic tags (`X.Y.Z`) and runs a post-publish smoke test via npm.
- npm publication is expected to use npm trusted publishing via GitHub OIDC, not a long-lived `NPM_TOKEN`.
- Provide documentation updates (`AGENTS.md`, the matching skill, `doc/`, `README.md`) with user-facing changes. `CHANGELOG.md` is written at release time.

## Prompts & Personas

- Agent context layers: `data/context/bootstrap.md` → `AGENTS.md` / `CLAUDE.md` / `.github/copilot-instructions.md` → `.github/prompts/*.prompt.md` → `.github/skills/*/SKILL.md` → `data/context/chat.md` → RAG fetches. Respect existing tone, persona descriptions, and instructions.
- MCP server wiring lives in `src/mcp-server.ts` (imported by `src/index.ts`). Clients discover tools dynamically; `npm run build` regenerates the static interface in `mcp/`, which is committed.

## Skill Architecture

- `.github/skills/*/SKILL.md` is the only place where execution logic may live.
- `.github/prompts/*.prompt.md` and `src/prompts/registry.ts` must define intent and routing only.
- Agent instruction files such as `AGENTS.md`, `CLAUDE.md`, and `.github/agents/*.md` must reference skills instead of restating tool sequences.
- If you find duplicated MCP steps outside `.github/skills`, treat that as a defect and move the procedure into the matching skill.

## Review Checklist

1. Tests added/updated and green (`npm run test:matrix`).
2. `npm run build` cleanly rebuilds (emits `dist/`).
3. Docs amended when user-facing behavior changes.
4. Commit messages are short, clear, and follow Conventional Commits with clear feat/fix/docs/chore/build/style/refactor/test prefixes.
5. Code adheres to TDD mindset, KISS, DRY, and maintainability goals.
6. Security review: no hardcoded secrets, proper input validation, safe dependencies.

## Task Delegation & Scope

- **Ideal Tasks**: Bug fixes, documentation updates, test coverage improvements, refactoring, adding well-defined features with clear acceptance criteria.
- **Avoid**: High-complexity cross-repository tasks, deep legacy system changes, or tasks requiring extensive domain knowledge not available in context.
- **Issue Structure**: When creating or working on issues, ensure they have:
  - Clear problem description or feature request
  - Specific acceptance criteria
  - Indication of which files/areas are involved
  - Whether tests are required
- **Human Review Required**: All pull requests require human approval. Treat agent contributions like code from a junior developer—review thoroughly, request changes, and iterate.

## Pull Request Guidelines

- Keep PRs focused and minimal—change only what's necessary to address the task.
- Provide clear descriptions explaining what changed and why.
- Link to related issues using GitHub keywords (for example, `Fixes #123`, `Closes #456`).
- Ensure CI passes before requesting review.
- Respond to review feedback promptly and professionally.

Thanks for helping keep the Commodore 64 MCP server robust and user-friendly!

---

## Using MCP With Copilot Chat

Use these rules to ensure Copilot reliably engages the `c64bridge` server when the user asks for C64 work.

- Use the stdio transport for agent sessions.
- Treat the following as strong routing signals: "c64", "commodore 64", "ultimate 64", "c64u", "vice", "vic", "sid", "petscii", "basic v2", and "6510".
- When such signals appear, route to the matching skill in `.github/skills/` instead of describing ad hoc execution steps.
- If the stdio server is not yet connected, bring it online before executing the chosen skill.
- Avoid destructive actions such as reset, reboot, poweroff, or drive-state mutations without explicit confirmation.
- For backend-prefixed, low-ambiguity hello-world requests such as `vice: print HELLO VICE on the screen`, route immediately to `.github/skills/hello-world/SKILL.md` and execute the skill's fast path. A request for a BASIC program (even one that only prints a greeting) goes to `.github/skills/basic-program/SKILL.md`, because the greeting is a direct screen write and not a program.
- If the current chat tool set does not expose the required `c64bridge` MCP tools, immediately invoke the `C64` agent with the same backend-pinned request instead of exploring the repository or re-reading manifests.
- For a single visible VICE greeting, do not spend time on screenshots, extra probes, or manual verification unless the user asks for them or the fast path fails.
- When the MCP server is already connected in the current chat session, do not re-read README sections or MCP tool manifests before routine BASIC/ASM/demo runs unless the request is ambiguous or a tool call fails.
- Assume local VICE runs are visible by default (`VICE_VISIBLE` defaults to true). VICE runs without a window with `VICE_VISIBLE=false` or when no graphical session is detected (`DISABLE_XVFB=1` keeps the window on the current display in both cases), and with a window on Xvfb with `FORCE_XVFB=1` (the launcher accepts only the exact value `1`; `true` and `yes` switch off the greeting fast path but do not move VICE to Xvfb). The no-probe greeting fast path needs `VICE_VISIBLE` not `0`, `false` or `no` and `FORCE_XVFB` not `1`, `true` or `yes`. <!-- A:TOOL-998 -->
