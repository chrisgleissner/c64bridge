import { readServedDocument } from "../servedDocuments.js";
import type { RagLanguage, RagReference } from "../rag/types.js";
import { listKnowledgeResources } from "../rag/knowledgeIndex.js";
import { selectPassage } from "../rag/retriever.js";
import { defineToolModule, type ToolExecutionContext } from "./types.js";
import { objectSchema, optionalSchema, stringSchema, numberSchema } from "./schema.js";
import { RESULT_TEXT_LIMIT } from "../mcp/resultLimit.js";
import { textResult } from "./responses.js";
import {
  ToolError,
  ToolExecutionError,
  ToolValidationError,
  toolErrorResult,
  unknownErrorResult,
} from "./errors.js";

interface RagRetrieveArgs extends Record<string, unknown> {
  q: string;
  k?: number;
}

const ragRetrieveArgsSchema = objectSchema<RagRetrieveArgs>({
  description: "Retrieve domain-specific references from the local C64 knowledge base using embeddings.",
  properties: {
    q: stringSchema({
      description: "Natural-language query.",
      minLength: 3,
      maxLength: 500,
    }),
    k: optionalSchema(
      numberSchema({
        description: "Maximum references (1-12).",
        integer: true,
        minimum: 1,
        maximum: 12,
        default: 3,
      }),
    ),
  },
  required: ["q"],
  additionalProperties: false,
});

type RagScope = "basic" | "asm" | "docs";

function createRagTool(scope: RagScope, options: { description: string; summary: string; tags: readonly string[] }) {
  // "docs" searches every index (curated specs, game development and Ultimate docs, repo docs) without a language filter.
  const language: RagLanguage | undefined = scope === "docs" ? undefined : scope;
  const primaryResourceUris = scope === "basic"
    ? ["c64://basic/spec", "c64://guide/bootstrap"]
    : scope === "asm"
      ? ["c64://assembly/6510-spec", "c64://guide/bootstrap"]
      : ["c64://gamedev/index", "c64://guide/index"];

  return {
    name: scope === "basic" ? "rag_retrieve_basic" : scope === "asm" ? "rag_retrieve_asm" : "rag_retrieve_docs",
    description:
      scope === "basic"
        ? "Retrieve BASIC references from local knowledge. See c64://basic/spec before coding."
        : scope === "asm"
          ? "Retrieve 6502/6510 assembly references from local knowledge. See c64://assembly/6510-spec."
          : "Search all curated C64 docs (hardware, game development, Ultimate devices such as REU, UCI, turbo and Upic, VIC-II, SID, memory) for a short targeted passage. Start at c64://gamedev/index for game requests.",
    summary: options.summary,
    inputSchema: ragRetrieveArgsSchema.jsonSchema,
    relatedResources:
      scope === "basic"
        ? ["c64://basic/spec"]
        : scope === "asm"
          ? ["c64://assembly/6510-spec"]
          : ["c64://gamedev/index"],
    relatedPrompts:
      scope === "basic"
        ? ["basic-program"]
        : scope === "asm"
          ? ["assembly-program"]
          : ["game-development"],
    tags: options.tags,
    prerequisites: [],
    examples: [
      {
        name: scope === "basic" ? "BASIC PRINT" : scope === "asm" ? "Raster IRQ" : "REU streaming",
        description: scope === "basic" ? "Find PRINT and device usage" : scope === "asm" ? "Find stable raster IRQ snippet" : "Find REU streaming guidance for Ultimate devices",
        arguments:
          scope === "basic"
            ? { q: "PRINT to device 4 form feed", k: 3 }
            : scope === "asm"
              ? { q: "stable raster irq acknowledge d019", k: 3 }
              : { q: "REU streaming", k: 3 },
      },
    ],
    workflowHints: scope === "docs"
      ? [
        "Use for a targeted lookup in the curated docs (hardware, Ultimate features, game techniques) instead of reading a whole resource.",
        "Read the linked c64:// resource when a hit is relevant but incomplete.",
      ]
      : scope === "basic"
      ? [
        "Use when the user needs BASIC examples or syntax reminders before coding.",
        "Summarise key references so the user knows where to look next.",
      ]
      : [
        "Call for assembly patterns, addressing tricks, or hardware explanations before writing code.",
        "Highlight registers or memory addresses found in the returned references.",
      ],
    async execute(args: unknown, ctx: ToolExecutionContext) {
      try {
        const parsed = ragRetrieveArgsSchema.parse(args ?? {});
        if (parsed.q.trim().length < 3) {
          throw new ToolValidationError("Query must contain at least 3 non-space characters.", {
            path: "$.q",
            details: { minLength: 3 },
          });
        }
        // An address instead of words: the text itself, for clients whose model cannot read resources.
        const address = scope === "docs" ? /^c64:\/\/[^\s#]+(?:#.*)?$/.exec(parsed.q.trim())?.[0] : undefined;
        if (address) {
          const [uri = "", ...fragment] = address.split("#");
          // Loaded here because the registry imports this module.
          const { toolRegistry } = await import("./registry/index.js");
          const document = readServedDocument(uri, fragment.join("#"), toolRegistry.list());
          if (!document) {
            throw new ToolValidationError(`There is no text at ${address}. Ask with words instead, or read c64://skills for the list of recipes.`, { path: "$.q" });
          }
          return textResult(document.text, { success: true, uri: document.uri });
        }
        const limit = parsed.k ?? 3;

        ctx.logger.debug("Retrieving RAG references", {
          language,
          queryLength: parsed.q.length,
          limit,
        });

        let refs: RagReference[];
        try {
          refs = await ctx.rag.retrieve(parsed.q, limit, language);
        } catch (error) {
          throw new ToolExecutionError("RAG retrieval failed", { cause: error });
        }

        const resources = listKnowledgeResources();
        const primaryResources = primaryResourceUris
          .map((uri) => resources.find((entry) => entry.uri === uri))
          .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));

        const ragCount = refs.length;

        // A search answers with sections; whole documents are named only when it found none.
        const text = ragCount
          ? refs.map((ref, index) => formatReference(index, ref, snippetBudget(refs.length), parsed.q)).join("\n")
          : ["Nothing found. General documents:", ...primaryResources.map((entry) => `- ${entry.uri}: ${entry.metadata.summary}`)].join("\n");

        const base = textResult(text, {
          success: true,
          language,
          limit,
          queryLength: parsed.q.length,
          count: ragCount,
        }, { covers: ["primaryResources", "refs"] });

        return {
          ...base,
          structuredContent: {
            type: "json" as const,
            data: {
              primaryResources: primaryResources.map((entry) => ({
                uri: entry.uri,
                name: entry.name,
                summary: entry.metadata.summary,
              })),
              refs: refs.map((ref) => serializeReference(ref, snippetBudget(refs.length), parsed.q)),
            },
          },
        };
      } catch (error) {
        if (error instanceof ToolError) {
          return toolErrorResult(error);
        }
        return unknownErrorResult(error);
      }
    },
  } as const;
}

function formatReference(index: number, ref: RagReference, snippetLimit: number, query: string): string {
  const locationParts: string[] = [];
  // The c64:// link names the same document as the repository path, and only the link can be read.
  if (ref.origin && !ref.uri?.startsWith("c64://")) {
    locationParts.push(ref.origin);
  }
  if (ref.uri && locationParts.length > 0 && ref.uri !== ref.origin) {
    locationParts.push(`link: ${ref.uri}`);
  } else if (locationParts.length === 0 && ref.uri) {
    locationParts.push(ref.uri);
  }
  if (ref.licenseSpdxId) locationParts.push(`license: ${ref.licenseSpdxId}`);
  if (!locationParts.length && ref.sourcePath) {
    locationParts.push(ref.sourcePath);
  }
  const location = locationParts.length ? locationParts.join(" | ") : "origin: unknown";
  const scoreLabel = Number.isFinite(ref.score) ? ref.score.toFixed(3) : "n/a";
  const snippet = formatSnippet(ref.snippet, snippetLimit, query);
  const header = `${index + 1}. ${location} (score=${scoreLabel}${ref.snippet.length > snippetLimit ? `, part of ${ref.snippet.length} characters` : ""})`;
  return snippet ? `${header}\n${snippet}` : header;
}

/**
 * The snippet as the text block shows it: line breaks kept (code and tables stay readable), each
 * line indented under the list number, cut to the same passage as the structured snippet.
 */
function formatSnippet(snippet: string, limit: number, query: string): string {
  const trimmed = snippet.replace(/\r\n?/g, "\n").trim();
  if (!trimmed) {
    return "";
  }
  return selectPassage(trimmed, query, limit).split("\n").map((line) => (line ? `   ${line}` : "")).join("\n");
}

const MAX_SNIPPET_CHARS = 1200;
/** Characters of the number and the address of a hit. */
const HIT_LINE_CHARS = 110;

/** Snippet limit of one hit: the hits together stay within the text of one result. */
export function snippetBudget(hitCount: number): number {
  if (hitCount <= 0) return MAX_SNIPPET_CHARS;
  return Math.min(MAX_SNIPPET_CHARS, Math.floor(RESULT_TEXT_LIMIT / hitCount) - HIT_LINE_CHARS);
}

export function serializeReference(ref: RagReference, snippetLimit = MAX_SNIPPET_CHARS, query?: string): Record<string, unknown> {
  const truncated = ref.snippet.length > snippetLimit;
  const payload: Record<string, unknown> = {
    snippet: selectPassage(ref.snippet, query, snippetLimit),
    score: ref.score,
  };
  if (truncated) {
    payload.truncated = true;
    payload.snippetChars = ref.snippet.length;
  }
  if (ref.origin) payload.origin = ref.origin;
  if (ref.uri) payload.uri = ref.uri;
  if (ref.sourcePath) payload.sourcePath = ref.sourcePath;
  if (ref.sourceUrl) payload.sourceUrl = ref.sourceUrl;
  if (ref.sourceRepoUrl) payload.sourceRepoUrl = ref.sourceRepoUrl;
  if (ref.licenseSpdxId) payload.spdxId = ref.licenseSpdxId;
  if (ref.attribution) payload.attribution = ref.attribution;
  return payload;
}

export const ragModule = defineToolModule({
  domain: "rag",
  summary: "Retrieval-augmented generation helpers for BASIC and assembly examples.",
  resources: [
    "c64://basic/spec",
    "c64://assembly/6510-spec",
    "c64://guide/index",
  ],
  prompts: ["basic-program", "assembly-program"],
  defaultTags: ["rag", "search"],
  supportedPlatforms: ["c64u", "u2", "vice"] as const,
  workflowHints: [
    "Call RAG tools when the user needs references or examples before generating new code.",
    "Summarise the number of refs returned and suggest follow-up actions like reading specific docs.",
  ],
  tools: [
    createRagTool("basic", {
      description: "Retrieve BASIC snippets, guidance, and discussion relevant to the provided query.",
      summary: "Returns BASIC-focused references from the local knowledge base.",
      tags: ["basic"],
    }),
    createRagTool("docs", {
      description: "Search all curated C64 documentation, including game development and Ultimate device features, for passages relevant to the query.",
      summary: "Returns references from the curated specs and docs (all indexes) without a BASIC/assembly filter.",
      tags: ["docs", "hardware", "gamedev"],
    }),
    createRagTool("asm", {
      description: "Retrieve 6502/6510 assembly routines and references relevant to the provided query.",
      summary: "Returns assembly-focused references from the local knowledge base.",
      tags: ["asm"],
    }),
  ],
});
