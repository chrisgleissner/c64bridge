/*
C64 Bridge - Local RAG Indexer
GPL-2.0-only
*/

import { withTaskStateLock } from "../taskStateLock.js";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EmbeddingIndexFile, EmbeddingRecord, RagLanguage } from "./types.js";
import fsSync from "node:fs";
import { LocalMiniHashEmbedding, type EmbeddingModel } from "./embeddings.js";
import { stripAssertionMarkers } from "../assertionMarkers.js";
import { SKILL_URI_PREFIX } from "../mcp/skills.js";
import { listKnowledgeResources } from "./knowledgeIndex.js";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ASSET_ROOT = process.env.C64BRIDGE_ASSET_ROOT ? path.resolve(process.env.C64BRIDGE_ASSET_ROOT) : PACKAGE_ROOT;
const BASIC_DIR = path.join(ASSET_ROOT, "data/basic/examples");
const ASM_DIR = path.join(ASSET_ROOT, "data/assembly/examples");
const EXTERNAL_DIR = path.join(ASSET_ROOT, "external");
const DOC_ROOT = path.join(ASSET_ROOT, "doc");
const SKILLS_ROOT = path.join(ASSET_ROOT, ".github/skills");
// Curated reference specs (memory map, VIC-II, SID, game development, Ultimate devices ...).
// Example sources and the context files are indexed through their own paths.
const DATA_ROOT = path.join(ASSET_ROOT, "data");
const SIDSOURCE_EXAMPLES_DIR = path.join(DATA_ROOT, "sound/examples");
const DATA_DOC_EXCLUDE_DIRS = new Set(["context", "basic/examples", "assembly/examples"]);
// Plans and reviews are internal engineering notes, not C64 reference material.
const DOC_EXCLUDE_DIRS = new Set(["plans", "reviews"]);
const CONTEXT_DIR = path.join(ASSET_ROOT, "data/context");
const BOOTSTRAP_PATH = path.join(CONTEXT_DIR, "bootstrap.md");
// RAG_DOC_FILES env var can add extra specific files, comma-separated
function envDocFiles(): string[] {
  return (process.env.RAG_DOC_FILES ?? "").split(",").map((entry) => entry.trim()).filter(Boolean).map((entry) => path.resolve(entry));
}

// Documents written for maintainers and agents of this repository, not C64 reference material
// (KNOWLEDGE-3): they outranked the curated documents for words like "NMI" or "compile".
const DEVELOPER_ONLY_FILES = new Set([
  ".github/prompts/steer.prompt.md",
  ".github/prompts/pr-converge.prompt.md",
  "AGENTS.md",
  "CLAUDE.md",
  "doc/developer.md",
  "doc/troubleshooting-mcp.md",
  "doc/agent-state-spec.md",
  "doc/hardening-behavior.md",
]);

// Historical records outside doc/plans and doc/reviews (disposition historical in doc/knowledge/inventory.tsv): dated
// notes that are not active guidance. knowledge:check fails while the index holds a chunk of a historical file.
const HISTORICAL_FILES = new Set([
  "doc/sidsource-1.3-handover.md",
]);

function isDeveloperOnlyFile(file: string): boolean {
  const relative = path.relative(ASSET_ROOT, path.resolve(file)).split(path.sep).join("/");
  return DEVELOPER_ONLY_FILES.has(relative) ||
    HISTORICAL_FILES.has(relative) ||
    relative.startsWith(".github/skills/pr-converge/") ||
    relative.startsWith("doc/audit/") ||
    // Rules and registers of the knowledge conformance process, not C64 reference material.
    relative.startsWith("doc/knowledge/");
}

function shouldExcludeDocFile(file: string): boolean {
  const absolute = path.resolve(file);
  const relativeToDoc = path.relative(DOC_ROOT, absolute);
  if (relativeToDoc === "" || relativeToDoc === ".") {
    return false;
  }
  if (relativeToDoc.startsWith("..") || path.isAbsolute(relativeToDoc)) {
    return false;
  }
  const [firstSegment] = relativeToDoc.split(path.sep);
  return firstSegment !== undefined && DOC_EXCLUDE_DIRS.has(firstSegment);
}

function isCuratedDataDoc(file: string): boolean {
  const relative = toPosixRelative(DATA_ROOT, path.resolve(file));
  if (relative.startsWith("..") || path.isAbsolute(relative) || !relative.includes("/")) {
    return false;
  }
  return ![...DATA_DOC_EXCLUDE_DIRS].some((dir) => relative === dir || relative.startsWith(`${dir}/`));
}

/** `<name>` of `.github/skills/<name>/SKILL.md`, which is served as `c64://skills/<name>`. */
function skillNameOf(file: string): string | undefined {
  return /^([a-z0-9-]+)\/SKILL\.md$/.exec(toPosixRelative(SKILLS_ROOT, path.resolve(file)))?.[1];
}

/** Repository paths of the documents that clients can read as `c64://` resources. */
const SERVED_FILES = new Set(listKnowledgeResources().map((resource) => resource.relativePath));

/**
 * Whether the default index build (buildAllIndexes without docFiles and without RAG_DOC_FILES) includes the Markdown
 * file `file` (absolute, or relative to the asset root): the curated data/** documents that are served as a `c64://`
 * resource, the bootstrap context file, the skills and Markdown in data/assembly/examples. A hit from any other file (prompts, doc/**, raw bench tables)
 * would point to a text that an MCP client cannot open.
 * knowledge:check compares this selection with the committed index, so a new document that the index lacks is found.
 */
export function isIndexedMarkdownFile(file: string): boolean {
  const absolute = path.resolve(ASSET_ROOT, file);
  if (path.extname(absolute).toLowerCase() !== ".md" || isDeveloperOnlyFile(absolute)) return false;
  if (absolute === path.resolve(BOOTSTRAP_PATH) || skillNameOf(absolute)) return true;
  // Example directories are indexed with their source files (ASM_EXTS includes .md).
  const inAsm = toPosixRelative(ASM_DIR, absolute);
  if (!inAsm.startsWith("..") && !path.isAbsolute(inAsm)) return true;
  return isCuratedDataDoc(absolute) && SERVED_FILES.has(toPosixRelative(ASSET_ROOT, absolute));
}

function resolveEmbeddingsDir(override?: string): string {
  return path.resolve(override ?? process.env.RAG_EMBEDDINGS_DIR ?? path.join(ASSET_ROOT, "data"));
}

function embeddingIndexPaths(dir: string) {
  return {
    basic: path.join(dir, "embeddings_basic.json"),
    asm: path.join(dir, "embeddings_asm.json"),
    mixed: path.join(dir, "embeddings_mixed.json"),
    hardware: path.join(dir, "embeddings_hardware.json"),
    other: path.join(dir, "embeddings_other.json"),
  };
}

export interface BuildIndexOptions {
  model: EmbeddingModel;
  embeddingsDir?: string;
  basicDirs?: string[];
  asmDirs?: string[];
  externalDirs?: string[];
  docFiles?: string[];
}

export async function ensureSeedDirs(): Promise<void> {
  await fs.mkdir(BASIC_DIR, { recursive: true });
  await fs.mkdir(ASM_DIR, { recursive: true });
  // External dir is created by the fetch CLI; ensure it exists for indexing if present
  if (!fsSync.existsSync(EXTERNAL_DIR)) {
    try { await fs.mkdir(EXTERNAL_DIR, { recursive: true }); } catch {}
  }
}

async function collectFiles(root: string, exts: string[]): Promise<string[]> {
  const results: string[] = [];
  async function walk(dir: string) {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (exts.includes(ext)) results.push(full);
      }
    }
  }
  await walk(root);
  return results.sort();
}

async function loadText(file: string): Promise<string> {
  return fs.readFile(file, "utf8");
}

function isWithinExternal(dir: string): boolean {
  const rel = path.relative(EXTERNAL_DIR, path.resolve(dir));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

async function resolveRepoMetadata(file: string): Promise<{ metadata: RepoMetadata | null; repoRoot?: string }> {
  let current = path.dirname(file);
  const visited: string[] = [];
  while (isWithinExternal(current)) {
    const resolved = path.resolve(current);
    if (repoMetadataCache.has(resolved)) {
      const cached = repoMetadataCache.get(resolved)!;
      for (const visit of visited) {
        repoMetadataCache.set(visit, cached);
      }
      return { metadata: cached, repoRoot: cached ? resolved : undefined };
    }
    const metadataPath = path.join(resolved, "_metadata.json");
    try {
      const raw = await fs.readFile(metadataPath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && parsed.type === "github" && typeof parsed.owner === "string" && typeof parsed.repo === "string") {
        const metadata: RepoMetadata = {
          type: "github",
          owner: parsed.owner,
          repo: parsed.repo,
          branch: typeof parsed.branch === "string" ? parsed.branch : undefined,
          repoUrl: typeof parsed.repoUrl === "string" ? parsed.repoUrl : `https://github.com/${parsed.owner}/${parsed.repo}`,
          license: parsed.license
            ? {
                spdxId: parsed.license.spdxId ?? null,
                name: parsed.license.name ?? null,
                url: parsed.license.url ?? null,
                attribution: parsed.license.attribution ?? null,
              }
            : null,
        };
        repoMetadataCache.set(resolved, metadata);
        for (const visit of visited) {
          repoMetadataCache.set(visit, metadata);
        }
        return { metadata, repoRoot: resolved };
      }
      repoMetadataCache.set(resolved, null);
    } catch (err) {
      if (err && typeof err === "object" && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT") {
        // ignore missing metadata file
      } else {
        repoMetadataCache.set(resolved, null);
      }
    }
    visited.push(resolved);
    if (resolved === EXTERNAL_DIR) break;
    const parent = path.dirname(resolved);
    if (parent === resolved) break;
    current = parent;
  }
  for (const visit of visited) {
    if (!repoMetadataCache.has(visit)) {
      repoMetadataCache.set(visit, null);
    }
  }
  return { metadata: null };
}

const BASIC_KEYWORDS = [
  "PRINT",
  "GOTO",
  "GOSUB",
  "FOR",
  "NEXT",
  "IF",
  "THEN",
  "REM",
  "POKE",
  "DATA",
  "READ",
  "INPUT",
  "RUN",
  "SYS",
  "RESTORE",
  "RETURN",
  "END",
  "TAB(",
  "TI$",
  "PEEK",
  "USR",
  "CHR$",
  "LEFT$",
  "RIGHT$",
];
const BASIC_KEYWORD_REGEX = BASIC_KEYWORDS.map((keyword) => {
  const escaped = escapeRegExp(keyword);
  if (/\w$/.test(keyword)) {
    return new RegExp(`\\b${escaped}\\b`, "i");
  }
  return new RegExp(`\\b${escaped}`, "i");
});

const ASM_OPCODES = new Set([
  "ADC", "AND", "ASL", "BCC", "BCS", "BEQ", "BIT", "BMI", "BNE", "BPL", "BRK", "BVC", "BVS",
  "CLC", "CLD", "CLI", "CLV", "CMP", "CPX", "CPY", "DEC", "DEX", "DEY", "EOR", "INC", "INX",
  "INY", "JMP", "JSR", "LDA", "LDX", "LDY", "LSR", "NOP", "ORA", "PHA", "PHP", "PLA", "PLP",
  "ROL", "ROR", "RTI", "RTS", "SBC", "SEC", "SED", "SEI", "STA", "STX", "STY", "TAX", "TAY",
  "TSX", "TXA", "TXS", "TYA",
]);

const ASM_DIRECTIVE_RE = /^\s*(?:!|\.)(?:byte|word|text|ascii|pet|fill|scr|org|addr|set|equ|macro|endm|include|ifdef|ifndef|endif)/i;
const ASM_OPCODE_RE = /^\s*(?:[A-Z_][\w]*\s*:\s*)?(?:\.\w+\s+)?([A-Z]{2,4})\b/;

const HARDWARE_KEYWORDS = [
  "SID", "VIC", "VIC-II", "VICII", "CIA", "CIA1", "CIA2", "6510", "6502", "6526", "COLOR RAM",
  "SPRITE", "RASTER", "KERNAL", "SCREEN RAM", "BORDER", "JOYSTICK", "SERIAL BUS", "IEC",
  "LORAM", "HIRAM", "CHAREN", "BASIC ROM", "KERNAL ROM", "ULTIMATE 64", "DMA", "NMI", "IRQ",
  "AUDIO FILTER", "VOICE 1", "VOICE 2", "VOICE 3",
];

const HARDWARE_DECIMAL_ADDRS = new Set([
  53248, 53249, 53250, 53251, 53252, 53253, 53254, 53255, 53256, 53257, 53258, 53259, 53260, 53261, 53262, 53263,
  53264, 53265, 53266, 53267, 53268, 53269, 53270, 53271, 53272, 53273, 53274, 53275, 53276, 53277, 53278, 53279,
  53280, 53281, 53282, 53283, 53284, 53285, 53286, 53287, 53288, 53289, 53290, 53291, 53292, 53293, 53294, 53295,
  54272, 54273, 54274, 54275, 54276, 54277, 54278, 54279, 54280, 54281, 54282, 54283, 54284, 54285, 54286, 54287,
  56320, 56321, 56322, 56323, 56324, 56325,
]);

const HARDWARE_HEX_ADDR_RE = /\$[D4F][0-9A-F]{3}\b|\$040[0-9A-F]\b/i;
const BASIC_DECIMAL_ADDR_RE = /\b53(26[0-9]|27[0-9]|28[0-9]|29[0-9])\b/;

const BASIC_EXTS = [".bas", ".txt"];
const ASM_EXTS = [".asm", ".s", ".a65", ".inc", ".mac", ".lst", ".pal", ".src", ".txt", ".md"];
const EXTERNAL_EXTS = Array.from(new Set([...BASIC_EXTS, ...ASM_EXTS, ".seq"]));

interface TextAnalysis {
  basicScore: number;
  asmScore: number;
  hardwareScore: number;
  basicLines: number;
  asmLines: number;
}

interface FileSource {
  file: string;
  root: string;
}

interface RepoLicenseMetadata {
  spdxId?: string | null;
  name?: string | null;
  url?: string | null;
  attribution?: string | null;
}

interface RepoMetadata {
  type: "github";
  owner: string;
  repo: string;
  branch?: string;
  repoUrl: string;
  license?: RepoLicenseMetadata | null;
}

interface PreparedFile {
  file: string;
  root: string;
  text: string;
  mtimeMs: number;
  sourceUrl?: string;
  sourceRepoUrl?: string;
  license?: string;
  licenseSpdxId?: string;
  licenseName?: string;
  licenseUrl?: string;
  attribution?: string;
  origin?: string; // e.g. data/drive/drive-spec.md#Errors or c64://skills/memory-debug#Execution
}

const CATEGORY_LIST: RagLanguage[] = ["basic", "asm", "mixed", "hardware", "other"];
const BASIC_SCORE_THRESHOLD = 4;
const ASM_SCORE_THRESHOLD = 4;
const HARDWARE_SCORE_THRESHOLD = 2;
const repoMetadataCache = new Map<string, RepoMetadata | null>();

function analyzeText(text: string): TextAnalysis {
  const lines = text.split(/\r?\n/);
  let basicScore = 0;
  let asmScore = 0;
  let hardwareScore = 0;
  let basicLines = 0;
  let asmLines = 0;
  const lowered = text.toLowerCase();
  if (/```(?:basic|commodore|cbm-basic)/.test(lowered)) {
    basicScore += 4;
  }
  if (/```(?:asm|assembly|ca65|acme|kickass)/.test(lowered)) {
    asmScore += 4;
  }
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    const upper = trimmed.toUpperCase();

    if (/^\d{1,5}\s/.test(trimmed)) {
      basicScore += 3;
      basicLines++;
    }
    if (BASIC_DECIMAL_ADDR_RE.test(trimmed)) {
      hardwareScore += 1;
    }
    if (BASIC_KEYWORD_REGEX.some((regex) => regex.test(trimmed))) {
      basicScore += 1;
    }
    if (/\bREM\b/i.test(trimmed) || /\bPRINT\b/i.test(trimmed) || /\bINPUT\b/i.test(trimmed)) {
      basicScore += 1;
    }

    if (/^\s*\*\s*=\s*\$?[0-9A-F]{3,4}/i.test(trimmed)) {
      asmScore += 3;
      asmLines++;
    }
    if (/^\s*;/.test(trimmed)) {
      asmScore += 1;
    }

    if (ASM_DIRECTIVE_RE.test(trimmed)) {
      asmScore += 2;
      asmLines++;
    } else {
      const match = ASM_OPCODE_RE.exec(upper);
      if (match) {
        const opcode = match[1];
        if (opcode && ASM_OPCODES.has(opcode)) {
          asmScore += 2;
          asmLines++;
        }
      }
    }
    if (/\#?\$[0-9A-F]{2,4}/i.test(trimmed)) {
      asmScore += 1;
      hardwareScore += 0.5;
    }

    if (HARDWARE_HEX_ADDR_RE.test(trimmed)) {
      hardwareScore += 1;
    }
    const decimalMatches = trimmed.match(/\b\d{4,5}\b/g);
    if (decimalMatches) {
      for (const token of decimalMatches) {
        const value = Number(token);
        if (HARDWARE_DECIMAL_ADDRS.has(value)) {
          hardwareScore += 1;
        }
      }
    }
    for (const keyword of HARDWARE_KEYWORDS) {
      if (upper.includes(keyword)) {
        hardwareScore += 1;
        break;
      }
    }
  }
  return { basicScore, asmScore, hardwareScore, basicLines, asmLines };
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function decideCategory(analysis: TextAnalysis, ext: string, root: string): RagLanguage {
  const lowerExt = ext.toLowerCase();
  const hasBasic = analysis.basicScore >= BASIC_SCORE_THRESHOLD || analysis.basicLines >= 3;
  const hasAsm = analysis.asmScore >= ASM_SCORE_THRESHOLD || analysis.asmLines >= 3;
  const hasHardware = analysis.hardwareScore >= HARDWARE_SCORE_THRESHOLD;

  if (hasBasic && hasAsm) return "mixed";
  if (hasBasic) return "basic";
  if (hasAsm) return "asm";
  if (hasHardware) return "hardware";

  if (lowerExt === ".bas" || root === BASIC_DIR) return "basic";
  if ([".asm", ".s", ".a65", ".inc", ".mac", ".lst", ".pal", ".src"].includes(lowerExt) || root === ASM_DIR) {
    return "asm";
  }
  return "other";
}

function toPosixRelative(from: string, to: string): string {
  return path.relative(from, to).split("\\").join("/");
}

function nameRelativeTo(root: string, file: string): string {
  return toPosixRelative(root, file);
}

function sanitizeSectionTitle(input: string): string {
  const trimmed = input.trim().replace(/\s+/g, " ");
  if (!trimmed) return "section";
  const collapsed = trimmed.replace(/[^A-Za-z0-9 -]/g, "").trim();
  const normalized = collapsed || "section";
  return normalized
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 60);
}

function detectHeadingCandidate(paragraph: string): string | null {
  const singleLine = !/\n/.test(paragraph);
  if (!singleLine) return null;
  const trimmed = paragraph.trim();
  if (!trimmed) return null;
  if (trimmed.length > 80) return null;
  if (/^chapter\s+\d+/i.test(trimmed)) return trimmed;
  if (/^(section|appendix|part)\b/i.test(trimmed)) return trimmed;
  if (/^\d+(?:\.\d+)*\s+[A-Za-z]/.test(trimmed)) return trimmed;
  const letters = trimmed.replace(/[^A-Za-z]/g, "");
  if (letters.length < 4) return null;
  const uppercase = letters.replace(/[^A-Z]/g, "");
  const lowercase = letters.replace(/[^a-z]/g, "");
  const uppercaseRatio = uppercase.length / letters.length;
  if (uppercaseRatio >= 0.7 && lowercase.length <= 2) {
    return trimmed;
  }
  return null;
}

function chunkPlainTextSections(text: string, filePath: string): Array<{ text: string; origin: string }> {
  const normalized = text.replace(/\r\n?/g, "\n");
  const pages = normalized.split(/\f+/);
  const relativePath = toPosixRelative(process.cwd(), filePath);
  const results: Array<{ text: string; origin: string }> = [];

  const pushChunk = (payload: string[], sectionTitle: string, sequence: number) => {
    if (!payload.length) return;
    const body = payload.join("\n\n").trim();
    if (!body) return;
    const suffix = sequence > 1 ? `-${sequence}` : "";
    const origin = `${relativePath}#${sanitizeSectionTitle(sectionTitle)}${suffix}`;
    results.push({ text: body, origin });
  };

  pages.forEach((pageText, pageIndex) => {
    const pageTag = `Page-${pageIndex + 1}`;
    const paragraphs = pageText.split(/\n{2,}/);
    let sectionTitle = pageTag;
    let payload: string[] = [];
    let charCount = 0;
    let chunkSequence = 1;

    const flush = () => {
      pushChunk(payload, sectionTitle, chunkSequence);
      if (payload.length) {
        chunkSequence += 1;
      }
      payload = [];
      charCount = 0;
    };

    for (const rawParagraph of paragraphs) {
      const paragraph = rawParagraph.trim();
      if (!paragraph) continue;
      const heading = detectHeadingCandidate(paragraph);
      if (heading) {
        flush();
        sectionTitle = heading;
        chunkSequence = 1;
        payload.push(paragraph);
        charCount = paragraph.length;
        continue;
      }
      const additionLength = payload.length ? paragraph.length + 2 : paragraph.length;
      if (charCount + additionLength > 1600) {
        flush();
      }
      payload.push(paragraph);
      charCount += additionLength;
    }

    flush();
  });

  if (results.length === 0) {
    const fallbackOrigin = `${relativePath}#Full`;
    return [{ text: normalized, origin: fallbackOrigin }];
  }

  return results;
}

/** For a model without whole numbers: four decimals keep the ranking and take half the space of a float32 written out in full. Adding 0 turns -0 into 0. */
export function storedComponent(value: number): number {
  return Math.round(value * 10_000) / 10_000 + 0;
}

async function buildIndexForCategory(
  category: RagLanguage,
  files: PreparedFile[],
  model: EmbeddingModel,
): Promise<EmbeddingIndexFile> {
  const records: EmbeddingRecord[] = [];
  const sorted = [...files].sort((a, b) => nameRelativeTo(a.root, a.file).localeCompare(nameRelativeTo(b.root, b.file)));
  for (const entry of sorted) {
    // A model with whole numbers computes them again from the text; the package is a tenth smaller without them.
    const embedded = await model.embed(entry.text);
    const vector = model.whole ? undefined : Array.from(embedded, storedComponent);
    records.push({
      name: nameRelativeTo(entry.root, entry.file),
      language: category,
      ...(vector ? { vector } : {}),
      text: entry.text,
      sourcePath: toPosixRelative(process.cwd(), entry.file),
      sourceMtimeMs: entry.mtimeMs,
      sourceUrl: entry.sourceUrl,
      sourceRepoUrl: entry.sourceRepoUrl,
      license: entry.license,
      licenseSpdxId: entry.licenseSpdxId,
      licenseName: entry.licenseName,
      licenseUrl: entry.licenseUrl,
      attribution: entry.attribution,
      origin: entry.origin,
    });
  }
  return { dim: model.dim, model: model.constructor.name, records };
}

async function writeIndexes(files: Array<[string, string]>, publishIf?: () => Promise<boolean>): Promise<boolean> {
  const dir = path.dirname(files[0][0]);
  await fs.mkdir(dir, { recursive: true });
  const stagingDir = await fs.mkdtemp(path.join(dir, ".rag-stage-"));
  const staged: Array<{ next: string; target: string; previous?: string }> = [];
  const replaced: typeof staged = [];
  try {
    for (const [target, contents] of files) {
      const existing = await fs.readFile(target, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (existing === contents) continue;
      const next = path.join(stagingDir, path.basename(target));
      const previous = existing === undefined ? undefined : next + ".previous";
      await fs.writeFile(next, contents, "utf8");
      if (previous) await fs.copyFile(target, previous);
      staged.push({ next, target, previous });
    }
    if (publishIf && !(await publishIf())) return false;
    // Finish staging before replacing any live index. Roll back completed
    // replacements if a later rename fails.
    for (const entry of staged) {
      await fs.rename(entry.next, entry.target);
      replaced.push(entry);
    }
    return true;
  } catch (error) {
    const rollback = await Promise.allSettled(replaced.map(({ previous, target }) => previous
      ? fs.rename(previous, target)
      : fs.rm(target, { force: true })));
    for (const result of rollback) {
      if (result.status === "rejected") console.warn("RAG index rollback error", result.reason);
    }
    throw error;
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true });
  }
}

async function collectSources({ basicDirs, asmDirs, externalDirs, docFiles, embeddingsDir }: Omit<BuildIndexOptions, "model">) {
  const docs = docFiles ?? [
    ...(await collectFiles(DATA_ROOT, [".md"])).filter(isIndexedMarkdownFile),
    ...(await collectFiles(SKILLS_ROOT, [".md"])).filter(isIndexedMarkdownFile),
    ...await collectFiles(SIDSOURCE_EXAMPLES_DIR, [".yaml", ".yml"]),
    ...envDocFiles(),
  ];
  const dir = resolveEmbeddingsDir(embeddingsDir);
  const indexFiles = new Set([...Object.values(embeddingIndexPaths(dir)), freshnessCheckpointPath(dir)]);
  const externalRoots = (externalDirs ?? [EXTERNAL_DIR]).map((dir) => path.resolve(dir));
  const sourcesConfig = [
    ...(basicDirs ?? [BASIC_DIR]).map((root) => ({ root: path.resolve(root), exts: BASIC_EXTS })),
    ...(asmDirs ?? [ASM_DIR]).map((root) => ({ root: path.resolve(root), exts: ASM_EXTS })),
    ...externalRoots.map((root) => ({ root, exts: EXTERNAL_EXTS })),
  ];

  const candidates: FileSource[] = [];
  for (const { root, exts } of sourcesConfig) {
    for (const file of await collectFiles(root, exts)) candidates.push({ file, root });
  }

  const contextSet = new Set([BOOTSTRAP_PATH]);
  for (const file of [...docs.filter((file) => !shouldExcludeDocFile(file)), ...contextSet]) {
    if ((await statOrMissing(file))?.isFile()) candidates.push({ file: path.resolve(file), root: process.cwd() });
  }

  const seen = new Set<string>();
  const sources = candidates.filter(({ file }) => {
    if (seen.has(file) || isDeveloperOnlyFile(file) || indexFiles.has(file)) return false;
    seen.add(file);
    return true;
  });
  return { sources, externalRoots, contextSet };
}

async function statOrMissing(file: string) {
  return fs.stat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}

async function fileStamp(file: string) {
  const stat = await statOrMissing(file);
  return stat?.isFile() ? [stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino] : null;
}

export async function sourceSignature(): Promise<string> {
  const { sources } = await collectSources({});
  const files = new Set(sources.map(({ file }) => file));
  // External source URLs and licenses also depend on their ancestor metadata files.
  for (const { file } of sources) {
    for (let dir = path.dirname(file); isWithinExternal(dir); dir = path.dirname(dir)) {
      files.add(path.join(dir, "_metadata.json"));
      if (dir === EXTERNAL_DIR) break;
    }
  }
  const stamps = await Promise.all([...files].sort().map(async (file) => [file, await fileStamp(file)]));
  return createHash("sha256").update(JSON.stringify([process.cwd(), stamps])).digest("hex");
}

export function freshnessCheckpointPath(embeddingsDir: string): string {
  return path.join(embeddingsDir, ".rag-freshness");
}

export async function writeFreshnessCheckpoint(embeddingsDir: string, stamp: string): Promise<void> {
  await writeIndexes([[freshnessCheckpointPath(embeddingsDir), stamp]]);
}

export async function indexSignature(embeddingsDir: string): Promise<string> {
  const paths = embeddingIndexPaths(embeddingsDir);
  return JSON.stringify(await Promise.all(CATEGORY_LIST.map((category) => fileStamp(paths[category]))));
}

export async function buildAllIndexes(options: BuildIndexOptions & {
  publishIf?: () => Promise<boolean>;
  onPublished?: () => Promise<void>;
}): Promise<LoadedIndexes | undefined> {
  await ensureSeedDirs();
  repoMetadataCache.clear();

  const { model } = options;
  const paths = embeddingIndexPaths(resolveEmbeddingsDir(options.embeddingsDir));
  const { sources, externalRoots, contextSet } = await collectSources(options);
  const preparedByCategory: Record<RagLanguage, PreparedFile[]> = {
    basic: [],
    asm: [],
    mixed: [],
    hardware: [],
    other: [],
  };

  for (const source of sources) {
    const stat = await fs.stat(source.file);
    if (!stat.isFile()) continue;
    let text = await loadText(source.file);
    // Assertion markers are audit metadata, stripped from every served Markdown text (src/assertionMarkers.ts).
    if (path.extname(source.file).toLowerCase() === ".md") text = stripAssertionMarkers(text);

    // Resolve provenance/metadata (GitHub origin and license) once per file
    const provenance = await resolveProvenance(source.file);

    // Documents and skills are chunked by sections; a context file is one chunk
    const absoluteFile = path.resolve(source.file);
    const ext = path.extname(absoluteFile).toLowerCase();
    const isMarkdown = ext === ".md";
    const isContext = contextSet.has(absoluteFile);
    const isDocFile =
      isMarkdown &&
      (absoluteFile.startsWith(path.resolve(DOC_ROOT) + path.sep) || skillNameOf(absoluteFile) !== undefined ||
        (absoluteFile.startsWith(path.resolve(DATA_ROOT) + path.sep) && isCuratedDataDoc(absoluteFile)));
    const isExternalFile = externalRoots.some((root) => absoluteFile === root || absoluteFile.startsWith(root + path.sep));
    const isPlainText = ext === ".txt" || ext === ".text";
    const isSidSourceExample = (ext === ".yaml" || ext === ".yml") &&
      absoluteFile.startsWith(SIDSOURCE_EXAMPLES_DIR + path.sep);

    if (isDocFile) {
      const chunks = chunkMarkdownSections(stripAssertionMarkers(text), source.file);
      for (const chunk of chunks) {
        const analysis = analyzeText(chunk.text);
        const category = decideCategory(analysis, path.extname(source.file), source.root);
        preparedByCategory[category].push({
          file: source.file,
          root: source.root,
          text: addProvenanceComment(chunk.text, chunk.origin),
          mtimeMs: stat.mtimeMs,
          sourceUrl: provenance.sourceUrl,
          sourceRepoUrl: provenance.sourceRepoUrl,
          license: provenance.licenseLabel,
          licenseSpdxId: provenance.licenseSpdxId,
          licenseName: provenance.licenseName,
          licenseUrl: provenance.licenseUrl,
          attribution: provenance.attribution,
          origin: chunk.origin,
        });
      }
      continue;
    }

    if (isSidSourceExample) {
      // Index the annotated header and a short source excerpt. Large scores
      // are available in full through their file-backed knowledge resource.
      const excerpt = text.split(/\r?\n/).slice(0, 24).join("\n");
      preparedByCategory.other.push({
        file: source.file, root: source.root, text: excerpt, mtimeMs: stat.mtimeMs,
        ...provenance, license: provenance.licenseLabel,
      });
      continue;
    }

    if (isContext) {
      const origin = path.relative(process.cwd(), source.file).split(path.sep).join("/");
      const analysis = analyzeText(text);
      const category = decideCategory(analysis, path.extname(source.file), source.root);
      preparedByCategory[category].push({
        file: source.file,
        root: source.root,
        text: addProvenanceComment(text, origin),
        mtimeMs: stat.mtimeMs,
        sourceUrl: provenance.sourceUrl,
        sourceRepoUrl: provenance.sourceRepoUrl,
        license: provenance.licenseLabel,
        licenseSpdxId: provenance.licenseSpdxId,
        licenseName: provenance.licenseName,
        licenseUrl: provenance.licenseUrl,
        attribution: provenance.attribution,
        origin,
      });
      continue;
    }

    if (isExternalFile && isPlainText) {
      const chunks = chunkPlainTextSections(text, source.file);
      for (const chunk of chunks) {
        const analysis = analyzeText(chunk.text);
        const category = decideCategory(analysis, ext, source.root);
        preparedByCategory[category].push({
          file: source.file,
          root: source.root,
          text: addProvenanceComment(chunk.text, chunk.origin),
          mtimeMs: stat.mtimeMs,
          sourceUrl: provenance.sourceUrl,
          sourceRepoUrl: provenance.sourceRepoUrl,
          license: provenance.licenseLabel,
          licenseSpdxId: provenance.licenseSpdxId,
          licenseName: provenance.licenseName,
          licenseUrl: provenance.licenseUrl,
          attribution: provenance.attribution,
          origin: chunk.origin,
        });
      }
      continue;
    }

    // Default: treat as a single record (BASIC/ASM/external)
    {
      const analysis = analyzeText(text);
      const category = decideCategory(analysis, ext, source.root);
      preparedByCategory[category].push({
        file: source.file,
        root: source.root,
        text,
        mtimeMs: stat.mtimeMs,
        sourceUrl: provenance.sourceUrl,
        sourceRepoUrl: provenance.sourceRepoUrl,
        license: provenance.licenseLabel,
        licenseSpdxId: provenance.licenseSpdxId,
        licenseName: provenance.licenseName,
        licenseUrl: provenance.licenseUrl,
        attribution: provenance.attribution,
      });
    }
  }

  const indexes: LoadedIndexes = {};
  const files: Array<[string, string]> = [];
  for (const category of CATEGORY_LIST) {
    const index = await buildIndexForCategory(category, preparedByCategory[category], model);
    if (!isValidIndex(index, category, model.dim)) throw new Error(`Invalid generated ${category} RAG index`);
    indexes[category] = index;
    files.push([paths[category], JSON.stringify(index)]);
  }

  return withTaskStateLock(freshnessCheckpointPath(resolveEmbeddingsDir(options.embeddingsDir)), async () => {
    if (!(await writeIndexes(files, options.publishIf))) return undefined;
    await options.onPublished?.();
    return indexes;
  });
}

// --- Helpers ---

const MARKDOWN_SECTION_LIMIT = 2500;
const MARKDOWN_CHUNK_TARGET = 1800;

interface MarkdownBlock {
  readonly lines: string[];
  readonly fenced: boolean;
}

const FENCE_RE = /^\s*(```|~~~)/;
const TABLE_ROW_RE = /^\s*\|.*\|\s*$/;
const TABLE_RULE_RE = /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/;

/** Splits text into blocks separated by blank lines. Blank lines inside a code fence do not end a block. */
function splitMarkdownBlocks(content: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let current: string[] = [];
  let fenced = false;
  let inFence = false;
  const flush = () => {
    if (current.length > 0) blocks.push({ lines: current, fenced });
    current = [];
    fenced = false;
  };
  for (const line of content.split("\n")) {
    if (FENCE_RE.test(line)) {
      if (!inFence) fenced = true;
      inFence = !inFence;
      current.push(line);
      continue;
    }
    if (!inFence && line.trim() === "") {
      flush();
      continue;
    }
    current.push(line);
  }
  flush();
  return blocks;
}

/** Splits one oversized block on line boundaries. Table headers and code fences are repeated so every piece stays well formed. */
function splitOversizedBlock(block: MarkdownBlock, max: number): string[] {
  const lines = block.lines.flatMap((line) => {
    if (line.length <= max) return [line];
    const parts: string[] = [];
    for (let i = 0; i < line.length; i += max) parts.push(line.slice(i, i + max));
    return parts;
  });
  let prefix: string[] = [];
  let body = lines;
  let suffix: string[] = [];
  if (block.fenced && lines.length >= 2 && FENCE_RE.test(lines[0]!)) {
    const open = lines[0]!;
    const closed = FENCE_RE.test(lines[lines.length - 1]!) && lines.length > 1;
    prefix = [open];
    body = lines.slice(1, closed ? -1 : undefined);
    suffix = [closed ? lines[lines.length - 1]! : open.match(FENCE_RE)![1]!];
  } else if (lines.length >= 3 && TABLE_ROW_RE.test(lines[0]!) && TABLE_RULE_RE.test(lines[1]!)) {
    prefix = lines.slice(0, 2);
    body = lines.slice(2);
  }
  const overhead = prefix.join("\n").length + suffix.join("\n").length + 2;
  const budget = Math.max(200, max - overhead);
  const pieces: string[] = [];
  let group: string[] = [];
  let size = 0;
  const flush = () => {
    if (group.length === 0) return;
    pieces.push([...prefix, ...group, ...suffix].join("\n"));
    group = [];
    size = 0;
  };
  for (const line of body) {
    if (size + line.length + 1 > budget) flush();
    group.push(line);
    size += line.length + 1;
  }
  flush();
  return pieces;
}

function splitOversizedSection(content: string, max: number): string[] {
  const pieces: string[] = [];
  let buf = "";
  for (const block of splitMarkdownBlocks(content)) {
    const text = block.lines.join("\n");
    if (text.length > max) {
      if (buf) pieces.push(buf);
      buf = "";
      pieces.push(...splitOversizedBlock(block, max));
    } else if (buf && buf.length + 2 + text.length > max) {
      pieces.push(buf);
      buf = text;
    } else {
      buf = buf ? `${buf}\n\n${text}` : text;
    }
  }
  if (buf) pieces.push(buf);
  return pieces;
}

function isHeadingOnly(text: string): boolean {
  return text.split("\n").every((line) => line.trim() === "" || /^#{1,6}\s/.test(line));
}

export function chunkMarkdownSections(text: string, filePath: string): Array<{ text: string; origin: string }> {
  // Split on H1-H3 headers and keep each header with its content. Sections above
  // MARKDOWN_SECTION_LIMIT are packed into pieces of at most MARKDOWN_CHUNK_TARGET
  // characters; blocks that are still too long are split on line boundaries.
  const lines = text.split(/\r?\n/);
  const headerRe = /^(#{1,3})\s+(.*)$/; // matches '#', '##', or '###'
  const chunks: Array<{ title: string; lines: string[] }> = [];
  let current: { title: string; lines: string[] } | null = null;
  for (const line of lines) {
    const m = headerRe.exec(line);
    if (m) {
      if (current) chunks.push(current);
      current = { title: m[2].trim(), lines: [line] };
    } else if (current) {
      current.lines.push(line);
    } else {
      // preamble before first header
      current = { title: "Preamble", lines: [line] };
    }
  }
  if (current) chunks.push(current);

  const results: Array<{ text: string; origin: string }> = [];
  const skill = skillNameOf(filePath);
  const source = skill ? `${SKILL_URI_PREFIX}${skill}` : toPosixRelative(process.cwd(), filePath);
  for (const c of chunks) {
    const origin = `${source}#${c.title}`;
    const content = c.lines.join("\n").trim();
    if (content.length === 0 || isHeadingOnly(content)) continue;
    const pieces = content.length > MARKDOWN_SECTION_LIMIT
      ? splitOversizedSection(content, MARKDOWN_CHUNK_TARGET)
      : [content];
    for (const piece of pieces) {
      if (piece.trim().length === 0 || isHeadingOnly(piece)) continue;
      results.push({ text: piece, origin });
    }
  }
  return results;
}

function addProvenanceComment(content: string, origin: string | undefined): string {
  if (!origin) return content;
  return `<!-- Source: ${origin} -->\n${content}`;
}

async function resolveProvenance(filePath: string): Promise<{
  sourceUrl?: string;
  sourceRepoUrl?: string;
  licenseLabel?: string;
  licenseSpdxId?: string;
  licenseName?: string;
  licenseUrl?: string;
  attribution?: string;
}> {
  let sourceUrl: string | undefined;
  let sourceRepoUrl: string | undefined;
  let licenseSpdxId: string | undefined;
  let licenseName: string | undefined;
  let licenseUrl: string | undefined;
  let attribution: string | undefined;

  const { metadata, repoRoot } = await resolveRepoMetadata(filePath);
  if (metadata?.type === "github" && repoRoot) {
    sourceRepoUrl = metadata.repoUrl;
    const branch = metadata.branch ?? "main";
    const repoRelative = path.relative(repoRoot, filePath);
    if (!repoRelative.startsWith("..")) {
      const encodedPath = repoRelative
        .split(path.sep)
        .map((segment) => encodeURIComponent(segment))
        .join("/");
      sourceUrl = `${metadata.repoUrl}/blob/${branch}/${encodedPath}`;
    }
    if (metadata.license) {
      const spdx = metadata.license.spdxId ?? undefined;
      if (spdx && spdx !== "NOASSERTION") {
        licenseSpdxId = spdx;
      }
      licenseName = metadata.license.name ?? undefined;
      licenseUrl = metadata.license.url ?? undefined;
      attribution = metadata.license.attribution ?? undefined;
    }
  }

  let licenseLabel: string | undefined;
  if (metadata?.type === "github") {
    if (licenseSpdxId) licenseLabel = licenseSpdxId;
    else if (licenseName) licenseLabel = licenseName;
    else licenseLabel = "UNKNOWN";
  }

  return { sourceUrl, sourceRepoUrl, licenseLabel, licenseSpdxId, licenseName, licenseUrl, attribution };
}

export interface LoadedIndexes {
  basic?: EmbeddingIndexFile;
  asm?: EmbeddingIndexFile;
  mixed?: EmbeddingIndexFile;
  hardware?: EmbeddingIndexFile;
  other?: EmbeddingIndexFile;
}

function isValidIndex(value: unknown, category: RagLanguage, expectedDim?: number): value is EmbeddingIndexFile {
  if (!value || typeof value !== "object") return false;
  const { dim, model, records } = value as Partial<EmbeddingIndexFile>;
  if (typeof dim !== "number" || !Number.isSafeInteger(dim) || dim <= 0 ||
      (expectedDim !== undefined && dim !== expectedDim) || typeof model !== "string" || !model ||
      !Array.isArray(records)) return false;
  return records.every((record) => record &&
    typeof record.name === "string" && record.language === category && typeof record.text === "string" &&
    typeof record.sourcePath === "string" && Number.isFinite(record.sourceMtimeMs) &&
    (record.vector === undefined
      ? model === LocalMiniHashEmbedding.name
      : Array.isArray(record.vector) && record.vector.length === dim && record.vector.every(Number.isFinite)) &&
    [record.origin, record.sourceUrl, record.sourceRepoUrl, record.license, record.licenseSpdxId,
      record.licenseName, record.licenseUrl, record.attribution]
      .every((field) => field === undefined || typeof field === "string"));
}

export async function loadIndexes(opts: { embeddingsDir?: string; expectedDim?: number } = {}): Promise<LoadedIndexes> {
  const result: LoadedIndexes = {};
  const paths = embeddingIndexPaths(resolveEmbeddingsDir(opts.embeddingsDir));
  for (const category of CATEGORY_LIST) {
    const file = paths[category];
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(file, "utf8"));
      if (!isValidIndex(parsed, category, opts.expectedDim)) throw new Error("Invalid index shape or record");
      result[category] = parsed;
    } catch (error) {
      console.warn(`RAG index unavailable at ${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return result;
}
