import { safeEnd } from "./truncate-text.ts";

const GEN_PLAN_LAYOUT_TRUNCATION_SUFFIX = "\n\n[truncated for gen_plan_layout]";

export function truncateGenPlanDescription(
  description: string,
  maxChars: number,
): { text: string; truncated: boolean } {
  if (description.length <= maxChars) return { text: description, truncated: false };
  if (maxChars <= GEN_PLAN_LAYOUT_TRUNCATION_SUFFIX.length) {
    return { text: description.slice(0, safeEnd(description, maxChars)), truncated: true };
  }

  const limit = maxChars - GEN_PLAN_LAYOUT_TRUNCATION_SUFFIX.length;
  // Cut at a code-point boundary so an emoji on the cutoff is dropped whole
  // instead of leaving a lone surrogate in the planning description.
  const contentEnd = safeEnd(description, limit);
  return {
    text: `${description.slice(0, contentEnd).trimEnd()}${GEN_PLAN_LAYOUT_TRUNCATION_SUFFIX}`,
    truncated: true,
  };
}
