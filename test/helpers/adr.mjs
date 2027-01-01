// Reads the decision records in doc/adr. The checks return problems instead of throwing, so that a test can feed them broken records.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const ADR_DIR = path.join(ROOT, "doc/adr");
export const TOPICS = ["Direction", "Tools", "Safety", "Knowledge", "Quality", "Package", "Process"];
/** Records with these topics are imported by the agent files, because they apply to every change. */
export const IMPORTED_TOPICS = ["Direction", "Process"];
const SECTIONS = ["Context", "Decision", "Consequences", "How it is checked", "Links"];
const HEADER = /^# (\d{4})\. (\S.*)\n\nDate: (\d{4}-\d{2}-\d{2})\n\nTopic: (.+)\n\nStatus: (.+)\n\n## Context\n/;
const STATUS = /^(?:Proposed|Accepted|Rejected|Superseded by (\d{4}))$/;

/** All Markdown files of the folder except the overview and the templates: {file: text}. */
export function readRecordFiles(dir = ADR_DIR) {
  return Object.fromEntries(fs.readdirSync(dir).filter((file) => file !== "README.md" && !file.startsWith("_")).sort()
    .map((file) => [file, fs.readFileSync(path.join(dir, file), "utf8").replaceAll("\r\n", "\n")]));
}

export function parseRecord(file, text) {
  const [, number, title, date, topic, status] = HEADER.exec(text) ?? [];
  const parts = text.split(/^## (.+)\n/m).slice(1);
  const sections = parts.flatMap((name, i) => (i % 2 === 0 ? [[name, parts[i + 1].trim()]] : []));
  return { file, number, title, date, topic, status, sections };
}

export const parseRecords = (files) => Object.entries(files).map(([file, text]) => parseRecord(file, text));

export function numberingProblems(files) {
  const names = Object.keys(files).sort();
  const problems = names.filter((name) => !/^\d{4}-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(name)).map((name) => `${name}: the name is not NNNN-short-name.md`);
  names.filter((name) => /^\d{4}-/.test(name)).forEach((name, i) => {
    const expected = String(i + 1).padStart(4, "0");
    if (name.slice(0, 4) !== expected) problems.push(`${name}: expected number ${expected}`);
  });
  return problems;
}

export function formatProblems(files) {
  const records = parseRecords(files);
  const numbers = new Set(records.map(({ number }) => number));
  return records.flatMap((record) => {
    const { file, number, title, date, topic, status, sections } = record;
    const problems = [];
    if (number === undefined) return [`${file}: the header is not title, Date, Topic and Status with a blank line between them`];
    if (number !== file.slice(0, 4)) problems.push(`the title has number ${number}`);
    if (title.endsWith(".")) problems.push("the title ends with a full stop");
    if (Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) problems.push(`${date} is no date`);
    if (!TOPICS.includes(topic)) problems.push(`unknown topic ${topic}`);
    const known = STATUS.exec(status);
    if (!known) problems.push(`unknown status ${status}`);
    else if (known[1] && (!numbers.has(known[1]) || known[1] <= number)) problems.push(`superseded by ${known[1]}, which is no later record`);
    if (sections.map(([name]) => name).join() !== SECTIONS.join()) problems.push(`the sections are not ${SECTIONS.join(", ")}`);
    for (const [name, body] of sections) if (!body) problems.push(`section ${name} is empty`);
    const section = Object.fromEntries(sections);
    const text = files[file];
    if (/^> /m.test(text) || /\bmaintainer (?:asked|wrote|said|decided|named|accepted this)\b/i.test(text)) problems.push("a record gives reasons of its own; it does not quote a request or tell who asked or approved");
    const links = [...(section.Links ?? "").matchAll(/\]\(([^)#]+)[^)]*\)/g)].map(([, target]) => target);
    if (new Set(links).size < 2) problems.push("fewer than two links");
    for (const [, target] of [...sections.map(([, body]) => body).join("\n").matchAll(/\]\(([^)#]+)[^)]*\)/g)]) {
      if (!/^https?:/.test(target) && !fs.existsSync(path.join(ADR_DIR, target))) problems.push(`${target} does not exist`);
    }
    return problems.map((problem) => `${file}: ${problem}`);
  });
}

/** Compares the tables under "## Overview" with the records. */
export function overviewProblems(files, overview) {
  const body = (/^## Overview\n([\s\S]*?)(?=^## )/m.exec(overview)?.[1] ?? "");
  const listed = [];
  let topic;
  for (const line of body.split("\n")) {
    topic = /^### (.+)$/.exec(line)?.[1] ?? topic;
    if (/^\| \d/.test(line)) listed.push(`${topic}: ${line}`);
  }
  const expected = TOPICS.flatMap((name) => parseRecords(files).filter((record) => record.topic === name)
    .map(({ number, title, file, date, status }) => `${name}: | ${number} | [${title}](${file}) | ${date} | ${status} |`));
  return [
    ...expected.filter((line) => !listed.includes(line)).map((line) => `missing or wrong in the overview: ${line}`),
    ...listed.filter((line, i) => !expected.includes(line) || listed.indexOf(line) !== i).map((line) => `no such record, or listed twice: ${line}`),
  ];
}

/** Interface elements that accepted records cover: lines "Covers: `<element>`" in the section Decision. */
export function coveredElements(files) {
  return new Set(parseRecords(files).filter(({ status }) => status === "Accepted")
    .flatMap(({ sections }) => [...(Object.fromEntries(sections).Decision ?? "").matchAll(/^Covers: `([^`]+)`$/gm)].map(([, element]) => element)));
}
