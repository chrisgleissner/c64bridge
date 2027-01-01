# 0019. The npm package runs on Node.js alone and holds only what the server needs

Date: 2026-12-31

Topic: Package

Status: Accepted

## Context

Users start the server with `npx -y c64bridge@latest`. Bun is used for the build and the tests. The reason for this split is not documented.

Accepted on 2026-12-31 on the delegation of the maintainer, who did not name this record. After the open questions on the records, the maintainer wrote:

> "Answer any question like a principal engineer would"

## Decision

- The published server is JavaScript in `dist/` and runs on Node.js 24 or later without Bun.
- The package holds no TypeScript sources and no tests. Its size, start time and content have limits.
- Files that the build generates (`mcp/`, parts of the README) are committed and match the sources.
- A release is made from a version tag by the release workflow, with npm trusted publishing and without a stored token.
- The licence is GPL-2.0-only. Contributions are accepted under the same terms.

## Consequences

- Code in `src/` works on both runtimes.
- A new file that the server reads is added to `files` in `package.json`.

## How it is checked

`npm run check:node-compat`, `scripts/check-package-budget.mjs`, `test/scripts/packageContents.test.mjs` and the comparison of generated files in CI. No test checks the licence of a dependency.

## Links

- [package.json](../../package.json)
- [scripts/check-node-compat.mjs](../../scripts/check-node-compat.mjs)
- [scripts/check-package-budget.mjs](../../scripts/check-package-budget.mjs)
- [.github/workflows/package-check.yaml](../../.github/workflows/package-check.yaml)
- [.github/workflows/release.yaml](../../.github/workflows/release.yaml)
- [LICENSE](../../LICENSE)
