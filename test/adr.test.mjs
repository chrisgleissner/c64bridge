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
  "0001": "b6ae0b6d9f6506aad608e2c24b3329c24ec390cfed49a9fa2d810d596c8f2847",
  "0004": "47dd01581029140de9ff0ccdd005dcd7a98df400a26fc50f80926a6a9ee51df1",
  "0005": "6d7c34e9bbee5ebc1ac261f1f1805b7840da87f9c0289e4b320720c24c270d53",
  "0006": "dcb03fa046f8f0ff6ae6f2f54616c79518ed1dd33fd3b1d09bfff2fe282b6551",
  "0007": "14ad7e1c8412c3d21e87c56c5d099b8cc2309a14177470ef9e6ec9af0b6239c9",
  "0008": "c76f4d9031b6ad8c5e58dfb3b9f3379bf6f0d47f2c68798397de6c995daa8f5c",
  "0009": "460b68814be811649755e721911a67b007495cd4c1755dafe9ec1ae08f79ad52",
  "0010": "cdb763069323790ec67aec44a877e8fe1232284713f4da48413adb509333249e",
  "0011": "0c1047ac66473484c473265aafe06c7801aec853f5091ee378e539b3f3cc31fb",
  "0012": "d4dc9d075032b0904803feac615ef580ae1ff29875678bf9c16b1a5937367e3f",
  "0013": "d1bb9f6adcdab069299aea51f3df94e81fc6b79c18c370d7ce4aa4962cdad92c",
  "0014": "98f62199d9699a1c1fb6f770b6905baca0f6fb9c405ebf6b36af03c130684f89",
  "0015": "d6166924ffa27b156e9822945e205d05eb383b81236b19177f1c141ec13b70c6",
  "0016": "7c5f252d91694e28c17fe132c7b46b293127bced2a2856620cf6aeaba5698623",
  "0017": "91d3c75b85d0f39c0b455f328cb913cf2e39d018a19a6b973f141d05dc3d8034",
  "0018": "d9cdd6320fdad5aa014d4f1d4bc65552c447e6d2f64a0ab7766734cde56715ec",
  "0019": "474ad306f814ed3f786cdca6ce16911922815df869e6d9b6700b1ab0c1b47ab0",
  "0020": "b966ecff68bd1e691c22ad935bfb373a5d1a51dd64de1dbf776ca624f4431cec",
  "0021": "2227186586ea988f0c2d60ab539305d5ad4159968c2b8866e024628f4f2e795b",
  "0022": "14cc7ebcaf93d1f8c2d09063b61849431f585974c23f8a250049948ed72e4fa4",
  "0023": "4035909c75be18a107dc83f16e547a3f0ca41cbc37431875ada46f592795af7c",
  "0024": "b0ed6c7b98b74d11d78fa07b9cd16da4eca562bc010c5ad8867a4796b088406c",
  "0025": "b74a412bf4e05a5cc5388c6d04df188f4c15171961b975450a834c09d2084e4d",
  "0026": "3bb85f951a0ce03d21fb5482c9f995c51b3b739c7e6d2b436f1a46dbb0a9af49",
  "0027": "fbda8f0b69cf97ec159f40d5e93366250fa8bcaa8501a5a1f8811353e3626bc1",
  "0028": "84239e5e0405f075a453c4002e1ebc8caeebd9e3d0bca2a2cdf37be047a59903",
  "0029": "4e952dd864198e9d9fbb5048be2a30712bf58c0bf5a4100d8a9ecba1ed2dd9ef",
  "0030": "b158f192f4366eaab35639b8324417dadb4c31a669baff4f28fd4f188c50a771",
  "0031": "62d26843521499dd7e0cbe64ddd79f28ccf7c15a3f4a30f2c2740edc29cb8d58",
  "0032": "8501b5745e3048a8072ff3522b3bb5b18285a1abad9356774f636c4f810cf54b",
  "0033": "251faa4e746eab671c92400c3bb0b92694f9b169842119f00ba8bc343108c6e2",
  "0034": "c3d276276d6d92ca8c136e18f1b2ebbdd115581803fe8ce31a5e36c578fb68f9",
  "0035": "15db1eb3d041f9aba5ca229151f61cb48202edea531d63cb7d684b2505c03a3c",
  "0036": "97182053222eb93fd7215782f52b1340ba9d5a4aeec1e5de2d43f526841598fd",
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
  assert.match(broken("## Decision", "> \"Yes, do it.\"\n\n## Decision"), /does not quote a request/);
  assert.match(broken("## Decision", "The maintainer accepted this record after a summary.\n\n## Decision"), /does not quote a request/);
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
