# Knowledge conformance

The Markdown knowledge served by C64 Bridge (`data/**`, `.github/skills/**`,
`AGENTS.md`, `README.md` and the served `doc/*.md` guides) states facts about
the C64, the Ultimate devices, VICE and the server's own tools. Agents act on
these facts without checking them. This directory holds the rules and records
that keep those facts traceable to evidence:

| File | Content |
|---|---|
| [`conventions.md`](conventions.md) | how to write and mark a technical assertion |
| [`sources.md`](sources.md) | source register: pinned revisions and hashes of the primary sources cited by evidence codes |
| `assertions/*.tsv` | assertion registry, one file per domain: ID, verification method, targets, evidence, last check |
| [`inventory.tsv`](inventory.tsv) | every tracked Markdown file with its review disposition |

Commands:

| Command | Effect |
|---|---|
| `npm run knowledge:check` | deterministic checks (also run by `npm test`): marker syntax, unique and registered IDs, retired IDs, test references (a `test` row needs a test that CI runs), resource links, inventory completeness, evidence codes (a `ledger:` row and a `hil:` case must list the ID; firmware build labels must be registered and match a cited ledger row; each `physical` target needs its own evidence), `calc:` inputs resolve and the note gives the formula (the formula is not evaluated), and the RAG index matches the current Markdown |
| `npm run knowledge:status` | outstanding obligations: unverified assertions, physical evidence older than the interval or (with `--device <host>`) from another product, firmware, build, core or FPGA version, and assertions without a test that CI runs |
| `npm run knowledge:trace -- <ID>...` | where an assertion occurs, its evidence and the tests that cover it |
| `npm run hil:knowledge -- --target u64` | the physical conformance cases on one device (never run automatically; see [`conventions.md`](conventions.md#physical-verification)) |
