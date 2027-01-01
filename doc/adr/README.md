# Architecture decision records

The important decisions of C64 Bridge. They bind everybody who changes the project, language models included ([0020](0020-decisions-are-recorded-and-binding.md)).

- Read all records before you propose, write or review a change.
- If your change conflicts with a record, stop, name the record and ask the maintainer. Do not work around the record, and do not change it to fit the change.
- A proposed record is treated the same way until the maintainer decides on it.

## Overview

### Direction

| Number | Decision | Date | Status |
| --- | --- | --- | --- |
| 0001 | [C64 Bridge gives a measurable benefit over work without it](0001-measurable-benefit.md) | 2026-12-31 | Accepted |
| 0002 | [C64 Bridge connects agents to C64 targets and leaves the design to them](0002-scope-of-the-product.md) | 2026-12-31 | Proposed |
| 0003 | [No measured model does worse with C64 Bridge than without it](0003-limits-of-the-benefit.md) | 2026-12-31 | Proposed |
| 0004 | [Benefits are published after an improvement, with measurements that need no provisions](0004-publish-complete-measurements.md) | 2026-12-31 | Accepted |

### Tools

| Number | Decision | Date | Status |
| --- | --- | --- | --- |
| 0005 | [One interface serves C64 Ultimate, Ultimate II and VICE, and every operation declares its backends](0005-one-interface-for-three-backends.md) | 2026-12-31 | Accepted |
| 0006 | [Tools are grouped by domain, and each job has one default way](0006-grouped-tools-one-way-per-job.md) | 2026-12-31 | Accepted |
| 0007 | [The tool listing stays small, and the rest is read on demand](0007-small-tool-listing.md) | 2026-12-31 | Accepted |
| 0008 | [A result is short text that leaves out no fact](0008-short-text-results.md) | 2026-12-31 | Accepted |
| 0009 | [A result never reports more than what happened](0009-results-state-what-happened.md) | 2026-12-31 | Accepted |
| 0010 | [A renamed tool, operation or address keeps its old name, and a break is named in the changelog](0010-old-names-keep-working.md) | 2026-12-31 | Accepted |
| 0024 | [Picture and sound results can be written to files, and render_bitmap takes a palette and FLI modes](0024-arguments-for-pictures-and-recordings.md) | 2026-12-31 | Accepted |
| 0026 | [Graphics operations take drawings and animations](0026-drawn-and-animated-graphics.md) | 2027-01-01 | Accepted |
| 0027 | [Sound analysis on VICE records the sound of VICE](0027-sound-source-on-vice.md) | 2027-01-01 | Accepted |
| 0028 | [render_bitmap matches colours by perceived distance](0028-colours-matched-by-perception.md) | 2027-01-01 | Accepted |
| 0029 | [Tile sheets of an image generator, a reference for drawing, and common wrong names](0029-tile-sheets-of-an-image-generator.md) | 2027-01-01 | Accepted |
| 0030 | [Animations have 1 to 60 pictures per second](0030-animations-up-to-60-pictures-per-second.md) | 2027-01-01 | Accepted |
| 0032 | [Figures of several sprites, outline sprites, and characters with sprite parts](0032-figures-of-several-sprites.md) | 2027-01-01 | Accepted |
| 0033 | [A tune is a short score and one call](0033-score-to-program-in-one-call.md) | 2027-01-01 | Accepted |
| 0034 | [A drawing can be given by name](0034-pictures-by-name.md) | 2027-01-01 | Accepted |
| 0035 | [A list of names draws what it knows, and materials and own drawings get the same treatment](0035-lists-of-names-draw-what-they-know.md) | 2027-01-01 | Accepted |
| 0036 | [Names of finished pictures have an argument of their own](0036-names-have-their-own-argument.md) | 2027-01-02 | Accepted |

### Safety

| Number | Decision | Date | Status |
| --- | --- | --- | --- |
| 0011 | [Every operation declares its effect, and one place enforces the access mode](0011-declared-effects-and-one-access-check.md) | 2026-12-31 | Accepted |
| 0012 | [Tools use host files only in allowed folders and keep existing files](0012-host-files.md) | 2026-12-31 | Accepted |
| 0013 | [The server is reachable from its own computer only, and passwords stay out of its output](0013-local-server-and-secrets.md) | 2026-12-31 | Accepted |
| 0014 | [A device gets one REST request at a time, and a change is sent once](0014-one-request-at-a-time.md) | 2026-12-31 | Accepted |
| 0023 | [Code of the caller runs in a separate process without rights](0023-caller-code-without-rights.md) | 2026-12-31 | Accepted |
| 0025 | [A stream of another program is not taken over](0025-streams-of-other-programs.md) | 2026-12-31 | Accepted |
| 0031 | [A converter replaces the files that it wrote itself](0031-own-unchanged-files-are-replaced.md) | 2027-01-01 | Accepted |

### Knowledge

| Number | Decision | Date | Status |
| --- | --- | --- | --- |
| 0015 | [Knowledge is in resources and workflows are in skills only](0015-knowledge-in-resources-workflows-in-skills.md) | 2026-12-31 | Accepted |
| 0016 | [Every technical fact that is served can be traced to evidence](0016-facts-need-evidence.md) | 2026-12-31 | Accepted |

### Quality

| Number | Decision | Date | Status |
| --- | --- | --- | --- |
| 0017 | [The test suite needs no hardware, and device behaviour is also tested on the device](0017-tests-without-and-with-hardware.md) | 2026-12-31 | Accepted |

### Package

| Number | Decision | Date | Status |
| --- | --- | --- | --- |
| 0018 | [Runtime dependencies are few, and reusable engines are separate packages](0018-few-runtime-dependencies.md) | 2026-12-31 | Accepted |
| 0019 | [The npm package runs on Node.js alone and holds only what the server needs](0019-package-runs-on-node.md) | 2026-12-31 | Accepted |

### Process

| Number | Decision | Date | Status |
| --- | --- | --- | --- |
| 0020 | [Important decisions are recorded here and bind every language model](0020-decisions-are-recorded-and-binding.md) | 2026-12-31 | Accepted |
| 0021 | [A change that touches a record needs a neutral review before merge](0021-neutral-review.md) | 2026-12-31 | Accepted |
| 0022 | [A new element of the public interface needs an accepted record](0022-new-interface-element-needs-a-record.md) | 2026-12-31 | Accepted |

## Not met yet

Known gaps of accepted records. They are listed here because an accepted record is not rewritten. A proposed record lists its gaps itself; when it is accepted, they move here.

- 0001: `main` holds no comparison of work with and without C64 Bridge.
- 0004: the README and the GitHub page on `main` show no measured benefits.
- 0005: `c64_vice` (VICE) and `c64_stream` (`c64u`) are tools for one backend only.
- 0010: some breaks, for example the arguments that `c64_sound generate` lost in 1.8.0, have no transition.
- 0012: operations that write a report folder replace files of the same name without `overwrite`: `c64_program` `batch_run`, `bundle_run` and `cross_platform_greeting`, `c64_config shuffle` and `c64_test fuzz`.
- 0012: `c64_vice snapshot_save` has no `overwrite` argument and does not check whether the file exists.
- 0015: `doc/developer.md` is a document for contributors and is packaged. It is not served and not indexed.
- 0016: `npm run knowledge:status` lists statements with `legacy:` evidence, which has no ledger row that can be repeated.
- 0017: CI runs the whole suite on Bun only; the run on Node is made by hand.
- 0017: the hardware gate runs a failed case a second time and counts a pass on the second run as passed, marked `flaky`.
- 0022: no test checks file formats (project manifest, scenario, snapshot, configuration file) and command line options.
- 0025: firmware without a stream list cannot tell who receives a stream, so a start or a stop there can end the stream of another program.

An entry here describes the project; it does not allow a change that conflicts with the record.

## Check a change

Every change answers these questions. "Yes, and the record allows it" is an answer; "I am not sure" is a reason to ask.

1. Which records does the change touch? Does it conflict with one of them, accepted or proposed?
2. Does it make work with C64 Bridge faster, better or cheaper in tokens, and how was that measured? What was not measured? (0001, 0003, 0004)
3. Is it inside the scope of the product? (0002)
4. Does it add a tool, operation, argument, resource, prompt, skill, variable, file format or dependency? Which accepted record covers it? (0006, 0018, 0022)
5. Does an existing operation already do the job? (0006)
6. Are backends and effect declared, and is the refusal on other backends tested? (0005, 0011)
7. What does it add to `tools/list` and to each result? (0007, 0008)
8. Can it report success for partial work? (0009)
9. Do calls with the present names and arguments still work? (0010)
10. Does it touch host files, passwords, the network, the requests to a device or its streams, or run code of the caller? (0012, 0013, 0014, 0023, 0025)
11. Does each new technical statement have evidence? (0015, 0016)
12. Which test failed before the change, and was device behaviour tested on the device? (0017)
13. Does the package still run on Node.js alone? (0019)
14. Was a test, limit, baseline or fixture loosened? If so, which decision of the maintainer allows it? (0004, 0021)
15. If a record is touched: where is the neutral review with PASS? (0021)

## Write a record

A decision needs a record if a newcomer would break it without knowing and that would harm the project. Coding style and trivia need none.

- **File.** Copy [_TEMPLATE.md](_TEMPLATE.md) to `NNNN-short-name.md`. One decision per file, with every section and a blank line between the header lines.
- **Number.** The next free number, whatever the topic. Numbers have no gaps, are never changed or used again, and say nothing about topic or importance.
- **Topic.** One of: Direction, Tools, Safety, Knowledge, Quality, Package, Process.
- **Status.** A new record is `Proposed`. Only the maintainer accepts, rejects or supersedes. The status line shows the decision; the record does not repeat how it was reached.
- **Context.** It stands on its own: the situation, the constraint and the cost of the alternative, as far as a reader needs them to follow the decision. No quotations of requests or conversations, and nothing about who asked or approved.
- **Reason.** Never invent one. If it is not found, write "The reason is not documented."
- **Supersede.** An accepted record is not rewritten. Write a new record, and when the maintainer accepts it, change only the status of the old one to `Superseded by NNNN`. `test/adr.test.mjs` holds a checksum of every accepted record without its status. A new entry there needs the decision of the maintainer, and an existing entry is not changed.
- **Interface.** A record that covers new elements of the public interface lists them in its section "Decision", one line for each, with the name that `test/publicInterface.test.mjs` prints: `Covers: ` followed by the name in backticks, for example

  ```text
  Covers: `operation c64_example.run`
  ```

- **Overview.** Add the record to the table of its topic above and to `doc/knowledge/inventory.tsv`. A record with the topic Direction or Process is also imported in `CLAUDE.md` and `GEMINI.md`.
- **Larger change.** Start with a spec from [_SPEC_TEMPLATE.md](_SPEC_TEMPLATE.md): need, evidence, what was tried and test scenarios come before the design.

`node scripts/run-tests.mjs test/adr.test.mjs test/publicInterface.test.mjs` checks the records.

## What no test enforces

Review has to find these:

- that a model read the records and stopped at a conflict
- that the maintainer set a status
- that an accepted record was not rewritten together with its checksum in the test
- that the numbers of proposed records were not swapped
- that the code follows a record beyond the tests named in it, and that "Not met yet" is complete
- that a neutral review took place
- new file formats and command line options
- a variable whose name the test cannot follow, for example one that a helper function gets as text and that has none of the known prefixes
- that nobody changed a test together with its fixture or limit
