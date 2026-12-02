import assert from "node:assert/strict";
import test from "node:test";

const { truncatePlanDescription } = await import("../lib/vault-note-plan-layout.ts");
const { truncatePrototypeDescription } = await import("../lib/roblox-trend-prototype.ts");

const suffix = "\n\n[truncated for gen_plan_layout]";
const description = "abc  def and a longer prompt description";

// ── truncateGenPlanDescription code-point safety (DOT-4612) ─────────────────────

const EMOJI = "\u{1F680}";
const emojiDescription = `ab${EMOJI.repeat(20)} tail description`;

function hasUnpairedSurrogate(text) {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

test("vault notes and Roblox prompts retain the same gen_plan_layout truncation contract", () => {
  for (const maxChars of [20, suffix.length, suffix.length + 5, description.length]) {
    const noteResult = truncatePlanDescription(description, maxChars);
    const prototypeResult = truncatePrototypeDescription(description, maxChars);

    assert.deepEqual(prototypeResult, noteResult);
    assert.ok(noteResult.text.length <= maxChars);
  }

  assert.deepEqual(truncatePlanDescription(description, 20), {
    text: description.slice(0, 20),
    truncated: true,
  });
  assert.deepEqual(truncatePlanDescription(description, suffix.length), {
    text: description.slice(0, suffix.length),
    truncated: true,
  });
  assert.deepEqual(truncatePlanDescription(description, suffix.length + 5), {
    text: `abc${suffix}`,
    truncated: true,
  });
  assert.deepEqual(truncatePlanDescription(description, description.length), {
    text: description,
    truncated: false,
  });
});

test("gen_plan_layout truncation never returns an unpaired surrogate", () => {
  const caps = [
    1,
    2,
    3,
    suffix.length - 1,
    suffix.length,
    suffix.length + 1,
    suffix.length + 2,
    suffix.length + 3,
    suffix.length + 4,
    suffix.length + 5,
  ];

  for (const maxChars of caps) {
    const noteResult = truncatePlanDescription(emojiDescription, maxChars);
    const prototypeResult = truncatePrototypeDescription(emojiDescription, maxChars);

    assert.deepEqual(prototypeResult, noteResult);
    assert.equal(noteResult.truncated, true, `expected truncated at maxChars=${maxChars}`);
    assert.ok(noteResult.text.length <= maxChars, `length ${noteResult.text.length} > ${maxChars}`);
    assert.equal(
      hasUnpairedSurrogate(noteResult.text),
      false,
      `unpaired surrogate at maxChars=${maxChars}`,
    );
    // UTF-8 / JSON round-trip must not degrade into U+FFFD.
    assert.equal(JSON.parse(JSON.stringify(noteResult.text)), noteResult.text);
  }
});

test("gen_plan_layout truncation drops an emoji whole at the content cutoff", () => {
  // A limit of 3 lands between the two code units of the first emoji.
  assert.deepEqual(truncatePlanDescription(emojiDescription, suffix.length + 3), {
    text: `ab${suffix}`,
    truncated: true,
  });
  // A limit of 4 keeps the first emoji intact.
  assert.deepEqual(truncatePrototypeDescription(emojiDescription, suffix.length + 4), {
    text: `ab${EMOJI}${suffix}`,
    truncated: true,
  });
  // The `maxChars <= suffix.length` fallback cuts the raw prefix the same way.
  assert.deepEqual(truncatePlanDescription(emojiDescription, 3), {
    text: "ab",
    truncated: true,
  });
  assert.deepEqual(truncatePrototypeDescription(emojiDescription, 4), {
    text: `ab${EMOJI}`,
    truncated: true,
  });
});
