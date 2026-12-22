import { hasRegisteredSecrets, redactResultText, redactResultValue, redactValue } from "../redact.js";
import type { ToolResponseContentText, ToolRunResult } from "../tools/types.js";
import { limitResultText } from "./resultLimit.js";
import { isPlainRecord, resultText } from "./resultText.js";

/** Set to 1 to send `structuredContent` with every tool result, for scripts that read fields. */
export const STRUCTURED_CONTENT_ENV_VAR = "C64BRIDGE_STRUCTURED_CONTENT";

type WireResult = {
  content: ToolRunResult["content"];
  structuredContent?: ToolRunResult["structuredContent"];
  metadata?: ToolRunResult["metadata"];
  isError?: boolean;
};

// ToolRunResult.metadata is not an MCP result field, and textResult already copies it into
// structuredContent.data. Only keys that structuredContent does not carry are sent with it.
function metadataNotInStructuredContent(
  metadata: Record<string, unknown>,
  structured: ToolRunResult["structuredContent"],
): Record<string, unknown> {
  const record = isPlainRecord(structured?.data) ? structured.data : {};
  return Object.fromEntries(Object.entries(metadata).filter(([key, value]) =>
    !(key in record && JSON.stringify(record[key]) === JSON.stringify(value))));
}

/** The message of a result whose structured data does not repeat it, so that a script sees both in one place. */
function structuredWithMessage(result: ToolRunResult): ToolRunResult["structuredContent"] {
  const { structuredContent: structured } = result;
  const first = result.content[0];
  if (!structured || !isPlainRecord(structured.data) || "message" in structured.data || first?.type !== "text" || /^[[{]/.test(first.text)) {
    return structured;
  }
  return { ...structured, data: { message: first.text, ...structured.data } };
}

/**
 * Successful results are redacted per string leaf, whole-word for short secrets, and payload fields stay
 * intact; every other string of an error result is redacted by substring. Image blocks are never altered.
 */
function redactResult(result: ToolRunResult): ToolRunResult {
  const failed = result.isError === true;
  const value = <T>(input: T): T => redactResultValue(input, undefined, { substring: failed }) as T;
  const text = (input: string): string => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(input);
    } catch {
      parsed = undefined;
    }
    if (parsed === null || typeof parsed !== "object") return failed ? redactValue(input) as string : redactResultText(input);
    const redacted = JSON.stringify(value(parsed));
    return redacted === JSON.stringify(parsed) ? input : redacted;
  };
  return {
    ...result,
    content: result.content.map((block) => (block.type === "text" ? { ...block, text: text(block.text) } : block)),
    ...(result.structuredContent ? { structuredContent: value(result.structuredContent) } : {}),
    ...(result.metadata ? { metadata: value(result.metadata) } : {}),
    ...(result.wire ? {
      wire: {
        ...result.wire,
        ...(result.wire.text !== undefined ? { text: text(result.wire.text) } : {}),
        ...(result.wire.shown !== undefined ? { shown: value(result.wire.shown) } : {}),
      },
    } : {}),
  };
}

/**
 * The result as sent to the client. MCP clients pass only one of text and `structuredContent` to the model, and
 * those that prefer `structuredContent` drop the images beside it, so the text states every fact and is sent alone.
 * `name` names the file that takes a text above the limit.
 */
export function toCallToolResult(toolResult: ToolRunResult, env: NodeJS.ProcessEnv = process.env, name?: string): WireResult {
  const result = hasRegisteredSecrets() ? redactResult(toolResult) : toolResult;
  const textBlock: ToolResponseContentText = { type: "text", text: limitResultText(resultText(result), name, result.wire?.limit, env) };
  const firstText = result.content.findIndex((block) => block.type === "text");
  const wire: WireResult = {
    content: firstText < 0
      ? (result.structuredContent ? [textBlock, ...result.content] : result.content)
      : result.content.map((block, index) => (index === firstText ? textBlock : block)),
  };
  if (env[STRUCTURED_CONTENT_ENV_VAR] === "1") {
    const structured = structuredWithMessage(result);
    if (structured !== undefined) wire.structuredContent = structured;
    const remaining = result.metadata ? metadataNotInStructuredContent(result.metadata, structured) : {};
    if (Object.keys(remaining).length > 0) wire.metadata = remaining;
  }
  if (result.isError !== undefined) wire.isError = result.isError;
  return wire;
}
