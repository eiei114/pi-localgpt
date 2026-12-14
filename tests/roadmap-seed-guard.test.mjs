import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const roadmap = readFileSync("ROADMAP.md", "utf8");

const SEED_SECTION_HEADING = /^## 3\. Candidate maintenance seeds\s*$/;
const SECTION_END = /^## /;
const BACKLOG_HEADING = /^### Backlog seeds/;
const BACKLOG_END = /^## |^### |^---/;
const SHIPPED_SEED_HEADING = /^### ✅ Seed\b/;
// Only a list item opens a seed: `🌱` also appears inside prose ("assert at
// least three 🌱 seeds exist"), which must not count as an open candidate.
const OPEN_SEED_ITEM = /^[ \t]*-[ \t]*🌱/;
const CONTINUATION_LINE = /^[ \t]+\S/;
const LIST_ITEM = /^[ \t]*-[ \t]/;
const SEED_REFERENCE = /DOT-\d+|PR #\d+/;
const SEED_THEME = /\bTheme [A-Z]\b/;
const SEED_ESTIMATE = /~\d+\s*min/;

const normalize = (text) => text.replaceAll("\r\n", "\n");

const seedLabel = (entry) =>
  entry.match(/\*\*([^*]+)\*\*/)?.[1] ?? entry.slice(0, 48);

// Every helper is an arrow function with a brace body: the reader in
// scripts/count-node-test-cases.mjs only treats `=> {` as a function scope, so
// a `function` declaration would leave its inner `RE.test(...)` calls counted
// as top-level node:test cases.
const cutAtNextHeading = (lines, start, terminator) => {
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (terminator.test(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
};

/** Section 3 body, or null when its heading is gone. */
const readSeedSection = (text) => {
  const lines = normalize(text).split("\n");
  const start = lines.findIndex((line) => SEED_SECTION_HEADING.test(line));
  return start === -1 ? null : cutAtNextHeading(lines, start, SECTION_END);
};

/** Backlog block inside section 3, or null when its heading is gone. */
const readBacklogSection = (section) => {
  const lines = section.split("\n");
  const start = lines.findIndex((line) => BACKLOG_HEADING.test(line));
  return start === -1 ? null : cutAtNextHeading(lines, start, BACKLOG_END);
};

const readShippedSeedHeadings = (section) => {
  return section.split("\n").filter((line) => SHIPPED_SEED_HEADING.test(line));
};

/**
 * One string per open `🌱` seed, with its wrapped continuation lines joined so
 * the theme and estimate markers are checked against the whole entry.
 */
const readOpenSeedEntries = (backlog) => {
  const entries = [];
  let current = null;
  for (const line of backlog.split("\n")) {
    if (OPEN_SEED_ITEM.test(line)) {
      current = [line.trim()];
      entries.push(current);
      continue;
    }
    if (current !== null && CONTINUATION_LINE.test(line) && !LIST_ITEM.test(line)) {
      current.push(line.trim());
      continue;
    }
    current = null;
  }
  return entries.map((parts) => parts.join(" "));
};

/**
 * Structural problems in a ROADMAP text; an empty list means the seed list is
 * healthy. Read-only: it parses text and never rewrites the roadmap.
 */
const inspectRoadmapSeeds = (text) => {
  const section = readSeedSection(text);
  if (section === null) {
    return ["ROADMAP.md lost its ## 3. Candidate maintenance seeds heading"];
  }

  const problems = [];
  for (const heading of readShippedSeedHeadings(section)) {
    if (!SEED_REFERENCE.test(heading)) {
      problems.push(`shipped seed keeps no DOT-/PR # proof: ${heading.trim()}`);
    }
  }

  const backlog = readBacklogSection(section);
  if (backlog === null) {
    problems.push("section 3 lost its ### Backlog seeds heading");
    return problems;
  }

  const openSeeds = readOpenSeedEntries(backlog);
  for (const entry of openSeeds) {
    if (!SEED_THEME.test(entry)) {
      problems.push(`open seed lost its Theme marker: ${seedLabel(entry)}`);
    }
    if (!SEED_ESTIMATE.test(entry)) {
      problems.push(`open seed lost its ~N min estimate: ${seedLabel(entry)}`);
    }
  }
  if (openSeeds.length === 0) {
    problems.push(
      "backlog seeds left no open 🌱 candidate for the planner to promote",
    );
  }

  return problems;
};

const seedSection = readSeedSection(roadmap);
const backlogSection = seedSection === null ? null : readBacklogSection(seedSection);
const shippedSeeds = seedSection === null ? [] : readShippedSeedHeadings(seedSection);
const openSeeds = backlogSection === null ? [] : readOpenSeedEntries(backlogSection);

test("ROADMAP section 3 keeps the candidate-seed and backlog headings", () => {
  assert.ok(
    seedSection !== null,
    "ROADMAP.md should keep its ## 3. Candidate maintenance seeds heading",
  );
  assert.ok(
    backlogSection !== null,
    "ROADMAP section 3 should keep its ### Backlog seeds heading",
  );
});

test("every shipped ROADMAP seed names a DOT-/PR # reference", () => {
  assert.ok(shippedSeeds.length > 0, "expected at least one ✅ seed in section 3");
  for (const heading of shippedSeeds) {
    assert.match(
      heading,
      SEED_REFERENCE,
      `a shipped seed cannot stay listed as open work without proof: ${heading}`,
    );
  }
});

test("every open ROADMAP backlog seed carries a theme and an estimate", () => {
  for (const entry of openSeeds) {
    assert.match(
      entry,
      SEED_THEME,
      `backlog seed should name its theme so the planner can group it: ${seedLabel(entry)}`,
    );
    assert.match(
      entry,
      SEED_ESTIMATE,
      `backlog seed should keep its ~N min estimate: ${seedLabel(entry)}`,
    );
  }
});

test("ROADMAP keeps at least one open 🌱 candidate seed", () => {
  assert.ok(
    openSeeds.length >= 1,
    "the planner always needs at least one open 🌱 candidate to promote",
  );
});

test("ROADMAP seed list passes the structural guard unchanged", () => {
  assert.deepEqual(inspectRoadmapSeeds(roadmap), []);
});

const healthyRoadmap = `
## 3. Candidate maintenance seeds

### ✅ Seed 1 — Ship the bounded thing (DOT-1234)

- **Done:** shipped in PR #99.

### Backlog seeds (lower priority / needs maintainer input)

- 🌱 **Next bounded seed.** Describe the work. *(Theme C, ~30 min.)*

---

## 4. Triaged / out of scope
`;

const shippedSeedWithoutReference = `
## 3. Candidate maintenance seeds

### ✅ Seed 11 — Retire the stale vault alias

- **Done:** removed.

### Backlog seeds (lower priority / needs maintainer input)

- 🌱 **Next bounded seed.** Describe the work. *(Theme C, ~30 min.)*
`;

const openSeedsWithoutMarkers = `
## 3. Candidate maintenance seeds

### Backlog seeds (lower priority / needs maintainer input)

- 🌱 **Theme-less seed.** Describe the work. *(~30 min.)*
- 🌱 **Estimate-less seed.** Describe the work. *(Theme C.)*
`;

const roadmapWithoutSeedSection = `
## 2. Themes for the next 1–2 releases

- **Theme C — Docs accuracy & onboarding.**

## 4. Triaged / out of scope
`;

const roadmapWithoutBacklogHeading = `
## 3. Candidate maintenance seeds

### ✅ Seed 1 — Ship the bounded thing (DOT-1234)

- 🌱 **Orphaned seed.** Describe the work. *(Theme C, ~30 min.)*
`;

const backlogWithoutOpenSeeds = `
## 3. Candidate maintenance seeds

### ✅ Seed 1 — Ship the bounded thing (DOT-1234)

### Backlog seeds (lower priority / needs maintainer input)

Both backlog seeds shipped this week; nothing is open.
`;

const proseSeedMention = `
## 3. Candidate maintenance seeds

### Backlog seeds (lower priority / needs maintainer input)

- 🌱 **ROADMAP self-check in CI.** Extend the metadata test to assert at
  least three 🌱 seeds exist so planner drift is caught automatically.
  *(Theme C, ~30 min.)*
`;

test("seed guard reports a shipped seed that lost its DOT-/PR # proof", () => {
  assert.deepEqual(inspectRoadmapSeeds(healthyRoadmap), []);
  assert.deepEqual(inspectRoadmapSeeds(shippedSeedWithoutReference), [
    "shipped seed keeps no DOT-/PR # proof: ### ✅ Seed 11 — Retire the stale vault alias",
  ]);
});

test("seed guard reports an open seed that lost its theme or estimate", () => {
  assert.deepEqual(inspectRoadmapSeeds(openSeedsWithoutMarkers), [
    "open seed lost its Theme marker: Theme-less seed.",
    "open seed lost its ~N min estimate: Estimate-less seed.",
  ]);
});

test("seed guard reports a missing section 3 or backlog heading", () => {
  assert.deepEqual(inspectRoadmapSeeds(roadmapWithoutSeedSection), [
    "ROADMAP.md lost its ## 3. Candidate maintenance seeds heading",
  ]);
  assert.deepEqual(inspectRoadmapSeeds(roadmapWithoutBacklogHeading), [
    "section 3 lost its ### Backlog seeds heading",
  ]);
});

test("seed guard reports a backlog with no open candidate left", () => {
  assert.deepEqual(inspectRoadmapSeeds(backlogWithoutOpenSeeds), [
    "backlog seeds left no open 🌱 candidate for the planner to promote",
  ]);
});

test("seed guard counts only 🌱 list items, not prose mentions", () => {
  const backlog = readBacklogSection(proseSeedMention);
  assert.ok(backlog !== null, "fixture should keep its ### Backlog seeds heading");
  assert.deepEqual(readOpenSeedEntries(backlog), [
    "- 🌱 **ROADMAP self-check in CI.** Extend the metadata test to assert at "
      + "least three 🌱 seeds exist so planner drift is caught automatically. "
      + "*(Theme C, ~30 min.)*",
  ]);
  assert.deepEqual(inspectRoadmapSeeds(proseSeedMention), []);
});
