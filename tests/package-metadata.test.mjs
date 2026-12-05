import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadCuratedToolCount } from "../scripts/count-curated-tools.mjs";
import { countNodeTestCases } from "../scripts/count-node-test-cases.mjs";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const readme = readFileSync("README.md", "utf8");
const roadmap = readFileSync("ROADMAP.md", "utf8");
const extensionSource = readFileSync("extensions/index.ts", "utf8");
const genMcpClientSource = readFileSync("lib/gen-mcp-client.ts", "utf8");
const ciWorkflow = readFileSync(".github/workflows/ci.yml", "utf8");
const publishWorkflow = readFileSync(".github/workflows/publish.yml", "utf8");
const localgptGenSkill = readFileSync("skills/localgpt-gen/SKILL.md", "utf8");
const curatedCount = loadCuratedToolCount();

const readActionVersion = (workflow, action) => {
  const escapedAction = action.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = workflow.match(
    new RegExp(
      `^\\s*(?:-\\s*)?uses:\\s*${escapedAction}@v(\\d+)\\b`,
      "m",
    ),
  );
  return match?.[1];
};

const escapeRegExp = (value) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const readmeLf = readme.replaceAll("\r\n", "\n");

const readmeSection = (heading) => {
  const start = readmeLf.indexOf(`\n${heading}\n`);
  assert.notEqual(start, -1, `README should have a ${heading} section`);
  const body = readmeLf.slice(start + heading.length + 2);
  const end = body.search(/^#+ /m);
  return end === -1 ? body : body.slice(0, end);
};

test("curated tool count uses the genToolMeta canonical definition", () => {
  assert.ok(curatedCount > 0, "expected at least one curated tool");
});

test("README headline matches curated tool count", () => {
  assert.match(
    readme,
    new RegExp(`> ${curatedCount} curated tools for LocalGPT Gen 3D world building`),
  );
});

test("package.json description matches curated tool count", () => {
  assert.match(
    pkg.description,
    new RegExp(`${curatedCount} curated tools for design-log \\+ Gen 3D world building`),
  );
});

test("README install pin does not exceed the staged package version", () => {
  const pinnedVersion = readme.match(
    /pi install npm:pi-localgpt@(\d+\.\d+\.\d+)/,
  )?.[1];
  assert.ok(pinnedVersion, "README should include a stable pinned install example");

  const versionParts = (version) => version.split(".").map(Number);
  const [pinnedMajor, pinnedMinor, pinnedPatch] = versionParts(pinnedVersion);
  const [packageMajor, packageMinor, packagePatch] = versionParts(pkg.version);
  const isNotNewer =
    pinnedMajor < packageMajor ||
    (pinnedMajor === packageMajor && pinnedMinor < packageMinor) ||
    (pinnedMajor === packageMajor &&
      pinnedMinor === packageMinor &&
      pinnedPatch <= packagePatch);

  assert.ok(
    isNotNewer,
    `README pin ${pinnedVersion} must not be newer than staged package ${pkg.version}`,
  );
});

test("localgpt-gen skill curated tool count matches canonical definition", () => {
  assert.match(
    localgptGenSkill,
    new RegExp(`${curatedCount} tool`),
  );
});

test("README Commands table documents every registered command", () => {
  const commandNames = [
    ...extensionSource.matchAll(/pi\.registerCommand\(\x22([^\x22]+)\x22/g),
  ].map((match) => match[1]);
  assert.ok(commandNames.length > 0, "expected at least one registered command");

  const commandsSection = readmeSection("### Commands");
  for (const name of commandNames) {
    assert.match(
      commandsSection,
      new RegExp(
        "^\\| \\x60" + escapeRegExp("/" + name) + "(?![\\w-])",
        "m",
      ),
      `README Commands table should document /${name}`,
    );
  }
});

test("README Tools tables document every genToolMeta tool", () => {
  const start = extensionSource.indexOf("const genToolMeta = [");
  assert.notEqual(start, -1, "genToolMeta array not found in extensions/index.ts");
  const end = extensionSource.indexOf("];", start);
  assert.notEqual(end, -1, "genToolMeta array is not closed in extensions/index.ts");
  // The `\x7b` / `\x22` escapes keep this regex literal brace-free: the reader in
  // scripts/count-node-test-cases.mjs does not skip regex literals, so a raw `{`
  // inside one hides the top-level `test(` calls declared after it.
  const names = [
    ...extensionSource.slice(start, end).matchAll(/\x7b name: \x22([^\x22]+)\x22/g),
  ].map((match) => match[1]);
  assert.ok(names.length > 0, "expected at least one genToolMeta tool");

  const toolsStart = readmeLf.indexOf("\n## Tools\n");
  assert.notEqual(toolsStart, -1, "README should have a ## Tools section");
  const toolsBody = readmeLf.slice(toolsStart + "\n## Tools\n".length);
  const toolsEnd = toolsBody.search(/^## /m);
  const toolsSection = toolsEnd === -1 ? toolsBody : toolsBody.slice(0, toolsEnd);

  // A row documents its first backticked name plus every `/ _suffix` sibling,
  // either appended to the full name (spawn / _batch) or replacing its last
  // segment (set_tier / _role, undo / _redo).
  const documented = new Set();
  for (const row of toolsSection.matchAll(/^\| \x60([^\x60]+)\x60([^|\n]*)\|/gm)) {
    const first = row[1];
    documented.add(first);
    const base = first.slice(0, first.lastIndexOf("_"));
    for (const suffix of row[2].matchAll(/\x60(_[^\x60]+)\x60/g)) {
      documented.add(first + suffix[1]);
      documented.add(base + suffix[1]);
    }
  }

  for (const name of names) {
    assert.ok(
      documented.has(name),
      `README Tools tables should document ${name} (own row or / _suffix mention)`,
    );
  }
});

test("README timeout contract matches the 1-shot MCP client source", () => {
  const envName = genMcpClientSource.match(
    /export const LOCALGPT_GEN_TIMEOUT_MS_ENV = \x22([^\x22]+)\x22;/,
  )?.[1];
  const defaultRaw = genMcpClientSource.match(
    /export const DEFAULT_TIMEOUT_MS = ([\d_]+);/,
  )?.[1];
  assert.ok(envName, "gen-mcp-client should export LOCALGPT_GEN_TIMEOUT_MS_ENV");
  assert.ok(defaultRaw, "gen-mcp-client should export DEFAULT_TIMEOUT_MS");

  const defaultMs = Number(defaultRaw.replaceAll("_", ""));
  const timeoutsSection = readmeSection("### Timeouts");
  assert.ok(timeoutsSection.includes(envName), `Timeouts section should name ${envName}`);
  assert.match(
    timeoutsSection,
    new RegExp(`(?<![\\d.])${defaultMs}\\s*ms`),
    `Timeouts section should state the ${defaultMs} ms default`,
  );
  assert.match(
    timeoutsSection,
    new RegExp(`(?<![\\d.])${defaultMs / 1000}\\s*s\\b`),
    `Timeouts section should state the ${defaultMs / 1000} s default`,
  );
  assert.match(
    timeoutsSection,
    /timeoutMs/,
    "Timeouts section should document the per-call timeoutMs override",
  );
});

test("ROADMAP staged release matches package.json version", () => {
  assert.match(
    roadmap,
    new RegExp(
      `^\\| Staged release \\| \\*\\*\\x60v${escapeRegExp(pkg.version)}\\x60\\*\\*`,
      "m",
    ),
  );
});

test("ROADMAP current state matches curated tool count", () => {
  assert.match(
    roadmap,
    new RegExp(
      `^\\| Tool surface \\| \\*\\*${curatedCount} curated gen wrappers\\b`,
      "m",
    ),
  );
});

test("ROADMAP current state matches node:test case count", () => {
  const nodeTestCount = countNodeTestCases();
  assert.ok(nodeTestCount > 0, "expected at least one node:test case");

  const backtick = "`";
  assert.match(
    roadmap,
    new RegExp(
      `^\\| Code health \\| .+\\*\\*${nodeTestCount} ${backtick}node:test${backtick} cases\\*\\*`,
      "m",
    ),
  );
});

test("ci.yml does not install Bun when the project is npm-only", () => {
  assert.doesNotMatch(
    ciWorkflow,
    /oven-sh\/setup-bun/,
    "ci.yml should not reference setup-bun; this repo validates with npm only",
  );
});

test("ROADMAP current state matches CI workflow action versions", () => {
  const checkoutVersion = readActionVersion(ciWorkflow, "actions/checkout");
  const setupNodeVersion = readActionVersion(ciWorkflow, "actions/setup-node");
  const publishCheckoutVersion = readActionVersion(
    publishWorkflow,
    "actions/checkout",
  );
  const publishSetupNodeVersion = readActionVersion(
    publishWorkflow,
    "actions/setup-node",
  );

  assert.ok(checkoutVersion, "ci.yml should pin actions/checkout");
  assert.ok(setupNodeVersion, "ci.yml should pin actions/setup-node");
  assert.ok(
    publishCheckoutVersion,
    "publish.yml should pin actions/checkout",
  );
  assert.equal(
    checkoutVersion,
    publishCheckoutVersion,
    "ci.yml and publish.yml should use the same checkout major",
  );
  assert.equal(
    setupNodeVersion,
    publishSetupNodeVersion,
    "ci.yml and publish.yml should use the same setup-node major",
  );

  assert.match(
    roadmap,
    new RegExp(
      `^\\| CI/Release \\| Node 24 on .+actions/checkout@v${checkoutVersion}.+setup-node@v${setupNodeVersion}`,
      "m",
    ),
  );
});
