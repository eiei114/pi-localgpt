import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter, getEventListeners } from "node:events";

const { checkGenBinary, genCallTool, genListTools, resolveTimeoutMs, DEFAULT_TIMEOUT_MS, LOCALGPT_GEN_TIMEOUT_MS_ENV } = await import("../lib/gen-mcp-client.ts");
const { formatGenStatus, inspectGenStatus } = await import("../lib/gen-status.ts");
const {
  genScreenshot, genSceneInfo, genSpawnPrimitive, genModifyEntity,
  genDeleteEntity, genSetCamera, genPlanLayout, genApplyBlockout,
  genModifyBlockout, genPopulateRegion, genEvaluateScene, genAutoRefine,
  genUndo,
  genDesignLogSearch, genDesignLogGet, genDesignLogSave, genDesignLogLog,
  genSpawnPlayer, genAddNpc, genSetNpcDialogue,
  genAddTrigger, genAddTeleporter, genAddCollectible, genAddDoor,
  genSetPhysics, genAddCollider, genAddForce, genSetGravity,
  genAddTerrain, genAddWater, genAddFoliage, genSetSky,
  genSetAmbience, genAudioEmitter, genExportScreenshot,
} = await import("../lib/gen-tools.ts");

// ── Mock child process ──────────────────────────────────────────────

import { Readable } from "node:stream";

function createMockSpawn(responses, options = {}) {
  let callCount = 0;
  let killCount = 0;
  let stdinWriteCount = 0;
  let stdinWritesAfterKill = 0;
  let lastChild = null;
  const stdinLines = [];

  return {
    spawnFn: (_command, _args, _opts) => {
      callCount++;
      const emitter = new EventEmitter();

      let queuedLines = [];
      let pushFn = null;

      // Use a real Readable so readline works
      const stdout = Readable({
        read() {
          // Lines will be pushed when responses arrive
        },
      });
      // Patch: capture the push method for external use
      const origPush = stdout.push.bind(stdout);
      const pushLine = (line) => {
        origPush(line + "\n");
      };

      const stdin = {
        write: (data, cb) => {
          stdinWriteCount++;
          if (emitter.killed) stdinWritesAfterKill++;
          stdinLines.push(String(data).trim());
          try {
            const msg = JSON.parse(data.trim());
            const key = msg.method === "tools/call" ? msg.params?.name : msg.method;
            const response = responses.get(key) ?? responses.get(msg.method);
            if (response !== undefined) {
              setTimeout(() => {
                const payload = response?.error
                  ? { jsonrpc: "2.0", id: msg.id, error: response.error }
                  : { jsonrpc: "2.0", id: msg.id, result: response };
                pushLine(JSON.stringify(payload));
              }, 10);
            }
          } catch { /* ignore */ }
          cb?.(null);
        },
        end: () => {},
      };

      emitter.pid = options.pid ?? 12345;
      emitter.killed = false;
      emitter.stdout = stdout;
      emitter.stdin = stdin;
      emitter.stderr = new EventEmitter();
      emitter.kill = () => { killCount++; emitter.killed = true; };

      for (const chunk of options.stderrChunks ?? []) {
        setTimeout(() => emitter.stderr.emit("data", chunk), 0);
      }

      lastChild = emitter;
      return emitter;
    },
    get callCount() { return callCount; },
    get killCount() { return killCount; },
    get stdinWriteCount() { return stdinWriteCount; },
    get stdinWritesAfterKill() { return stdinWritesAfterKill; },
    get stdinLines() { return stdinLines; },
    get lastChild() { return lastChild; },
  };
}

// ── Tests ───────────────────────────────────────────────────────────

test("gen-mcp-client exports are functions", async () => {
  assert.equal(typeof genCallTool, "function");
  assert.equal(typeof genListTools, "function");
  assert.equal(typeof checkGenBinary, "function");
});

test("checkGenBinary returns found=false when binary missing", async () => {
  const status = await checkGenBinary("nonexistent-binary-xyz", async () => {
    throw new Error("not found");
  });

  assert.equal(status.found, false);
  assert.ok(status.error?.includes("not found"));
});

test("checkGenBinary returns found=true with version", async () => {
  const status = await checkGenBinary("localgpt-gen", async () => "localgpt-gen 0.5.0");

  assert.equal(status.found, true);
  assert.equal(status.version, "0.5.0");
});

test("checkGenBinary invokes a spaced path as one argv entry without shell re-parsing", async () => {
  const spacedPath = String.raw`C:\Program Files\localgpt-gen\localgpt-gen.exe`;
  const calls = [];

  const status = await checkGenBinary(spacedPath, async (command, args) => {
    calls.push({ command, args });
    return "localgpt-gen 0.10.18";
  });

  assert.equal(status.found, true);
  assert.equal(status.command, spacedPath);
  assert.equal(status.version, "0.10.18");
  assert.deepEqual(calls, [{ command: spacedPath, args: ["--version"] }]);
});

test("checkGenBinary keeps shell metacharacters in the configured path as literal text", async () => {
  const trickyPath = "/opt/localgpt-gen (dev)/localgpt-gen & echo pwned";
  const calls = [];

  const status = await checkGenBinary(trickyPath, async (command, args) => {
    calls.push({ command, args });
    return "localgpt-gen 0.10.18";
  });

  assert.equal(status.found, true);
  assert.equal(status.command, trickyPath);
  assert.deepEqual(calls, [{ command: trickyPath, args: ["--version"] }]);
});

test("checkGenBinary reads the version token, not the trailing commit hash", async () => {
  const status = await checkGenBinary(
    "localgpt-gen",
    async () => "localgpt-gen 0.10.18 (5f2a1c7)",
  );

  assert.equal(status.found, true);
  assert.equal(status.version, "0.10.18");
});

test("checkGenBinary keeps a prerelease and build suffix whole", async () => {
  const status = await checkGenBinary(
    "localgpt-gen",
    async () => "localgpt-gen 0.10.18-rc.1+build.7",
  );

  assert.equal(status.found, true);
  assert.equal(status.version, "0.10.18-rc.1+build.7");

  const dashed = await checkGenBinary("localgpt-gen", async () => "localgpt-gen 0.10.18-rc-1");
  assert.equal(dashed.version, "0.10.18-rc-1");
});

test("checkGenBinary falls back to the last token when no version-shaped token exists", async () => {
  const status = await checkGenBinary("localgpt-gen", async () => "localgpt-gen dev-build");

  assert.equal(status.version, "dev-build");
});

test("checkGenBinary keeps the install hint when the binary is missing", async () => {
  const status = await checkGenBinary("nonexistent-binary-xyz", async () => {
    throw new Error("spawnSync nonexistent-binary-xyz ENOENT");
  });

  assert.equal(status.found, false);
  assert.equal(status.command, "nonexistent-binary-xyz");
  assert.equal(status.version, undefined);
  assert.equal(
    status.error,
    "nonexistent-binary-xyz not found. Install: cargo install localgpt-gen (spawnSync nonexistent-binary-xyz ENOENT)",
  );
});

test("genCallTool spawns 1-shot process and returns result", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_screenshot", { content: [{ type: "image", data: "base64..." }] }],
  ]);

  const mock = createMockSpawn(responses);

  const result = await genCallTool("gen_screenshot", {}, {
    spawnFn: mock.spawnFn,
    timeoutMs: 5000,
  });

  assert.deepEqual(result, { content: [{ type: "image", data: "base64..." }] });
  assert.equal(mock.callCount, 1);
});

test("genCallTool rejects non-JSON arguments and cleans up the initialized child", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
  ]);
  const mock = createMockSpawn(responses);
  const cyclicArgs = {};
  cyclicArgs.self = cyclicArgs;

  await assert.rejects(
    genCallTool("gen_screenshot", cyclicArgs, { spawnFn: mock.spawnFn, timeoutMs: 5000 }),
    (err) => {
      assert.match(err.message, /Converting circular structure to JSON/);
      assert.doesNotMatch(err.message, /stderr:/);
      return true;
    },
  );
  assert.equal(mock.callCount, 1);
  assert.equal(mock.killCount, 1);
});

test("genListTools spawns 1-shot process and returns tools", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["tools/list", { tools: [
      { name: "gen_screenshot", description: "Take a screenshot" },
      { name: "gen_spawn_primitive", description: "Spawn a primitive" },
    ]}],
  ]);

  const mock = createMockSpawn(responses);

  const tools = await genListTools({
    spawnFn: mock.spawnFn,
    timeoutMs: 5000,
  });

  assert.equal(tools.length, 2);
  assert.equal(tools[0]?.name, "gen_screenshot");
  assert.equal(mock.callCount, 1);
});

test("MCP initialize error includes sanitized bounded stderr excerpt", async () => {
  const noisyLines = Array.from({ length: 30 }, (_, i) => `line-${i.toString().padStart(2, "0")}-` + "x".repeat(90));
  const responses = new Map([
    ["initialize", { error: { code: -32603, message: "relay refused" } }],
  ]);
  const mock = createMockSpawn(responses, {
    stderrChunks: [`\u001b[31m${noisyLines.join("\n")}\u001b[0m\u0007`],
  });

  await assert.rejects(
    genListTools({ spawnFn: mock.spawnFn, timeoutMs: 5000 }),
    (err) => {
      assert.match(err.message, /MCP initialize error: relay refused/);
      assert.match(err.message, /stderr:/);
      assert.match(err.message, /line-29/);
      assert.doesNotMatch(err.message, /line-00/);
      assert.doesNotMatch(err.message, /\u001b|\u0007/);
      assert.ok(err.message.length < 2_200);
      return true;
    },
  );
});

test("tools/list error includes stderr excerpt", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["tools/list", { error: { code: -32000, message: "relay unavailable" } }],
  ]);
  const mock = createMockSpawn(responses, {
    stderrChunks: ["connect ECONNREFUSED 127.0.0.1:9878\nstart localgpt-gen first"],
  });

  await assert.rejects(
    genListTools({ spawnFn: mock.spawnFn, timeoutMs: 5000 }),
    /MCP tools\/list error \(-32000\): relay unavailable; stderr: connect ECONNREFUSED 127\.0\.0\.1:9878 \| start localgpt-gen first/,
  );
});

test("stderr sanitization preserves ANSI sequences split across chunks", async () => {
  const responses = new Map([
    ["initialize", { error: { code: -32603, message: "relay refused" } }],
  ]);
  const mock = createMockSpawn(responses, {
    stderrChunks: ["prefix \u001b[", "31mred\u001b[0m suffix"],
  });

  await assert.rejects(
    genListTools({ spawnFn: mock.spawnFn, timeoutMs: 5000 }),
    (err) => {
      assert.equal(err.message, "MCP initialize error: relay refused; stderr: prefix red suffix");
      assert.doesNotMatch(err.message, /\u001b|\[31m|\[0m/);
      return true;
    },
  );
});

test("tools/call timeout includes stderr emitted before timeout", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
  ]);
  const mock = createMockSpawn(responses, {
    stderrChunks: ["waiting for Bevy window relay"],
  });

  await assert.rejects(
    genCallTool("gen_screenshot", {}, { spawnFn: mock.spawnFn, timeoutMs: 150 }),
    /Timed out waiting for MCP response id=2 \(150ms\); stderr: waiting for Bevy window relay/,
  );
});

test("one-shot timeout returns bounded error and cleans up child", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
  ]);
  const mock = createMockSpawn(responses, {
    stderrChunks: [Array.from({ length: 40 }, (_, i) => `timeout-line-${i}-` + "x".repeat(100)).join("\n")],
  });

  await assert.rejects(
    genCallTool("gen_screenshot", {}, { spawnFn: mock.spawnFn, timeoutMs: 40 }),
    (err) => {
      assert.match(err.message, /Timed out waiting for MCP response id=2 \(40ms\)/);
      assert.ok(err.message.length < 2_200);
      return true;
    },
  );
  assert.equal(mock.killCount, 1);
});

test("LOCALGPT_GEN_TIMEOUT_MS env overrides default timeout", async () => {
  const prev = process.env[LOCALGPT_GEN_TIMEOUT_MS_ENV];
  process.env[LOCALGPT_GEN_TIMEOUT_MS_ENV] = "200";
  try {
    const responses = new Map([
      ["initialize", { protocolVersion: "2024-11-05" }],
    ]);
    const mock = createMockSpawn(responses);

    await assert.rejects(
      genCallTool("gen_screenshot", {}, { spawnFn: mock.spawnFn }),
      /Timed out waiting for MCP response id=2 \(200ms\)/,
    );
  } finally {
    if (prev === undefined) delete process.env[LOCALGPT_GEN_TIMEOUT_MS_ENV];
    else process.env[LOCALGPT_GEN_TIMEOUT_MS_ENV] = prev;
  }
});

test("explicit timeoutMs overrides LOCALGPT_GEN_TIMEOUT_MS env", async () => {
  const prev = process.env[LOCALGPT_GEN_TIMEOUT_MS_ENV];
  process.env[LOCALGPT_GEN_TIMEOUT_MS_ENV] = "5000";
  try {
    assert.equal(resolveTimeoutMs(120), 120);

    const responses = new Map([
      ["initialize", { protocolVersion: "2024-11-05" }],
    ]);
    const mock = createMockSpawn(responses);

    await assert.rejects(
      genCallTool("gen_screenshot", {}, { spawnFn: mock.spawnFn, timeoutMs: 100 }),
      /Timed out waiting for MCP response id=2 \(100ms\)/,
    );
  } finally {
    if (prev === undefined) delete process.env[LOCALGPT_GEN_TIMEOUT_MS_ENV];
    else process.env[LOCALGPT_GEN_TIMEOUT_MS_ENV] = prev;
  }
});

test("resolveTimeoutMs falls back to 30s default", () => {
  const prev = process.env[LOCALGPT_GEN_TIMEOUT_MS_ENV];
  delete process.env[LOCALGPT_GEN_TIMEOUT_MS_ENV];
  try {
    assert.equal(resolveTimeoutMs(), DEFAULT_TIMEOUT_MS);
    assert.equal(resolveTimeoutMs(undefined), DEFAULT_TIMEOUT_MS);
  } finally {
    if (prev !== undefined) process.env[LOCALGPT_GEN_TIMEOUT_MS_ENV] = prev;
  }
});

test("genApplyBlockout forwards timeoutMs param to MCP client", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
  ]);
  const mock = createMockSpawn(responses, {
    stderrChunks: ["blockout in progress"],
  });

  await assert.rejects(
    genApplyBlockout({ layout: { regions: [] }, timeoutMs: 120 }, { spawnFn: mock.spawnFn }),
    /Timed out waiting for MCP response id=2 \(120ms\); stderr: blockout in progress/,
  );
});

test("genAutoRefine forwards timeoutMs param to MCP client", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
  ]);
  const mock = createMockSpawn(responses);

  await assert.rejects(
    genAutoRefine({ max_iterations: 2, timeoutMs: 130 }, { spawnFn: mock.spawnFn }),
    /Timed out waiting for MCP response id=2 \(130ms\)/,
  );
});

test("empty-stderr failures do not add stderr label", async () => {
  const responses = new Map([
    ["initialize", { error: { code: -32603, message: "bad protocol" } }],
  ]);
  const mock = createMockSpawn(responses);

  await assert.rejects(
    genListTools({ spawnFn: mock.spawnFn, timeoutMs: 5000 }),
    (err) => {
      assert.equal(err.message, "MCP initialize error: bad protocol");
      assert.doesNotMatch(err.message, /stderr:/);
      return true;
    },
  );
});

test("formatGenStatus formats binary-not-found status", () => {
  const text = formatGenStatus({
    ok: false,
    binary: { found: false, command: "localgpt-gen", error: "not found" },
    relayReachable: false,
    toolCount: 0,
    tools: [],
    hints: ["localgpt-gen not found. Install: cargo install localgpt-gen"],
  });

  assert.ok(text.includes("not available"));
  assert.ok(text.includes("missing"));
  assert.ok(text.includes("not reachable"));
});

test("formatGenStatus gives recovery steps for unreachable relay", () => {
  const text = formatGenStatus({
    ok: false,
    binary: { found: true, command: "localgpt-gen", version: "0.5.0" },
    relayReachable: false,
    toolCount: 0,
    tools: [],
    hints: [
      "Binary found but relay is not reachable. Recovery steps:",
      "1. Start localgpt-gen interactively and keep the Bevy window open.",
      "2. Verify the --connect relay is available at 127.0.0.1:9878.",
      "3. Confirm this Pi session resolves localgpt-gen on PATH, then retry.",
    ],
  });

  assert.match(text, /Start localgpt-gen interactively/);
  assert.match(text, /Bevy window/);
  assert.match(text, /127\.0\.0\.1:9878/);
  assert.match(text, /same Pi session|this Pi session/);
  assert.match(text, /PATH/);
});

test("formatGenStatus formats available status", () => {
  const text = formatGenStatus({
    ok: true,
    binary: { found: true, command: "localgpt-gen", version: "0.5.0" },
    relayReachable: true,
    toolCount: 57,
    tools: [],
    hints: [],
  });

  assert.ok(text.includes("available"));
  assert.ok(text.includes("v0.5.0"));
  assert.ok(text.includes("reachable"));
  assert.ok(text.includes("57"));
});

test("formatGenStatus keeps zero-tool reachable guidance separate", () => {
  const text = formatGenStatus({
    ok: true,
    binary: { found: true, command: "localgpt-gen", version: "0.5.0" },
    relayReachable: true,
    toolCount: 0,
    tools: [],
    hints: ["Connected but no tools discovered. Check localgpt-gen version."],
  });

  assert.match(text, /Connected but no tools discovered/);
  assert.doesNotMatch(text, /127\.0\.0\.1:9878/);
  assert.doesNotMatch(text, /Bevy window/);
});

test("inspectGenStatus returns not-found when binary missing", async () => {
  const summary = await inspectGenStatus(
    async () => ({ found: false, command: "localgpt-gen", error: "not found" }),
    async () => [],
  );

  assert.equal(summary.ok, false);
  assert.equal(summary.binary.found, false);
  assert.equal(summary.relayReachable, false);
});

// ── Relay probe contract (injected binary/list probes, no real process) ──

function probeSpy({ binary, tools } = {}) {
  const calls = { binary: [], list: [] };
  return {
    calls,
    binaryCheck: async (cmd) => {
      calls.binary.push(cmd);
      return binary;
    },
    listTools: async (options) => {
      calls.list.push(options);
      if (tools instanceof Error) throw tools;
      return tools;
    },
  };
}

const FOUND_BINARY = { found: true, command: "localgpt-gen", version: "0.5.0" };
const MISSING_BINARY = {
  found: false,
  command: "localgpt-gen",
  error: "localgpt-gen not found. Install: cargo install localgpt-gen (not found)",
};
const STARTUP_GUIDANCE = /Binary found but relay is not reachable|Start localgpt-gen interactively/;
const VERSION_GUIDANCE = /Connected but no tools discovered\. Check localgpt-gen version\./;

test("inspectGenStatus probes localgpt-gen discovery with the default command and one list call", async () => {
  const probe = probeSpy({
    binary: FOUND_BINARY,
    tools: [{ name: "gen_screenshot" }, { name: "gen_scene_info" }],
  });

  const summary = await inspectGenStatus(probe.binaryCheck, probe.listTools);

  assert.deepEqual(probe.calls.binary, ["localgpt-gen"]);
  assert.equal(probe.calls.list.length, 1);
  assert.equal(probe.calls.list[0]?.signal, undefined);
  assert.deepEqual(Object.keys(probe.calls.list[0]), ["signal"]);
});

test("inspectGenStatus reports a reachable relay with discovered tools and no guidance", async () => {
  const probe = probeSpy({
    binary: FOUND_BINARY,
    tools: [
      { name: "gen_screenshot", description: "Take a screenshot" },
      { name: "gen_scene_info" },
      { name: "gen_spawn_primitive" },
    ],
  });

  const summary = await inspectGenStatus(probe.binaryCheck, probe.listTools);

  assert.equal(summary.ok, true);
  assert.deepEqual(summary.binary, FOUND_BINARY);
  assert.equal(summary.relayReachable, true);
  assert.equal(summary.toolCount, 3);
  assert.equal(summary.tools.length, 3);
  assert.equal(summary.tools[0]?.name, "gen_screenshot");
  assert.deepEqual(summary.hints, []);

  const text = formatGenStatus(summary);
  assert.ok(text.includes("available"));
  assert.ok(text.includes("reachable"));
  assert.ok(text.includes("tools: 3"));
  assert.doesNotMatch(text, STARTUP_GUIDANCE);
  assert.doesNotMatch(text, VERSION_GUIDANCE);
});

test("inspectGenStatus gives version guidance only for a reachable relay with no tools", async () => {
  const probe = probeSpy({ binary: FOUND_BINARY, tools: [] });

  const summary = await inspectGenStatus(probe.binaryCheck, probe.listTools);

  assert.equal(probe.calls.list.length, 1);
  assert.equal(summary.ok, true);
  assert.equal(summary.relayReachable, true);
  assert.equal(summary.toolCount, 0);
  assert.deepEqual(summary.tools, []);
  assert.deepEqual(summary.hints, ["Connected but no tools discovered. Check localgpt-gen version."]);

  const text = formatGenStatus(summary);
  assert.match(text, VERSION_GUIDANCE);
  assert.ok(text.includes("tools: 0"));
  assert.doesNotMatch(text, STARTUP_GUIDANCE);
  assert.doesNotMatch(text, /127\.0\.0\.1:9878/);
  assert.doesNotMatch(text, /Bevy window/);
});

test("inspectGenStatus keeps startup guidance when the relay probe rejects without a message", async () => {
  const probe = probeSpy({
    binary: FOUND_BINARY,
    tools: new Error(""),
  });

  const summary = await inspectGenStatus(probe.binaryCheck, probe.listTools);

  assert.equal(probe.calls.list.length, 1);
  assert.equal(summary.ok, false);
  assert.equal(summary.relayReachable, false);
  assert.equal(summary.relayError, undefined);
  assert.equal(summary.toolCount, 0);
  assert.deepEqual(summary.tools, []);
  assert.equal(summary.hints.length, 4);
  assert.match(summary.hints[0], /Binary found but relay is not reachable/);
  assert.match(summary.hints[1], /^1\. Start localgpt-gen interactively/);
  assert.match(summary.hints[2], /127\.0\.0\.1:9878/);
  assert.match(summary.hints[3], /PATH/);

  const text = formatGenStatus(summary);
  assert.ok(text.includes("not available"));
  assert.ok(text.includes("not reachable"));
  assert.ok(text.includes("tools: 0"));
  assert.match(text, STARTUP_GUIDANCE);
  assert.match(text, /1\. Start localgpt-gen interactively/);
  assert.doesNotMatch(text, VERSION_GUIDANCE);
  assert.doesNotMatch(text, /cause:/);
});

test("inspectGenStatus surfaces the relay probe failure cause alongside the recovery steps", async () => {
  const probe = probeSpy({
    binary: FOUND_BINARY,
    tools: new Error(
      "MCP tools/list error (-32000): relay unavailable; stderr: connect ECONNREFUSED 127.0.0.1:9878 | start localgpt-gen first",
    ),
  });

  const summary = await inspectGenStatus(probe.binaryCheck, probe.listTools);

  assert.equal(probe.calls.list.length, 1);
  assert.equal(summary.ok, false);
  assert.equal(summary.relayReachable, false);
  assert.equal(
    summary.relayError,
    "MCP tools/list error (-32000): relay unavailable; stderr: connect ECONNREFUSED 127.0.0.1:9878 | start localgpt-gen first",
  );
  assert.equal(summary.hints.length, 4);
  assert.match(summary.hints[0], /Binary found but relay is not reachable/);
  assert.match(summary.hints[1], /^1\. Start localgpt-gen interactively/);
  assert.match(summary.hints[2], /127\.0\.0\.1:9878/);
  assert.match(summary.hints[3], /PATH/);

  const text = formatGenStatus(summary);
  assert.ok(text.includes("not available"));
  assert.ok(text.includes("not reachable"));
  assert.ok(text.includes("tools: 0"));
  assert.match(
    text,
    /^  cause: MCP tools\/list error \(-32000\): relay unavailable; stderr: connect ECONNREFUSED 127\.0\.0\.1:9878 \| start localgpt-gen first$/m,
  );
  assert.match(text, STARTUP_GUIDANCE);
  assert.match(text, /Recovery steps:/);
  assert.ok(text.indexOf("cause:") < text.indexOf("Recovery steps:"));
  assert.doesNotMatch(text, VERSION_GUIDANCE);
});

test("inspectGenStatus bounds the relay failure cause to one short line", async () => {
  const probe = probeSpy({
    binary: FOUND_BINARY,
    tools: new Error(
      `Timed out waiting for MCP response id=2 (30000ms);\nstderr: ${"relay backlog ".repeat(500)}`,
    ),
  });

  const summary = await inspectGenStatus(probe.binaryCheck, probe.listTools);

  assert.equal(summary.relayReachable, false);
  assert.ok(summary.relayError.length <= 200, `expected <= 200 chars, got ${summary.relayError.length}`);
  assert.ok(summary.relayError.endsWith("…"));
  assert.ok(summary.relayError.startsWith("Timed out waiting for MCP response id=2 (30000ms); stderr: relay backlog"));
  assert.doesNotMatch(summary.relayError, /[\r\n]/);
  assert.equal(summary.hints.length, 4);
  assert.match(summary.hints[0], /Recovery steps:/);

  const text = formatGenStatus(summary);
  const causeLine = text.split("\n").find((line) => line.startsWith("  cause: "));
  assert.ok(causeLine);
  assert.equal(causeLine, `  cause: ${summary.relayError}`);
  assert.match(text, /Recovery steps:/);
});

test("inspectGenStatus keeps the reachable output byte-identical", async () => {
  const probe = probeSpy({
    binary: FOUND_BINARY,
    tools: [{ name: "gen_screenshot" }, { name: "gen_scene_info" }, { name: "gen_spawn_primitive" }],
  });

  const summary = await inspectGenStatus(probe.binaryCheck, probe.listTools);

  assert.equal(summary.relayError, undefined);
  assert.equal(
    formatGenStatus(summary),
    [
      "localgpt-gen status: available",
      "binary: localgpt-gen (v0.5.0)",
      "relay: reachable",
      "tools: 3",
    ].join("\n"),
  );
});

test("inspectGenStatus skips the relay probe when discovery fails", async () => {
  const probe = probeSpy({
    binary: MISSING_BINARY,
    tools: [{ name: "gen_screenshot" }],
  });

  const summary = await inspectGenStatus(probe.binaryCheck, probe.listTools);

  assert.deepEqual(probe.calls.binary, ["localgpt-gen"]);
  assert.equal(probe.calls.list.length, 0);
  assert.equal(summary.ok, false);
  assert.equal(summary.relayReachable, false);
  assert.equal(summary.toolCount, 0);
  assert.equal(summary.hints.length, 1);
  assert.match(summary.hints[0], /^localgpt-gen not found\. Install: cargo install localgpt-gen/);
  assert.doesNotMatch(formatGenStatus(summary), STARTUP_GUIDANCE);
});

// ── Curated gen-tools wrapper tests ─────────────────────────────────

test("genScreenshot calls gen_screenshot via 1-shot", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_screenshot", { content: [{ type: "image", data: "base64abc" }] }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genScreenshot({}, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("base64abc"));
  assert.equal(mock.callCount, 1);
});

test("genSceneInfo calls gen_scene_info via 1-shot", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_scene_info", { entities: ["Floor", "Cube1"] }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genSceneInfo({}, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("Floor"));
  assert.equal(mock.callCount, 1);
});

test("genSpawnPrimitive calls gen_spawn_primitive with type", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_spawn_primitive", { name: "Cube_1", status: "spawned" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genSpawnPrimitive({ type: "cube", position: [0, 1, 0] }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("spawned"));
  assert.equal(mock.callCount, 1);
});

test("genModifyEntity calls gen_modify_entity", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_modify_entity", { name: "Cube_1", status: "modified" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genModifyEntity({ name: "Cube_1", color: "#ff0000" }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("modified"));
});

test("genPlanLayout calls gen_plan_layout with description", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_plan_layout", { regions: ["castle", "moat"], paths: [] }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genPlanLayout({ description: "medieval castle with moat" }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("castle"));
});

test("genApplyBlockout calls gen_apply_blockout with layout", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_apply_blockout", { status: "applied", regions: 2 }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genApplyBlockout({ layout: { regions: [] } }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("applied"));
});

test("genModifyBlockout calls gen_modify_blockout", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_modify_blockout", { status: "modified" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genModifyBlockout({ action: "add", region_id: "plaza" }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("modified"));
});

test("genPopulateRegion calls gen_populate_region", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_populate_region", { status: "populated", count: 12 }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genPopulateRegion({ region_id: "village_center" }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("populated"));
});

test("genEvaluateScene calls gen_evaluate_scene", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_evaluate_scene", { screenshot: "base64", annotations: 5 }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genEvaluateScene({ camera: "top_down" }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("annotations"));
});

test("genAutoRefine calls gen_auto_refine", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_auto_refine", { iterations: 2, status: "refined" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genAutoRefine({ max_iterations: 2 }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("refined"));
});

test("genUndo calls gen_undo", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_undo", { status: "undone" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genUndo({}, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("undone"));
});

// ── Design log tool wrapper tests ──────────────────────────────────

test("genDesignLogSearch calls memory_search via 1-shot", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["memory_search", { results: [{ id: "mem_1", snippet: "Project uses Rust + Bevy" }] }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genDesignLogSearch({ query: "Rust" }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("mem_1"));
  assert.equal(mock.callCount, 1);
});

test("genDesignLogGet calls memory_get via 1-shot", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["memory_get", { id: "mem_1", content: "Project uses Rust + Bevy for the engine." }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genDesignLogGet({ id: "mem_1" }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("Rust + Bevy"));
});

test("genDesignLogSave calls memory_save via 1-shot", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["memory_save", { id: "mem_2", status: "saved" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genDesignLogSave({ content: "Remember this preference" }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("saved"));
});

test("genDesignLogLog calls memory_log via 1-shot", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["memory_log", { id: "log_3", date: "2026-06-06", status: "logged" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genDesignLogLog({ content: "Today's session notes" }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("logged"));
});

// ── Phase 2d: Player & NPC ─────────────────────────────────────────

test("genSpawnPlayer calls gen_spawn_player", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_spawn_player", { status: "spawned", position: [0, 2, 0] }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genSpawnPlayer({ position: [0, 2, 0], camera_mode: "third_person" }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("spawned"));
});

test("genAddNpc calls gen_add_npc", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_add_npc", { name: "Guard", behavior: "patrol", status: "created" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genAddNpc({ name: "Guard", behavior: "patrol" }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("created"));
});

test("genSetNpcDialogue calls gen_set_npc_dialogue", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_set_npc_dialogue", { npc: "Guard", nodes: 3, status: "set" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genSetNpcDialogue({
    npc_name: "Guard",
    dialogue: [{ speaker: "npc", text: "Hello, traveler!" }],
  }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("set"));
});

// ── Phase 2d: Interactions ─────────────────────────────────────────

test("genAddTrigger calls gen_add_trigger", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_add_trigger", { type: "proximity", status: "added" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genAddTrigger({ type: "proximity", radius: 5 }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("added"));
});

test("genAddTeleporter calls gen_add_teleporter", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_add_teleporter", { status: "created" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genAddTeleporter({
    source_position: [0, 0, 0],
    destination_position: [10, 0, 10],
  }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("created"));
});

test("genAddCollectible calls gen_add_collectible", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_add_collectible", { entity: "Coin", score: 10, status: "collectible" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genAddCollectible({ entity_name: "Coin", score: 10 }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("collectible"));
});

test("genAddDoor calls gen_add_door", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_add_door", { entity: "Gate", status: "door_added" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genAddDoor({ entity_name: "Gate" }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("door_added"));
});

// ── Phase 2d: Physics ──────────────────────────────────────────────

test("genSetPhysics calls gen_set_physics", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_set_physics", { entity: "Barrel", body_type: "dynamic", status: "physics_set" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genSetPhysics({ entity_name: "Barrel", body_type: "dynamic", mass: 10 }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("physics_set"));
});

test("genAddCollider calls gen_add_collider", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_add_collider", { entity: "Wall", shape: "box", status: "added" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genAddCollider({ entity_name: "Wall", shape: "box" }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("added"));
});

test("genAddForce calls gen_add_force", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_add_force", { type: "impulse", status: "applied" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genAddForce({ force: [0, 100, 0], type: "impulse" }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("applied"));
});

test("genSetGravity calls gen_set_gravity", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_set_gravity", { preset: "moon", status: "set" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genSetGravity({ preset: "moon" }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("set"));
});

// ── Phase 2d: Terrain & Sky ────────────────────────────────────────

test("genAddTerrain calls gen_add_terrain", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_add_terrain", { status: "generated", seed: 42 }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genAddTerrain({ seed: 42, height_scale: 5 }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("generated"));
});

test("genAddWater calls gen_add_water", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_add_water", { status: "created", color: "#2266cc" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genAddWater({ color: "#2266cc" }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("created"));
});

test("genAddFoliage calls gen_add_foliage", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_add_foliage", { type: "mixed", density: 0.5, status: "scattered" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genAddFoliage({ type: "mixed", density: 0.5 }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("scattered"));
});

test("genSetSky calls gen_set_sky", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_set_sky", { preset: "sunset", status: "set" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genSetSky({ preset: "sunset" }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("set"));
});

// ── Phase 2d: Audio ────────────────────────────────────────────────

test("genSetAmbience calls gen_set_ambience", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_set_ambience", { preset: "forest", volume: 0.5, status: "set" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genSetAmbience({ preset: "forest", volume: 0.5 }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("set"));
});

test("genAudioEmitter calls gen_audio_emitter", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_audio_emitter", { sound: "fire_crackle", loop: true, status: "placed" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genAudioEmitter({ sound: "fire_crackle", loop: true }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("placed"));
});

// ── Phase 2e: Export screenshot ────────────────────────────────────

test("genExportScreenshot calls gen_export_screenshot", async () => {
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_export_screenshot", { path: "screenshots/scene_001.png", status: "exported" }],
  ]);
  const mock = createMockSpawn(responses);
  const result = await genExportScreenshot({ path: "screenshots/scene_001.png" }, { spawnFn: mock.spawnFn, timeoutMs: 5000 });
  assert.ok(result.content[0].text.includes("exported"));
});

// ── AbortSignal handling ──

test("pre-aborted signal rejects without spawning localgpt-gen", async () => {
  const controller = new AbortController();
  controller.abort();
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_screenshot", { status: "spawned" }],
  ]);
  const mock = createMockSpawn(responses);

  await assert.rejects(
    genCallTool("gen_screenshot", {}, {
      spawnFn: mock.spawnFn,
      signal: controller.signal,
      timeoutMs: 5000,
    }),
    (err) => {
      assert.equal(err.message, "localgpt-gen MCP call aborted");
      assert.doesNotMatch(err.message, /MCP client cleanup/);
      return true;
    },
  );
  assert.equal(mock.callCount, 0);
  assert.equal(mock.killCount, 0);
});

test("pre-aborted signal surfaces a caller-supplied Error reason", async () => {
  const controller = new AbortController();
  controller.abort(new Error("user cancelled WorldGen"));
  const mock = createMockSpawn(new Map());

  await assert.rejects(
    genCallTool("gen_screenshot", {}, {
      spawnFn: mock.spawnFn,
      signal: controller.signal,
      timeoutMs: 5000,
    }),
    (err) => {
      assert.equal(err.message, "localgpt-gen MCP call aborted: user cancelled WorldGen");
      return true;
    },
  );
  assert.equal(mock.callCount, 0);
});

test("abort while waiting for initialize rejects with aborted error and kills the child", async () => {
  const controller = new AbortController();
  // No initialize response queued: the call stays parked in the handshake.
  const mock = createMockSpawn(new Map());

  const pending = genCallTool("gen_screenshot", {}, {
    spawnFn: mock.spawnFn,
    signal: controller.signal,
    timeoutMs: 5000,
  });

  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(mock.callCount, 1);
  assert.equal(mock.stdinWriteCount, 1);

  controller.abort();

  await assert.rejects(pending, (err) => {
    assert.equal(err.message, "localgpt-gen MCP call aborted");
    assert.doesNotMatch(err.message, /MCP client cleanup/);
    assert.doesNotMatch(err.message, /Timed out waiting for MCP response/);
    return true;
  });
  assert.equal(mock.killCount, 1);
  assert.equal(mock.stdinWritesAfterKill, 0);
});

test("abort after a successful call has no effect and removes the abort listener", async () => {
  const controller = new AbortController();
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_screenshot", { content: [{ type: "image", data: "base64abc" }] }],
  ]);
  const mock = createMockSpawn(responses);

  const result = await genCallTool("gen_screenshot", {}, {
    spawnFn: mock.spawnFn,
    signal: controller.signal,
    timeoutMs: 5000,
  });
  assert.deepEqual(result, { content: [{ type: "image", data: "base64abc" }] });

  // Listener must be detached once the one-shot call settles.
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);

  const killCountAfterCall = mock.killCount;
  controller.abort();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(mock.killCount, killCountAfterCall);

  // Reusing the controller for a later call still works after the abort.
  const second = createMockSpawn(responses);
  const secondController = new AbortController();
  const secondResult = await genCallTool("gen_screenshot", {}, {
    spawnFn: second.spawnFn,
    signal: secondController.signal,
    timeoutMs: 5000,
  });
  assert.deepEqual(secondResult, { content: [{ type: "image", data: "base64abc" }] });
});

test("pre-aborted signal surfaces a caller Error named AbortError", async () => {
  const controller = new AbortController();
  controller.abort(Object.assign(new Error("user cancelled WorldGen"), { name: "AbortError" }));
  const mock = createMockSpawn(new Map());

  await assert.rejects(
    genCallTool("gen_screenshot", {}, {
      spawnFn: mock.spawnFn,
      signal: controller.signal,
      timeoutMs: 5000,
    }),
    (err) => {
      // Only the pristine default DOMException reason is suppressed, so a
      // caller-supplied reason keeps its message even when named AbortError.
      assert.equal(err.message, "localgpt-gen MCP call aborted: user cancelled WorldGen");
      return true;
    },
  );
  assert.equal(mock.callCount, 0);
});

test("abort during spawn does not write the handshake", async () => {
  const controller = new AbortController();
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_screenshot", { status: "spawned" }],
  ]);
  const mock = createMockSpawn(responses);
  const spawnFn = (command, args, opts) => {
    const child = mock.spawnFn(command, args, opts);
    // Abort synchronously before the one-shot call gets the child back.
    controller.abort();
    return child;
  };

  await assert.rejects(
    genCallTool("gen_screenshot", {}, {
      spawnFn,
      signal: controller.signal,
      timeoutMs: 5000,
    }),
    (err) => {
      assert.equal(err.message, "localgpt-gen MCP call aborted");
      assert.doesNotMatch(err.message, /MCP client cleanup/);
      assert.doesNotMatch(err.message, /Timed out waiting for MCP response/);
      return true;
    },
  );
  assert.equal(controller.signal.aborted, true);
  assert.equal(mock.stdinWriteCount, 0);
  assert.deepEqual(mock.stdinLines, []);
  assert.equal(mock.stdinWritesAfterKill, 0);
});

test("abort raised while serializing params is not written and skips the response timeout", async () => {
  const controller = new AbortController();
  const responses = new Map([
    ["initialize", { protocolVersion: "2024-11-05" }],
    ["gen_screenshot", { status: "spawned" }],
  ]);
  const mock = createMockSpawn(responses);
  const args = {
    toJSON() {
      controller.abort();
      return {};
    },
  };

  const startedAt = Date.now();
  await assert.rejects(
    genCallTool("gen_screenshot", args, {
      spawnFn: mock.spawnFn,
      signal: controller.signal,
      timeoutMs: 1500,
    }),
    (err) => {
      assert.equal(err.message, "localgpt-gen MCP call aborted");
      assert.doesNotMatch(err.message, /Timed out waiting for MCP response/);
      return true;
    },
  );
  const elapsedMs = Date.now() - startedAt;

  // The tool request must never reach stdin once serialization aborted the call.
  const sentMessages = mock.stdinLines.map((line) => JSON.parse(line));
  assert.equal(sentMessages.some((msg) => msg.method === "tools/call"), false);
  assert.equal(mock.stdinWritesAfterKill, 0);
  // Waiting out the configured timeout would take >= 1500ms.
  assert.ok(elapsedMs < 1000, `expected a fast abort, took ${elapsedMs}ms`);
});
