// The decision records in doc/adr: numbers, format, overview, and the agent files that lead to them.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "#test/runner";
import assert from "#test/assert";
import { ADR_DIR, IMPORTED_TOPICS, ROOT, TOPICS, coveredElements, formatProblems, numberingProblems, overviewProblems, parseRecords, readRecordFiles } from "./helpers/adr.mjs";

const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8").replaceAll("\r\n", "\n");
const files = readRecordFiles();
const overview = read("doc/adr/README.md");
const first = Object.keys(files)[0];
/** Checksum of each accepted record without its status. An entry is added when the maintainer accepts a record, and never changed. */
const ACCEPTED = {
  "0001": "f9429ee3fabcdec7387b62c9e6e3d3294f56d5751081995c461ac2c7946f4d22",
  "0004": "a141daf7551edc2ca8d375f31c94a39bc6c32e65c3bcc924b6714c252a33d702",
  "0005": "d9dcb4935bb3fe51b9a3717981462cb94882a3f395fb210410b0d20ba5c79d37",
  "0006": "7ee1fb01c7aad59bc19226e9c61d0f1d6bd10c28d6da27f4f45d663d2c2e7615",
  "0007": "76f67ec4ee6d480936168f81f440eab01c5323fbb458e64c49bf358fac755280",
  "0008": "4799e516d02c77a2c1e9a79f57513f63b7b8c9b98e22094d84a75cec293d3fc2",
  "0009": "f73ac9ed71f6ffc50d6eb60b41fb67c664f1e9e386e66aed5ac5e325ab8992cd",
  "0010": "aca0e7a20cca8ff4b4e5620e45693f214ddeaca0cdea1d0848ddf0c1620cb126",
  "0011": "0ffb9caa975f1daf841a7d95cefbd80c69afa9c64cc229b3e206d83845b5f4b0",
  "0012": "606b792de238010749393eb2506839e7c1ab283e58d91d9bf4d7da65dc7e16b7",
  "0013": "c98900205bd8adcb77142340f1bbd3ba30bb76e3515162839238b1d3bc667235",
  "0014": "2a4e5c1fd5bd94d26eeae65deafdef8cc35d725c6c86c146c49609106293c7a7",
  "0015": "bf40c5cd0c1e4a60c1ddfeee37cf4adf2e376125a7cd62e13ae1588dbdae5282",
  "0016": "124a0052afa0ae426859f14a61ba6a16ac8854e05a9523a89bd2f18c86663c02",
  "0017": "d721ed3ad49b0b3bbfdb38dcb531678609b7c98e203439ea3a20d6170dc58468",
  "0018": "2519924f2d9ba66d0de160e7674a05a2487e79a394da75b4ed2db469fc84b7d4",
  "0019": "0d6a15f87c50c39051a76cc1326d3fbc9fca356b6c0e55d2933e13b026575057",
  "0020": "5bc7102122903f3bfbc82980d1f04dc392b4df35ea73550d0cb7bf928408a2bd",
  "0021": "a9081cc643097ad65d805561b4ff82122536a9e80b93649bb15439c065b49341",
  "0022": "0cc40a68ba5ca355b6e906b7d2250954e0bc766d561d3b34ef8662b367fdfe38",
  "0023": "f51d0cd17d5fff6734d6bc71744057301f7fb10201c982ace72896c462e8e1f4",
  "0024": "885da179075a015c69d8b747bdd043ea33d934c149bb07ce248dbf1ee9ad80fd",
  "0025": "df25019c87f8c76776fee009b348de7e4fd858ad88e6fc6e75f3475fb1332c17",
  "0026": "14afa707c9afaec7e4699750209b76a547c9c3d45763eefe8930e555679dc076",
  "0027": "5bbeedbe21b5b0c316229fa461abdc89bcf3fd9af185e10feb21dcf5db43ec03",
  "0028": "188b2c2274608c8bf6ece47e3e43de90f4f1c9fef56752bf45ec2402e4ea4fa5",
  "0029": "5c7c7cc5e4e1184e15ad1adc749ed8e5eff15250ba7759ca0fd3137a61d12418",
  "0030": "fb12c14a43a42e673326f4afa16e0f737dc27333b4541e5b7fff221f9dec6541",
  "0031": "5b394acc4ec75beec9e476261f092f56a2c4ef4d23ac9487d411f5606e848c2b",
  "0032": "117785e4a6326521de9d42535fd0fd77d927033a345ff48dea18eb6a48633c9f",
};
const checksum = (text) => createHash("sha256").update(text.replace(/^Status: .+$/m, "Status:")).digest("hex");
/** The rule for agents, word for word (doc/adr/0020). */
const AGENT_RULE = `## Decision records

The important decisions of the project are in [doc/adr/](doc/adr/README.md). They bind every language model, subagents included.

- Read all records before you propose, write or review a change, and put this rule into the brief of every subagent.
- If a change conflicts with a record, stop, name the record and ask the maintainer. Do not work around the record, and do not change a record to fit the change.
- Proposed records are treated the same way until the maintainer decides on them. Only the maintainer accepts, rejects or supersedes a record.
- Answer [Check a change](doc/adr/README.md#check-a-change) for every change. A change that touches a record needs a neutral review with PASS before it is merged or called a success.
`;

const withoutComments = (text) => text.replace(/<!--[\s\S]*?-->/g, "");

function rewrittenRecords(records, accepted) {
  const byNumber = new Map(parseRecords(records).map((record) => [record.number, record]));
  return [
    ...[...byNumber.values()].filter(({ number, status }) => status === "Accepted" && !Object.hasOwn(accepted, number)).map(({ number }) => `${number}: accepted without a checksum`),
    ...Object.entries(accepted).filter(([number, sum]) => {
      const record = byNumber.get(number);
      return !record || !/^(?:Accepted|Superseded by \d{4})$/.test(record.status) || checksum(records[record.file]) !== sum;
    }).map(([number]) => `${number}: an accepted record was changed, removed or set to another status`),
  ];
}

test("the records are numbered from 0001 without a gap or a repeat", () => {
  assert.ok(Object.keys(files).length > 0);
  assert.deepEqual(numberingProblems(files), []);
  assert.match(numberingProblems({ "0001-a.md": "", "0003-b.md": "" }).join(), /0003-b\.md: expected number 0002/);
  assert.match(numberingProblems({ "0001-a.md": "", "0001-b.md": "" }).join(), /0001-b\.md: expected number 0002/);
  assert.match(numberingProblems({ "0001-a.md": "", "T-0002-b.md": "" }).join(), /not NNNN-short-name/);
});

test("every record has the format of the template, a known topic and status, and links that exist", () => {
  assert.deepEqual(formatProblems(files), []);
  const broken = (from, to) => {
    const text = files[first].replace(from, to);
    assert.notEqual(text, files[first]);
    return formatProblems({ ...files, [first]: text }).join("\n");
  };
  assert.match(broken(/^Topic: .+$/m, "Topic: Other"), /unknown topic/);
  assert.match(broken(/^Status: .+$/m, "Status: Done"), /unknown status/);
  assert.match(broken(/^Status: .+$/m, "Status: Superseded by 0999"), /no later record/);
  assert.match(broken(/\n\nTopic:/, "\nTopic:"), /blank line/);
  assert.match(broken(/^Date: .+$/m, "Date: 2026-02-30"), /is no date/);
  assert.match(broken("## How it is checked", "## Checks"), /the sections are not/);
  assert.match(broken("](../../CONTRIBUTING.md", "](../../NO-SUCH.md"), /NO-SUCH\.md does not exist/);
  assert.match(formatProblems({ [first]: files[first].replace(/^> .+$/gm, "").replace(/^Status: .+$/m, "Status: Accepted") }).join(), /needs a quotation/);
});

test("an accepted record keeps its text and number; only a later record supersedes it", () => {
  assert.deepEqual(rewrittenRecords(files, ACCEPTED), []);
  // The record is taken as accepted whatever its status is now, so that superseding it does not break this self-check.
  const text = files[first].replace(/^Status: .+$/m, "Status: Accepted");
  const change = (from, to) => rewrittenRecords({ ...files, [first]: text.replace(from, to) }, ACCEPTED).join();
  assert.match(change("## Links", "- Not met yet: my change.\n\n## Links"), /0001: an accepted record was changed/);
  assert.match(change("Status: Accepted", "Status: Proposed"), /0001: an accepted record was changed/);
  assert.equal(change("Status: Accepted", "Status: Superseded by 0002"), "");
  const { [first.slice(0, 4)]: removed, ...others } = ACCEPTED;
  assert.ok(removed);
  assert.match(rewrittenRecords({ ...files, [first]: text }, others).join(), /0001: accepted without a checksum/);
});

test("the templates name the topics and the sections that the records must have", () => {
  const template = read("doc/adr/_TEMPLATE.md");
  assert.ok(template.includes(`Topic: ${TOPICS.join(" | ")}\n`));
  const headings = (text) => [...text.matchAll(/^## (.+)$/gm)].map(([, name]) => name);
  assert.deepEqual(headings(template), headings(files[first]));
  assert.deepEqual(headings(read("doc/adr/_SPEC_TEMPLATE.md")).slice(0, 5), ["Need", "Evidence", "What was tried", "Test scenarios", "Design"]);
});

test("the overview lists every record once, under its topic, with its title, date and status", () => {
  assert.deepEqual(overviewProblems(files, overview), []);
  assert.match(overviewProblems(files, overview.replace(/^\| 0001 .*\n/m, "")).join(), /missing or wrong in the overview: .*0001/);
  assert.match(overviewProblems(files, overview.replace(/^(\| 0002 .*)Proposed/m, "$1Accepted")).join(), /0002/);
  assert.match(overviewProblems(files, overview.replace("### Tools", "### Safety")).join(), /missing or wrong in the overview: Tools/);
  for (const heading of ["Check a change", "Write a record"]) assert.match(overview, new RegExp(`^## ${heading}$`, "m"));
});

test("the files that agents and contributors read lead to the records", () => {
  const agents = read("AGENTS.md");
  assert.equal(/^## Decision records\n[\s\S]*?(?=\n## )/m.exec(withoutComments(agents))?.[0], AGENT_RULE);
  const core = parseRecords(files).filter(({ topic }) => IMPORTED_TOPICS.includes(topic)).map(({ file }) => `doc/adr/${file}`);
  for (const [file, prefix] of [["CLAUDE.md", "@"], ["GEMINI.md", "@./"]]) {
    const lines = withoutComments(read(file)).replace(/^```[\s\S]*?^```$/gm, "").split("\n");
    const expected = ["AGENTS.md", "doc/adr/README.md", ...core].map((target) => prefix + target);
    assert.deepEqual(expected.filter((line) => !lines.includes(line)), [], `${file} imports`);
    for (const line of lines.filter((entry) => entry.startsWith("@"))) assert.ok(fs.existsSync(path.join(ROOT, line.slice(1))), `${file}: ${line} exists`);
  }
  assert.ok(read(".github/copilot-instructions.md").includes("](../doc/adr/README.md)"));
  assert.ok(read("README.md").includes("](doc/adr/README.md)"));
  for (const file of ["CONTRIBUTING.md", ".github/pull_request_template.md"]) assert.match(read(file), /Check a change/, file);
  assert.ok(read("CONTRIBUTING.md").includes("](doc/adr/README.md#check-a-change)"));
  assert.ok(fs.existsSync(path.join(ADR_DIR, "README.md")));
});

test("only the decision of an accepted record covers an interface element", () => {
  const record = (status, section) => ({ "0001-a.md": `# 0001. A\n\nDate: 2026-12-31\n\nTopic: Tools\n\nStatus: ${status}\n\n## Context\n\nx\n\n## ${section}\n\nCovers: \`tool c64_x\`\n` });
  assert.deepEqual([...coveredElements(record("Accepted", "Decision"))], ["tool c64_x"]);
  assert.deepEqual([...coveredElements(record("Proposed", "Decision"))], []);
  assert.deepEqual([...coveredElements(record("Accepted", "Consequences"))], []);
});
