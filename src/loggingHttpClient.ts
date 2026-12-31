import axios, { type AxiosError, type AxiosRequestConfig, type AxiosResponse } from "axios";
import { HttpClient, type ApiConfig } from "../generated/c64/index.js";
import { isSensitiveConfigItem, REDACTED_PLACEHOLDER, redactConfigValue, redactText, registerSecret, scrubRequestError } from "./redact.js";
import { formatErrorMessage, formatPayloadForDebug, loggerFor, payloadByteLength, type PrefixedLogger } from "./logger.js";
import { CONNECT_TIMEOUT_NAME, deviceHttpAgent, freshConnectionAgent } from "./restConnectAgent.js";

type RequestMeta = {
  startedAt: number;
  method: string;
  path: string;
  headers?: AxiosRequestConfig["headers"];
  params?: AxiosRequestConfig["params"];
  body?: unknown;
};

/** Headers are useful in diagnostics, but credentials must never leave the
 * transport layer.  Axios normalises some keys and preserves others, so do a
 * case-insensitive pass instead of relying on one spelling. */
function redactHeaders(headers: AxiosRequestConfig["headers"] | undefined): AxiosRequestConfig["headers"] | undefined {
  if (!headers) return headers;
  const sensitive = /^(x-password|authorization|proxy-authorization|cookie|set-cookie|x-api-key)$/i;
  return Object.fromEntries(Object.entries(headers as Record<string, unknown>).map(([key, value]) => [
    key,
    sensitive.test(key) ? "***" : value,
  ])) as AxiosRequestConfig["headers"];
}

/** Category and item named by a configuration endpoint path, or undefined for any other path. */
function configRoute(path: string): { category?: string; item?: string } | undefined {
  const match = /\/configs(?:\/([^/?#]*))?(?:\/([^/?#]*))?(?:[?#]|$)/.exec(path);
  if (!match) return undefined;
  const decode = (segment: string | undefined): string | undefined => {
    if (segment === undefined) return undefined;
    try { return decodeURIComponent(segment); } catch { return segment; }
  };
  return { category: decode(match[1]), item: decode(match[2]) };
}

/** A payload that came from or goes to a configuration endpoint, with credential item values replaced. */
function redactConfigPayload(path: string, payload: unknown): unknown {
  const route = configRoute(path);
  if (!route || payload === null || payload === undefined) return payload;
  if (typeof payload === "string") {
    try {
      return redactConfigValue(JSON.parse(payload), route.category, route.item);
    } catch {
      return payload;
    }
  }
  if (typeof payload === "object") return redactConfigValue(payload, route.category, route.item);
  return payload;
}

function isConfigWrite(method: string | undefined, path: string): boolean {
  return configRoute(path) !== undefined && method !== undefined && method !== "GET" && method !== "HEAD";
}

/** The leaves of a configuration write body ({ category: { item: value } }) are replaced; names stay. */
function redactConfigWriteBody(body: unknown): unknown {
  if (typeof body === "string") {
    try {
      return redactConfigWriteBody(JSON.parse(body));
    } catch {
      return REDACTED_PLACEHOLDER;
    }
  }
  if (Array.isArray(body)) return body.map((entry) => redactConfigWriteBody(entry));
  if (body !== null && typeof body === "object") {
    return Object.fromEntries(Object.entries(body).map(([key, entry]) => [key, redactConfigWriteBody(entry)]));
  }
  return body === null || body === undefined ? body : REDACTED_PLACEHOLDER;
}

/** A request body as logged: configuration write values are always replaced, other payloads follow the item rules. */
function redactRequestBody(method: string | undefined, path: string, body: unknown): unknown {
  return isConfigWrite(method, path) ? redactConfigWriteBody(body) : redactConfigPayload(path, body);
}

/**
 * Query parameters of a configuration write: every value is replaced. The firmware matches item names
 * with wildcards, so the name cannot tell whether the item holds a credential.
 */
function redactConfigParams(method: string | undefined, path: string, params: unknown): unknown {
  const route = configRoute(path);
  if (!route) return params;
  const sensitiveItem = route.item !== undefined && isSensitiveConfigItem(route.category, route.item);
  if (!sensitiveItem && !isConfigWrite(method, path)) return params;
  if (params === null || typeof params !== "object") return params;
  return Object.fromEntries(Object.keys(params).map((key) => [key, REDACTED_PLACEHOLDER]));
}

/** The path as logged: the query string of a configuration write or credential item request is dropped. */
function redactConfigPath(method: string | undefined, path: string): string {
  const route = configRoute(path);
  const sensitiveItem = route?.item !== undefined && isSensitiveConfigItem(route.category, route.item);
  if (route && (sensitiveItem || isConfigWrite(method, path)) && path.includes("?")) {
    return `${path.split("?")[0]}?${REDACTED_PLACEHOLDER}`;
  }
  return path;
}

/** How long requests fail immediately after a transport-level failure before the next one probes the device again. */
export const DEVICE_DOWN_BACKOFF_MS = 3_000;

/** Raised without sending a request while a device is marked down after a transport failure. */
export class DeviceUnreachableError extends Error {
  readonly retryInMs: number;
  constructor(baseUrl: string | undefined, retryInMs: number) {
    super(`Device unreachable${baseUrl ? ` at ${baseUrl}` : ""}: the previous request got no response; not sending more requests for ${Math.max(1, Math.ceil(retryInMs / 1000))} s. ${NO_DEVICE_HINT}`);
    this.name = "DeviceUnreachableError";
    this.retryInMs = retryInMs;
  }
}

/** The one next step for each cause of a failed request. */
const NO_PASSWORD_HINT = "Set C64U_PASSWORD (U2_PASSWORD) to the device's network password.";
const NO_DEVICE_HINT = "Check that the device is on and C64U_HOST is right, or use c64_select_backend vice.";
const CUT_ANSWER_HINT = "The connection was cut before the whole answer arrived, so the call may or may not have taken effect: check the machine, then repeat.";

const TRANSPORT_FAILURE_CODES = new Set([
  "ECONNABORTED", "ETIMEDOUT", "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH",
  "ENOTFOUND", "EAI_AGAIN", "EPIPE", "ERR_NETWORK", "UND_ERR_CONNECT_TIMEOUT",
]);

/** True for a failure where the device sent no HTTP response (timeout, refused, reset). HTTP error statuses are not transport failures. */
export function isTransportFailure(error: unknown): boolean {
  if (!axios.isAxiosError(error) || error.response) return false;
  return typeof error.code === "string" && TRANSPORT_FAILURE_CODES.has(error.code);
}

const UNSENT_CODES = new Set(["ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "EHOSTDOWN", "ENETDOWN", "ENOTFOUND", "EAI_AGAIN"]);

/** True when the request never reached the device: it is held back here, or no connection came about. */
export function isUnsentRequest(error: unknown): boolean {
  if (error instanceof DeviceUnreachableError) return true;
  if (!axios.isAxiosError(error) || error.response) return false;
  return UNSENT_CODES.has(error.code ?? "") || (error.cause as Error | undefined)?.name === CONNECT_TIMEOUT_NAME;
}

/**
 * First-in first-out gate that lets one operation run at a time. The Ultimate
 * firmware serves REST requests on a single thread, so every request to one
 * device goes through one queue. A failed operation releases the gate like a
 * successful one, so the queue cannot deadlock.
 */
export class RequestQueue {
  /**
   * One registry per process, also when the module is loaded twice (dist/ and src/ in tests), so every
   * copy shares the queue and the back-off state of a device.
   */
  private static readonly byDevice: Map<string, RequestQueue> =
    ((globalThis as Record<symbol, unknown>)[Symbol.for("c64bridge.requestQueues")] ??= new Map()) as Map<string, RequestQueue>;

  /** The shared queue for one device base URL, so every client of that device (backends, fallback clients) waits in the same line. */
  static forDevice(baseUrl: string): RequestQueue {
    const key = baseUrl.replace(/\/+$/, "").toLowerCase();
    let queue = RequestQueue.byDevice.get(key);
    if (!queue) {
      queue = new RequestQueue();
      RequestQueue.byDevice.set(key, queue);
    }
    return queue;
  }

  private tail: Promise<void> = Promise.resolve();
  private downUntil = 0;
  private downBaseUrl: string | undefined;
  private firmware: string | undefined;
  /**
   * Calls that the firmware does not have, with its answer and the version that was known then. They are not asked again
   * until the device was away or shows another version.
   */
  readonly missingCalls = new Map<string, { readonly error: unknown; readonly firmware?: string }>();

  /** The firmware version that the device reported last. */
  get firmwareVersion(): string | undefined { return this.firmware; }

  noteMissing(name: string, error: unknown): void {
    this.missingCalls.set(name, { error, firmware: this.firmware });
  }

  missingCall(name: string): { readonly error: unknown } | undefined {
    const missing = this.missingCalls.get(name);
    return missing?.firmware === this.firmware ? missing : undefined;
  }

  /** Notes the firmware version that the device reports. */
  noteFirmware(version: unknown): void {
    if (typeof version === "string") this.firmware = version;
  }

  /** Mark the device down for the back-off period after a transport-level failure. */
  markDown(baseUrl?: string, backoffMs = DEVICE_DOWN_BACKOFF_MS): void {
    this.downUntil = Date.now() + backoffMs;
    this.downBaseUrl = baseUrl;
    this.missingCalls.clear();
  }

  /** Clear the down state after a response or a successful probe. */
  markUp(): void {
    this.downUntil = 0;
  }

  /** Throws DeviceUnreachableError while the back-off period lasts. */
  assertUp(): void {
    const remaining = this.downUntil - Date.now();
    if (remaining > 0) throw new DeviceUnreachableError(this.downBaseUrl, remaining);
  }

  /** Resolves when all earlier holders have released; call the returned function exactly once. */
  async acquire(): Promise<() => void> {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const previous = this.tail;
    this.tail = previous.then(() => held);
    await previous;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        release();
      }
    };
  }

  async run<T>(operation: () => Promise<T>): Promise<T> {
    const release = await this.acquire();
    try {
      return await operation();
    } finally {
      release();
    }
  }
}

function isPauseControlRequest(requestConfig: AxiosRequestConfig): boolean {
  const url = typeof requestConfig.url === "string" ? requestConfig.url : "";
  return /machine:(pause|resume)(\?|$)/.test(url);
}

/** Largest REST response body that is buffered; the device is untrusted input. */
export const REST_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

/**
 * Total time one REST request may take, in addition to the idle `timeout` (which a slow trickle
 * keeps resetting). A request that sets a longer `timeout` keeps that as its total deadline.
 */
export const REST_TOTAL_DEADLINE_MS = 120_000;

type RequestTimers = {
  readonly deadline: { readonly signal: AbortSignal; readonly ms: number };
  readonly idle?: { readonly signal: AbortSignal; readonly ms: number; readonly stop: () => void };
};
type TimedRequestConfig = AxiosRequestConfig & { __c64Timers?: RequestTimers };

/** Marks an error raised by the idle watchdog: the device sent no response data for the request timeout. */
const IDLE_TIMEOUT = Symbol("c64IdleTimeout");

/**
 * Idle watchdog for one request: it aborts when no response data has arrived for `ms`, and every
 * received chunk restarts it. Axios times out the wait for the response headers itself on every
 * runtime, but its socket timeout for the body does not fire under Bun once the headers are in, so
 * without this a body that stops arriving waits for the total deadline (issue #269).
 */
function startIdleWatchdog(request: AxiosRequestConfig, ms: number): NonNullable<RequestTimers["idle"]> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const arm = () => {
    stop();
    if (controller.signal.aborted) return;
    timer = setTimeout(() => controller.abort(new Error(`no response data for ${ms} ms`)), ms);
    (timer as { unref?: () => void }).unref?.();
  };
  const previous = request.onDownloadProgress;
  request.onDownloadProgress = (event) => {
    arm();
    previous?.(event);
  };
  arm();
  return { signal: controller.signal, ms, stop };
}

/**
 * True for a memory read (GET machine:readmem) that failed with a timeout before a complete response.
 * Reading memory does not change the machine, so it is the one request sent a second time; writes,
 * runners and machine control are never repeated, because the first attempt may have taken effect.
 * A request that ran into its total deadline or was cancelled by the caller is not repeated either.
 */
function isRetryableReadTimeout(requestConfig: AxiosRequestConfig, error: unknown): boolean {
  const method = (requestConfig.method ?? "get").toUpperCase();
  const url = typeof requestConfig.url === "string" ? requestConfig.url : "";
  if (method !== "GET" || !/machine:readmem(\?|$)/.test(url)) return false;
  if (!axios.isAxiosError(error) || error.response) return false;
  if ((requestConfig.signal as AbortSignal | undefined)?.aborted) return false;
  return (error as { [IDLE_TIMEOUT]?: boolean })[IDLE_TIMEOUT] === true || (error.code === "ECONNABORTED" && /^timeout of /.test(error.message));
}

export function createLoggingHttpClient<SecurityDataType = unknown>(
  config?: ApiConfig<SecurityDataType>,
  logger: PrefixedLogger = loggerFor("c64u"),
  queue?: RequestQueue,
  limits?: { readonly totalDeadlineMs?: number },
): HttpClient<SecurityDataType> {
  // Device requests go straight to the LAN address; HTTP_PROXY must not apply. The firmware never
  // redirects, and a redirect would carry X-Password and request bodies to another host: none is followed.
  // The agent abandons a TCP connect that does not complete and connects again from another local port (issue #273).
  const http = new HttpClient<SecurityDataType>({ proxy: false, maxContentLength: REST_MAX_RESPONSE_BYTES, httpAgent: deviceHttpAgent(), ...config, maxRedirects: 0 } as ApiConfig<SecurityDataType>);
  const totalDeadlineMs = limits?.totalDeadlineMs ?? REST_TOTAL_DEADLINE_MS;
  registerSecret(readPasswordHeader(config?.headers));
  // Bun repeats a request, also a PUT, when a connection that it uses again closes without an answer.
  if (process.versions.bun) http.instance.defaults.headers.common.Connection = "close";

  http.instance.interceptors.request.use((request) => {
    const method = (request.method ?? "get").toUpperCase();
    const path = resolvePath(request);

    const meta: RequestMeta = {
      startedAt: Date.now(),
      method,
      path,
      headers: redactHeaders(request.headers),
      params: request.params ? { ...request.params } : undefined,
      body: request.data,
    };

    (request as AxiosRequestConfig & { __c64Meta?: RequestMeta }).__c64Meta = meta;
    // Total deadline per request (runs after the queue wait); the axios timeout only covers idle time.
    const deadlineMs = limits?.totalDeadlineMs !== undefined ? totalDeadlineMs : Math.max(totalDeadlineMs, Number(request.timeout) || 0);
    const deadline = AbortSignal.timeout(deadlineMs);
    const idleMs = Number(request.timeout) || 0;
    const idle = idleMs > 0 && request.responseType !== "stream" ? startIdleWatchdog(request, idleMs) : undefined;
    const signals = [request.signal as AbortSignal | undefined, deadline, idle?.signal].filter((signal): signal is AbortSignal => signal !== undefined);
    request.signal = signals.length === 1 ? signals[0] : AbortSignal.any(signals);
    (request as TimedRequestConfig).__c64Timers = { deadline: { signal: deadline, ms: deadlineMs }, idle };
    return request;
  });

  // A memory read that times out without a complete response is sent once more, on a connection of
  // its own (issue #269: on a U64 a 53,248-byte readmem after a pause sometimes got no complete
  // response). The retry runs inside the same queue slot, before the device is marked down.
  const instance = http.instance;
  const sendOnce = instance.request.bind(instance);
  const send = (async (requestConfig: AxiosRequestConfig) => {
    try {
      return await sendOnce(requestConfig);
    } catch (error) {
      if (!isRetryableReadTimeout(requestConfig, error)) throw error;
      logger.warn(`${(requestConfig.method ?? "get").toUpperCase()} ${resolvePath(requestConfig)}: no complete response (${formatErrorMessage(error)}); sending it once more on a new connection`);
      return await sendOnce({ ...requestConfig, httpAgent: freshConnectionAgent() });
    }
  }) as typeof instance.request;
  instance.request = send;

  if (queue) {
    // The generated client sends every request through `instance.request`, so
    // the gate is taken around that call. Interceptors, request transforms and
    // the adapter all run inside it: the start time is recorded after the wait,
    // the request timeout (started by the adapter) does not include the wait,
    // and the gate is released however the request settles, including a
    // failure before the adapter is called (for example a body that cannot be
    // serialised).
    const sendRequest = send;
    //
    // After a transport failure the device is marked down for a short back-off
    // period. Requests that reach the front of the queue in that period fail at
    // once instead of each waiting for its own timeout. A response of any HTTP
    // status shows the device is up.
    const baseUrl = typeof config?.baseURL === "string" ? config.baseURL : undefined;
    instance.request = ((requestConfig: AxiosRequestConfig) =>
      queue.run(async () => {
        // Pause and resume bypass the down state. A resume is the recovery action for a machine an
        // owned pause froze, and a pause that is refused would leave its paired resume unmatched.
        if (!isPauseControlRequest(requestConfig)) queue.assertUp();
        try {
          const response = await sendRequest(requestConfig);
          queue.markUp();
          return response;
        } catch (error) {
          if (isTransportFailure(error)) queue.markDown(baseUrl);
          else if (axios.isAxiosError(error) && error.response) queue.markUp();
          throw error;
        }
      })) as typeof instance.request;
  }

  http.instance.interceptors.response.use(
    (response) => {
      (response.config as TimedRequestConfig).__c64Timers?.idle?.stop();
      handleResponse(response, logger);
      const refusal = refusedAnswer(response);
      if (refusal) {
        appendFirmwareErrors(refusal);
        handleError(refusal, logger);
        return Promise.reject(scrubRequestError(refusal));
      }
      return response;
    },
    (error: AxiosError) => {
      const timers = (error.config as TimedRequestConfig | undefined)?.__c64Timers;
      timers?.idle?.stop();
      const deadline = timers?.deadline;
      if (error.code === "ERR_CANCELED" && deadline?.signal.aborted && (deadline.signal.reason as Error | undefined)?.name === "TimeoutError") {
        error.code = "ECONNABORTED";
        error.message = `Request exceeded the total deadline of ${deadline.ms} ms`;
      } else if (error.code === "ERR_CANCELED" && timers?.idle?.signal.aborted) {
        error.code = "ECONNABORTED";
        error.message = `timeout of ${timers.idle.ms}ms exceeded: no response data for ${timers.idle.ms} ms`;
        (error as AxiosError & { [IDLE_TIMEOUT]?: boolean })[IDLE_TIMEOUT] = true;
      }
      nameFailedConnect(error);
      appendFirmwareErrors(error);
      appendNextStep(error);
      handleError(error, logger);
      return Promise.reject(scrubRequestError(error));
    },
  );

  return http;
}

/**
 * A request whose TCP connect never completed names its method, path and elapsed time: the connect error alone does
 * not say which request failed. No byte of the request reached the device.
 */
function nameFailedConnect(error: AxiosError): void {
  if (error.response || (error.cause as Error | undefined)?.name !== CONNECT_TIMEOUT_NAME) return;
  const config = error.config as (AxiosRequestConfig & { __c64Meta?: RequestMeta }) | undefined;
  const meta = config?.__c64Meta;
  const method = meta?.method ?? (config?.method ?? "get").toUpperCase();
  const path = redactConfigPath(method, meta?.path ?? (config ? resolvePath(config) : "UNKNOWN"));
  const elapsed = meta ? ` after ${Date.now() - meta.startedAt} ms` : "";
  error.message = `${method} ${path}: ${error.message}; nothing was sent${elapsed}`;
}

/** Routes whose answer is not JSON: binary attachments, and the fixed HTML page of /v1/help. */
const NOT_JSON_ROUTES = /\/v1\/(help|machine:(readmem|menu_screen|screenshot|measure))\b/;

/**
 * The `errors` array of a firmware answer, or undefined when the body is none. Every JSON answer of the firmware has
 * one (ResponseWrapper::json_response, software/api/routes.h). Firmware before 1541ultimate e7871e636 does not escape
 * strings, so a quote in a value gives invalid JSON; it still is a whole object that ends in its `errors` list.
 */
function firmwareErrorList(body: unknown): unknown[] | undefined {
  if (typeof body === "string") {
    const list = /^\s*\{[\s\S]*"errors"\s*:\s*\[([\s\S]*)\]\s*\}\s*$/.exec(body)?.[1]?.trim();
    return list === undefined ? undefined : list ? [list] : [];
  }
  const errors = (body as { errors?: unknown } | null | undefined)?.errors;
  return Array.isArray(errors) ? errors : undefined;
}

/**
 * The failure that a 2xx answer stands for: it is not from an Ultimate (a router page, a cut-off body), or it lists
 * errors. The other PUT and POST routes hand their errors to the caller (C64uBackend.actionResult), which reports them.
 */
function refusedAnswer(response: AxiosResponse): AxiosError | undefined {
  const path = resolvePath(response.config);
  // A binary route that answers with JSON instead is judged by its reader, which checks the length.
  if (!path.includes("/v1/") || NOT_JSON_ROUTES.test(path)) return undefined;
  const method = (response.config.method ?? "get").toUpperCase();
  const body: unknown = response.data;
  const errors = firmwareErrorList(body);
  const judgedByCaller = method !== "GET" && typeof body !== "string" && !/machine:(writemem|debugreg|input)\b/.test(path);
  if (errors && (errors.length === 0 || judgedByCaller)) return undefined;
  const route = `${method} ${redactConfigPath(method, path)}`;
  return new axios.AxiosError(
    errors
      ? `The device refused ${route}`
      : `The server at ${response.config.baseURL ?? ""} does not answer as an Ultimate (${route}); check C64U_HOST (U2_HOST for an Ultimate II)`,
    "ERR_BAD_RESPONSE",
    response.config,
    response.request,
    // A foreign body is not repeated to the caller.
    { ...response, data: errors ? (typeof body === "string" ? { errors } : body) : undefined },
  );
}

/** Longest firmware error text appended to an error message. */
const FIRMWARE_ERROR_TEXT_MAX = 500;

/**
 * The firmware answers a failed request with an HTTP error status and a JSON body whose `errors`
 * array says why ("Cannot open file"). A binary route (readmem, menu_screen) receives that body as
 * bytes; it is decoded to the JSON object here. The `errors` text is appended to the message, which
 * otherwise reads only "Request failed with status code 404".
 */
function appendFirmwareErrors(error: AxiosError): void {
  const response = error.response;
  if (!response) return;
  let data: unknown = response.data;
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const text = new TextDecoder().decode(bytes.subarray(0, 64 * 1024)).trim();
    // Another server's error page is shown as text: the bytes would print as one number each.
    try { data = text.startsWith("{") ? JSON.parse(text) : text; } catch { data = text; }
    response.data = data;
  }
  // The result repeats the body, so the start of a page is enough.
  if (typeof data === "string" && data.length > 200) response.data = `${data.slice(0, 200)}...`;
  if (!data || typeof data !== "object" || !Array.isArray((data as { errors?: unknown }).errors)) return;
  const errors = (data as { errors: unknown[] }).errors
    .filter((entry) => entry !== undefined && entry !== null && String(entry).trim() !== "")
    .map((entry) => String(entry).replace(/\s+/g, " ").trim());
  if (errors.length === 0) return;
  let text = redactText(errors.join("; "));
  if (text.length > FIRMWARE_ERROR_TEXT_MAX) text = `${text.slice(0, FIRMWARE_ERROR_TEXT_MAX)}...`;
  error.message = `${error.message}: ${text}`;
}

function appendNextStep(error: AxiosError): void {
  const status = error.response?.status;
  const cut = error.response
    ? status! < 300 && /aborted/i.test(error.message)
    : error.code === "ECONNRESET" || error.code === "EPIPE";
  const hint = status === 403 ? NO_PASSWORD_HINT : cut ? CUT_ANSWER_HINT : isUnsentRequest(error) ? NO_DEVICE_HINT : undefined;
  if (hint) error.message = `${error.message.replace(/\.$/, "")}. ${hint}`;
}

function readPasswordHeader(headers: unknown): string | undefined {
  if (!headers || typeof headers !== "object") return undefined;
  for (const [key, value] of Object.entries(headers)) {
    if (/^x-password$/i.test(key) && typeof value === "string") return value;
  }
  return undefined;
}

function handleResponse(response: AxiosResponse, logger: PrefixedLogger): void {
  const meta = extractMeta(response.config);
  const latency = meta ? Date.now() - meta.startedAt : 0;
  const method = meta?.method ?? (response.config.method ?? "get").toUpperCase();
  const path = redactConfigPath(method, meta?.path ?? resolvePath(response.config));
  const bytes = payloadByteLength(response.data);

  logger.info(`${method} ${path} status=${response.status} bytes=${bytes} latencyMs=${latency}`);

  if (logger.isDebugEnabled()) {
    logger.debug(`request ${method} ${path}`, {
      headers: meta?.headers,
      query: redactConfigParams(method, path, meta?.params),
      body: formatPayloadForDebug(redactRequestBody(method, path, meta?.body)),
    });
    logger.debug(`response ${method} ${path}`, {
      status: response.status,
      headers: redactHeaders(response.headers),
      body: formatPayloadForDebug(redactConfigPayload(path, response.data)),
    });
  }
}

function handleError(error: AxiosError, logger: PrefixedLogger): void {
  const config = error.config;
  if (!config) {
    logger.error(`UNKNOWN UNKNOWN status=ERR bytes=0 latencyMs=0 error=${formatErrorMessage(error)}`);
    return;
  }

  const meta = extractMeta(config);
  const latency = meta ? Date.now() - meta.startedAt : 0;
  const method = meta?.method ?? (config.method ?? "get").toUpperCase();
  const path = redactConfigPath(method, meta?.path ?? resolvePath(config));
  const response = error.response;
  const status = response?.status ?? "ERR";
  const bytes = response ? payloadByteLength(response.data) : 0;
  const message = formatErrorMessage(error);

  logger.warn(`${method} ${path} status=${status} bytes=${bytes} latencyMs=${latency} error=${message}`);

  if (logger.isDebugEnabled()) {
    logger.debug(`request ${method} ${path}`, {
      headers: meta?.headers,
      query: redactConfigParams(method, path, meta?.params),
      body: formatPayloadForDebug(redactRequestBody(method, path, meta?.body)),
    });
    logger.debug(`error ${method} ${path}`, {
      status,
      headers: redactHeaders(response?.headers),
      body: response ? formatPayloadForDebug(redactConfigPayload(path, response.data)) : null,
      message,
    });
  }
}

function extractMeta(config: AxiosRequestConfig & { __c64Meta?: RequestMeta }): RequestMeta | undefined {
  const meta = config.__c64Meta;
  delete config.__c64Meta;
  return meta;
}

function resolvePath(config: AxiosRequestConfig): string {
  if (config.url) return config.url;
  if (config.baseURL) return config.baseURL;
  return "UNKNOWN";
}
