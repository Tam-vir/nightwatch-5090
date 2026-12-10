import { describe, expect, test } from "bun:test";
import {
  ALL_FEATURES,
  BUILT_IN_FACTS,
  collectFactsRead,
  EVENT_FIELDS,
  FEATURE_BY_KEYWORD,
  GRADED_FACT_KEYWORDS,
  isEventField,
} from "./lexicon";

describe("keyword table", () => {
  test("has 49 concrete features", () => {
    expect(ALL_FEATURES.length).toBe(49);
  });

  test("has 8 built-in facts", () => {
    expect(BUILT_IN_FACTS.length).toBe(8);
  });

  test("has 36 event fields", () => {
    expect(EVENT_FIELDS.length).toBe(36);
  });

  test("feature keywords are unique", () => {
    const keywords = ALL_FEATURES.map((spec) => spec.keyword);
    expect(new Set(keywords).size).toBe(keywords.length);
  });

  test("every feature keyword starts with f.", () => {
    for (const spec of ALL_FEATURES) {
      expect(spec.keyword.startsWith("f.")).toBe(true);
    }
  });

  test("includes the parameterised families with their allowed windows", () => {
    expect(FEATURE_BY_KEYWORD.has("f.out_count_10m")).toBe(true);
    expect(FEATURE_BY_KEYWORD.has("f.out_count_30m")).toBe(true);
    expect(FEATURE_BY_KEYWORD.has("f.failed_logins_45m")).toBe(true);
    expect(FEATURE_BY_KEYWORD.has("f.failed_logins_60m")).toBe(true);
    expect(FEATURE_BY_KEYWORD.has("f.out_sum_90m")).toBe(true);

    // No other windows are defined.
    expect(FEATURE_BY_KEYWORD.has("f.out_count_40m")).toBe(false);
    expect(FEATURE_BY_KEYWORD.has("f.failed_logins_15m")).toBe(false);
    expect(FEATURE_BY_KEYWORD.has("f.out_sum_45m")).toBe(false);
  });

  test("f.out_sum_30m and f.out_sum_30m_inc are distinct keywords", () => {
    expect(FEATURE_BY_KEYWORD.has("f.out_sum_30m")).toBe(true);
    expect(FEATURE_BY_KEYWORD.has("f.out_sum_30m_inc")).toBe(true);
    expect(FEATURE_BY_KEYWORD.get("f.out_sum_30m")?.includeCurrent).toBe(false);
    expect(FEATURE_BY_KEYWORD.get("f.out_sum_30m_inc")?.includeCurrent).toBe(true);
  });

  test("exactly six features count the current event", () => {
    const counting = ALL_FEATURES.filter((spec) => spec.includeCurrent).map((spec) => spec.keyword);
    expect(counting.sort()).toEqual(
      [
        "f.agents_90m",
        "f.card_max_120m",
        "f.cp_senders_30m",
        "f.out_sum_30m_inc",
        "f.senders_15m",
        "f.senders_to_cp_60m",
      ].sort(),
    );
  });

  test("max and latest features are missing when nothing matches", () => {
    for (const spec of ALL_FEATURES) {
      if (spec.kind === "max" || spec.kind === "latestValue" || spec.kind === "minsSince") {
        expect(spec.missingIfNone).toBe(true);
      } else {
        expect(spec.missingIfNone).toBe(false);
      }
    }
  });
});

describe("collectFactsRead", () => {
  test("collects features and built-ins but not event fields", () => {
    const facts = collectFactsRead({
      all: [
        { fact: "f.mins_since_sim_swap", op: "lte", value: 60 },
        { fact: "counterparty.is_new", op: "eq", value: true },
        { fact: "event.amount", op: "gte", value: 50000 },
      ],
    });

    expect([...facts].sort()).toEqual(["counterparty.is_new", "f.mins_since_sim_swap"]);
    expect(isEventField("event.amount")).toBe(true);
  });

  test("descends into any and not", () => {
    const facts = collectFactsRead({
      any: [
        { fact: "f.out_count_10m", op: "gte", value: 1 },
        { not: { fact: "f.failed_logins_45m", op: "gte", value: 2 } },
      ],
    });

    expect([...facts].sort()).toEqual(["f.failed_logins_45m", "f.out_count_10m"]);
  });
});

describe("graded fact keywords", () => {
  test("covers every feature and built-in", () => {
    for (const spec of ALL_FEATURES) {
      expect(GRADED_FACT_KEYWORDS.has(spec.keyword)).toBe(true);
    }
    for (const spec of BUILT_IN_FACTS) {
      expect(GRADED_FACT_KEYWORDS.has(spec.keyword)).toBe(true);
    }
    expect(GRADED_FACT_KEYWORDS.has("event.amount")).toBe(false);
  });
});
