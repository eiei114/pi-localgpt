import assert from "node:assert/strict";
import test from "node:test";

const {
  LOCALGPT_MEMORY_SEARCH_DEFAULT_MAX_CHARS,
  extractMemorySearchHits,
  formatMemorySearchHits,
  formatMemorySearchUnavailable,
  runMemorySearch,
} = await import("../lib/localgpt-memory-search.ts");

test("extractMemorySearchHits normalizes upstream results array", () => {
  const hits = extractMemorySearchHits({
    results: [
      {
        id: "mem_1",
        file: "DESIGN-LOG.md",
        snippet: "Project uses Rust + Bevy",
        score: 0.92,
        line_start: 10,
        line_end: 12,
      },
    ],
  });

  assert.equal(hits.length, 1);
  assert.equal(hits[0]?.id, "mem_1");
  assert.equal(hits[0]?.file, "DESIGN-LOG.md");
  assert.equal(hits[0]?.content, "Project uses Rust + Bevy");
  assert.equal(hits[0]?.score, 0.92);
});

test("formatMemorySearchHits truncates long output for agent context", () => {
  const hits = [{ id: "mem_1", content: "x".repeat(100) }];
  const maxChars = 50;
  const text = formatMemorySearchHits(hits, "rust", maxChars);
  const untruncated = 'LocalGPT memory search (hybrid) for "rust":\n\n## id=mem_1\n' + "x".repeat(100);
  const markerMatch = text.match(/\n\n\[truncated (\d+) chars\]$/);

  assert.ok(markerMatch);
  const marker = markerMatch[0];
  const retainedChars = maxChars - marker.length;
  assert.equal(text.length, maxChars);
  assert.equal(Number(markerMatch[1]), untruncated.length - retainedChars);
  assert.equal(text, `${untruncated.slice(0, retainedChars)}${marker}`);
});

test("formatMemorySearchUnavailable includes status-style hints", () => {
  const text = formatMemorySearchUnavailable("rust", {
    ok: false,
    searchMode: "keyword",
    configPath: "/tmp/config.toml",
    configFound: false,
    workspace: "/tmp/ws",
    workspaceSource: "default",
    workspaceExists: false,
    files: {
      designLog: "/tmp/ws/DESIGN-LOG.md",
      todayLog: "/tmp/ws/design-log/2026-06-24.md",
      designLogExists: false,
      todayLogExists: false,
    },
    hints: ["Create the workspace directory"],
  }, {
    ok: false,
    binary: { found: false, command: "localgpt-gen", error: "localgpt-gen not found" },
    relayReachable: false,
    toolCount: 0,
    tools: [],
    hints: ["localgpt-gen not found. Install: cargo install localgpt-gen"],
  });

  assert.match(text, /localgpt_memory_search: unavailable/);
  assert.match(text, /pi-localgpt status: setup needed/);
  assert.match(text, /localgpt-gen status: not available/);
  assert.match(text, /Create the workspace directory/);
});

function runReadyMemorySearch(callTool) {
  return runMemorySearch("rust", {
    inspectLocal: async () => ({
      ok: true,
      searchMode: "keyword",
      configPath: "/tmp/config.toml",
      configFound: true,
      workspace: "/tmp/ws",
      workspaceSource: "config",
      workspaceExists: true,
      files: {
        designLog: "/tmp/ws/DESIGN-LOG.md",
        todayLog: "/tmp/ws/design-log/2026-06-24.md",
        designLogExists: true,
        todayLogExists: false,
      },
      hints: [],
    }),
    inspectGen: async () => ({
      ok: true,
      binary: { found: true, command: "localgpt-gen", version: "0.5.0" },
      relayReachable: true,
      toolCount: 4,
      tools: [{ name: "memory_search" }],
      hints: [],
    }),
    callTool,
  });
}

test("runMemorySearch returns hybrid hits when workspace and gen are ready", async () => {
  const result = await runReadyMemorySearch(async (_tool, args) => ({
    results: [{ id: "mem_1", snippet: `matched ${args.query}` }],
  }));

  assert.equal(result.ok, true);
  assert.equal(result.searchMode, "hybrid");
  assert.equal(result.hits.length, 1);
  assert.match(result.text, /matched rust/);
});

test("runMemorySearch preserves MCP JSON hit order and ignores non-text blocks", async () => {
  const first = {
    id: "mem_2",
    path: "DESIGN-LOG.md",
    snippet: "Use Rust for the relay.",
    score: 0.35,
    lineStart: 7,
    lineEnd: 9,
    matches: ["Rust", 42],
  };
  const second = {
    id: "mem_1",
    file: "design-log/notes.md",
    content: "Rust supports the client too.",
    score: 0.92,
    line_start: 14,
    line_end: 14,
    matches: ["client"],
  };
  const result = await runReadyMemorySearch(async () => ({
    content: [
      { type: "text", text: `{"results":[${JSON.stringify(first)},` },
      { type: "image", mimeType: "image/png", data: "AA==", text: '{"id":"ignored"},' },
      { type: "text", text: `${JSON.stringify(second)}]}` },
    ],
  }));

  assert.equal(result.ok, true);
  assert.equal(result.searchMode, "hybrid");
  assert.deepEqual(result.hits, [
    {
      id: "mem_2",
      file: "DESIGN-LOG.md",
      content: "Use Rust for the relay.",
      score: 0.35,
      line_start: 7,
      line_end: 9,
      matches: ["Rust"],
    },
    second,
  ]);
});

test("runMemorySearch renders MCP plaintext as a single readable hit", async () => {
  const result = await runReadyMemorySearch(async () => ({
    content: [
      { type: "text", text: "  Rust relay notes:" },
      { type: "text", text: "Use the hybrid index.  " },
    ],
  }));

  assert.equal(result.ok, true);
  assert.equal(result.searchMode, "hybrid");
  assert.deepEqual(result.hits, [{ content: "Rust relay notes:\nUse the hybrid index." }]);
  assert.equal(result.text, 'LocalGPT memory search (hybrid) for "rust":\n\n## hit\nRust relay notes:\nUse the hybrid index.');
});

test("runMemorySearch succeeds with no hits when MCP content has no text blocks", async () => {
  const result = await runReadyMemorySearch(async () => ({
    content: [{ type: "image", mimeType: "image/png", data: "AA==", text: "Not a text block" }],
  }));

  assert.equal(result.ok, true);
  assert.equal(result.searchMode, "hybrid");
  assert.deepEqual(result.hits, []);
  assert.equal(result.text, 'No memory hits for "rust" in LocalGPT workspace.');
});

test("runMemorySearch surfaces status-style hint when binary is missing", async () => {
  const result = await runMemorySearch("rust", {
    inspectLocal: async () => ({
      ok: true,
      searchMode: "keyword",
      configPath: "/tmp/config.toml",
      configFound: true,
      workspace: "/tmp/ws",
      workspaceSource: "config",
      workspaceExists: true,
      files: {
        designLog: "/tmp/ws/DESIGN-LOG.md",
        todayLog: "/tmp/ws/design-log/2026-06-24.md",
        designLogExists: true,
        todayLogExists: false,
      },
      hints: [],
    }),
    inspectGen: async () => ({
      ok: false,
      binary: { found: false, command: "localgpt-gen", error: "localgpt-gen not found" },
      relayReachable: false,
      toolCount: 0,
      tools: [],
      hints: ["localgpt-gen not found. Install: cargo install localgpt-gen"],
    }),
  });

  assert.equal(result.ok, false);
  assert.equal(result.searchMode, "unavailable");
  assert.match(result.text, /localgpt-gen status: not available/);
  assert.ok(result.hints?.some((hint) => hint.includes("localgpt-gen not found")));
});

test("runMemorySearch rejects empty query without calling upstream", async () => {
  let called = false;
  const result = await runMemorySearch("   ", {
    callTool: async () => {
      called = true;
      return { results: [] };
    },
  });

  assert.equal(result.ok, false);
  assert.equal(called, false);
  assert.match(result.text, /query is required/);
});

test("formatMemorySearchHits uses default max chars constant", () => {
  assert.equal(LOCALGPT_MEMORY_SEARCH_DEFAULT_MAX_CHARS, 12_000);
});
