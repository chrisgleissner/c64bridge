/** Server instructions that fit how a client uses them. */
import type { Server } from "@modelcontextprotocol/server";

/**
 * For a client that repeats the instructions in the description of every tool, as Codex does (seen with 0.180.0): 20 copies of
 * the full text hide the tools behind them. Its list of servers shows the first line only. A word such as "sprite" here would make
 * a search for it find all tools, so each tool names its own subjects.
 * The model reads the line before it has seen a tool. GPT-6 Luna then printed the descriptions of all tools, 6,350 tokens, in each
 * of 27 runs, because it looked for the name of the server. The line shows how to get one tool: by name, as all descriptions have this text.
 */
const REPEATED_INSTRUCTIONS = "Load 1: ALL_TOOLS.filter(t=>/_graphics/.test(t.name)) (art); _program, _debug, _sidsource. c64://help/<tool>#<op>";

/**
 * Codex turns the schema of a tool into a TypeScript type and shows that. An argument that the schema leaves to the description
 * does not seem to exist then: GPT-6 Luna did not save drawings, because the type had no outputDir.
 */
export const isCodex = (clientName: string | undefined): boolean => /^codex/i.test(clientName ?? "");

/** The instructions for the client that has introduced itself. */
export function instructionsFor(clientName: string | undefined, full: string, backend: string): string {
  return isCodex(clientName) ? `${REPEATED_INSTRUCTIONS} Backend ${backend}.` : full;
}

const CLIENT_INFO = "io.modelcontextprotocol/clientInfo";

type RequestContext = { mcpReq?: { envelope?: Record<string, { name?: string } | undefined> } };
/** The name of the client of a request: in the request itself since 2026-07-28, from initialize before. */
export const clientNameOf = (server: Server, context: unknown): string | undefined =>
  (context as RequestContext | undefined)?.mcpReq?.envelope?.[CLIENT_INFO]?.name ?? server.getClientVersion()?.name;

/**
 * Gives each client its instructions. The SDK has no option for that, but it reads the field `_instructions` for each answer;
 * should the field go, every client gets the full text.
 * A client of 2025 introduces itself with initialize, before the answer is made. A client of 2026-07-28 does so in every
 * request, and on stdio the SDK does not keep the name of the first one, server/discover, whose answer has the instructions.
 */
export function answerPerClient(server: Server, full: string, backend: string): void {
  let discovering: string | undefined;
  Object.defineProperty(server, "_instructions", { get: () => instructionsFor(discovering ?? server.getClientVersion()?.name, full, backend) });
  type Handler = (request: unknown, context?: RequestContext) => unknown;
  const register = server.setRequestHandler.bind(server) as (method: string, ...rest: unknown[]) => void;
  // The SDK sets its handler for server/discover after the server has been made.
  (server as unknown as { setRequestHandler: typeof register }).setRequestHandler = (method, ...rest) => {
    const handler = rest[0] as Handler;
    if (method !== "server/discover" || typeof handler !== "function") return register(method, ...rest);
    return register(method, (async (request, context) => {
      discovering = context?.mcpReq?.envelope?.[CLIENT_INFO]?.name;
      return handler(request, context);
    }) satisfies Handler);
  };
}
