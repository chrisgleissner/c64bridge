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
| [`inventory.tsv`](inventory.tsv) | every tracked Markdown file with what is served of it (`served`) and its review disposition |

Commands:

| Command | Effect |
|---|---|
| `npm run knowledge:check` | deterministic checks (also run by `npm test`): marker syntax, unique and registered IDs, retired IDs, test references (a `test` row needs a test that CI runs), resource links, inventory completeness, evidence codes (a `ledger:` row must list the ID with verdict `pass`, a `hil:` case must list the ID; every firmware label must be registered, a build label must match a cited ledger row; each `physical` target needs its own evidence), `calc:` inputs resolve to registered rows that are neither retired nor unverified and the note gives the formula (the formula is not evaluated), unique ledger timestamps, the `served` column against the RAG index, the npm package, the `c64://` resources and the served skills, the RAG index matches the current Markdown and holds every Markdown file that `src/rag/indexer.ts` selects, `src:` paths and line ranges exist at the pinned revision where a local clone of the source is present (`FIRMWARE_REPO`, `VICE_SOURCE_DIR`, the installed `sidsource` package; `BRIDGE` codes always, against the working tree; `KNOWLEDGE_SOURCES=0` skips it), `source` and `test` rows cover `c64u`, also through `any`, only with an observation or a stated inference ("c64u inferred ..." or "any inferred ..."), whatever `rom:` or `ref:` codes they have, the method names the kind of evidence (`reference` a `ref:` code, `source` a `src:` or `git:` code, `rom` a `rom:` code), `git:<commit>..<ref>` containment where a local clone is present, `checked` not older than a cited ledger row, a failed run with the same code and build as a cited `pass` row is named in the note, a `ledger:` row's code provenance names its case and runner, is reachable from HEAD and matches its revision and case, version labels match the cited rows, a note names only cited ledger rows unless it says "not cited", and a `@3.15a` target cites tag `v3.15a` |
| `npm run knowledge:status` | outstanding obligations: unverified assertions, rows with `legacy:` evidence (any method) until a cited `pass` row covers each target, physical targets without a cited `pass` row (an issue report is not one), failed runs on a build that the row's target label names and that the note does not name, physical evidence older than the interval or (with `--device <host>`) from another product, firmware, build, core or FPGA version (only `pass` runs with the configuration restored count), assertions without a test that CI runs, and targets inferred rather than observed |
| `node scripts/knowledge.mjs ledger [--base <ref>]` | `evidence/ledger.jsonl` only appends to the base (default `origin/main`); a changed field needs a `<field>_source` annotation (run by the knowledge-vice CI job) |
| `npm run knowledge:trace -- <ID>...` | where an assertion occurs, its evidence and the tests that cover it |
| `npm run hil:knowledge -- --target u64 --host <address>` | the physical conformance cases on one device (never run automatically; see [`conventions.md`](conventions.md#6-physical-verification)) |

Values of the inventory `served` column (`knowledge:check` compares them with
the RAG index and the `files` list of `package.json`):

| Value | Meaning |
|---|---|
| `resource` | served as a `c64://` resource |
| `skill-resource` | served as a skill |
| `packaged` | in the npm package, not a resource; may be indexed for `c64_rag` |
| `rag` | not packaged as a file, but its text is in the packaged RAG index |
| `no` | not packaged, not indexed, not served; a file with disposition `historical` must have `no` |
