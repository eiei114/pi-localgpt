import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const { genCallTool, genListTools, resolveClientVersion, CLIENT_VERSION } = await import("../lib/gen-mcp-client.ts");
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

/** A child that emits `stderrChunks`, then fails every request. */
const createFailingSpawn = (options = {}) => {
  const errorMessage = options.errorMessage ?? "relay refused";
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
          if (msg.id !== undefined) {
            setTimeout(() => {
              stdout.push(JSON.stringify({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32603, message: errorMessage },
              }) + "\n");
            }, 5);
          }
          cb?.(null);
        },
        end: () => {},
      };
      child.kill = () => { child.killed = true; };
      for (const chunk of options.stderrChunks ?? []) {
        setTimeout(() => child.stderr.emit("data", chunk), 0);
      }
      return child;
    },
  };
};

const STDERR_LABEL = "; stderr: ";

const stderrExcerpt = (message) => message.slice(message.indexOf(STDERR_LABEL) + STDERR_LABEL.length);

/** Code points that are a single UTF-16 unit inside the surrogate range. */
const loneSurrogates = (text) => Array.from(text).filter((unit) => {
  const code = unit.charCodeAt(0);
  return unit.length === 1 && code >= 0xd800 && code <= 0xdfff;
});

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
    for (const file of ["gen-mcp-client.ts", "truncate-text.ts"]) {
      copyFileSync(
        fileURLToPath(new URL(`../lib/${file}`, import.meta.url)),
        join(dir, "lib", file),
      );
    }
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

// ── stderr excerpt code-point boundaries ────────────────────────────

test("the stderr excerpt drops an emoji that straddles the 2000-unit cut", async () => {
  const emoji = "\u{1F600}";
  const totalLength = 2_302; // the 2000-unit tail starts at index 302
  const straddlingIndex = 301; // the emoji occupies 301..302, so the tail starts on its low surrogate

  for (let emojiIndex = 296; emojiIndex <= 306; emojiIndex += 1) {
    const stderr = "a".repeat(emojiIndex) + emoji + "a".repeat(totalLength - emojiIndex - emoji.length);
    // The fixture reproduces the bug at exactly one position.
    assert.equal(
      loneSurrogates(stderr.slice(-2_000)).length,
      emojiIndex === straddlingIndex ? 1 : 0,
      `fixture at emojiIndex=${emojiIndex}`,
    );

    const mock = createFailingSpawn({ stderrChunks: [stderr] });
    await assert.rejects(
      genListTools({ spawnFn: mock.spawnFn, timeoutMs: 5_000 }),
      (err) => {
        const excerpt = stderrExcerpt(err.message);
        assert.deepEqual(loneSurrogates(excerpt), [], `lone surrogate at emojiIndex=${emojiIndex}`);
        assert.ok(excerpt.length <= 2_000, `excerpt ${excerpt.length} > 2000`);
        assert.equal(
          excerpt,
          emojiIndex === straddlingIndex ? "a".repeat(1_999) : stderr.slice(-2_000),
          `excerpt at emojiIndex=${emojiIndex}`,
        );
        return true;
      },
    );
  }
});

test("a tail with no surrogate pairs keeps the exact slice(-2000) result", async () => {
  const stderr = Array.from({ length: 2_300 }, (_, index) => "relay-abc123"[index % 12]).join("");
  const mock = createFailingSpawn({ stderrChunks: [stderr] });

  await assert.rejects(
    genListTools({ spawnFn: mock.spawnFn, timeoutMs: 5_000 }),
    (err) => {
      const excerpt = stderrExcerpt(err.message);
      assert.equal(excerpt, stderr.slice(-2_000));
      assert.equal(excerpt.length, 2_000);
      return true;
    },
  );
});

test("a short stderr tail is byte-identical, emoji included", async () => {
  const stderr = "relay refused for /tmp/\u{1F600}-world\nstart localgpt-gen first";
  const mock = createFailingSpawn({ stderrChunks: [stderr] });

  await assert.rejects(
    genListTools({ spawnFn: mock.spawnFn, timeoutMs: 5_000 }),
    (err) => {
      assert.equal(
        err.message,
        "MCP initialize error: relay refused; stderr: relay refused for /tmp/\u{1F600}-world | start localgpt-gen first",
      );
      assert.deepEqual(loneSurrogates(err.message), []);
      return true;
    },
  );
});

test("an unsanitizable stderr tail omits the excerpt and the label", async () => {
  const mock = createFailingSpawn({ stderrChunks: ["\u001b[31m\u001b[0m\u0007", "\u0000\u0001\u007f"] });

  await assert.rejects(
    genListTools({ spawnFn: mock.spawnFn, timeoutMs: 5_000 }),
    (err) => {
      assert.equal(err.message, "MCP initialize error: relay refused");
      assert.doesNotMatch(err.message, /; stderr:/);
      return true;
    },
  );
});
