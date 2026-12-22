import type { ResultWireText, ToolRunResult } from "./types.js";

export function textResult(
  text: string,
  metadata?: Record<string, unknown>,
  wire?: ResultWireText,
): ToolRunResult {
  const result: ToolRunResult = {
    ...(wire ? { wire } : {}),
    content: [
      {
        type: "text",
        text,
      },
    ],
    metadata,
  };
  if (metadata !== undefined) {
    return {
      ...result,
      structuredContent: {
        type: "json",
        data: {
          message: text,
          ...metadata,
        },
      },
    };
  }
  return result;
}

export function jsonResult(
  data: unknown,
  metadata?: Record<string, unknown>,
  wire?: ResultWireText,
): ToolRunResult {
  const text =
    typeof data === "string"
      ? data
      : (() => {
          try {
            return JSON.stringify(data);
          } catch {
            return String(data);
          }
        })();

  return {
    content: [
      {
        type: "text",
        text,
      },
    ],
    structuredContent: {
      type: "json",
      data,
    },
    metadata,
    ...(wire ? { wire } : {}),
  };
}
