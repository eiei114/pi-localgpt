import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const { genCallTool, resolveClientVersion, CLIENT_VERSION } = await import("../lib/gen-mcp-client.ts");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

// ── Mock child process ──────────────────────────────────────────────

// Arrow helpers with brace bodies, matching how the other test files keep
// scripts/count-node-test-cases.mjs scopes accurate.
const createMockSpawn = () => {
  const initializeParams = [];
  return {
    spawnFn: (_command, _args, _opts) => {
      const child = new EventEmitter();
      const stdout = new Readable({ read() {} });
      child.pid = 12345;
      child.killed = false;
      child.stdout = stdout;
      child.stderr = new EventEmitter();
      child.stdin = {
        write: (data, cb) => {
          const msg = JSON.parse(String(data));
          if (msg.method === "initialize") initializeParams.push(msg.params);
          if (msg.id !== undefined) {
            setTimeout(() => {
              stdout.push(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { ok: true } }) + "\n");
            }, 5);
          }
          cb?.(null);
        },
        end: () => {},
      };
      child.kill = () => { child.killed = true; };
      return child;
    },
    get initializeParams() { return initializeParams; },
  };
};

// ── Tests ───────────────────────────────────────────────────────────

test("initialize advertises the version from package.json", async () => {
  const mock = createMockSpawn();
  const result = await genCallTool("ping", {}, { spawnFn: mock.spawnFn });

  assert.deepEqual(result, { ok: true });
  assert.equal(mock.initializeParams.length, 1);
  assert.equal(CLIENT_VERSION, pkg.version);
  assert.deepEqual(mock.initializeParams[0].clientInfo, { name: "pi-localgpt", version: pkg.version });
  assert.equal(mock.initializeParams[0].protocolVersion, "2024-11-05");
});

test("the advertised version is resolved once per process, not per call", async () => {
  const mock = createMockSpawn();
  await genCallTool("ping", {}, { spawnFn: mock.spawnFn });
  await genCallTool("pong", {}, { spawnFn: mock.spawnFn });

  assert.equal(mock.initializeParams.length, 2);
  for (const params of mock.initializeParams) {
    assert.equal(params.clientInfo.version, CLIENT_VERSION);
  }
});

test("a bumped manifest version changes the advertised string after one read", () => {
  let reads = 0;
  const version = resolveClientVersion(() => {
    reads++;
    return JSON.stringify({ version: "99.0.0" });
  });

  assert.equal(version, "99.0.0");
  assert.equal(reads, 1);
});

test("an unreadable manifest yields unknown without throwing", () => {
  const version = resolveClientVersion(() => {
    throw new Error("ENOENT: no such file or directory");
  });

  assert.equal(version, "unknown");
});

test("an unparsable or version-less manifest yields unknown", () => {
  assert.equal(resolveClientVersion(() => "{ not json"), "unknown");
  assert.equal(resolveClientVersion(() => "null"), "unknown");
  assert.equal(resolveClientVersion(() => "{}"), "unknown");
  assert.equal(resolveClientVersion(() => JSON.stringify({ version: 42 })), "unknown");
  assert.equal(resolveClientVersion(() => JSON.stringify({ version: "" })), "unknown");
});

test("a bridge call still completes when package.json cannot be read", () => {
  // Run the real module in a child process without a manifest next to it, so
  // module-scope resolution itself is exercised end to end. (An *unparsable*
  // manifest is covered by the injected-reader tests above: Node's own loader
  // rejects invalid package.json with ERR_INVALID_PACKAGE_CONFIG before any
  // module code runs.)
  const runner = `
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
const { genCallTool } = await import("./lib/gen-mcp-client.ts");
const initializeParams = [];
const spawnFn = () => {
  const child = new EventEmitter();
  const stdout = new Readable({ read() {} });
  child.pid = 12345;
  child.killed = false;
  child.stdout = stdout;
  child.stderr = new EventEmitter();
  child.stdin = {
    write: (data, cb) => {
      const msg = JSON.parse(String(data));
      if (msg.method === "initialize") initializeParams.push(msg.params);
      if (msg.id !== undefined) {
        setTimeout(() => {
          stdout.push(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { ok: true } }) + "\\n");
        }, 5);
      }
      cb?.(null);
    },
    end: () => {},
  };
  child.kill = () => { child.killed = true; };
  return child;
};
const result = await genCallTool("ping", {}, { spawnFn });
console.log(JSON.stringify({ initialize: initializeParams[0], result }));
`;

  const dir = mkdtempSync(join(tmpdir(), "gen-mcp-client-version-"));
  try {
    mkdirSync(join(dir, "lib"));
    copyFileSync(
      fileURLToPath(new URL("../lib/gen-mcp-client.ts", import.meta.url)),
      join(dir, "lib", "gen-mcp-client.ts"),
    );
    writeFileSync(join(dir, "runner.mjs"), runner);

    const output = execFileSync(process.execPath, [join(dir, "runner.mjs")], { encoding: "utf8" });
    const report = JSON.parse(output.trim().split("\n").at(-1));
    assert.deepEqual(report.result, { ok: true });
    assert.deepEqual(report.initialize.clientInfo, { name: "pi-localgpt", version: "unknown" });
    assert.equal(report.initialize.protocolVersion, "2024-11-05");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
