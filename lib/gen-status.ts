import { checkGenBinary, genListTools, type GenBinaryStatus, type ToolDefinition } from "./gen-mcp-client.ts";
import { safeEnd } from "./truncate-text.ts";

export interface GenStatusSummary {
  ok: boolean;
  binary: GenBinaryStatus;
  relayReachable: boolean;
  relayError?: string;
  toolCount: number;
  tools: ToolDefinition[];
  hints: string[];
}

/** Cap (UTF-16 code units, `…` marker included) for the single-line relay cause. */
const RELAY_ERROR_MAX_CHARS = 200;

function relayErrorLine(err: unknown): string | undefined {
  const message = err instanceof Error ? err.message : String(err);
  const singleLine = message.replace(/\s+/g, " ").trim();
  if (!singleLine) return undefined;
  if (singleLine.length <= RELAY_ERROR_MAX_CHARS) return singleLine;
  return `${singleLine.slice(0, safeEnd(singleLine, RELAY_ERROR_MAX_CHARS - 1))}…`;
}

function buildHints(summary: Omit<GenStatusSummary, "hints">): string[] {
  const hints: string[] = [];

  if (!summary.binary.found) {
    hints.push(summary.binary.error ?? "localgpt-gen not found. Install: cargo install localgpt-gen");
  } else if (!summary.relayReachable) {
    // A captured cause does not replace the steps: `formatGenStatus` prints the
    // `cause:` line above `hints:`, so the reader gets the reason then the fix.
    hints.push("Binary found but relay is not reachable. Recovery steps:");
    hints.push("1. Start localgpt-gen interactively and keep the Bevy window open.");
    hints.push("2. Verify the --connect relay is available at 127.0.0.1:9878.");
    hints.push("3. Confirm this Pi session resolves localgpt-gen on PATH, then retry.");
  }

  if (summary.relayReachable && summary.toolCount === 0) {
    hints.push("Connected but no tools discovered. Check localgpt-gen version.");
  }

  return hints;
}

/**
 * Check gen status. Tries to connect to the relay and list tools.
 * Each check is a 1-shot spawn — no persistent process.
 */
export async function inspectGenStatus(
  binaryCheck?: (cmd: string) => Promise<GenBinaryStatus>,
  listTools?: (options: Record<string, unknown>) => Promise<ToolDefinition[]>,
): Promise<GenStatusSummary> {
  const binary = await (binaryCheck ?? checkGenBinary)('localgpt-gen');

  let relayReachable = false;
  let relayError: string | undefined;
  let tools: ToolDefinition[] = [];

  if (binary.found) {
    try {
      tools = await (listTools ?? genListTools)({ signal: undefined });
      relayReachable = true;
    } catch (err) {
      relayReachable = false;
      relayError = relayErrorLine(err);
    }
  }

  const base = {
    ok: binary.found && relayReachable,
    binary,
    relayReachable,
    relayError,
    toolCount: tools.length,
    tools,
  };

  return { ...base, hints: buildHints(base) };
}

export function formatGenStatus(summary: GenStatusSummary): string {
  const lines = [
    summary.ok ? "localgpt-gen status: available" : "localgpt-gen status: not available",
    `binary: ${summary.binary.command} (${summary.binary.found ? `v${summary.binary.version ?? "unknown"}` : "missing"})`,
    `relay: ${summary.relayReachable ? "reachable" : "not reachable (start localgpt-gen first)"}`,
  ];

  if (!summary.relayReachable && summary.relayError) {
    lines.push(`  cause: ${summary.relayError}`);
  }

  lines.push(`tools: ${summary.toolCount}`);

  if (summary.hints.length > 0) {
    lines.push("hints:");
    for (const hint of summary.hints) lines.push(`- ${hint}`);
  }

  return lines.join("\n");
}
