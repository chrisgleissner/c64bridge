/** Server instructions that fit how a client uses them. */
import type { Server } from "@modelcontextprotocol/server";

/**
 * For a client that repeats the instructions in the description of every tool, as Codex does (seen with 0.180.0): 20 copies of
 * the full text hide the tools behind them. Its list of servers shows the first line only.
 */
const REPEATED_INSTRUCTIONS = [
  "Commodore 64: VICE and Ultimate hardware. Check a program, also its music: c64_program run_and_check; own test: run_js; fault: c64_debug diagnose; image to .prg: c64_graphics render_bitmap; score: c64_sidsource.",
  "Nearly every tool needs `op`. \"...\": more arguments, in c64://help/<tool>#<op>. Print the description of one tool, not of all.",
].join("\n");

/** The instructions for the client that has introduced itself. */
export function instructionsFor(clientName: string | undefined, full: string, backend: string): string {
  return /^codex/i.test(clientName ?? "") ? `${REPEATED_INSTRUCTIONS} Active backend: ${backend}.` : full;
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
