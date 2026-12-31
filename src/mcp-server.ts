#!/usr/bin/env node
import "./bootstrap/stdio-logger.js";
import { pruneRunArtifacts } from "./runArtifacts.js";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ProtocolError, ProtocolErrorCode, ResourceNotFoundError, Server, type CallToolResult, type Tool } from "@modelcontextprotocol/server";
import { loadConfig } from "./config.js";
import { C64Client } from "./c64Client.js";
import {
  listKnowledgeResources,
  readKnowledgeResource,
} from "./rag/knowledgeIndex.js";
import { PLATFORM_RESOURCE_URI, RESOURCE_URIS } from "./rag/resourceUris.js";
import { createLazyRagRetriever, initRag } from "./rag/init.js";
import type { RagRetriever } from "./rag/types.js";
import { getMcpServerImplementationInfo } from "./mcp/metadata.js";
import { SKILL_URI_PREFIX, listSkillResources, readSkillResource, rewriteSkillPaths } from "./mcp/skills.js";
import { refuseCursor } from "./mcp/listCursor.js";
import { RunningCalls } from "./mcp/runningCalls.js";
import { createProgressReporter, type ProgressToken } from "./mcp/progress.js";
import { attachHttpSession, runHttpExchange, trackHttpCall } from "./mcp/httpCancellation.js";
import { SKILLS_EXTENSION_ID, isSkillExtensionUri, readSkillExtensionResource, registerSkillsHandlers } from "./mcp/skillsAdapter.js";
import { TASKS_EXTENSION_ID, nativeTaskCandidate, registerTaskHandlers, runNativeCall } from "./mcp/tasksAdapter.js";
import { stopAllBackgroundTasks } from "./tools/meta/background.js";
import { delegateViceSignalHandling, endViceSessions, quitManagedViceProcesses, stopManagedViceProcessesSync } from "./device.js";
import { toolRegistry } from "./tools/registry/index.js";
import { ACCESS_ENV_VAR, getAccessMode } from "./tools/access.js";
import { ToolValidationError, unknownErrorResult } from "./tools/errors.js";
import { instructionsFor } from "./clientInstructions.js";
import { HELP_URI_PREFIX, operationsOf, toolHelp } from "./tools/toolHelp.js";
import { readDocument, readFileParts } from "./rag/documentSections.js";
import { RESOURCE_ENTRIES, RESOURCE_TEMPLATES, SKILL_INDEX_URI, SKILL_TEXT, listedResource } from "./rag/resourceListing.js";
import { publishedInputSchema, publishedToolDescription, publishedToolMeta, type ToolRunResult } from "./tools/types.js";
import { createPromptRegistry, type PromptSegment } from "./prompts/registry.js";
import { describePlatformCapabilities, getPlatformStatus, setPlatform } from "./platform.js";
import { RequestQueue } from "./loggingHttpClient.js";
import axios, { type AxiosResponse } from "axios";
import { redactToolArguments, redactValue, registerSecret } from "./redact.js";
import { toCallToolResult } from "./mcp/callToolResult.js";
import { loggerFor, payloadByteLength, formatPayloadForDebug, formatErrorMessage } from "./logger.js";
import { getDiagnosticsSessionInfo, installProcessDiagnostics, withDiagnosticSpan, writeDiagnosticEvent } from "./diagnostics.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = join(__dirname, "..");

type CliOptions = { mode: "stdio" } | { mode: "http"; port?: number };

interface ServerRuntimeContext {
  client: C64Client;
  rag: RagRetriever;
  baseUrl: string;
}

function createPromptRegistryGetter() {
  let registry: ReturnType<typeof createPromptRegistry> | undefined;
  return () => {
    if (!registry) {
      writeDiagnosticEvent("prompt_registry_init_start");
      registry = createPromptRegistry();
      writeDiagnosticEvent("prompt_registry_init_complete");
    }
    return registry;
  };
}

export function parseCliOptions(argv: string[]): CliOptions {
  const httpIndex = argv.indexOf("--http");
  if (httpIndex === -1) {
    return { mode: "stdio" };
  }
  const portCandidate = argv[httpIndex + 1];
  const port = parsePort(portCandidate);
  if (port === undefined && portCandidate !== undefined && !portCandidate.startsWith("--")) {
    throw new Error(`Invalid --http port '${portCandidate}': expected an integer from 1 to 65535`);
  }
  return { mode: "http", port };
}

/**
 * DNS-rebinding and cross-origin protection for the HTTP transport. Returns
 * the rejection (status and message) or null when the request may proceed.
 * Host must be a loopback name with the listening port, any Origin must be a
 * loopback http origin on that port, and when a token is configured the
 * request must carry the matching bearer token.
 */
export function checkHttpRequestAccess(
  headers: IncomingHttpHeaders,
  port: number,
  token?: string,
): { status: number; message: string } | null {
  const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`];
  const host = headers.host?.toLowerCase();
  if (!host || !allowedHosts.includes(host)) {
    return { status: 403, message: "Forbidden: invalid Host header" };
  }
  const origin = headers.origin;
  if (origin !== undefined) {
    const allowedOrigins = allowedHosts.map((entry) => `http://${entry}`);
    if (typeof origin !== "string" || !allowedOrigins.includes(origin.toLowerCase())) {
      return { status: 403, message: "Forbidden: invalid Origin header" };
    }
  }
  if (token) {
    const header = headers.authorization;
    const presented = typeof header === "string" && /^Bearer /i.test(header) ? header.slice(7) : "";
    const expectedBuffer = Buffer.from(token, "utf8");
    const presentedBuffer = Buffer.from(presented, "utf8");
    if (presentedBuffer.length !== expectedBuffer.length || !timingSafeEqual(presentedBuffer, expectedBuffer)) {
      return { status: 401, message: "Unauthorized" };
    }
  }
  return null;
}

const runningCalls = new RunningCalls();

const SHUTDOWN_CLEANUP_TIMEOUT_MS = 2_000;
/** Longest wait for the end of captures on a device: a stop, the stream list and the start of the stream that a capture replaced. */
const SHUTDOWN_CAPTURES_MS = 3_500;
/** Part of the cleanup time a managed VICE gets to exit by itself after quit (x64sc 3.10 takes about 0.1 s). */
const SHUTDOWN_VICE_EXIT_GRACE_MS = 2_000;

/** A VICE that does not answer a command for this long at shutdown hangs. Clients kill a server about 4 s after closing. */
const SHUTDOWN_VICE_ANSWER_MS = 1_000;

/** The first call for a test that the client writes itself. The operation run_js replaces the ones of c64_test as soon as c64_program has it. */
export function ownTestLine(programOperations: readonly string[]): string {
  return programOperations.includes("run_js")
    ? "- Own test, or a routine with many inputs, its cycles: c64_program run_js with `path` and `code`, JavaScript that calls routines, reads memory, sets joysticks."
    : "- Run your own test: c64_test unit calls one routine with values; run_scenario gives inputs and checks by frame.";
}

const programOperations = operationsOf(toolRegistry.list().find(({ name }) => name === "c64_program")!).map(({ op }) => op);

/** The first lines: what saves the client work, and the first call of the usual jobs. */
const FIRST_CALLS = [
  "c64bridge controls a Commodore 64. One call builds the source, plays it with your inputs and returns crashes, hangs and measurements by source line and an image, so you need no driver for VICE of your own. First call by job:",
  "- Check a program that you wrote: c64_program run_and_check (vice) with `path` and `script` (inputs), `pilot` (rules per frame) or `cases` (typing, disk faults).",
  "- A program misbehaves: c64_debug diagnose names the fault; trace shows who writes, reads or runs an address.",
  ownTestLine(programOperations),
  "- On hardware, or to leave it running: c64_program upload_run_asm, upload_run_basic.",
  "- Music: c64_sidsource or your own player; run_and_check with `frames` measures tempo, key, notes.",
  "- A picture: c64_graphics render_bitmap, any image to a runnable .prg.",
];

/** Returned from initialize after the first lines and the state: the minimum a client needs before its first call (D7). */
export const SERVER_INSTRUCTIONS = [
  "Every grouped tool needs an `op` argument; never call one with {}. Put independent calls in one request.",
  "\"...\" in an operation: more arguments, in c64://help/<tool>#<op>.",
  "Switch: c64_select_backend {op:\"select\", backend:\"c64u\"|\"u2\"|\"vice\"}.",
  "For a fact that you lack: c64_rag {op:\"docs\", q} finds one passage; c64://...#name reads one section.",
  "Optional recipes: c64://skills/<name> (assembly-program for demos, disk programs, cartridges and C; game-development, sid-music, ...).",
  "Addresses: $HHHH, decimal, or a label from upload_run_asm or a symbolsFile until the next start; bare hex (0400) is rejected.",
  "Host files: only the working directory, ~/.c64bridge or the temp directory (or C64BRIDGE_ALLOWED_DIRS).",
  "Ultimate hardware reads run_prg/load_prg paths from its own storage; location: \"host\" uploads one from here.",
  "Background: c64_system start_task. Wait for a value: c64_memory wait_until.",
].join("\n");

const ACCESS_MODE_EFFECT: Record<ReturnType<typeof getAccessMode>, string> = {
  full: "all operations are allowed",
  "no-destructive": "operations marked [destructive] are blocked",
  "read-only": "only read operations are allowed",
};

/** The instructions of one session, with the state that the client would otherwise have to read first. */
export function serverInstructions(client: Pick<C64Client, "getAvailableBackends">): string {
  const active = getPlatformStatus().id;
  const access = getAccessMode();
  return [
    ...FIRST_CALLS,
    `Active backend: ${active}; configured: ${client.getAvailableBackends().join(", ")}`
      + " (c64u: C64 Ultimate or Ultimate 64, u2: Ultimate II cartridge)."
      + ` Access mode: ${access} (${ACCESS_MODE_EFFECT[access]}).`
      + " Operations with a [backend] mark run only there.",
    SERVER_INSTRUCTIONS,
  ].join("\n");
}

/**
 * Installs the single shutdown path. The first trigger cancels the running calls and
 * background tasks, ends captures with their streams and stops managed VICE processes, then
 * exits. Later triggers return the same promise. Stdin end/close is a
 * trigger only in stdio mode (the client went away).
 */
function installShutdown(client: C64Client, mode: "stdio" | "http"): void {
  delegateViceSignalHandling();
  let shutdownPromise: Promise<void> | null = null;
  const shutdown = (reason: string, exitCode: number): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    writeDiagnosticEvent("server_shutdown", { reason });
    console.error(`c64bridge shutting down (${reason})`);
    shutdownPromise = (async () => {
      const captures = Promise.race([
        client.endCaptures().catch(() => undefined),
        new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_CAPTURES_MS).unref()),
      ]);
      try {
        // Calls and tasks stop first so a cancelled wait can remove its VICE checkpoint before the monitor session ends.
        const cleanup = Promise.allSettled([runningCalls.end(), stopAllBackgroundTasks()]).then(() =>
          Promise.allSettled([
            endViceSessions(SHUTDOWN_VICE_ANSWER_MS), // deletes stopping checkpoints and exits the monitor before the sockets close
          ]));
        await Promise.race([
          cleanup,
          new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_CLEANUP_TIMEOUT_MS).unref()),
        ]);
        // A killed VICE loses buffered disk writes; after quit it writes them back and exits by itself (issue #298).
        // Its own deadline: the grace plus the SIGTERM/SIGKILL steps of stop() and a margin for the monitor connect.
        await Promise.race([
          quitManagedViceProcesses(SHUTDOWN_VICE_EXIT_GRACE_MS, SHUTDOWN_VICE_ANSWER_MS),
          new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_VICE_EXIT_GRACE_MS + 2_000).unref()),
        ]);
      } catch {
        // Cleanup is best effort; always continue to exit.
      }
      await captures;
      try {
        stopManagedViceProcessesSync();
      } catch {
        // ignore
      }
      process.exit(exitCode);
    })();
    return shutdownPromise;
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM", 143));
  process.on("SIGINT", () => void shutdown("SIGINT", 130));
  process.on("SIGHUP", () => void shutdown("SIGHUP", 129));
  if (mode === "stdio") {
    process.stdin.once("end", () => void shutdown("stdin end", 0));
    process.stdin.once("close", () => void shutdown("stdin close", 0));
    // The client closed its end of stdout (EPIPE): without a listener the write error is an
    // uncaught exception that ends the process before cleanup.
    process.stdout.on("error", () => void shutdown("stdout closed", 0));
    // Bun (1.3) reports neither an error event nor a failed write callback for a closed stdout
    // pipe; the only sign is SIGPIPE, which it delivers to a listener. Node already reports EPIPE
    // above, and a SIGPIPE listener there would also catch writes to broken device sockets.
    if (typeof (globalThis as { Bun?: unknown }).Bun !== "undefined") {
      process.on("SIGPIPE", () => void shutdown("stdout closed", 0));
    }
  }
}

function parsePort(raw?: string): number | undefined {
  if (!raw || raw.startsWith("--")) {
    return undefined;
  }
  const parsed = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65_535) {
    return parsed;
  }
  return undefined;
}

async function main() {
  const diagnostics = installProcessDiagnostics("mcp-server");
  console.error("Starting c64bridge MCP server...");
  console.error(`c64bridge diagnostics file: ${diagnostics.filePath}`);
  writeDiagnosticEvent("server_start", { diagnosticsFile: diagnostics.filePath });
  try { await pruneRunArtifacts(); }
  catch (error) { console.error(`Unable to prune generated run artifacts: ${formatErrorMessage(error)}`); }

  const config = await withDiagnosticSpan("startup", "load_config", {}, () => Promise.resolve(loadConfig()));
  const baseUrl = config.baseUrl ?? `http://${config.c64_host}`;
  writeDiagnosticEvent("config_loaded", {
    baseUrl,
    hasNetworkPassword: Boolean(config.networkPassword),
    vicePrewarm: config.vicePrewarm,
  });
  
  // Initialize C64 client (reuse existing)
  const client = await withDiagnosticSpan("startup", "create_client", { baseUrl }, async () => new C64Client(baseUrl, {
    networkPassword: config.networkPassword,
    forceC64uFacade: false,
    streamDefaults: config.streamDefaults,
  }));
  const initialBackendType = await withDiagnosticSpan("startup", "resolve_active_backend", {}, () => client.getActiveBackendType());
  setPlatform(initialBackendType);
  writeDiagnosticEvent("platform_initialised", { platform: initialBackendType });
  if (config.vicePrewarm) {
    const availableBackends = client.getAvailableBackends();
    if (availableBackends.includes("vice")) {
      writeDiagnosticEvent("vice_prewarm_start");
      void client.prewarmBackends(["vice"])
        .then((result) => {
          writeDiagnosticEvent("vice_prewarm_complete", { result });
        })
        .catch((error) => {
          writeDiagnosticEvent("vice_prewarm_failed", { error });
        });
    } else {
      writeDiagnosticEvent("vice_prewarm_skipped", { reason: "vice_not_configured" });
    }
  }
  const rag: RagRetriever = createLazyRagRetriever(() => initRag(), {
    onInitStart() {
      writeDiagnosticEvent("rag_init_start");
    },
    onInitComplete() {
      writeDiagnosticEvent("rag_init_complete");
    },
    onInitError(error) {
      writeDiagnosticEvent("rag_init_failed", { error });
    },
  });
  void (rag as { warmup?: () => Promise<void> }).warmup?.().catch(() => {
    // Diagnostics already record the failure; keep startup non-blocking.
  });

  const toolLogger = loggerFor("tool");
  const resourceLogger = loggerFor("resource");
  const promptLogger = loggerFor("prompt");
  // Built on the first prompts request; a session that never lists prompts does not pay for it.
  const getPromptRegistry = createPromptRegistryGetter();
  const implementationInfo = getMcpServerImplementationInfo();

  // Create MCP server. Stateless HTTP mode needs a fresh Server and transport
  // per request (the SDK rejects reuse of a stateless transport), so server
  // creation and handler registration live in this factory. The handler bodies
  // below are unchanged and intentionally not re-indented.
  const createMcpServer = (factoryContext?: { era: "legacy" | "modern" }): Server => {
  const fullInstructions = serverInstructions(client);
  const server = new Server(
    implementationInfo,
    {
      capabilities: {
        resources: {},
        tools: {},
        prompts: {},
        // Extensions are advertised to 2026-07-28 clients only, so the pre-2026 initialize result stays unchanged.
        ...(factoryContext?.era === "legacy" ? {} : {
          extensions: { [SKILLS_EXTENSION_ID]: {}, [TASKS_EXTENSION_ID]: {} },
        }),
      },
      instructions: fullInstructions,
    }
  );
  // The SDK reads this field after it has stored the client's name, and has no option for a text per client. Without the field
  // every client gets the full text.
  Object.defineProperty(server, "_instructions", { get: () => instructionsFor(server.getClientVersion()?.name, fullInstructions, getPlatformStatus().id) });
  if (factoryContext?.era === "legacy") attachHttpSession(server);
  registerSkillsHandlers(server);
  registerTaskHandlers(server, factoryContext?.era);

  // RESOURCES: Expose C64 knowledge base
  server.setRequestHandler("resources/list", async (request) => {
    refuseCursor(request.params);
    const startedAt = Date.now();
    writeDiagnosticEvent("mcp_list_resources_start");
    try {
      const complete = process.env.C64BRIDGE_VERBOSE_SCHEMA === "1";
      const response = {
        resources: complete ? completeResourceList() : Object.keys(RESOURCE_ENTRIES).map((uri) => listedResource(uri, documentSize(uri))),
      };

      const latency = Date.now() - startedAt;
      const bytes = payloadByteLength(response);
      resourceLogger.info(`list resources count=${response.resources.length} bytes=${bytes} latencyMs=${latency}`);

      if (resourceLogger.isDebugEnabled()) {
        resourceLogger.debug("list resources request", { request: {} });
        resourceLogger.debug("list resources response", { response: formatPayloadForDebug(response) });
      }

      writeDiagnosticEvent("mcp_list_resources_ok", {
        count: response.resources.length,
        latencyMs: latency,
      });

      return response;
    } catch (error) {
      const latency = Date.now() - startedAt;
      resourceLogger.error(`list resources failed bytes=0 latencyMs=${latency} error=${formatErrorMessage(error)}`);
      if (resourceLogger.isDebugEnabled()) {
        resourceLogger.debug("list resources request", { request: {} });
        resourceLogger.debug("list resources error", { error: formatErrorMessage(error) });
      }
      writeDiagnosticEvent("mcp_list_resources_failed", { latencyMs: latency, error });
      throw error;
    }
  });

  server.setRequestHandler("resources/templates/list", async (request) => {
    refuseCursor(request.params);
    return { resourceTemplates: [...RESOURCE_TEMPLATES] };
  });

  server.setRequestHandler("resources/read", async (request, ctx) => {
    // A #fragment names a section, as in the links of c64_rag.
    const [requestedUri = "", ...fragmentParts] = request.params.uri.split("#");
    const uri = requestedUri
      .replace(/^c64:\/\/sound\/sidwave\//, "c64://sound/sidsource/")
      .replace(/^c64:\/\/help\/c64_sidwave$/, "c64://help/c64_sidsource")
      .replace(/^(c64:\/\/gamedev\/exemplar\/music\/starfall)\.sidwave\.yaml$/, "$1.sidsource.yaml");
    const fragment = fragmentParts.join("#");
    const startedAt = Date.now();
    writeDiagnosticEvent("mcp_read_resource_start", { uri: request.params.uri });
    try {
      let response;
      if (uri === PLATFORM_RESOURCE_URI) {
        response = {
          contents: [
            {
              uri: PLATFORM_RESOURCE_URI,
              mimeType: "text/markdown",
              text: await renderPlatformStatusMarkdown(client),
            },
          ],
        };
      } else if (isSkillExtensionUri(uri)) {
        // Served bytes of the catalogue, already rewritten once; digests in skills/list cover exactly these bytes.
        response = { contents: [readSkillExtensionResource(uri)] };
      } else {
        const skill = readSkillResource(uri) ?? readSkillIndex(uri);
        const result = skill ?? readKnowledgeResource(uri, PROJECT_ROOT) ?? readToolHelp(uri, fragment);
        if (!result) {
          // The SDK puts -32602 with data { uri } on the wire for every protocol era; it never emits -32002.
          // Pre-2026 clients also got the `MCP error <code>: ` message prefix of the v1 SDK; the code itself cannot
          // be -32002 any more because the SDK's error encoder maps -32002 to -32602 for every era.
          throw new ResourceNotFoundError(request.params.uri, legacyErrorMessage(ctx, -32002, `Unknown resource: ${request.params.uri}`));
        }
        // Knowledge text names skills by repository path; clients read them as c64://skills/<name>.
        const text = rewriteSkillPaths(result.text);
        // A skill is a list of steps, so its answer starts with them; another long document answers with the names of its sections.
        const read = result.mimeType === "text/markdown"
          ? readDocument(text, fragment, skill ? true : undefined)
          : readFileParts(text, fragment, result.mimeType === "application/yaml");
        response = { contents: [{ ...result, ...(requestedUri !== uri || (read.found && fragment) ? { uri: request.params.uri } : {}), text: read.text }] };
      }

      const latency = Date.now() - startedAt;
      const bytes = payloadByteLength(response);
      resourceLogger.info(`read resource uri=${request.params.uri} bytes=${bytes} latencyMs=${latency}`);

      if (resourceLogger.isDebugEnabled()) {
        resourceLogger.debug("read resource request", { request: formatPayloadForDebug(request.params) });
        resourceLogger.debug("read resource response", { response: formatPayloadForDebug(response) });
      }

      writeDiagnosticEvent("mcp_read_resource_ok", {
        uri: request.params.uri,
        latencyMs: latency,
      });

      return response;
    } catch (error) {
      const latency = Date.now() - startedAt;
      resourceLogger.error(`read resource uri=${request.params.uri} bytes=0 latencyMs=${latency} error=${formatErrorMessage(error)}`);
      if (resourceLogger.isDebugEnabled()) {
        resourceLogger.debug("read resource request", { request: formatPayloadForDebug(request.params) });
        resourceLogger.debug("read resource error", { error: formatErrorMessage(error) });
      }
      writeDiagnosticEvent("mcp_read_resource_failed", {
        uri: request.params.uri,
        latencyMs: latency,
        error,
      });
      throw error;
    }
  });

  server.setRequestHandler("tools/list", async (request) => {
    refuseCursor(request.params);
    const startedAt = Date.now();
    writeDiagnosticEvent("mcp_list_tools_start");
    try {
      const response = {
        tools: toolRegistry.list().map((tool) => ({
          name: tool.name,
          title: tool.metadata.summary,
          description: publishedToolDescription(tool),
          inputSchema: publishedInputSchema(tool.inputSchema, { tool: tool.name }) as Tool["inputSchema"],
          ...(tool.annotations ? { annotations: tool.annotations } : {}),
          _meta: publishedToolMeta(tool.metadata, { tool: tool.name }),
        })),
      };
      const latency = Date.now() - startedAt;
      const bytes = payloadByteLength(response);
      toolLogger.info(`list tools count=${response.tools.length} bytes=${bytes} latencyMs=${latency}`);

      if (toolLogger.isDebugEnabled()) {
        toolLogger.debug("list tools request", { request: {} });
        toolLogger.debug("list tools response", { response: formatPayloadForDebug(response) });
      }

      writeDiagnosticEvent("mcp_list_tools_ok", {
        count: response.tools.length,
        latencyMs: latency,
      });

      return response;
    } catch (error) {
      const latency = Date.now() - startedAt;
      toolLogger.error(`list tools failed bytes=0 latencyMs=${latency} error=${formatErrorMessage(error)}`);
      if (toolLogger.isDebugEnabled()) {
        toolLogger.debug("list tools request", { request: {} });
        toolLogger.debug("list tools error", { error: formatErrorMessage(error) });
      }
      writeDiagnosticEvent("mcp_list_tools_failed", { latencyMs: latency, error });
      throw error;
    }
  });

  server.setRequestHandler("prompts/list", async (request) => {
    refuseCursor(request.params);
    const startedAt = Date.now();
    writeDiagnosticEvent("mcp_list_prompts_start");
    try {
      const entries = getPromptRegistry().list();
      const response = {
        prompts: entries.map((entry) => ({
          name: entry.descriptor.name,
          title: entry.descriptor.title,
          description: entry.descriptor.description,
          arguments: entry.arguments?.map((argument) => ({
            name: argument.name,
            description: argument.description,
            required: argument.required,
            options: argument.options,
          })),
          _meta: {
            requiredResources: entry.descriptor.requiredResources,
            optionalResources: entry.descriptor.optionalResources ?? [],
            tools: entry.descriptor.tools,
            tags: entry.descriptor.tags ?? [],
            argumentOptions: Object.fromEntries(
              (entry.arguments ?? [])
                .filter((argument) => Array.isArray(argument.options) && argument.options.length > 0)
                .map((argument) => [argument.name, argument.options]),
            ),
          },
        })),
      };

      const latency = Date.now() - startedAt;
      const bytes = payloadByteLength(response);
      promptLogger.info(`list prompts count=${response.prompts.length} bytes=${bytes} latencyMs=${latency}`);

      if (promptLogger.isDebugEnabled()) {
        promptLogger.debug("list prompts request", { request: {} });
        promptLogger.debug("list prompts response", { response: formatPayloadForDebug(response) });
      }

      writeDiagnosticEvent("mcp_list_prompts_ok", {
        count: response.prompts.length,
        latencyMs: latency,
      });

      return response;
    } catch (error) {
      const latency = Date.now() - startedAt;
      promptLogger.error(`list prompts failed bytes=0 latencyMs=${latency} error=${formatErrorMessage(error)}`);
      if (promptLogger.isDebugEnabled()) {
        promptLogger.debug("list prompts request", { request: {} });
        promptLogger.debug("list prompts error", { error: formatErrorMessage(error) });
      }
      writeDiagnosticEvent("mcp_list_prompts_failed", { latencyMs: latency, error });
      throw error;
    }
  });

  server.setRequestHandler("tools/call", (request, ctx) => runningCalls.run(async () => {
    const { name } = request.params;
    const args = request.params.arguments ?? {};
    const callName = [name, args.op].filter((part) => typeof part === "string").join(".").slice(0, 80);
    const startedAt = Date.now();
    const loggedArguments = formatPayloadForDebug(redactToolArguments(name, args));
    writeDiagnosticEvent("mcp_call_tool_start", {
      name,
      arguments: loggedArguments,
    });
    if (toolLogger.isDebugEnabled()) {
      toolLogger.debug("tool request", {
        name,
        arguments: loggedArguments,
      });
    }

    const progressToken = (request.params as { _meta?: { progressToken?: ProgressToken } })._meta?.progressToken;
    const progress = progressToken !== undefined && ctx?.mcpReq?.notify
      ? createProgressReporter(progressToken, (notification) => ctx.mcpReq.notify(notification))
      : undefined;
    const httpCall = trackHttpCall(factoryContext?.era === "legacy" ? ctx?.mcpReq?.id : undefined);

    try {
      const toolContext = {
        client,
        rag,
        logger: toolLogger,
        platform: getPlatformStatus(),
        setPlatform,
        signal: combineSignals(runningCalls.signal, ctx?.mcpReq?.signal, ...httpCall.signals),
        ...(progress ? { reportProgress: progress.report } : {}),
      };
      // Native Tasks: only for a request that declares the extension and an allowlisted (tool, op).
      const candidate = nativeTaskCandidate(ctx, name, args, factoryContext?.era);
      let result: ToolRunResult;
      if (candidate) {
        const outcome = await runNativeCall(candidate, name, toolContext, toolContext.signal).finally(() => progress?.stop());
        if (outcome.kind === "task") {
          toolLogger.info(`call tool name=${name} status=task latencyMs=${Date.now() - startedAt}`);
          writeDiagnosticEvent("mcp_call_tool_task", { name, latencyMs: Date.now() - startedAt });
          return outcome.handle as unknown as CallToolResult;
        }
        result = outcome.result;
      } else {
        result = await toolRegistry.invoke(name, args, toolContext).finally(() => progress?.stop());
      }
      await progress?.flush();

      const response = toCallToolResult(result, process.env, callName);
      const latency = Date.now() - startedAt;
      const bytes = contentByteLength(response.content);
      const status = result.isError ? "error" : "ok";

      toolLogger.info(`call tool name=${name} status=${status} bytes=${bytes} latencyMs=${latency}`);

      if (toolLogger.isDebugEnabled()) {
        toolLogger.debug("tool response", {
          name,
          response: formatPayloadForDebug(response),
        });
      }

      writeDiagnosticEvent("mcp_call_tool_ok", {
        name,
        latencyMs: latency,
        isError: result.isError === true,
      });

      return response as unknown as CallToolResult;
    } catch (error) {
      const latency = Date.now() - startedAt;
      const fallback = unknownErrorResult(error);
      const response = toCallToolResult(fallback, process.env, callName);
      const bytes = contentByteLength(response.content);

      toolLogger.error(`call tool name=${name} status=failed bytes=${bytes} latencyMs=${latency} error=${formatErrorMessage(error)}`);

      if (toolLogger.isDebugEnabled()) {
        toolLogger.debug("tool response", {
          name,
          response: formatPayloadForDebug(response),
          error: formatErrorMessage(error),
        });
      }

      writeDiagnosticEvent("mcp_call_tool_failed", {
        name,
        latencyMs: latency,
        error,
      });

      return response as unknown as CallToolResult;
    } finally {
      httpCall.release();
    }
  }));

  server.setRequestHandler("prompts/get", async (request, ctx) => {
    const { name } = request.params;
    const args = request.params.arguments ?? {};
    const startedAt = Date.now();
    writeDiagnosticEvent("mcp_get_prompt_start", {
      name,
      arguments: formatPayloadForDebug(args),
    });

    if (promptLogger.isDebugEnabled()) {
      promptLogger.debug("prompt request", {
        name,
        arguments: formatPayloadForDebug(args),
      });
    }

    try {
      const resolved = getPromptRegistry().resolve(name, args);

      const response = {
        description: resolved.description,
        messages: resolved.messages.map(toPromptMessage),
        _meta: {
          arguments: resolved.arguments,
          // Names only: the descriptors are in tools/list, and repeating them cost about 80 KB per prompt.
          resources: resolved.resources.map((resource) => ({
            uri: resource.uri,
            name: resource.name,
            description: resource.description,
            mimeType: resource.mimeType,
          })),
          tools: resolved.tools.map((tool) => tool.name),
        },
      };

      const latency = Date.now() - startedAt;
      const bytes = payloadByteLength(response);
      promptLogger.info(`get prompt name=${name} bytes=${bytes} latencyMs=${latency}`);

      if (promptLogger.isDebugEnabled()) {
        promptLogger.debug("prompt response", {
          name,
          response: formatPayloadForDebug(response),
        });
      }

      writeDiagnosticEvent("mcp_get_prompt_ok", {
        name,
        latencyMs: latency,
      });

      return response;
    } catch (error) {
      const latency = Date.now() - startedAt;
      promptLogger.error(`get prompt name=${name} bytes=0 latencyMs=${latency} error=${formatErrorMessage(error)}`);
      if (promptLogger.isDebugEnabled()) {
        promptLogger.debug("prompt request", {
          name,
          arguments: formatPayloadForDebug(args),
        });
        promptLogger.debug("prompt error", { name, error: formatErrorMessage(error) });
      }
      writeDiagnosticEvent("mcp_get_prompt_failed", {
        name,
        latencyMs: latency,
        error,
      });
      if (error instanceof ToolValidationError) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, legacyErrorMessage(ctx, ProtocolErrorCode.InvalidParams, error.message));
      }
      throw error;
    }
  });

  return server;
  };

  const cli = parseCliOptions(process.argv.slice(2));
  if (cli.mode === "http") {
    // Imported only in HTTP mode: stdio startup does not pay for the HTTP transport.
    const [{ createMcpHandler }, { toNodeHandler }] = await Promise.all([
      import("@modelcontextprotocol/server"),
      import("@modelcontextprotocol/node"),
    ]);
    const port = cli.port ?? 3000;
    const httpToken = process.env.C64BRIDGE_HTTP_TOKEN || undefined;
    if (httpToken) {
      registerSecret(httpToken);
    }
    // Serves both protocol eras: 2026-07-28 requests carry their version and capabilities in each
    // request; pre-2026 clients send initialize and get a fresh stateless Server per request.
    const mcpHandler = toNodeHandler(createMcpHandler(createMcpServer, { legacy: "stateless" }));
    const httpServer = createServer((request, response) => {
      const rejection = checkHttpRequestAccess(request.headers, port, httpToken);
      if (rejection) {
        response.statusCode = rejection.status;
        if (rejection.status === 401) response.setHeader("WWW-Authenticate", "Bearer");
        response.end(rejection.message);
        return;
      }
      if (request.url?.split("?")[0] !== "/mcp") {
        response.statusCode = 404;
        response.end("Not found");
        return;
      }
      // Stateless mode has no server-to-client stream and no session to delete. A GET would
      // otherwise open an event stream that never ends and keeps a Server alive per request.
      if (request.method !== "POST") {
        response.statusCode = 405;
        response.setHeader("Allow", "POST");
        response.end("Method not allowed: this stateless MCP endpoint accepts POST only");
        return;
      }
      runHttpExchange(request, response, () => mcpHandler(request, response)).catch((error) => {
        if (!response.headersSent) response.statusCode = 500;
        response.end(error instanceof Error ? error.message : "MCP transport error");
      });
    });
    await new Promise<void>((resolve, reject) => httpServer.listen(port, "127.0.0.1", resolve).once("error", reject));
    installShutdown(client, "http");
    writeDiagnosticEvent("mcp_transport_connected", { mode: "http", port });
    if (!httpToken) {
      console.error("c64bridge: C64BRIDGE_HTTP_TOKEN is not set; any local process that can reach 127.0.0.1 on this port can call every tool.");
    }
    if (typeof (globalThis as { Bun?: unknown }).Bun !== "undefined") {
      // Bun's node:http server does not emit 'close' when the client disconnects, so the signal above never aborts.
      console.error("c64bridge: the HTTP transport is running under Bun, which does not report client disconnects; a pre-2026 client that disconnects does not cancel its running call (notifications/cancelled with the Mcp-Session-Id header does). Run the server under Node (the supported runtime) to get disconnect cancellation.");
    }
    console.error(`c64bridge MCP server running on HTTP at http://127.0.0.1:${port}/mcp`);
  } else {
    // The first message decides the era: initialize selects the pre-2026 protocol, a
    // 2026-07-28 request (server/discover or an enveloped call) selects the modern one.
    const { serveStdio } = await import("@modelcontextprotocol/server/stdio");
    serveStdio(createMcpServer, { legacy: "serve" });
    installShutdown(client, "stdio");
    writeDiagnosticEvent("mcp_transport_connected", { mode: "stdio" });
    console.error("c64bridge MCP server running on stdio");
  }

  await logConnectivity(client, baseUrl, config.networkPassword, { vicePrewarm: config.vicePrewarm });
  
  writeDiagnosticEvent("server_ready", {
    diagnosticsFile: diagnostics.filePath,
  });
}

function combineSignals(...signals: Array<AbortSignal | undefined>): AbortSignal | undefined {
  const present = signals.filter((s): s is AbortSignal => s !== undefined);
  if (present.length <= 1) return present[0];
  return AbortSignal.any(present);
}

/**
 * Pre-2026 clients (no per-request envelope) saw `MCP error <code>: <message>` for errors thrown by handlers,
 * because the v1 SDK built its `McpError` messages that way. Keep that text for them; 2026-07-28 requests get the plain message.
 */
export function legacyErrorMessage(ctx: { mcpReq: { envelope?: unknown } } | undefined, code: number, message: string): string {
  return ctx?.mcpReq?.envelope === undefined ? `MCP error ${code}: ${message}` : message;
}

/** Bytes of the content blocks, for the log line; serialising a large result once more only to count it is wasted time. */
function contentByteLength(content: ReturnType<typeof toCallToolResult>["content"]): number {
  return content.reduce((sum, block) => sum + Buffer.byteLength(block.type === "text" ? block.text : block.data), 0);
}

/** `c64://help/<tool>`: the arguments of its operations, which tools/list shortens. Not listed, because the instructions and the errors name it. */
function readToolHelp(uri: string, operations: string): { uri: string; mimeType: string; text: string } | undefined {
  const tool = uri.startsWith(HELP_URI_PREFIX) ? toolRegistry.list().find(({ name }) => name === uri.slice(HELP_URI_PREFIX.length)) : undefined;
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

/** Every document with its registry description and metadata, for documentation generators and clients that ask for it. */
export function completeResourceList() {
  return [
    ...listKnowledgeResources().map(({ uri, name, description, mimeType, metadata }) => ({ uri, name, description, mimeType, _meta: metadata })),
    ...listSkillResources().map(({ uri, name, description, mimeType }) => ({ uri, name, description, mimeType })),
    createPlatformResourceDescriptor(),
  ];
}

/** Length of a served document; the packaged files do not change while the server runs. */
const documentSizes = new Map<string, number>();
function documentSize(uri: string): number {
  const known = documentSizes.get(uri);
  if (known !== undefined) return known;
  const size = readKnowledgeResource(uri, PROJECT_ROOT)?.text.length ?? 0;
  documentSizes.set(uri, size);
  return size;
}

function createPlatformResourceDescriptor() {
  return {
    uri: PLATFORM_RESOURCE_URI,
    name: "Active Platform Status",
    description: "Reports the active MCP platform and tool compatibility snapshot.",
    mimeType: "text/markdown",
    _meta: {
      domain: "platform",
      priority: "critical",
      summary: "Current platform (c64u or vice), feature flags, and tool support overview.",
      prompts: [],
      tools: [],
      tags: ["platform", "compatibility"],
      relatedResources: [],
    },
  };
}

export async function renderPlatformStatusMarkdown(client: C64Client): Promise<string> {
  const status = getPlatformStatus();
  const availableBackends = client.getAvailableBackends();
  const capabilities = describePlatformCapabilities(toolRegistry.list());
  // Resource reads must remain responsive while an Ultimate boots or is
  // unreachable. The probe itself remains retryable (unknown is not cached).
  const nativeEndpoints = await Promise.race([
    client.getNativeEndpointCapabilities(),
    new Promise<Awaited<ReturnType<C64Client["getNativeEndpointCapabilities"]>>>((resolve) => {
      setTimeout(() => resolve({ machineInput: "unknown", machineMenuScreen: "unknown" }), 750).unref();
    }),
  ]);

  const { unsupported_tools: tools, unsupported_operations: operations } = capabilities.platforms[status.id];
  const byTool = new Map<string, string[]>();
  for (const operation of operations) {
    const [tool = "", op = ""] = operation.split(".");
    byTool.set(tool, [...(byTool.get(tool) ?? []), op]);
  }
  const access = getAccessMode();
  return [
    "# Platform status",
    "",
    `Current platform: \`${status.id}\`. Configured backends: ${availableBackends.map((backend) => `\`${backend}\``).join(", ")}; switch with \`c64_select_backend\`.`,
    `Access mode: \`${access}\` (\`${ACCESS_ENV_VAR}\`): ${ACCESS_MODE_EFFECT[access]}.`,
    ...(status.id === "vice" ? [] : [
      `Native endpoints: \`machine:input\` **${nativeEndpoints.machineInput}** (without it, type with \`c64_input\` \`key\` or \`write_text\`), \`machine:menu_screen\` **${nativeEndpoints.machineMenuScreen}** (confirmed only while an Ultimate menu is visible).`,
    ]),
    "",
    `Not available on \`${status.id}\`:`,
    "",
    ...tools.map((tool) => `- \`${tool}\``),
    ...[...byTool].map(([tool, ops]) => `- \`${tool}\`: ${ops.join(", ")}`),
  ].join("\n");
}

/** URL of the Ultimate's /v1/info route, keeping any path prefix of the base URL (reverse proxy). */
export function connectivityProbeUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/v1/info`;
}

export async function logConnectivity(
  client: C64Client,
  baseUrl: string,
  networkPassword?: string,
  options: { vicePrewarm?: boolean } = {},
): Promise<void> {
  const backendType = await client.getBackendType();
  if (backendType === "vice") {
    writeDiagnosticEvent("connectivity_probe_skipped", { baseUrl, reason: "vice_backend" });
    // A VICE memory read starts a managed emulator. VICE starts lazily on first use unless
    // prewarm is configured, so without prewarm the startup probe must not touch it.
    if (options.vicePrewarm !== true) {
      console.error("Active backend is VICE; it starts on first use (set VICE_PREWARM=1 to start it at startup)");
      return;
    }
    console.error("Skipping direct REST connectivity probe because active backend is VICE");
    try {
      const memoryAddress = "$0000";
      const memoryResult = await client.readMemory(memoryAddress, "1");
      if (memoryResult.success && memoryResult.data) {
        writeDiagnosticEvent("zero_page_probe_ok", { address: memoryAddress, data: memoryResult.data, backendType });
        console.error(`VICE zero-page probe @ ${memoryAddress}: ${memoryResult.data}`);
      } else if (memoryResult.details) {
        writeDiagnosticEvent("zero_page_probe_failed", { address: memoryAddress, details: memoryResult.details, backendType });
        console.error(`VICE zero-page probe failed: ${JSON.stringify(memoryResult.details)}`);
      }
    } catch (memoryError) {
      const message = memoryError instanceof Error ? memoryError.message : String(memoryError);
      writeDiagnosticEvent("zero_page_probe_failed", { address: "$0000", error: memoryError, backendType });
      console.error(`VICE zero-page probe skipped or failed: ${message}`);
    }
    return;
  }

  const c64Logger = loggerFor("c64u");
  const startedAt = Date.now();
  const infoUrl = connectivityProbeUrl(baseUrl);
  let response: AxiosResponse | null = null;

  try {
    // Send the network password like every other request, or a protected device answers 403.
    registerSecret(networkPassword);
    // Share the per-device queue so the probe never overlaps a tool request.
    const probeResponse = await RequestQueue.forDevice(baseUrl).run(() => axios.get(infoUrl, {
      timeout: 2000,
      // A probe body is small; a device that streams endlessly must not exhaust memory.
      maxContentLength: 1024 * 1024,
      signal: AbortSignal.timeout(10_000),
      // Any HTTP answer shows the device is reachable; a 401/403 is reported as an authentication problem below.
      validateStatus: () => true,
      // Device requests go straight to the LAN address, not through HTTP_PROXY.
      proxy: false,
      ...(networkPassword ? { headers: { "X-Password": networkPassword } } : {}),
    }));
    response = probeResponse;
    const latency = Date.now() - startedAt;
    const bytes = payloadByteLength(probeResponse.data);
    const logProbe = probeResponse.status >= 200 && probeResponse.status < 300 ? c64Logger.info : c64Logger.warn;
    logProbe.call(c64Logger, `GET ${infoUrl} status=${probeResponse.status} bytes=${bytes} latencyMs=${latency}`);
    if (probeResponse.status === 401 || probeResponse.status === 403) {
      writeDiagnosticEvent("connectivity_probe_auth_failed", { baseUrl, status: probeResponse.status, latencyMs: latency });
      console.error(`Device at ${baseUrl} is reachable but rejected the request (HTTP ${probeResponse.status}): authentication failed. Check the network password (X-Password) in the configuration.`);
      return;
    }
    if (probeResponse.status < 200 || probeResponse.status >= 300) {
      writeDiagnosticEvent("connectivity_probe_skipped", { baseUrl, latencyMs: latency, status: probeResponse.status });
      console.error(`Skipping direct REST connectivity probe (device at ${baseUrl} answered HTTP ${probeResponse.status})`);
      return;
    }
  } catch (error) {
    const latency = Date.now() - startedAt;
    if (axios.isAxiosError(error)) {
      const status = error.response?.status ?? "ERR";
      const bytes = error.response ? payloadByteLength(error.response.data) : 0;
      c64Logger.warn(`GET ${infoUrl} status=${status} bytes=${bytes} latencyMs=${latency} error=${formatErrorMessage(error)}`);
    } else {
      c64Logger.error(`GET ${infoUrl} status=ERR bytes=0 latencyMs=${latency} error=${formatErrorMessage(error)}`);
    }
    writeDiagnosticEvent("connectivity_probe_skipped", { baseUrl, latencyMs: latency, error });
    console.error(`Skipping direct REST connectivity probe (no hardware REST base reachable at ${baseUrl})`);
    return;
  }

  if (!response) {
    writeDiagnosticEvent("connectivity_probe_skipped", { baseUrl, reason: "empty_response" });
    console.error(`Skipping direct REST connectivity probe (no hardware REST base reachable at ${baseUrl})`);
    return;
  }

  writeDiagnosticEvent("connectivity_probe_ok", { baseUrl, status: response.status });
  console.error(`Connectivity check succeeded for c64 device at ${baseUrl}`);

  try {
    const memoryAddress = "$0000";
    const memoryResult = await client.readMemory(memoryAddress, "1");
    if (memoryResult.success && memoryResult.data) {
      writeDiagnosticEvent("zero_page_probe_ok", { address: memoryAddress, data: memoryResult.data });
      console.error(`Zero-page probe @ ${memoryAddress}: ${memoryResult.data}`);
    } else if (memoryResult.details) {
      writeDiagnosticEvent("zero_page_probe_failed", { address: memoryAddress, details: memoryResult.details });
      console.error(`Zero-page probe failed: ${JSON.stringify(memoryResult.details)}`);
    }
  } catch (memoryError) {
    const message = memoryError instanceof Error ? memoryError.message : String(memoryError);
    writeDiagnosticEvent("zero_page_probe_failed", { address: "$0000", error: memoryError });
    console.error(`Zero-page probe skipped or failed (may be unsupported on current backend): ${message}`);
  }
}

function toPromptMessage(segment: PromptSegment): {
  role: "assistant" | "user";
  content: { type: "text"; text: string };
} {
  const role = segment.role === "user" ? "user" : "assistant";
  return {
    role,
    content: {
      type: "text",
      text: segment.content,
    },
  };
}

// The documented entrypoint (src/index.ts / dist/index.js, per package.json
// "main"/"bin") always imports this module as a side effect rather than
// invoking it as the process's own script, so process.argv[1] never points
// here — an entrypoint-identity check would wrongly skip startup in every
// real deployment. Test code that only needs a pure export (e.g.
// parseCliOptions, renderPlatformStatusMarkdown) sets this opt-out instead,
// mirroring the existing C64BRIDGE_START_SKIP_AUTO_LAUNCH convention in
// scripts/start.mjs.
if (process.env.C64BRIDGE_SKIP_AUTO_START !== "1") {
  main().catch((error) => {
    writeDiagnosticEvent("server_fatal", {
      diagnosticsFile: getDiagnosticsSessionInfo()?.filePath,
      error,
    });
    console.error("Fatal error in MCP server:", redactValue(error));
    process.exit(1);
  });
}

export { toCallToolResult };
