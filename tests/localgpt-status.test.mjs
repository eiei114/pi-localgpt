import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";

const { inspectLocalGptStatus, formatLocalGptStatus, statusNotificationLevel } = await import("../lib/localgpt-status.ts");
const { inspectGenStatus, formatGenStatus } = await import("../lib/gen-status.ts");
const { inspectWorkspaceFiles, assertInsideWorkspace, dailyLogPath, designLogFilePath, workspacePath } = await import("../lib/localgpt-workspace.ts");
const { parseDesignLogWorkspaceFromToml, resolveLocalGptConfig } = await import("../lib/localgpt-config.ts");

function enoent(filePath) {
  const error = new Error(`ENOENT: ${filePath}`);
  error.code = "ENOENT";
  return error;
}

class MemFs {
  constructor(files = {}) {
    this.files = new Map();
    this.dirs = new Set();
    for (const [filePath, content] of Object.entries(files)) this.writeInitial(filePath, content);
  }

  normalize(filePath) { return path.resolve(filePath); }

  writeInitial(filePath, content) {
    const normalized = this.normalize(filePath);
    this.files.set(normalized, content);
    this.addDir(path.dirname(normalized));
  }

  addDir(dirPath) {
    let current = this.normalize(dirPath);
    while (!this.dirs.has(current)) {
      this.dirs.add(current);
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  async readFile(filePath, _encoding) {
    const normalized = this.normalize(filePath);
    if (!this.files.has(normalized)) throw enoent(normalized);
    return this.files.get(normalized);
  }
}

test("resolveLocalGptConfig reads [design-log].workspace from config.toml without spawning localgpt", async () => {
  const configPath = path.resolve("/tmp/localgpt-config/config.toml");
  const fs = new MemFs({
    [configPath]: `
[agent]
default_model = "openai/example"

[design-log]
workspace = "../workspace" # relative to config file
`,
  });

  const config = await resolveLocalGptConfig({ configPath, cwd: "/ignored", fs, env: {} });

  assert.equal(config.configFound, true);
  assert.equal(config.workspaceSource, "config");
  assert.equal(config.workspace, path.resolve("/tmp/workspace"));
});

test("resolveLocalGptConfig prefers explicit workspace, then environment, then TOML", async () => {
  const cwd = path.resolve("fixtures", "project");
  const configDir = path.resolve("fixtures", "config");
  const configPath = path.join(configDir, "config.toml");
  const fs = new MemFs({ [configPath]: '[design-log]\nworkspace = "toml-workspace"\n' });
  const options = { configPath, cwd, fs };
  const env = { LOCALGPT_WORKSPACE: "env-workspace" };

  const explicit = await resolveLocalGptConfig({ ...options, env, workspace: "option-workspace" });
  assert.equal(explicit.workspaceSource, "option");
  assert.equal(explicit.workspace, path.join(cwd, "option-workspace"));

  const fromEnv = await resolveLocalGptConfig({ ...options, env });
  assert.equal(fromEnv.workspaceSource, "env");
  assert.equal(fromEnv.workspace, path.join(cwd, "env-workspace"));

  const fromToml = await resolveLocalGptConfig({ ...options, env: {} });
  assert.equal(fromToml.workspaceSource, "config");
  assert.equal(fromToml.workspace, path.join(configDir, "toml-workspace"));
});

test("resolveLocalGptConfig preserves escaped backslashes in double-quoted workspace strings", async () => {
  const toml = String.raw`
[design-log]
workspace = "C:\\Users\\name"
`;
  const windowsWorkspace = parseDesignLogWorkspaceFromToml(toml);

  assert.equal(windowsWorkspace, String.raw`C:\Users\name`);
  assert.equal(path.win32.isAbsolute(windowsWorkspace), true);
  assert.equal(path.win32.resolve(windowsWorkspace), String.raw`C:\Users\name`);

  if (process.platform !== "win32") return;

  const configPath = path.win32.join("C:", "localgpt-config", "config.toml");
  const fs = new MemFs({ [configPath]: toml });
  const config = await resolveLocalGptConfig({ configPath, cwd: "C:\\ignored", fs, env: {} });

  assert.equal(config.workspace, path.win32.resolve(windowsWorkspace));
});

test("resolveLocalGptConfig falls back to XDG default workspace", async () => {
  const fs = new MemFs();
  const config = await resolveLocalGptConfig({
    cwd: "/tmp/project",
    fs,
    env: { XDG_CONFIG_HOME: "/xdg/config", XDG_DATA_HOME: "/xdg/data", LOCALGPT_PROFILE: "work" },
  });

  assert.equal(config.configFound, false);
  assert.equal(config.workspaceSource, "default");
  assert.equal(config.configPath, path.resolve("/xdg/config/localgpt-work/config.toml"));
  assert.equal(config.workspace, path.resolve("/xdg/data/localgpt-work/workspace"));
});

test("workspace helpers expose design-log paths and block traversal", () => {
  const workspace = path.resolve("/tmp/ws");
  assert.equal(designLogFilePath(workspace), path.join(workspace, "DESIGN-LOG.md"));
  assert.equal(dailyLogPath(workspace, "2026-06-16"), path.join(workspace, "design-log", "2026-06-16.md"));
  assert.equal(workspacePath(workspace, "design-log/project.md"), path.join(workspace, "design-log", "project.md"));
  assert.throws(() => assertInsideWorkspace(workspace, path.resolve("/tmp/ws2/evil.md")), /escapes/);
  assert.throws(() => workspacePath(workspace, "../evil.md"), /escapes/);
});

test("inspectWorkspaceFiles reports design-log file presence", async () => {
  const workspace = path.resolve("/tmp/ws");
  const designLog = path.join(workspace, "DESIGN-LOG.md");
  const todayLog = path.join(workspace, "design-log", "2026-06-24.md");

  const exists = async (filePath) => filePath === designLog;

  const files = await inspectWorkspaceFiles(workspace, "2026-06-24", exists);

  assert.equal(files.designLog, designLog);
  assert.equal(files.todayLog, todayLog);
  assert.equal(files.designLogExists, true);
  assert.equal(files.todayLogExists, false);
});

test("inspectLocalGptStatus returns setup-needed summary without spawning localgpt", async () => {
  const summary = await inspectLocalGptStatus({
    now: new Date("2026-06-24T12:00:00.000Z"),
    workspaceExists: async () => false,
  });

  assert.equal(summary.ok, false);
  assert.equal(summary.searchMode, "keyword");
  assert.equal(summary.workspaceExists, false);
  assert.equal(summary.files.designLogExists, false);
  assert.equal(summary.files.todayLogExists, false);
  assert.ok(summary.hints.some((hint) => hint.includes("localgpt config init")));
  assert.ok(summary.hints.some((hint) => hint.includes("DESIGN-LOG.md")));
  assert.equal(statusNotificationLevel(summary), "warning");
});

test("inspectLocalGptStatus returns ready summary when design log exists", async () => {
  const workspace = path.resolve("/tmp/ws-ready");
  const designLog = path.join(workspace, "DESIGN-LOG.md");

  const summary = await inspectLocalGptStatus({
    now: new Date("2026-06-24T12:00:00.000Z"),
    workspaceExists: async () => true,
    pathExists: async (filePath) => filePath === designLog,
    resolveConfig: async () => ({
      configPath: "/tmp/config.toml",
      configFound: true,
      workspace,
      workspaceSource: "config",
      designLog: { workspace },
    }),
  });

  assert.equal(summary.ok, true);
  assert.equal(summary.workspaceExists, true);
  assert.equal(summary.files.designLogExists, true);
  assert.match(formatLocalGptStatus(summary), /pi-localgpt status: ready/);
  assert.equal(statusNotificationLevel(summary), "info");
});

test("formatLocalGptStatus mirrors structured fields for humans", async () => {
  const summary = await inspectLocalGptStatus({
    now: new Date("2026-06-24T12:00:00.000Z"),
    workspaceExists: async () => false,
  });
  const text = formatLocalGptStatus(summary);

  assert.match(text, /search_mode: keyword/);
  // The `\x7b` / `\x7d` escapes keep these regex literals brace-free: the reader in
  // scripts/count-node-test-cases.mjs does not skip regex literals, so a raw `{`
  // inside one hides the top-level `test(` calls declared after it.
  assert.match(text, new RegExp(`config: ${summary.configPath.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, "\\$&")}`));
  assert.match(text, new RegExp(`workspace: ${summary.workspace.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, "\\$&")}`));
  assert.match(text, /DESIGN-LOG\.md: missing/);
  assert.match(text, /hints:/);
});

// ── localgpt_gen_status hint composition ────────────────────────────

const GEN_FOUND_BINARY = { found: true, command: "localgpt-gen", version: "0.5.0" };
const GEN_RECOVERY_STEPS = [
  "Binary found but relay is not reachable. Recovery steps:",
  "1. Start localgpt-gen interactively and keep the Bevy window open.",
  "2. Verify the --connect relay is available at 127.0.0.1:9878.",
  "3. Confirm this Pi session resolves localgpt-gen on PATH, then retry.",
];

test("inspectGenStatus keeps the recovery steps when the relay failure cause is captured", async () => {
  const cause = "MCP tools/list error (-32000): connect ECONNREFUSED 127.0.0.1:9878";

  const summary = await inspectGenStatus(
    async () => GEN_FOUND_BINARY,
    async () => { throw new Error(cause); },
  );

  assert.equal(summary.ok, false);
  assert.equal(summary.relayReachable, false);
  assert.equal(summary.relayError, cause);
  assert.deepEqual(summary.hints, GEN_RECOVERY_STEPS);

  const lines = formatGenStatus(summary).split("\n");
  const causeIndex = lines.findIndex((line) => line.startsWith("  cause: "));
  const stepsIndex = lines.findIndex((line) => line.includes("Recovery steps:"));

  assert.equal(lines[causeIndex], `  cause: ${cause}`);
  assert.ok(causeIndex >= 0 && stepsIndex > causeIndex, "the cause is printed before the recovery steps");
  assert.deepEqual(
    lines.slice(stepsIndex).map((line) => line.replace(/^- /, "")),
    GEN_RECOVERY_STEPS,
  );
});

test("inspectGenStatus keeps the unreachable-relay output byte identical without a cause", async () => {
  const summary = await inspectGenStatus(
    async () => GEN_FOUND_BINARY,
    async () => { throw new Error(""); },
  );

  assert.equal(summary.relayError, undefined);
  assert.deepEqual(summary.hints, GEN_RECOVERY_STEPS);
  assert.equal(
    formatGenStatus(summary),
    [
      "localgpt-gen status: not available",
      "binary: localgpt-gen (v0.5.0)",
      "relay: not reachable (start localgpt-gen first)",
      "tools: 0",
      "hints:",
      ...GEN_RECOVERY_STEPS.map((hint) => `- ${hint}`),
    ].join("\n"),
  );
});

test("inspectGenStatus keeps the single install hint when localgpt-gen is missing", async () => {
  const summary = await inspectGenStatus(
    async () => ({
      found: false,
      command: "localgpt-gen",
      error: "localgpt-gen not found. Install: cargo install localgpt-gen (not found)",
    }),
    async () => [{ name: "gen_screenshot" }],
  );

  assert.deepEqual(summary.hints, [
    "localgpt-gen not found. Install: cargo install localgpt-gen (not found)",
  ]);

  const text = formatGenStatus(summary);
  assert.match(text, /cargo install localgpt-gen/);
  assert.doesNotMatch(text, /Recovery steps:/);
});

test("inspectGenStatus keeps the connected-but-no-tools hint when the relay answers", async () => {
  const summary = await inspectGenStatus(
    async () => GEN_FOUND_BINARY,
    async () => [],
  );

  assert.equal(summary.relayReachable, true);
  assert.deepEqual(summary.hints, ["Connected but no tools discovered. Check localgpt-gen version."]);

  const text = formatGenStatus(summary);
  assert.match(text, /Connected but no tools discovered/);
  assert.doesNotMatch(text, /Recovery steps:/);
  assert.doesNotMatch(text, /cause:/);
});
