/** The texts behind the c64:// addresses, for resources/read and for c64_rag, which serves models without access to resources. */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SKILL_URI_PREFIX, listSkillResources, readSkillResource, rewriteSkillPaths } from "./mcp/skills.js";
import { readDocument, readFileParts } from "./rag/documentSections.js";
import { readKnowledgeResource } from "./rag/knowledgeIndex.js";
import { SKILL_INDEX_URI, SKILL_TEXT } from "./rag/resourceListing.js";
import { HELP_URI_PREFIX, toolHelp } from "./tools/toolHelp.js";
import type { ToolDescriptor } from "./tools/types.js";

const PROJECT_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/** `c64://help/<tool>`: the arguments of its operations, which tools/list shortens. Not listed, because the instructions and the errors name it. */
function readToolHelp(uri: string, operations: string, tools: readonly ToolDescriptor[]): { uri: string; mimeType: string; text: string } | undefined {
  const tool = uri.startsWith(HELP_URI_PREFIX) ? tools.find(({ name }) => name === uri.slice(HELP_URI_PREFIX.length)) : undefined;
  return tool && { uri, mimeType: "text/markdown", text: toolHelp(tool, operations || undefined) };
}

/** c64://skills: the recipes with one line each, so that resources/list needs only this entry. */
function readSkillIndex(uri: string): { uri: string; mimeType: "text/markdown"; text: string } | undefined {
  if (uri !== SKILL_INDEX_URI) return undefined;
  const lines = listSkillResources().map((skill) => {
    const name = skill.uri.slice(SKILL_URI_PREFIX.length);
    return `- ${skill.uri}: ${SKILL_TEXT[name] ?? skill.description}`;
  });
  return { uri, mimeType: "text/markdown", text: ["# Recipes", "", ...lines, ""].join("\n") };
}

/** The document at `uri`, or the sections of it that `fragment` names. Undefined when there is no such document. */
export function readServedDocument(
  uri: string,
  fragment: string,
  tools: readonly ToolDescriptor[],
): { uri: string; mimeType: string; text: string; found: boolean } | undefined {
  const skill = readSkillResource(uri) ?? readSkillIndex(uri);
  const result = skill ?? readKnowledgeResource(uri, PROJECT_ROOT) ?? readToolHelp(uri, fragment, tools);
  if (!result) return undefined;
  // Knowledge text names skills by repository path; clients read them as c64://skills/<name>.
  const text = rewriteSkillPaths(result.text);
  // A skill is a list of steps, so its answer starts with them; another long document answers with the names of its sections.
  const read = result.mimeType === "text/markdown"
    ? readDocument(text, fragment, skill ? true : undefined)
    : readFileParts(text, fragment, result.mimeType === "application/yaml");
  return { ...result, text: read.text, found: read.found };
}
