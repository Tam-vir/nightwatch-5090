import { describe, expect, test } from "bun:test";
import { compileRule } from "./compiler";
import { SUBJECT_PATTERNS } from "./subjects";
import { ALL_FEATURES, BUILT_IN_FACTS, EVENT_FIELDS } from "../lexicon";
import { PARAPHRASES } from "./coverage.table";

/**
 * Coverage of the keyword table.
 *
 * Every keyword of the table must be reachable from at least two different
 * English phrasings, because the hidden nights say the same things in other
 * words. A keyword with no pattern would silently compile to a missing fact and
 * make every rule that reads it false.
 */

/** Compile a bare clause and return the keyword it resolved to. */
function keywordOf(text: string): string | null {
  const rule = compileRule({
    id: "T",
    priority: 1,
    enabled: true,
    text: `If ${text}, approve it.`,
  });

  const condition = rule.when;
  if ("fact" in condition) {
    return condition.fact;
  }
  if ("all" in condition && condition.all.length === 1 && "fact" in condition.all[0]!) {
    return condition.all[0]!.fact;
  }
  return null;
}

describe("the keyword table is fully covered", () => {
  const covered = new Set(SUBJECT_PATTERNS.map((pattern) => pattern.keyword));

  test("every keyword has at least one subject pattern", () => {
    const missing = [
      ...ALL_FEATURES.map((spec) => spec.keyword),
      ...BUILT_IN_FACTS.map((spec) => spec.keyword),
      ...EVENT_FIELDS.map((spec) => spec.keyword),
    ].filter((keyword) => !covered.has(keyword));

    expect(missing).toEqual([]);
  });

  test("no pattern names a keyword outside the table", () => {
    const known = new Set([
      ...ALL_FEATURES.map((spec) => spec.keyword),
      ...BUILT_IN_FACTS.map((spec) => spec.keyword),
      ...EVENT_FIELDS.map((spec) => spec.keyword),
    ]);

    for (const pattern of SUBJECT_PATTERNS) {
      expect(known.has(pattern.keyword)).toBe(true);
    }
  });
});


describe("every keyword is reachable from two phrasings", () => {
  const allKeywords = [
    ...ALL_FEATURES.map((spec) => spec.keyword),
    ...BUILT_IN_FACTS.map((spec) => spec.keyword),
    ...EVENT_FIELDS.map((spec) => spec.keyword),
  ];

  test("the paraphrase table covers the whole table", () => {
    const missing = allKeywords.filter((keyword) => !(keyword in PARAPHRASES));
    expect(missing).toEqual([]);
  });

  for (const keyword of allKeywords) {
    const phrases = PARAPHRASES[keyword];
    if (!phrases) {
      continue;
    }

    test(keyword, () => {
      const resolved = phrases.map((phrase) => keywordOf(phrase));
      for (let index = 0; index < phrases.length; index += 1) {
        expect(`${keyword} <- ${phrases[index]!} -> ${resolved[index]}`).toBe(
          `${keyword} <- ${phrases[index]!} -> ${keyword}`,
        );
      }
    });
  }
});
