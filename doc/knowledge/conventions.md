# Knowledge conventions

Rules for technical assertions in the served Markdown. They apply to every new
or materially changed assertion. Historical records are not active guidance
and carry no markers: every file with disposition `historical` in
`inventory.tsv`, that is `doc/plans/**`, `doc/reviews/**`, `doc/audit/**`,
`CHANGELOG.md` and the other files listed there (for example
`doc/sidsource-1.3-handover.md`). A historical file is not indexed for RAG and
opens with a line that dates it, except `CHANGELOG.md`, whose entries carry
their version and date.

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
toolchains, `SWV` SIDSOURCE.

## 2. Registry

`doc/knowledge/assertions/<domain>.tsv` (lower-case domain) has one row per ID:

| Column | Content |
|---|---|
| `id` | `UCI-011` (without `A:`) |
| `method` | how the assertion is verified (table below) |
| `targets` | comma-separated: `c64` (stock C64/C64C), `c64u`, `u64` (U64 and Elite MK1), `u64e2`, `u2` (U2, U2+, U2+L), `vice`, `bridge` (C64 Bridge behaviour), `any` (every one of `c64`, `c64u`, `u64`, `u64e2`, `u2` and `vice`: the evidence rules of the method apply to each of them; the note "any inferred from <basis>, not measured" covers all of them, and a file format, a host tool or arithmetic says so in that note); a target may name the firmware the fact is limited to: `u64@3.15a`, `c64u@1.2.1`, `u64@master` (public master after 3.15a), or a build: `u64@ea0ec543` (labels in `sources.md`, "Firmware builds") |
| `evidence` | evidence codes separated by ` ; ` (section 3) |
| `checked` | date of the last check, `YYYY-MM-DD`, not older than a cited ledger row (of the checked target for `physical`); for `physical` also the target and firmware label (`sources.md`, "Firmware builds") and core: `2026-12-03 u64 ea0ec543/1.50` |
| `note` | limitation or scope, empty when none; a note that names a ledger row by its timestamp names a row the evidence cites, or marks an older row as history with "not cited" |

Methods, strongest first. Record the strongest method actually used.

| Method | Meaning |
|---|---|
| `test` | an executable test in `test/` that CI runs checks the assertion against an independent oracle; the test names the ID. A HIL case, or a VICE experiment that the `KNOWLEDGE_VICE: "1"` step of `.github/workflows/build-and-test.yaml` does not run, does not count. A `c64u` target, and `any`, which includes it, needs a C64U observation (as for `physical`, or a recorded measurement: a `c64u@<firmware>` target with a `legacy:<date>` code whose date is that of a C64U record, a ledger row of `c64u` or a result file in `data/ultimate/bench/results/` that records a C64 Ultimate) or the note "c64u inferred from <basis>, not measured" ("any inferred ..." for `any`) |
| `physical` | measured on a named device and firmware; the row names the measurement with a `ledger:`, `legacy:` or `issue:<n>@<target>` code (a `hil:` code alone is not one). A `physical` row that is not in `physical-evidence-backlog.tsv` (the physical rows of `f0904457` without a ledger row; the list can only shrink) needs, for each target, a cited `ledger:` row with verdict `pass` of that target, recorded by a case the row also cites; `knowledge:check` refuses the row otherwise. For backlog rows, each target needs evidence of its own: a cited ledger row of that target, an `issue:<n>@<target>` code, the target in `checked` when a cited ledger row of it has the date of `checked`, or a `legacy:<date>` code has that date and a record of that target exists (a ledger row or a result file in `data/ultimate/bench/results/`, of any date: a device that was never recorded, such as a U64E2, is not covered by its label), a `rom:` or `ref:` code, or a `src:` or `git:` code of a source that builds that target (`1541U*`: `u2`, `u64`, `u64e2`; `VICE`: `vice`; `BRIDGE` and toolchains: none; the C64U firmware is not public, so no source covers `c64u`). A `rom:` or `ref:` code does not cover `c64u`, nor `any`, which includes it: these need a C64U observation or the note "c64u inferred from <basis>, not measured" (or "any inferred ..."), as in every method |
| `manual` | observed by a person on a named device, by camera or by eye, where no HIL case can observe it (for example which light an LED write lights); needs a `legacy:<date>` code, a note, and Markdown that says "camera" or "by eye" |
| `emulator` | observed in VICE by an experiment, not by reading VICE source; needs evidence (the test file, ledger row or `legacy:` date). The experiment observes `vice`; any other target, `any` included, needs evidence as for `physical` (so `c64u` and `any` need a C64U observation) or the note "<target> inferred from <basis>, not measured" |
| `rom` | read from the ROM image bytes (hash in `sources.md`), cited with a `rom:` code |
| `source` | read in pinned firmware, gateware, emulator or toolchain source (a `src:` or `git:` code); each target needs a source that builds it, a `rom:` or `ref:` code or an observation of it, or the note "<target> inferred from <basis>, not measured" (for example `c64u` from the 1541U base). `c64u`, also as part of `any`, needs an observation or that note whatever `rom:` or `ref:` codes the row has: no public source builds the C64U firmware, and a publication about the C64 or the U64 does not show what the C64U does |
| `calc` | derived by a formula from other registered assertions; the note gives the formula (`knowledge:check` requires a note and resolves the `calc:` inputs, but does not evaluate the formula) |
| `reference` | stated by a primary publication (Commodore manuals, data sheets, Mapping the C64, official Ultimate docs), cited with a `ref:` code; a statement about a published game may cite a secondary source (a community wiki, a third-party reconstruction) only when the text and the row's note both say "secondary source"; `knowledge:check` does not check the targets of a `reference`, `design` or `calc` row |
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
| `ledger:<ts>` | `ledger:2026-12-03T14:05Z` | row in `evidence/ledger.jsonl` that lists the ID in `assertions` with verdict `pass` in `verdicts`, no `configDiffers`, result `pass` (or `fail` when another ID failed), and code provenance (`code`) whose blob ids git holds; a row without `verdicts` or `code` is cited as `legacy:<date>@<ts>`; a ts shared by several rows cannot be cited |
| `hil:<case>` | `hil:knowledge/uci-identify` | HIL case whose `assertions` list the ID; its ledger rows hold the observation |
| `test:<file>` | `test:test/knowledge/kernalRom.test.mjs` | optional pointer to a file with a test tagged with the ID that CI runs; tests are found from their ID tags, and `knowledge:check` refuses a `test:` code whose file has no such test |
| `see:<file>` | `see:test/machineControl.test.mjs` | a related file (a test without an ID tag, or tagged tests that CI does not run); not coverage: `knowledge:check` verifies only that the file exists, not that it exercises the statement |
| `issue:<n>[@<target>]` | `issue:238@c64u` | GitHub issue that holds the report; with `@<target>`, the issue holds a measurement of that target, which covers the target of a `physical` row. An issue is not a ledger row: it covers a target only in a backlog row, and `knowledge:status` lists the row until a cited ledger row with verdict `pass` exists for each target |
| `git:<SOURCE>:<commit>[..<ref>]` | `git:1541U:8596576fc..v3.15a` | a commit of a registered source; with `..<ref>`: the commit is contained in that tag or commit (`knowledge:check` verifies both in a local 1541ultimate clone, `FIRMWARE_REPO`, when one is present) |
| `calc:<ID>[,<ID>...]` | `calc:SMP-004,SMP-007` | the registered inputs of a derived value; each must be registered and neither `retired` nor `unverified`; the note gives the formula |
| `legacy:<date>` | `legacy:2026-11-20` | a measurement stated in the document before the ledger existed, with no retained raw data; `knowledge:status` lists the row, whatever its method, until a cited ledger row with verdict `pass` exists for each target |
| `legacy:<date>@<ledger ts>[#<key>]` | `legacy:2026-12-03@2026-12-03T17:12:28Z#lostWithDD0DReads` | an observation that a ledger row recorded without a citable verdict (before per-ID verdicts or code provenance existed); the row identifies the device and build for the target and label rules, but is not a verdict for the ID, so `knowledge:status` lists it until the case is run again. `<date>` is the date of the row. The row lists the ID or its base ID (`UCI-054` for `UCI-054b`); otherwise `#<key>` names the key of the row's `observed` object that holds the observation. A row whose verdict for the ID or its base ID is not `pass`, whose configuration differed or that ended with an error is refused, and a row with a citable `pass` verdict for the ID is cited as `ledger:<ts>` |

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

Whether a record of a measurement exists belongs in the registry row, not in
the served text: `knowledge:check` refuses remarks such as "no retained record"
in Markdown under `data/`, the README and the skills.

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
adds the Markdown occurrences to the failure message. `knowledge:check` counts
only IDs in a test title, in the first argument of `knowledgeTest`, and in a
comment on a table row whose code (the line starts with `[`) holds the same ID
as a string, in a file whose `knowledgeTest` call takes its IDs from a
variable (a row that a loop passes on); an ID in another comment or string
protects nothing. The scan ignores comments, so a commented-out test protects
nothing, and it ignores `test.skip` and `test.todo`, a test whose options set
`skip` or `todo` or are passed as a variable, a test inside `describe.skip` or
`describe.todo`, and the title of a `describe` block. A test whose body calls
a bare `t.skip`, or returns early with `if (!x) return;` where `x` is not the
result of a gate helper, can pass without its oracle and protects nothing, in
any CI step. The CI VICE step counts only while its `docker run` passes
`-e KNOWLEDGE_VICE`, and `KNOWLEDGE_VICE=1` fails for an x64sc whose
major.minor version is not the VICE release of `sources.md`. A test that needs a host tool or file calls `skipOrFail`
(`test/helpers/knowledgeVice.mjs`), which fails under `KNOWLEDGE_VICE=1`.

The expected values come from an independent oracle: ROM bytes, a pinned
source extract with its revision, a formula, a recorded physical observation
(`test/fixtures/knowledge/`), never from the code or document under test. Each
test must fail for the historical or plausible wrong value; show this with a
negative case or a contradictory fixture where the oracle is a table.

Limit: the extracts of pinned sources in `test/fixtures/knowledge/` (for
example `sound/resid-vice-3.10.json`, `psid-libsidplayfp-3.3.0.json` and the
U2 route table) are compared with the source only where the source is present;
the tests that re-extract them skip otherwise, and CI does not fetch those
sources. In CI such a fixture is a recorded oracle that nothing re-derives,
unlike `rom-facts.json`, which CI re-derives from the ROM images.

## 6. Physical verification

New and updated physical evidence must cite a passing ledger row and its
matching `hil:knowledge/` case, for each target (each of the six for `any`):
a ledger row of another device or of VICE does not cover a target. A device
that was not measured is not a target, and the text says that it was not
measured. The open entries in
[physical-evidence-backlog.tsv](physical-evidence-backlog.tsv) temporarily
preserve existing registry rows that need new measurements. `knowledge:check`
reads commit `f0904457` (release 1.7.0) with git, so a clone needs the full
history: a backlog ID must be a physical row of that commit whose evidence has
no `ledger:` code, and the row's targets, evidence and checked fields and its
marked statements must be those of that commit. A statement is the marked
line with the unmarked lines of its paragraph or list item above it, or, for
a marker on a heading, the heading and the block below it. The only change
allowed is the removal of a remark about a missing record (such as "no
retained record"), together with the parenthesis, `;` clause or sentence that
holds it. Any other change needs a passing ledger row, or the method
`unverified`. Remove the entry when the row gains qualifying evidence or is
retired.
Historical benchmark files can preserve the original figures and methods.

Physical cases live in `scripts/hil/knowledge/` and run only by hand:
`npm run hil:knowledge -- --target u64|c64u|u2|vice --host <address> [--case <name>]`. The
runner reads `/v1/info` first and stops before any write unless the product is
the one `--target` names; it sends the network password of the C64 Bridge
configuration (or `--password`). A case names its assertion IDs, restores the
state it changed and writes one ledger row per case run with the device's
product, firmware version, build commit (`git_commit_hash`), core and FPGA
version, the observations, the git blob ids of the case, runner, device and
verdict code (`code`) with a `dirty` flag, and a verdict per listed ID in
`verdicts`. The code is every repository file that the case and the runner
import, followed transitively (request tables, test programs, and
`src/tools/translation/assembler.ts`, which only re-exports the assembler of the
npm package `6502-toolkit`: the package files and `package-lock.json` are not
recorded, so a change of the installed assembler does not change `code`), including modules loaded at run time by a
`path.join(REPO, "<path>")` literal (the VICE monitor client of the `vice`
target, and data files that a case file itself reads, such as an oracle fixture).
Other data files are not recorded: the ledger, the inventory and the CI workflow that
`scripts/knowledge.mjs` reads change when a run appends a row. The runner refuses to write the ledger
while that code differs from HEAD unless `--allow-dirty` is given; a blob id
still names the exact code (`git log --all --find-object=<id>` once it is
committed). Rows are only appended: the knowledge-vice CI job runs
`node scripts/knowledge.mjs ledger --base <main>`, which fails when a row of
main was removed or changed. Only identity recorded after the run may be
corrected in place, with an `F_source` annotation that says where the value
comes from: a `git_commit_hash` that is empty or absent (a hash recorded at
run time is never rewritten), and `assertions` of a row without `verdicts`.
A verdict, result, timestamp or observation is never changed: a correction is
a new row that names the old one. A case that times
out loses device access through the `ctx` helpers at once (their later calls
fail); its own REST, FTP or socket requests are not cut off, so the run ends
after a timeout: no further case or repetition runs, and the process exits
once the rows are written. Rows are appended after
the configuration snapshot comparison; when the configuration differs after the
run, every row of the run carries `configDiffers` and cannot be cited:

| Verdict | Meaning |
|---|---|
| `pass` | every check tagged with the ID held on this target |
| `fail` | at least one check tagged with the ID failed |
| `not-checked` | no check tagged with the ID ran, the run both checked the ID and recorded it as not applicable, a check without an ID (a precondition of the case) failed, or the run ended with result `error` (the case threw or timed out, or its restore failed): the runner then turns every `pass` into `not-checked`, and `knowledge:check` refuses to cite a row with result `error`, or with result `fail` where no ID failed |
| `not-applicable` | the case recorded that the ID does not apply to this target |

A check names its IDs: `ctx.check(key, ok, detail, ids)` (IDs in the key count
too), and `ctx.notApplicable(ids, reason)` records an ID that does not apply
to the target. The runner refuses a case that lists an ID which no check or
notApplicable record names, and fails a run whose check names an ID that the
case does not list, or an ID that the same run recorded as not applicable (that
ID gets `not-checked`). A `ledger:` citation counts only for a `pass` verdict,
and only when the row's `code` names the case of its `case` field,
`run.mjs` and `verdicts.mjs`, every blob is reachable from HEAD (a shallow
clone or a squash merge loses them; merge a branch that adds ledger rows with
a merge commit), the blobs are those of `revision` when `dirty` is false, and
the row's `assertions` are those of the case file at its recorded blob. A
version label in `targets` or `checked` names the `firmware` of a cited
ledger row of that target, and the core in `checked` the `core` of that row.
When a cited row of the target recorded `git_commit_hash`, `checked` names
that build: its commit label, or a release label whose commit in
`sources.md` ("Firmware builds") is that build. A cited `vice` row counts
only when its emulator reported the VICE major.minor version that
`sources.md` registers.

Ledger rows are written by whoever runs the runner. The raw artifacts stay in
`~/.c64bridge/knowledge/` of that machine and are not committed, and the
append-only check accepts any new row. `knowledge:check` therefore shows that
a row is consistent with the code, the build and the case it names, not that
the run took place: a pull request that adds ledger rows is reviewed like
code, and its description names the operator, the devices and the run.

- A device is used only after the operator has confirmed it is free. A BASIC
  prompt, a static screen or network silence do not show that it is free.
- The runner takes `/tmp/1541ultimate-device-locks/<target>.lock` with
  `flock -n` and stops if the lock is held. The lock coordinates only
  cooperating tools; it does not stop other clients or a person at the
  machine.
- `--target u2` runs on an Ultimate II-family cartridge in the cartridge port
  of a C64 Ultimate (`--rig-host <address>`, else `c64u.host` of the
  configuration). Both devices are one machine, so the runner takes
  `u2.lock` and `c64u.lock`. It stops before any write unless the cartridge
  answers as a U2-family product and the host as a C64 Ultimate. Before the
  first case it snapshots the C64U configuration, sets the C64U's
  `C64 and Cartridge Settings / Cartridge Preference` to `External` at
  runtime (never saved to flash) and resets the C64U. After the run it sets
  the original value back, resets the C64U again and requires an empty
  C64U snapshot diff in addition to the empty U2 diff; a C64U difference
  marks every row of the run with `configDiffers`. The code is
  `scripts/hil/u2rig.mjs`, which the release gate uses too. A u2 row
  carries the same provenance as any row, plus `rig`: the C64U's product,
  firmware, build commit, core, FPGA version and the preference change. The
  C64 that runs the case programs is the C64U's core, so a u2 row is
  evidence for the U2 only where the case checks the cartridge.
- A case runs on a target only when its `targets` list it and none of its
  `needs` (device features such as `machine:input`, `machine:debugreg`,
  `streams` or a configuration category, `config:<category>`) is missing on
  that target (`MISSING_FEATURES` in `run.mjs`; the U2 REST API is a subset,
  `doc/u2/u2-openapi.yaml`). Other cases are skipped with the reason and write
  no ledger row. A case that lists a target and needs a feature that target
  lacks is refused. A case written for u2 records the IDs that do not apply
  to the U2 with `ctx.notApplicable`.
- No case powers off, power-cycles, flashes or changes persistent settings
  without restoring them.

`knowledge:status` flags physical evidence as **stale** when it is older than
`KNOWLEDGE_STALE_DAYS` (default 180), dated per target by the newest cited
ledger row of that target with verdict `pass`, or when `--device <host>`
reports another product, firmware, build commit, core or FPGA version than the
evidence. With `--device` only rows whose targets include the device's product
family are compared, and only with the newest cited ledger row of that family
(uncited rows, VICE rows and other devices are never compared); without such a
row the `checked` label is used when it names that family. A ledger row with
verdict `fail` for the ID on a target of the row, on a build that the row's
label of that target names (a target without a label names every build;
`master` names the pinned `1541U` revision), newer than the newest cited
`pass` row of that target, is listed for every method ("newer run fails")
unless the note names it. A run that failed for the ID with the same case,
target, build and code blobs as a cited `pass` row, at any time, must be
named in the note with its cause (`<ts> (not cited): <cause>`):
`knowledge:check` fails otherwise, because identical code on the identical
build gave another verdict, and a reader must learn which precondition
differed. The note satisfies `knowledge:check`, but `knowledge:status` keeps
listing the row while a cited `pass` row ran the same code as the failed run,
and lists a cited `pass` row whose case file differs from the case file at
HEAD: rerun the case and cite the new row.
Stale is not failed:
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
  fixture (`npm run hil:knowledge -- --target <t> --host <address> --case rest-conformance`)
  and adds the matching mock profile; a fixture without a profile fails
  `test/restMockConformance.test.mjs`.
