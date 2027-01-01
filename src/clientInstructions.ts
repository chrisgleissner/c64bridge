/** Server instructions that fit how a client uses them. */
import type { Server } from "@modelcontextprotocol/server";

/**
 * For a client that repeats the instructions in the description of every tool, as Codex does (seen with 0.180.0): 20 copies of
 * the full text hide the tools behind them. Its list of servers shows the first line only. A word such as "sprite" here would make
 * a search for it find all tools, so each tool names its own subjects.
 * The model reads the line before it has seen a tool. GPT-6 Luna then printed the descriptions of all tools, 6,350 tokens, in each
 * of 27 runs, because it looked for the name of the server. The line shows how to get one tool: by name, as all descriptions have this text.
 */
const REPEATED_INSTRUCTIONS = "Load 1 tool: ALL_TOOLS.filter(t=>/c64_graphics/.test(t.name)); _program, _debug, _sound. c64://help/<tool>#<op>.";

/** The instructions for the client that has introduced itself. */
export function instructionsFor(clientName: string | undefined, full: string, backend: string): string {
  return /^codex/i.test(clientName ?? "") ? `${REPEATED_INSTRUCTIONS} Backend ${backend}.` : full;
}

const CLIENT_INFO = "io.modelcontextprotocol/clientInfo";

/**
 * Gives each client its instructions. The SDK has no option for that, but it reads the field `_instructions` for each answer;
 * should the field go, every client gets the full text.
 * A client of 2025 introduces itself with initialize, before the answer is made. A client of 2026-07-28 does so in every
 * request, and on stdio the SDK does not keep the name of the first one, server/discover, whose answer has the instructions.
 */
export function answerPerClient(server: Server, full: string, backend: string): void {
  let discovering: string | undefined;
  Object.defineProperty(server, "_instructions", { get: () => instructionsFor(discovering ?? server.getClientVersion()?.name, full, backend) });
  type Handler = (request: unknown, context?: { mcpReq?: { envelope?: Record<string, { name?: string } | undefined> } }) => unknown;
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
