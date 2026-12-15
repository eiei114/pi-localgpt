import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { StringDecoder } from "node:string_decoder";
import { safeStart } from "./truncate-text.ts";

// ── Types ───────────────────────────────────────────────────────────

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface ToolDefinition {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface GenCallOptions {
  command?: string;
  connectArgs?: string[];
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Override spawn for testing */
  spawnFn?: (command: string, args: string[], opts: Record<string, unknown>) => ChildProcess;
}

const DEFAULT_COMMAND = "localgpt-gen";
const DEFAULT_CONNECT_ARGS = ["mcp-server", "--connect"];
export const ABORT_ERROR_MESSAGE = "localgpt-gen MCP call aborted";

/**
 * Resolve the MCP `clientInfo.version` from this package's own manifest,
 * relative to this module so a published tarball and a local checkout both
 * work. An unreadable or unparsable manifest yields `"unknown"` — never a
 * stale literal — and must not fail the bridge call.
 */
export function resolveClientVersion(
  readManifest: () => string = () => readFileSync(new URL("../package.json", import.meta.url), "utf8"),
): string {
  try {
    const version: unknown = JSON.parse(readManifest()).version;
    return typeof version === "string" && version.length > 0 ? version : "unknown";
  } catch {
    return "unknown";
  }
}

/** Resolved once per process, not per tool call: each call stays one spawn. */
export const CLIENT_VERSION = resolveClientVersion();

/**
 * Pristine `AbortController.abort()` reason: a platform-generated `AbortError`
 * DOMException. Only this reason is suppressed, because its text is noise — a
 * caller-supplied reason keeps its message even when it is named `AbortError`.
 */
const DEFAULT_ABORT_REASON: unknown = (() => {
  const controller = new AbortController();
  controller.abort();
  return controller.signal.reason;
})();

function isDefaultAbortReason(reason: unknown): boolean {
  if (!(reason instanceof DOMException) || reason.name !== "AbortError") {
    return false;
  }
  return DEFAULT_ABORT_REASON instanceof DOMException
    && reason.message === DEFAULT_ABORT_REASON.message;
}

/** Build the abort message, keeping a caller-supplied `signal.reason`. */
function abortMessage(signal?: AbortSignal): string {
  const reason = signal?.reason;
  if (reason === undefined || isDefaultAbortReason(reason)) {
    return ABORT_ERROR_MESSAGE;
  }
  if (reason instanceof Error && reason.message) {
    return `${ABORT_ERROR_MESSAGE}: ${reason.message}`;
  }
  return ABORT_ERROR_MESSAGE;
}
export const DEFAULT_TIMEOUT_MS = 30_000;
export const LOCALGPT_GEN_TIMEOUT_MS_ENV = "LOCALGPT_GEN_TIMEOUT_MS";

function parseStrictPositiveInteger(raw: string): number | undefined {
  if (!/^[1-9]\d*$/.test(raw)) return undefined;
  return Number(raw);
}

/** Resolve MCP client timeout: explicit param > env override > 30s default. */
export function resolveTimeoutMs(explicit?: number): number {
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit > 0) {
    return explicit;
  }
  const envRaw = process.env[LOCALGPT_GEN_TIMEOUT_MS_ENV];
  if (envRaw !== undefined) {
    const parsed = parseStrictPositiveInteger(envRaw);
    if (parsed !== undefined) return parsed;
  }
  return DEFAULT_TIMEOUT_MS;
}

/** Split tool params from an optional per-call timeout override. */
export function splitGenCallParams(params: Record<string, unknown>): {
  toolParams: Record<string, unknown>;
  options: GenCallOptions;
} {
  const { timeoutMs, ...toolParams } = params;
  const options: GenCallOptions = {};
  if (typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    options.timeoutMs = timeoutMs;
  }
  return { toolParams, options };
}
const STDERR_MAX_CHARS = 2_000;
const STDERR_MAX_LINES = 20;
const ANSI_ESCAPE_PATTERN = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;
const CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
const LEADING_LOW_SURROGATE_PATTERN = /^[\udc00-\udfff]/;

function sanitizeStderrText(text: string): string {
  return text
    .replace(ANSI_ESCAPE_PATTERN, "")
    .replace(CONTROL_CHAR_PATTERN, " ")
    .replace(/\r\n?/g, "\n");
}

function trimStderrTail(text: string): string {
  if (text.length <= STDERR_MAX_CHARS) return text;
  // Cut on a code-point boundary (`truncate-text.ts`'s shared rule) so the
  // excerpt never starts on half an astral character: a lone surrogate is
  // valid in a JS string but serializes as U+FFFD in the Pi transcript or a
  // copied bug report. Text without a surrogate pair at the cut keeps the
  // plain `slice(-STDERR_MAX_CHARS)` result.
  const tail = text.slice(safeStart(text, text.length - STDERR_MAX_CHARS));
  // Defensive: a lone low surrogate that survived sanitization still renders
  // as U+FFFD at the very start of the diagnostic.
  return tail.replace(LEADING_LOW_SURROGATE_PATTERN, "");
}

function formatStderrExcerpt(text: string): string | undefined {
  const lines = sanitizeStderrText(text)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-STDERR_MAX_LINES);
  if (lines.length === 0) return undefined;

  const excerpt = trimStderrTail(lines.join(" | "));
  return excerpt.trim() || undefined;
}

// ── 1-shot MCP call ─────────────────────────────────────────────────

/**
 * Spawn `localgpt-gen mcp-server --connect`, perform MCP handshake +
 * one request, then kill the child. No persistent process.
 */
async function genMcpOneShot(
  method: "tools/call" | "tools/list",
  params: Record<string, unknown>,
  options: GenCallOptions = {},
): Promise<unknown> {
  const command = options.command ?? DEFAULT_COMMAND;
  const connectArgs = options.connectArgs ?? DEFAULT_CONNECT_ARGS;
  const timeoutMs = resolveTimeoutMs(options.timeoutMs);
  const spawnFn = options.spawnFn ?? spawn;
  const signal = options.signal;

  // Aborting before the call must not spawn `localgpt-gen` at all.
  if (signal?.aborted) {
    throw new Error(abortMessage(signal));
  }

  const proc = spawnFn(command, connectArgs, {
    stdio: ["pipe", "pipe", "pipe"],
    env: options.env ?? process.env,
  });

  let nextId = 1;
  const responsesById = new Map<number, JsonRpcResponse>();
  const pendingWaiters = new Map<number, {
    resolve: (value: JsonRpcResponse) => void;
    reject: (err: Error) => void;
  }>();
  let stderrTail = "";
  let stderrAnsiBuffer = "";
  const stderrDecoder = new StringDecoder("utf8");

  function trailingAnsiStart(text: string): number | undefined {
    const escape = String.fromCharCode(0x1b);
    const start = text.lastIndexOf(escape);
    if (start < 0) return undefined;

    const suffix = text.slice(start);
    if (suffix.length === 1) return start;
    if (suffix[1] === "[") {
      return [...suffix.slice(2)].some((char) => {
        const code = char.charCodeAt(0);
        return code >= 0x40 && code <= 0x7e;
      }) ? undefined : start;
    }
    if (suffix[1] === "]") {
      return suffix.slice(2).includes(String.fromCharCode(0x07))
        || suffix.slice(2).includes(`${escape}\\`)
        ? undefined
        : start;
    }
    const code = suffix.charCodeAt(1);
    return code >= 0x40 && code <= 0x5a || code >= 0x5c && code <= 0x5f
      ? undefined
      : start;
  }

  function appendStderrText(text: string, flush = false): void {
    stderrAnsiBuffer += text;
    const incompleteStart = trailingAnsiStart(stderrAnsiBuffer);
    const complete = incompleteStart === undefined
      ? stderrAnsiBuffer
      : stderrAnsiBuffer.slice(0, incompleteStart);
    stderrAnsiBuffer = flush || incompleteStart === undefined
      ? ""
      : stderrAnsiBuffer.slice(incompleteStart);
    stderrTail = trimStderrTail(stderrTail + sanitizeStderrText(complete));
  }

  const onStderrData = (chunk: Buffer | string): void => {
    appendStderrText(typeof chunk === "string" ? chunk : stderrDecoder.write(chunk));
  };

  proc.stderr?.on("data", onStderrData);

  /**
   * A child that exits, or one whose stdin pipe breaks, can never answer the
   * request already in flight. Record that once and fail every waiter still
   * parked, so the caller gets the cause in milliseconds instead of waiting
   * out the full timeout. The message is plain: `errorWithStderr` below adds
   * the same sanitized stderr excerpt the other bridge errors carry.
   */
  let terminalFailure: Error | undefined;

  function failPendingWaiters(message: string): Error {
    if (terminalFailure) return terminalFailure;
    const failure = new Error(message);
    terminalFailure = failure;
    for (const [, waiter] of pendingWaiters) {
      waiter.reject(failure);
    }
    pendingWaiters.clear();
    return failure;
  }

  const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
    failPendingWaiters(signal
      ? `localgpt-gen exited before the MCP response (signal ${signal})`
      : `localgpt-gen exited before the MCP response (exit code ${code ?? "unknown"})`);
  };

  const onClose = (code: number | null, signal: NodeJS.Signals | null): void => {
    failPendingWaiters(signal
      ? `localgpt-gen closed before the MCP response (signal ${signal})`
      : `localgpt-gen closed before the MCP response (exit code ${code ?? "unknown"})`);
  };

  // Without a `error` listener a closed pipe throws the EPIPE out of the
  // stream instead of surfacing as a bridge error.
  const onStdinError = (err: Error): void => {
    failPendingWaiters(`localgpt-gen stdin error: ${err.message}`);
  };

  proc.once("exit", onExit);
  proc.once("close", onClose);
  // A `spawnFn` may hand back a bare write/end object without stream methods.
  if (typeof proc.stdin?.on === "function") proc.stdin.on("error", onStdinError);

  const rl = createInterface({ input: proc.stdout! });
  rl.on("line", (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    try {
      const msg = JSON.parse(trimmed) as JsonRpcResponse;
      if (typeof msg.id !== "number") return;

      const waiter = pendingWaiters.get(msg.id);
      if (waiter) {
        pendingWaiters.delete(msg.id);
        waiter.resolve(msg);
      } else {
        responsesById.set(msg.id, msg);
      }
    } catch {
      // Non-JSON line, skip
    }
  });

  let aborted = false;

  function assertNotAborted(): void {
    if (aborted || signal?.aborted) throw new Error(abortMessage(signal));
  }

  /**
   * Both write paths run this before touching stdin. A child that already
   * exited or closed its pipe would otherwise turn `write` into an EPIPE
   * stream error, so it fails as a bridge error instead.
   */
  function assertStdinWritable(): void {
    if (terminalFailure) throw terminalFailure;
    const stdin = proc.stdin;
    if (!stdin || stdin.destroyed === true || stdin.writable === false) {
      throw failPendingWaiters("localgpt-gen stdin is closed");
    }
  }

  function writeLine(line: string): void {
    assertStdinWritable();
    try {
      proc.stdin!.write(line);
    } catch (err) {
      throw failPendingWaiters(
        `localgpt-gen stdin error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // Serialize before guarding: `params` may carry a caller `toJSON` that aborts
  // the call, and no request may reach stdin after cancellation.
  function writeRequest(m: string, p: Record<string, unknown>): number {
    const id = nextId;
    const line = JSON.stringify({ jsonrpc: "2.0", id, method: m, params: p }) + "\n";
    assertNotAborted();
    assertStdinWritable();
    nextId = id + 1;
    writeLine(line);
    return id;
  }

  function writeNotification(m: string, p: Record<string, unknown>): void {
    const line = JSON.stringify({ jsonrpc: "2.0", method: m, params: p }) + "\n";
    assertNotAborted();
    writeLine(line);
  }

  function waitForResponse(targetId: number, ms: number): Promise<JsonRpcResponse> {
    const existing = responsesById.get(targetId);
    if (existing) {
      responsesById.delete(targetId);
      return Promise.resolve(existing);
    }

    if (terminalFailure) return Promise.reject(terminalFailure);

    return new Promise((resolve, reject) => {
      let settled = false;

      const deadline = setTimeout(() => {
        finishReject(new Error(`Timed out waiting for MCP response id=${targetId} (${ms}ms)`));
      }, ms);

      const finishResolve = (value: JsonRpcResponse) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        pendingWaiters.delete(targetId);
        resolve(value);
      };

      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        pendingWaiters.delete(targetId);
        reject(err);
      };

      pendingWaiters.set(targetId, { resolve: finishResolve, reject: finishReject });
    });
  }

  function errorWithStderr(message: string): Error {
    appendStderrText(stderrDecoder.end(), true);
    const stderrExcerpt = formatStderrExcerpt(stderrTail);
    return new Error(stderrExcerpt ? `${message}; stderr: ${stderrExcerpt}` : message);
  }

  let onAbort: (() => void) | undefined;

  function cleanup(pendingFailure?: Error) {
    proc.stderr?.removeListener("data", onStderrData);
    proc.removeListener("exit", onExit);
    proc.removeListener("close", onClose);
    if (typeof proc.stdin?.removeListener === "function") {
      proc.stdin.removeListener("error", onStdinError);
    }
    rl.close();
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    for (const [, waiter] of pendingWaiters) {
      waiter.reject(pendingFailure ?? new Error("MCP client cleanup"));
    }
    pendingWaiters.clear();
    responsesById.clear();
    if (!proc.killed) {
      try { proc.stdin!.end(); } catch { /* already closed */ }
      proc.kill();
    }
  }

  if (signal) {
    onAbort = () => {
      aborted = true;
      cleanup(new Error(abortMessage(signal)));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    // A `spawnFn` may abort the controller synchronously before returning the
    // child; that abort fires before this listener exists, so replay it here.
    if (signal.aborted) onAbort();
  }

  try {
    // Wait for process to spawn
    await new Promise<void>((resolve, reject) => {
      proc.on("error", (err) => reject(new Error(`Spawn ${command} failed: ${err.message}`)));
      if (proc.pid && proc.pid > 0) { resolve(); return; }
      setTimeout(() => {
        if (proc.pid && proc.pid > 0) resolve();
        else reject(new Error(`Spawn ${command} failed: no PID`));
      }, 100);
    });

    assertNotAborted();

    // MCP initialize
    const initId = writeRequest("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "pi-localgpt", version: CLIENT_VERSION },
    });
    const initResp = await waitForResponse(initId, timeoutMs);
    if (initResp.error) {
      throw new Error(`MCP initialize error: ${initResp.error.message}`);
    }

    // Initialized notification
    writeNotification("notifications/initialized", {});

    // Actual request
    const reqId = writeRequest(method, params);
    const resp = await waitForResponse(reqId, timeoutMs);
    if (resp.error) {
      throw new Error(`MCP ${method} error (${resp.error.code}): ${resp.error.message}`);
    }

    return resp.result;
  } catch (err) {
    const message = aborted || signal?.aborted
      ? abortMessage(signal)
      : err instanceof Error ? err.message : String(err);
    throw errorWithStderr(message);
  } finally {
    cleanup();
  }
}

// ── High-level API ──────────────────────────────────────────────────

export async function genCallTool(
  toolName: string,
  args: Record<string, unknown>,
  options: GenCallOptions = {},
): Promise<unknown> {
  return genMcpOneShot("tools/call", { name: toolName, arguments: args }, options);
}

export async function genListTools(
  options: GenCallOptions = {},
): Promise<ToolDefinition[]> {
  const result = await genMcpOneShot("tools/list", {}, options) as { tools?: ToolDefinition[] } | null;
  return result?.tools ?? [];
}

// ── Binary discovery ────────────────────────────────────────────────

export interface GenBinaryStatus {
  found: boolean;
  command: string;
  version?: string;
  error?: string;
}

const VERSION_ARGS = ["--version"];
/**
 * First version-shaped token, so `localgpt-gen 0.10.18 (5f2a1c7)` yields `0.10.18`.
 * The suffix class keeps `-`/`+` inside a prerelease/build tail, so
 * `0.10.18-rc.1+build.7` is reported whole instead of truncated at `-rc.1`.
 */
const VERSION_TOKEN_PATTERN = /\d+\.\d+\.\d+(?:[-+][\w.+-]+)?/;

function versionFromOutput(output: string): string | undefined {
  const tokens = output.trim().split(/\s+/);
  for (const token of tokens) {
    const match = VERSION_TOKEN_PATTERN.exec(token);
    if (match) return match[0];
  }
  return tokens.pop() ?? undefined;
}

export async function checkGenBinary(
  command = "localgpt-gen",
  execFn: (command: string, args: string[]) => Promise<string> = defaultExecFile,
): Promise<GenBinaryStatus> {
  try {
    // No shell: the configured path is one argv entry, so spaces and shell
    // metacharacters stay literal — the same contract as the 1-shot spawn.
    const output = await execFn(command, VERSION_ARGS);
    return { found: true, command, version: versionFromOutput(output) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      found: false,
      command,
      error: `${command} not found. Install: cargo install localgpt-gen (${message})`,
    };
  }
}

async function defaultExecFile(command: string, args: string[]): Promise<string> {
  const { execFile } = await import("node:child_process");
  return new Promise<string>((resolve, reject) => {
    execFile(command, args, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
}
