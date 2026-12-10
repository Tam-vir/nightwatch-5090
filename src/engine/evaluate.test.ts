/**
 * Evaluating a compiled condition (RL section 1.4).
 */

import { describe, expect, test } from "bun:test";
import { evaluate } from "./evaluate";
import type { Condition } from "../types";

/** A leaf over one fact. */
function leaf(fact: string, op: string, value: unknown): Condition {
  return { fact, op, value } as Condition;
}

describe("eq and neq", () => {
  test("compare equal values", () => {
    expect(evaluate(leaf("f.a", "eq", 5), { "f.a": 5 })).toBe(true);
    expect(evaluate(leaf("f.a", "eq", "x"), { "f.a": "x" })).toBe(true);
    expect(evaluate(leaf("f.a", "eq", true), { "f.a": true })).toBe(true);
  });

  test("compare different values", () => {
    expect(evaluate(leaf("f.a", "eq", 5), { "f.a": 6 })).toBe(false);
    expect(evaluate(leaf("f.a", "neq", 5), { "f.a": 6 })).toBe(true);
  });

  test("compare strings exactly: case-sensitive, no trimming", () => {
    expect(evaluate(leaf("f.a", "eq", "Rent"), { "f.a": "rent" })).toBe(false);
    expect(evaluate(leaf("f.a", "eq", " rent "), { "f.a": "rent" })).toBe(false);
    expect(evaluate(leaf("f.a", "eq", "rent"), { "f.a": "rent" })).toBe(true);
  });

  test("a boolean is not a number", () => {
    expect(evaluate(leaf("f.a", "eq", 1), { "f.a": true })).toBe(false);
    expect(evaluate(leaf("f.a", "eq", true), { "f.a": 1 })).toBe(false);
    expect(evaluate(leaf("f.a", "neq", 1), { "f.a": true })).toBe(false);
  });

  test("a missing fact is false, even for neq", () => {
    expect(evaluate(leaf("f.a", "eq", 1), {})).toBe(false);
    expect(evaluate(leaf("f.a", "neq", 1), {})).toBe(false);
  });

  test("a null fact is false, even for neq", () => {
    expect(evaluate(leaf("f.a", "eq", 1), { "f.a": null })).toBe(false);
    expect(evaluate(leaf("f.a", "neq", 1), { "f.a": null })).toBe(false);
  });
});

describe("the numeric comparisons", () => {
  test("compare numbers", () => {
    expect(evaluate(leaf("f.a", "gt", 5), { "f.a": 6 })).toBe(true);
    expect(evaluate(leaf("f.a", "gt", 5), { "f.a": 5 })).toBe(false);
    expect(evaluate(leaf("f.a", "gte", 5), { "f.a": 5 })).toBe(true);
    expect(evaluate(leaf("f.a", "lt", 5), { "f.a": 4 })).toBe(true);
    expect(evaluate(leaf("f.a", "lte", 5), { "f.a": 5 })).toBe(true);
  });

  test("the fact must be a number", () => {
    expect(evaluate(leaf("f.a", "gte", 5), { "f.a": "5" })).toBe(false);
    expect(evaluate(leaf("f.a", "gte", 5), { "f.a": true })).toBe(false);
    expect(evaluate(leaf("f.a", "gte", 5), {})).toBe(false);
  });

  test("the value must be a number", () => {
    expect(evaluate(leaf("f.a", "gte", "5"), { "f.a": 5 })).toBe(false);
  });

  test("numbers may exceed 32 bits", () => {
    expect(evaluate(leaf("f.a", "gte", 2 ** 40), { "f.a": 2 ** 40 + 1 })).toBe(true);
  });
});

describe("in and not_in", () => {
  test("match one of the elements", () => {
    expect(evaluate(leaf("f.a", "in", ["x", "y"]), { "f.a": "y" })).toBe(true);
    expect(evaluate(leaf("f.a", "in", ["x", "y"]), { "f.a": "z" })).toBe(false);
  });

  test("not_in matches none of the elements", () => {
    expect(evaluate(leaf("f.a", "not_in", ["x", "y"]), { "f.a": "z" })).toBe(true);
    expect(evaluate(leaf("f.a", "not_in", ["x", "y"]), { "f.a": "y" })).toBe(false);
  });

  test("an empty array: in is false, not_in is true", () => {
    expect(evaluate(leaf("f.a", "in", []), { "f.a": "x" })).toBe(false);
    expect(evaluate(leaf("f.a", "not_in", []), { "f.a": "x" })).toBe(true);
  });

  test("an element of a different type never equals the fact", () => {
    expect(evaluate(leaf("f.a", "in", [1]), { "f.a": true })).toBe(false);
    expect(evaluate(leaf("f.a", "not_in", [1]), { "f.a": true })).toBe(false);
  });

  test("a missing fact is false, even for not_in", () => {
    expect(evaluate(leaf("f.a", "not_in", ["x"]), {})).toBe(false);
    expect(evaluate(leaf("f.a", "in", ["x"]), {})).toBe(false);
  });
});

describe("contains_any", () => {
  test("matches a substring, ignoring case", () => {
    expect(evaluate(leaf("f.a", "contains_any", ["rent"]), { "f.a": "RENT" })).toBe(true);
    expect(evaluate(leaf("f.a", "contains_any", ["INVEST"]), { "f.a": "invest bonus" })).toBe(true);
  });

  test("normalizes Unicode to NFC", () => {
    // "é" as one code point, then as two.
    const composed = "café";
    const decomposed = "café";
    expect(evaluate(leaf("f.a", "contains_any", [composed]), { "f.a": decomposed })).toBe(true);
  });

  test("an empty array is false", () => {
    expect(evaluate(leaf("f.a", "contains_any", []), { "f.a": "rent" })).toBe(false);
  });

  test("an empty-string element matches any present string", () => {
    expect(evaluate(leaf("f.a", "contains_any", [""]), { "f.a": "rent" })).toBe(true);
  });

  test("a fact that is not a string is false", () => {
    expect(evaluate(leaf("f.a", "contains_any", ["rent"]), { "f.a": 5 })).toBe(false);
    expect(evaluate(leaf("f.a", "contains_any", ["rent"]), { "f.a": null })).toBe(false);
    expect(evaluate(leaf("f.a", "contains_any", ["rent"]), {})).toBe(false);
  });

  test("non-string elements are skipped", () => {
    expect(evaluate(leaf("f.a", "contains_any", [5, "rent"]), { "f.a": "rent" })).toBe(true);
    expect(evaluate(leaf("f.a", "contains_any", [5]), { "f.a": "rent" })).toBe(false);
  });
});

describe("is_missing", () => {
  test("is true when the fact is absent or null", () => {
    expect(evaluate(leaf("f.a", "is_missing", null), {})).toBe(true);
    expect(evaluate(leaf("f.a", "is_missing", null), { "f.a": null })).toBe(true);
  });

  test("is false when the fact is there", () => {
    expect(evaluate(leaf("f.a", "is_missing", null), { "f.a": 0 })).toBe(false);
    expect(evaluate(leaf("f.a", "is_missing", null), { "f.a": "" })).toBe(false);
    expect(evaluate(leaf("f.a", "is_missing", null), { "f.a": false })).toBe(false);
  });

  test("ignores its value", () => {
    expect(evaluate(leaf("f.a", "is_missing", 99), { "f.a": 1 })).toBe(false);
  });
});

describe("the groups", () => {
  test("all is true when every leaf is", () => {
    const condition: Condition = {
      all: [leaf("f.a", "gte", 1), leaf("f.b", "lte", 10)],
    };
    expect(evaluate(condition, { "f.a": 5, "f.b": 3 })).toBe(true);
    expect(evaluate(condition, { "f.a": 5, "f.b": 30 })).toBe(false);
  });

  test("any is true when one leaf is", () => {
    const condition: Condition = {
      any: [leaf("f.a", "gte", 100), leaf("f.b", "lte", 10)],
    };
    expect(evaluate(condition, { "f.a": 5, "f.b": 3 })).toBe(true);
    expect(evaluate(condition, { "f.a": 5, "f.b": 30 })).toBe(false);
  });

  test("an empty all-group is true", () => {
    expect(evaluate({ all: [] }, {})).toBe(true);
  });

  test("an empty any-group is false", () => {
    expect(evaluate({ any: [] }, {})).toBe(false);
  });

  test("not turns a false leaf into true", () => {
    expect(evaluate({ not: leaf("f.a", "eq", 1) }, { "f.a": 2 })).toBe(true);
    expect(evaluate({ not: leaf("f.a", "eq", 1) }, { "f.a": 1 })).toBe(false);
  });

  test("not turns a missing fact's false into true, and that is intended", () => {
    expect(evaluate({ not: leaf("f.a", "eq", 1) }, {})).toBe(true);
    expect(evaluate({ not: leaf("f.a", "neq", 1) }, {})).toBe(true);
    expect(evaluate({ not: leaf("f.a", "not_in", ["x"]) }, {})).toBe(true);
  });

  test("groups nest", () => {
    const condition: Condition = {
      all: [
        leaf("f.a", "eq", true),
        { any: [leaf("f.b", "gte", 100), leaf("f.c", "gte", 50)] },
        { not: leaf("f.d", "eq", "bad") },
      ],
    };
    expect(evaluate(condition, { "f.a": true, "f.c": 60, "f.d": "good" })).toBe(true);
    expect(evaluate(condition, { "f.a": true, "f.c": 60, "f.d": "bad" })).toBe(false);
    expect(evaluate(condition, { "f.a": false, "f.c": 60, "f.d": "good" })).toBe(false);
  });
});

describe("the Night 0 rule", () => {
  test("R-ATO-03 holds the transfer", () => {
    // "the customer has failed to log in 2 or more times in the 45 minutes
    //  before this event, and their SIM was swapped 60 minutes ago or less"
    const condition: Condition = {
      all: [leaf("f.failed_logins_45m", "gte", 2), leaf("f.mins_since_sim_swap", "lte", 60)],
    };
    expect(evaluate(condition, { "f.failed_logins_45m": 2, "f.mins_since_sim_swap": 15 })).toBe(
      true,
    );
    expect(evaluate(condition, { "f.failed_logins_45m": 1, "f.mins_since_sim_swap": 15 })).toBe(
      false,
    );
    expect(evaluate(condition, { "f.failed_logins_45m": 2, "f.mins_since_sim_swap": 61 })).toBe(
      false,
    );
  });
});
