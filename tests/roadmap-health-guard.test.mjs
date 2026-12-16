import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { countNodeTestCases } from "../scripts/count-node-test-cases.mjs";

const roadmap = readFileSync("ROADMAP.md", "utf8");

const CODE_HEALTH_ROW_PREFIX = "| Code health |";
const REFRESH_LINE_MARKER = "**Last refreshed:**";
const STATED_CASE_COUNT = /\*\*(\d+)\s+`node:test` cases\*\*/;
const REFRESH_DATE = /\*\*Last refreshed:\*\*\s*(\d{4})-(\d{2})-(\d{2})/;

const normalize = (text) => text.replaceAll("\r\n", "\n");

const linesMatching = (text, predicate) =>
  normalize(text).split("\n").filter(predicate);

/** The `| Code health |` table row, or null when the row is gone. */
const readCodeHealthRow = (text) =>
  linesMatching(text, (line) => line.startsWith(CODE_HEALTH_ROW_PREFIX))[0] ?? null;

/** Bold `N node:test cases` count stated by a code-health row, or null. */
const readStatedCaseCount = (row) => {
  const match = row.match(STATED_CASE_COUNT);
  return match === null ? null : Number(match[1]);
};

/**
 * The date on the `**Last refreshed:**` line: a `YYYY-MM-DD` string, null when
 * the line exists without a parseable date, or undefined when the line is gone.
 */
const readRefreshDate = (text) => {
  const line = linesMatching(text, (entry) => entry.includes(REFRESH_LINE_MARKER))[0];
  if (line === undefined) {
    return undefined;
  }
  const match = line.match(REFRESH_DATE);
  return match === null ? null : `${match[1]}-${match[2]}-${match[3]}`;
};

/**
 * Health problems in a ROADMAP text: an empty list means the stated code
 * health is current. `actualCount` is the shipped counter's answer and `today`
 * is a `YYYY-MM-DD` string, so the check stays readable and testable.
 */
const inspectRoadmapHealth = (text, actualCount, today) => {
  const problems = [];

  const row = readCodeHealthRow(text);
  if (row === null) {
    problems.push(
      "ROADMAP.md lost its | Code health | row in ## 1. Current state",
    );
  } else {
    const stated = readStatedCaseCount(row);
    if (stated === null) {
      problems.push(
        `ROADMAP code-health row states no **N \`node:test\` cases** count; `
          + `scripts/count-node-test-cases.mjs counts ${actualCount} — refresh the row`,
      );
    } else if (stated !== actualCount) {
      problems.push(
        `ROADMAP states ${stated} \`node:test\` cases but `
          + `scripts/count-node-test-cases.mjs counts ${actualCount} — `
          + "refresh the Code health row with the counter's number",
      );
    }
  }

  const refreshed = readRefreshDate(text);
  if (refreshed === undefined) {
    problems.push(
      "ROADMAP.md lost its **Last refreshed:** line near the top",
    );
  } else if (refreshed === null) {
    problems.push(
      "ROADMAP **Last refreshed:** line carries no YYYY-MM-DD date",
    );
  } else if (refreshed > today) {
    problems.push(
      `ROADMAP **Last refreshed:** date ${refreshed} is in the future `
        + `(today is ${today}); set it to the day the row was verified`,
    );
  }

  return problems;
};

/** ROADMAP text with its stated case count swapped for `next`. */
const withStatedCaseCount = (text, next) =>
  text.replace(STATED_CASE_COUNT, `**${next} \`node:test\` cases**`);

const today = new Date().toISOString().slice(0, 10);
const liveCount = countNodeTestCases();

test("ROADMAP code-health count matches the shipped counter", () => {
  const row = readCodeHealthRow(roadmap);
  assert.ok(row !== null, "ROADMAP.md should keep its | Code health | row");
  assert.equal(
    readStatedCaseCount(row),
    liveCount,
    `ROADMAP should state ${liveCount} node:test cases; refresh the Code health row`,
  );
});

test("ROADMAP health guard fails when the stated count is off by one", () => {
  const drifted = withStatedCaseCount(roadmap, liveCount + 1);
  const problems = inspectRoadmapHealth(drifted, liveCount, today);

  assert.ok(
    problems.length > 0,
    "changing the stated count by one must fail the guard",
  );
  assert.ok(
    problems.some((problem) => problem.includes(String(liveCount + 1))
      && problem.includes(String(liveCount)),
    ),
    `the count mismatch should name both numbers: ${problems.join("; ")}`,
  );
  assert.deepEqual(
    inspectRoadmapHealth(withStatedCaseCount(roadmap, liveCount), liveCount, today),
    [],
    "restoring the counter's number must pass the guard",
  );
});

test("ROADMAP health guard reports a missing code-health row", () => {
  const withoutRow = normalize(roadmap)
    .split("\n")
    .filter((line) => !line.startsWith(CODE_HEALTH_ROW_PREFIX))
    .join("\n");

  assert.deepEqual(inspectRoadmapHealth(withoutRow, liveCount, today), [
    "ROADMAP.md lost its | Code health | row in ## 1. Current state",
  ]);
});

test("ROADMAP health guard fails when the refresh date is missing", () => {
  const withoutLine = normalize(roadmap)
    .split("\n")
    .filter((line) => !line.includes(REFRESH_LINE_MARKER))
    .join("\n");
  const withoutDate = normalize(roadmap).replace(
    REFRESH_DATE,
    REFRESH_LINE_MARKER,
  );

  assert.deepEqual(inspectRoadmapHealth(withoutLine, liveCount, today), [
    "ROADMAP.md lost its **Last refreshed:** line near the top",
  ]);
  assert.deepEqual(inspectRoadmapHealth(withoutDate, liveCount, today), [
    "ROADMAP **Last refreshed:** line carries no YYYY-MM-DD date",
  ]);
});

test("ROADMAP health guard fails when the refresh date is in the future", () => {
  const ahead = normalize(roadmap).replace(
    REFRESH_DATE,
    `**Last refreshed:** ${today.slice(0, 8)}99`,
  );

  assert.deepEqual(inspectRoadmapHealth(ahead, liveCount, today), [
    `ROADMAP **Last refreshed:** date ${today.slice(0, 8)}99 is in the future `
      + `(today is ${today}); set it to the day the row was verified`,
  ]);
});

test("live ROADMAP passes the health guard with the counter's count", () => {
  assert.deepEqual(
    inspectRoadmapHealth(roadmap, liveCount, today),
    [],
    `today is ${today} and the counter reports ${liveCount} cases`,
  );
});
