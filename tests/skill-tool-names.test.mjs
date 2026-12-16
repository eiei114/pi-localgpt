import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadCuratedToolCount } from "../scripts/count-curated-tools.mjs";

const skillSource = readFileSync("skills/localgpt-gen/SKILL.md", "utf8");
const extensionSource = readFileSync("extensions/index.ts", "utf8");
const curatedCount = loadCuratedToolCount();

// Tool names the skill is allowed to promise. A skill that names a tool the
// extension no longer registers makes the agent call something that cannot
// resolve, so the skill surface is guarded against the registered surface.
const skillToolNames = (skillText) => [
  ...skillText.matchAll(/localgpt_[a-z0-9_]+/g),
].map((match) => match[0]);

// Registered tools are spelled two ways in extensions/index.ts: entries of the
// `genToolMeta` array that the loop at the bottom of the extension registers
// (`\x7b name: "localgpt_..."`), and the standalone `pi.registerTool` calls
// above it (localgpt_memory_search, localgpt_memory_get, localgpt_gen_status,
// localgpt_gen_call) whose `name` literal follows the call on its own line.
// Every registered tool uses one of those two literal forms - none is computed
// - so this narrow pair of patterns is the whole registered surface. The
// `\x7b` / `\x22` escapes keep the regex literals brace-free: the reader in
// scripts/count-node-test-cases.mjs does not skip regex literals, so a raw `{`
// inside one hides the top-level `test(` calls declared after it.
const GEN_TOOL_META_ENTRY = /\x7b name: \x22([^\x22]+)\x22/g;
const STANDALONE_TOOL_ENTRY = /pi\.registerTool\(\x7b\s*name: \x22([^\x22]+)\x22/g;

const registeredToolNames = (source) => {
  const start = source.indexOf("const genToolMeta = [");
  assert.notEqual(start, -1, "genToolMeta array not found in extensions/index.ts");
  const end = source.indexOf("];", start);
  assert.notEqual(end, -1, "genToolMeta array is not closed in extensions/index.ts");
  const metaNames = [
    ...source.slice(start, end).matchAll(GEN_TOOL_META_ENTRY),
  ].map((match) => match[1]);
  assert.ok(metaNames.length > 0, "expected at least one genToolMeta entry");
  const standaloneNames = [
    ...source.matchAll(STANDALONE_TOOL_ENTRY),
  ].map((match) => match[1]);
  return new Set([...metaNames, ...standaloneNames]);
};

// Counts the skill states for its own surface: the English summary line
// ("N curated Pi tools") and the Japanese constraint line ("curated - N tool").
const statedToolCounts = (skillText) => [
  ...skillText.matchAll(/(\d+) curated/g),
  ...skillText.matchAll(/curated \u2014 (\d+) tool/g),
].map((match) => Number(match[1]));

const unregisteredNames = (skillText, source) => {
  const registered = registeredToolNames(source);
  return [...new Set(skillToolNames(skillText))].filter((name) => !registered.has(name));
};

test("every tool name the localgpt-gen skill promises is registered", () => {
  const promised = skillToolNames(skillSource);
  assert.ok(promised.length > 0, "expected the skill to name at least one tool");

  const unknown = unregisteredNames(skillSource, extensionSource);
  assert.deepEqual(
    unknown,
    [],
    `skills/localgpt-gen/SKILL.md names unregistered tools: ${unknown.join(", ")}`,
  );
});

test("localgpt-gen skill tool count matches the canonical curated count", () => {
  const stated = statedToolCounts(skillSource);
  assert.ok(stated.length > 0, "expected the skill to state its tool count");

  for (const count of stated) {
    assert.equal(
      count,
      curatedCount,
      `skills/localgpt-gen/SKILL.md states ${count} tools but the canonical curated count is ${curatedCount}`,
    );
  }
});

test("the guard reports an unregistered tool name the skill promises", () => {
  const drifted = `${skillSource}\n- \`localgpt_gen_render_video\` renders a flythrough.\n`;
  const unknown = unregisteredNames(drifted, extensionSource);
  assert.deepEqual(unknown, ["localgpt_gen_render_video"]);
  assert.equal(
    unknown.includes("localgpt_gen_render_video"),
    true,
    "an unknown name must appear in the failure message",
  );
});

test("the guard reports a skill name whose registered tool was renamed", () => {
  const renamed = extensionSource.replace(
    'name: "localgpt_gen_navmesh"',
    'name: "localgpt_gen_navigation"',
  );
  assert.notEqual(renamed, extensionSource, "expected a registered name to rewrite");
  const unknown = unregisteredNames(skillSource, renamed);
  assert.deepEqual(unknown, ["localgpt_gen_navmesh"]);
});
