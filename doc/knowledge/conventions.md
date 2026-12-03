# Knowledge conventions

Rules for technical assertions in the served Markdown. They apply to every new
or materially changed assertion. Historical records (`doc/plans/**`,
`doc/reviews/**`, `CHANGELOG.md`) are not active guidance and carry no markers.

## 1. Assertions and IDs

An **assertion** is a statement that can independently be wrong: a register
address and its bits, a command code, a default value, a timing, a support
status, a tool behaviour. A table row, a list item or a sentence can be one
assertion; a compound sentence whose parts have different evidence is split
into several.

Write one assertion per line (a line break inside a paragraph does not change
the rendered text). Each substantive assertion carries an ID marker at the end
of the line that holds it; in a table row the marker follows the closing pipe:

```markdown
| `$DF1D` | Identification `$C9` | Command byte | <!-- A:UCI-004 -->
Bit 3 ERROR is set by PUSH_CMD while STATE is not idle. <!-- A:UCI-011 A:UCI-012 -->
```

- Syntax: `A:<DOMAIN>-<nnn>` with an optional lower-case suffix (`A:UCI-011b`)
  for a rule added later between existing IDs. Markers are HTML comments, so
  GitHub does not render them; the server removes them from served resources,
  skills and RAG chunks, so they cost agents no tokens.
- A marker on a heading line covers every row of the table or list directly
  below it that has no marker of its own. Use this only when all rows share
  one evidence source.
- The same fact in two documents carries the same ID. The registry lists the
  ID once; `knowledge:trace` lists every occurrence.
- IDs are never renumbered or reused. A removed assertion keeps its registry
  row with method `retired`; a retired ID must not appear in Markdown.
- Moving or rewording text without changing its meaning keeps the ID. A change
  of meaning gets a new ID and retires the old one.

An auditor creates IDs only in the domains whose registry files it owns. A
fact from another domain first reuses an existing ID of that domain when the
same fact is registered there; otherwise it gets an ID of the owning domain's
next free number after the owner has finished, or, during parallel work, an ID
in the auditor's own domain.

Domains: `CPU` 6510 instructions and timing, `MEM` memory map and banking,
`VIC`, `SID`, `CIA`, `IO` other I/O and expansion port, `KRN` KERNAL, `BAS`
BASIC, `PET` PETSCII, screen codes and character sets, `DRV` drives, IEC and
DOS, `PRN` printers, `FMT` file formats (PRG, SID, D64, CRT, Koala),
`ULT` Ultimate hardware (models, turbo, palette, LEDs, detection, config),
`UCI`, `REU`, `SMP` Ultimate Audio sampler, `MSID` multi-SID, `NET`
networking, `STRM` data streams, `UPIC`, `REST` Ultimate REST and FTP, `VICE`
emulator behaviour, `MON` VICE binary monitor, `TOOL` C64 Bridge tools,
resources and skills, `GDEV` game techniques and architecture, `TCH`
toolchains, `SWV` SIDWAVE.

## 2. Registry

`doc/knowledge/assertions/<domain>.tsv` (lower-case domain) has one row per ID:

| Column | Content |
|---|---|
| `id` | `UCI-011` (without `A:`) |
| `method` | how the assertion is verified (table below) |
| `targets` | comma-separated: `c64` (stock C64/C64C), `c64u`, `u64` (U64 and Elite MK1), `u64e2`, `u2` (U2, U2+, U2+L), `vice`, `bridge` (C64 Bridge behaviour), `any`; a target may name the firmware the fact is limited to: `u64@3.15a`, `c64u@1.2.1`, `u64@master` (public master after 3.15a), or a build: `u64@ea0ec543` (labels in `sources.md`, "Firmware builds") |
| `evidence` | evidence codes separated by ` ; ` (section 3) |
| `checked` | date of the last check, `YYYY-MM-DD`; for `physical` also the target and firmware label (`sources.md`, "Firmware builds") and core: `2026-12-03 u64 ea0ec543/1.50` |
| `note` | limitation or scope, empty when none |

Methods, strongest first. Record the strongest method actually used.

| Method | Meaning |
|---|---|
| `test` | an executable test in `test/` that CI runs checks the assertion against an independent oracle; the test names the ID. A HIL case, or a VICE experiment that the `KNOWLEDGE_VICE: "1"` step of `.github/workflows/build-and-test.yaml` does not run, does not count |
| `physical` | measured on a named device and firmware; the ledger row is the evidence. Each target needs evidence of its own: a cited ledger row of that target, the target in `checked`, or a `src:`, `rom:`, `ref:` or `git:` code |
| `emulator` | observed in VICE by an experiment, not by reading VICE source |
| `rom` | read from the ROM image bytes (hash in `sources.md`) |
| `source` | read in pinned firmware, gateware, emulator or toolchain source |
| `calc` | derived by a formula from other registered assertions; the note gives the formula (`knowledge:check` requires a note and resolves the `calc:` inputs, but does not evaluate the formula) |
| `reference` | stated by a primary publication (Commodore manuals, data sheets, Mapping the C64, official Ultimate docs) |
| `design` | C64 Bridge behaviour defined by its own code; verified only when a `test` covers it |
| `unverified` | no evidence yet; the Markdown must say "not verified" at the assertion |
| `retired` | the ID is withdrawn |

When sources disagree: an observation on a named device and firmware decides
what that firmware does; source of the revision that firmware was built from
comes next; official documentation follows; secondary publications last. Name
the disagreement in the note and in the document when a reader could meet it.

Not evidence: another C64 Bridge document, a mock, a successful API call
without a check of its effect, a skipped test, AI-generated text, a forum post
(a forum post may point to evidence).

## 3. Evidence codes

| Code | Example | Meaning |
|---|---|---|
| `src:<SOURCE>:<path>:<lines>` | `src:1541U:software/io/command_interface/command_intf.cc:274-281` | file in a pinned source from `sources.md` |
| `rom:<ROM>:<addr>` | `rom:KERNAL-03:$FFD2` | bytes of a registered ROM image |
| `ref:<DOC>:<locator>` | `ref:PRG:p.322` | page or section of a registered publication |
| `ledger:<ts>` | `ledger:2026-12-03T14:05Z` | row in `evidence/ledger.jsonl` that lists the ID in `assertions`; when the row has `verdicts`, the verdict for the ID must be `pass` |
| `hil:<case>` | `hil:knowledge/uci-identify` | HIL case whose `assertions` list the ID; its ledger rows hold the observation |
| `test:<file>` | `test:test/knowledge/kernalRom.test.mjs` | optional; tests are found from their ID tags |
| `issue:<n>` | `issue:265` | GitHub issue that holds the measurement or report |
| `git:<SOURCE>:<commit>[..<ref>]` | `git:1541U:8596576fc..v3.15a` | a commit of a registered source; with `..<ref>`: the commit is contained in that tag or commit |
| `calc:<ID>[,<ID>...]` | `calc:SMP-004,SMP-007` | the registered inputs of a derived value; the note gives the formula |
| `legacy:<date>` | `legacy:2026-11-20` | a measurement stated in the document before the ledger existed, with no retained raw data; `knowledge:status` lists it until it is measured again |
| `legacy:<date>@<ledger ts>` | `legacy:2026-12-03@2026-12-03T17:14:13Z` | an observation that a ledger row recorded before per-ID verdicts existed; the row identifies the device and build for the target and label rules, but is not a verdict for the ID, so `knowledge:status` lists it until the case is run again |

## 4. Writing an assertion

Write the conditions, the operation and the observable result. Name the
target when the fact is not true for every target. Keep each kind of
statement recognisable:

| Kind | Form |
|---|---|
| Specified behaviour | plain present tense, with the source in the registry |
| Measurement | "measured on <device>, firmware <x>, <date>: <value>"; never "always" from one device |
| Derived value | give the formula or its inputs |
| Recommendation | "use", "prefer", "do not" with the reason |
| Implementation choice of C64 Bridge | "C64 Bridge ..." or "the tool ..." |
| Firmware defect | "firmware <x> ...", with the affected versions known so far |
| Restriction | scope, cause (hardware, firmware, renderer, tool) and evidence |

Support status words: **supported**, **not supported** (absent by design),
**optional** (needs extra hardware), **depends on <setting>**, **not
verified**, **not applicable**. Do not write "always", "never", "all" or
"cannot" unless the source covers every target and firmware in scope.

Registers: address, read/write direction, bits, meaning, side effects of the
access. Protocols: parameters, encoding, prerequisites, response, errors,
state after the call. Configuration: accepted values, default, when it takes
effect, whether it persists, which devices have it.

Keep skills short and operational; put tables and measurements in the
resource the skill links to (`c64://...`).

## 5. Tests

A test that verifies assertions puts their IDs in its title:
`test("[A:KRN-012 A:KRN-013] jump table entries point at the documented routines", ...)`.
`knowledgeTest(ids, title, fn)` from `test/helpers/knowledge.mjs` does this and
adds the Markdown occurrences to the failure message.

The expected values come from an independent oracle: ROM bytes, a pinned
source extract with its revision, a formula, a recorded physical observation
(`test/fixtures/knowledge/`), never from the code or document under test. Each
test must fail for the historical or plausible wrong value; show this with a
negative case or a contradictory fixture where the oracle is a table.

## 6. Physical verification {#physical-verification}

Physical cases live in `scripts/hil/knowledge/` and run only by hand:
`npm run hil:knowledge -- --target u64 [--case <name>]`. A case names its
assertion IDs, restores the state it changed and writes one ledger row per
case run with the device's product, firmware version, build commit
(`git_commit_hash`), core and FPGA version, the observations and a verdict per
listed ID in `verdicts`:

| Verdict | Meaning |
|---|---|
| `pass` | every check tagged with the ID held on this target |
| `fail` | at least one check tagged with the ID failed |
| `not-checked` | no check tagged with the ID ran (also when the case stopped with an error first) |
| `not-applicable` | the case recorded that the ID does not apply to this target |

A check names its IDs: `ctx.check(key, ok, detail, ids)` (IDs in the key count
too), and `ctx.notApplicable(ids, reason)` records an ID that does not apply
to the target. The runner refuses a case that lists an ID which no check or
notApplicable record names, and fails a run whose check names an ID that the
case does not list. A `ledger:` citation counts only for a `pass` verdict.

- A device is used only after the operator has confirmed it is free. A BASIC
  prompt, a static screen or network silence do not show that it is free.
- The runner takes `/tmp/1541ultimate-device-locks/<target>.lock` with
  `flock -n` and stops if the lock is held. The lock coordinates only
  cooperating tools; it does not stop other clients or a person at the
  machine.
- No case powers off, power-cycles, flashes or changes persistent settings
  without restoring them.

`knowledge:status` flags physical evidence as **stale** when it is older than
`KNOWLEDGE_STALE_DAYS` (default 180) or when `--device <host>` reports another
product, firmware, build commit, core or FPGA version than the evidence. With
`--device` only rows whose targets include the device's product family are
compared, and only with the newest cited ledger row of that family (VICE rows
and other devices are never compared); without such a row the `checked`
label is used when it names that family. Stale is not failed:
rerun the case, and if the result differs, keep the old ledger row and find
out whether the documentation, the firmware, the mock or the test changed.

## 7. Mocks

`scripts/mockC64Server.mjs` models the Ultimate REST interface. A mock response
that a physical observation contradicts is a defect in the mock, not in the
device. Mock conformance tests replay recorded device responses
(`test/fixtures/knowledge/rest/*.json`, with device, firmware and date) and
compare status, body fields and state changes, not only pass or fail.

## 8. Maintenance contract

- A pull request that adds or changes an assertion gives it an ID, the target
  scope, a registry row with real evidence and, where practical, a test.
- A change to hardware-facing code, a mock or a firmware assumption runs
  `npm run knowledge:trace` for the affected domain and updates the documents
  and evidence it invalidates.
- Do not rewrite documentation or a mock only to make a test pass: find out
  which of them is wrong first.
- A change to Markdown in `data/` runs `npm run rag:rebuild` and commits the
  `data/embeddings_*.json` files; `knowledge:check` fails while an indexed
  chunk differs from the current file.
- A change to the ROM extraction runs `npm run knowledge:fixtures`; CI
  re-derives `test/fixtures/knowledge/rom-facts.json` with
  `node scripts/knowledge.mjs fixtures --verify`.
- A change to the REST behaviour of a device or a new firmware records the
  fixture (`npm run hil:knowledge -- --target <t> --case rest-conformance`)
  and adds the matching mock profile; a fixture without a profile fails
  `test/restMockConformance.test.mjs`.
