/**
 * The desk's conventions (RL section 1.7).
 *
 * The hidden nights say the same things in other words. Every case here is a
 * phrasing the desk is allowed to use, and the compiler must turn it into the
 * right condition - not merely into *something*.
 */

import { describe, expect, test } from "bun:test";
import { compileRule } from "./compiler";
import type { Condition } from "../types";

/** Compile a rule and return its condition. */
function conditionOf(text: string): Condition {
  return compileRule({ id: "T", priority: 1, enabled: true, text }).when;
}

/** Compile a rule and return the whole thing. */
function ruleOf(text: string) {
  return compileRule({ id: "T", priority: 1, enabled: true, text });
}

/** The leaf of a condition, when the condition is a single leaf. */
function leafOf(text: string) {
  const condition = conditionOf(text);
  if ("fact" in condition) {
    return condition;
  }
  if ("all" in condition && condition.all.length === 1 && "fact" in condition.all[0]!) {
    return condition.all[0]!;
  }
  throw new Error(`not a single leaf: ${JSON.stringify(condition)}`);
}

describe("the outcome vocabulary", () => {
  test("the outcome may come before the condition", () => {
    const rule = ruleOf(
      "Decline it as a social engineering scam and don't check any further rules when the amount is more than 10000 Taka.",
    );

    expect(rule.then).toEqual({
      decision: "DECLINE",
      reason: "SOCIAL_ENGINEERING_SCAM",
    });
    expect(rule.stop).toBe(true);
    expect(rule.when).toEqual({
      fact: "event.amount",
      op: "gt",
      value: 10000,
    });
  });

  test("the outcome may come after the condition", () => {
    const rule = ruleOf(
      "If the amount is more than 10000 Taka, then decline it as a social engineering scam and don't check any further rules.",
    );

    expect(rule.then).toEqual({
      decision: "DECLINE",
      reason: "SOCIAL_ENGINEERING_SCAM",
    });
    expect(rule.stop).toBe(true);
  });

  test("approve with no fraud reason", () => {
    const rule = ruleOf(
      "If the amount is more than 10000 Taka, then approve it with no fraud reason, and keep checking the rest.",
    );

    expect(rule.then).toEqual({ decision: "APPROVE", reason: "NONE" });
    expect(rule.stop).toBe(false);
  });

  test("hold it for the analysts", () => {
    const rule = ruleOf(
      "If the amount is more than 10000 Taka, then hold it for the analysts as card testing, and keep checking the rest.",
    );

    expect(rule.then).toEqual({ decision: "HOLD", reason: "CARD_TESTING" });
    expect(rule.stop).toBe(false);
  });

  test("a HOLD rule has no freeze key", () => {
    const rule = ruleOf(
      "If the amount is more than 10000 Taka, then hold it for the analysts as card testing, and keep checking the rest.",
    );

    expect("freeze" in rule.then).toBe(false);
  });

  test("freeze the account is an action of the outcome", () => {
    const rule = ruleOf(
      "If the amount is more than 10000 Taka, then decline it as account takeover, freeze the account, and don't check any further rules.",
    );

    expect(rule.then).toEqual({
      decision: "DECLINE",
      reason: "ACCOUNT_TAKEOVER",
      freeze: true,
    });
  });

  test("a rule that does not say freeze has no freeze key", () => {
    const rule = ruleOf(
      "If the amount is more than 10000 Taka, then decline it as mule activity, and don't check any further rules.",
    );

    expect("freeze" in rule.then).toBe(false);
  });

  test("dormant reactivation is a reason of its own", () => {
    const rule = ruleOf(
      "If the customer's account has been inactive for 90 days or more, then decline it as a dormant reactivation, and don't check any further rules.",
    );

    expect(rule.then).toEqual({
      decision: "DECLINE",
      reason: "DORMANT_REACTIVATION",
    });
  });
});

describe("the grouping cues", () => {
  test("it is not the case that wraps the whole group", () => {
    expect(
      conditionOf(
        "If it is not the case that the amount is more than 10000 Taka, then decline it as mule activity, and don't check any further rules.",
      ),
    ).toEqual({
      not: { fact: "event.amount", op: "gt", value: 10000 },
    });
  });

  test("either ... or ... is an any-group", () => {
    expect(
      conditionOf(
        "If either the amount is more than 10000 Taka or the customer is elderly, then decline it as mule activity, and don't check any further rules.",
      ),
    ).toEqual({
      any: [
        { fact: "event.amount", op: "gt", value: 10000 },
        { fact: "event.customer.segment", op: "eq", value: "ELDERLY" },
      ],
    });
  });

  test("all of these: is an all-group", () => {
    expect(
      conditionOf(
        "If all of these hold: the amount is more than 10000 Taka and the customer is elderly, then decline it as mule activity, and don't check any further rules.",
      ),
    ).toEqual({
      all: [
        { fact: "event.amount", op: "gt", value: 10000 },
        { fact: "event.customer.segment", op: "eq", value: "ELDERLY" },
      ],
    });
  });

  test("any one of these: is an any-group", () => {
    expect(
      conditionOf(
        "If any one of these hold: the amount is more than 10000 Taka or the customer is elderly, then decline it as mule activity, and don't check any further rules.",
      ),
    ).toEqual({
      any: [
        { fact: "event.amount", op: "gt", value: 10000 },
        { fact: "event.customer.segment", op: "eq", value: "ELDERLY" },
      ],
    });
  });

  test("a spoken list of three things is an all-group", () => {
    expect(
      conditionOf(
        "If three things come together: the amount is more than 10000 Taka, the customer is elderly and the rail is RTGS, then decline it as mule activity, and don't check any further rules.",
      ),
    ).toEqual({
      all: [
        { fact: "event.amount", op: "gt", value: 10000 },
        { fact: "event.customer.segment", op: "eq", value: "ELDERLY" },
        { fact: "event.rail", op: "eq", value: "RTGS" },
      ],
    });
  });

  test("both ... and ... is an all-group", () => {
    expect(
      conditionOf(
        "If both the amount is more than 10000 Taka and the customer is elderly, then decline it as mule activity, and don't check any further rules.",
      ),
    ).toEqual({
      all: [
        { fact: "event.amount", op: "gt", value: 10000 },
        { fact: "event.customer.segment", op: "eq", value: "ELDERLY" },
      ],
    });
  });

  test("on top of that joins with and", () => {
    expect(
      conditionOf(
        "If the customer's SIM was swapped 60 minutes ago or less, and on top of that the amount is more than 10000 Taka, then decline it as account takeover, and don't check any further rules.",
      ),
    ).toEqual({
      all: [
        { fact: "f.mins_since_sim_swap", op: "lte", value: 60 },
        { fact: "event.amount", op: "gt", value: 10000 },
      ],
    });
  });

  // RL section 1.7: "Nested all/any are said as 'both … and …', 'either … or
  // …', 'all of these: …', 'any one of these: …', or a spoken list". The
  // groups nest, so a cue and an "either" may sit together.

  test("an either inside an all of these opens a nested any-group", () => {
    expect(
      conditionOf(
        "If all of these hold: either the amount is more than 10000 Taka or the customer is elderly, and the rail is RTGS, then decline it as mule activity, and don't check any further rules.",
      ),
    ).toEqual({
      all: [
        {
          any: [
            { fact: "event.amount", op: "gt", value: 10000 },
            { fact: "event.customer.segment", op: "eq", value: "ELDERLY" },
          ],
        },
        { fact: "event.rail", op: "eq", value: "RTGS" },
      ],
    });
  });

  test("an either inside a both opens a nested any-group", () => {
    expect(
      conditionOf(
        "If both either the amount is more than 10000 Taka or the customer is elderly, and the rail is RTGS, then decline it as mule activity, and don't check any further rules.",
      ),
    ).toEqual({
      all: [
        {
          any: [
            { fact: "event.amount", op: "gt", value: 10000 },
            { fact: "event.customer.segment", op: "eq", value: "ELDERLY" },
          ],
        },
        { fact: "event.rail", op: "eq", value: "RTGS" },
      ],
    });
  });

  test("an any inside an all opens a nested any-group", () => {
    expect(
      conditionOf(
        "If the amount is more than 10000 Taka, and either the customer is elderly or the rail is RTGS, then decline it as mule activity, and don't check any further rules.",
      ),
    ).toEqual({
      all: [
        { fact: "event.amount", op: "gt", value: 10000 },
        {
          any: [
            { fact: "event.customer.segment", op: "eq", value: "ELDERLY" },
            { fact: "event.rail", op: "eq", value: "RTGS" },
          ],
        },
      ],
    });
  });

  test("a bare either at the head opens the top group", () => {
    expect(
      conditionOf(
        "If either the amount is more than 10000 Taka, and the customer is elderly, or the rail is RTGS, then decline it as mule activity, and don't check any further rules.",
      ),
    ).toEqual({
      any: [
        { fact: "event.amount", op: "gt", value: 10000 },
        { fact: "event.customer.segment", op: "eq", value: "ELDERLY" },
        { fact: "event.rail", op: "eq", value: "RTGS" },
      ],
    });
  });

  test("a bare or at the head makes the whole group an any-group", () => {
    expect(
      conditionOf(
        "If the amount is more than 10000 Taka or the customer is elderly or the rail is RTGS, then decline it as mule activity, and don't check any further rules.",
      ),
    ).toEqual({
      any: [
        { fact: "event.amount", op: "gt", value: 10000 },
        { fact: "event.customer.segment", op: "eq", value: "ELDERLY" },
        { fact: "event.rail", op: "eq", value: "RTGS" },
      ],
    });
  });

  test("three clauses joined by and", () => {
    expect(
      conditionOf(
        "If the amount is more than 10000 Taka and the customer is elderly and the rail is RTGS, then decline it as mule activity, and don't check any further rules.",
      ),
    ).toEqual({
      all: [
        { fact: "event.amount", op: "gt", value: 10000 },
        { fact: "event.customer.segment", op: "eq", value: "ELDERLY" },
        { fact: "event.rail", op: "eq", value: "RTGS" },
      ],
    });
  });

  test("a not wraps a whole group", () => {
    expect(
      conditionOf(
        "If it is not the case that either the amount is more than 10000 Taka or the customer is elderly, then decline it as mule activity, and don't check any further rules.",
      ),
    ).toEqual({
      not: {
        any: [
          { fact: "event.amount", op: "gt", value: 10000 },
          { fact: "event.customer.segment", op: "eq", value: "ELDERLY" },
        ],
      },
    });
  });

  test("all of these hold is not read as a hold outcome", () => {
    // "hold" is an outcome word only in "hold it". In "all of these hold: ..."
    // it is the verb of the grouping cue.
    const rule = ruleOf(
      "If all of these hold: the amount is more than 10000 Taka, then decline it as mule activity, and don't check any further rules.",
    );

    expect(rule.then.decision).toBe("DECLINE");
    expect(rule.degraded).toBe(false);
  });
});

describe("the boundary wording", () => {
  const cases: Array<[string, Condition]> = [
    [
      "the amount is more than 10000 Taka",
      { fact: "event.amount", op: "gt", value: 10000 },
    ],
    [
      "the amount is 10000 Taka or more",
      { fact: "event.amount", op: "gte", value: 10000 },
    ],
    [
      "the amount is at least 10000 Taka",
      { fact: "event.amount", op: "gte", value: 10000 },
    ],
    [
      "the amount is 10000 Taka or less",
      { fact: "event.amount", op: "lte", value: 10000 },
    ],
    [
      "the amount is no more than 10000 Taka",
      { fact: "event.amount", op: "lte", value: 10000 },
    ],
    [
      "the amount is less than 10000 Taka",
      { fact: "event.amount", op: "lt", value: 10000 },
    ],
    [
      "the amount is not equal to 10000 Taka",
      { fact: "event.amount", op: "neq", value: 10000 },
    ],
    [
      "the amount is something other than 10000 Taka",
      { fact: "event.amount", op: "neq", value: 10000 },
    ],
  ];

  for (const [clause, expected] of cases) {
    test(clause, () => {
      expect(
        conditionOf(`If ${clause}, then decline it as mule activity, and don't check any further rules.`),
      ).toEqual(expected);
    });
  }
});

describe("the list wording", () => {
  test("is one of makes a list of three", () => {
    expect(
      leafOf(
        'If the rail is one of NPSB, BEFTN or RTGS, then decline it as mule activity, and don\'t check any further rules.',
      ),
    ).toEqual({
      fact: "event.rail",
      op: "in",
      value: ["NPSB", "BEFTN", "RTGS"],
    });
  });

  test("is none of makes a list of three", () => {
    expect(
      leafOf(
        'If the rail is none of NPSB, BEFTN or RTGS, then decline it as mule activity, and don\'t check any further rules.',
      ),
    ).toEqual({
      fact: "event.rail",
      op: "not_in",
      value: ["NPSB", "BEFTN", "RTGS"],
    });
  });

  test("a list of one element", () => {
    expect(
      leafOf(
        'If the rail is one of NPSB, then decline it as mule activity, and don\'t check any further rules.',
      ),
    ).toEqual({ fact: "event.rail", op: "in", value: ["NPSB"] });
  });

  test("contains any of these, ignoring case", () => {
    expect(
      leafOf(
        'If the memo contains any of these, ignoring case: "invest", "bonus", then decline it as mule activity, and don\'t check any further rules.',
      ),
    ).toEqual({
      fact: "event.memo",
      op: "contains_any",
      value: ["invest", "bonus"],
    });
  });
});

describe("the missing wording", () => {
  test("is missing", () => {
    expect(
      leafOf(
        "If the memo is missing, then decline it as mule activity, and don't check any further rules.",
      ),
    ).toEqual({ fact: "event.memo", op: "is_missing", value: null });
  });

  test("is missing or null", () => {
    expect(
      leafOf(
        "If the payee's first seen date is missing or null, then decline it as mule activity, and don't check any further rules.",
      ),
    ).toEqual({
      fact: "event.counterparty.first_seen",
      op: "is_missing",
      value: null,
    });
  });
});

describe("the published enum values", () => {
  test("a rail said in plain words", () => {
    expect(
      leafOf(
        "If the transfer was sent by RTGS, then decline it as mule activity, and don't check any further rules.",
      ),
    ).toEqual({ fact: "event.rail", op: "eq", value: "RTGS" });
  });

  test("a segment said in plain words", () => {
    expect(
      leafOf(
        "If the customer is an elderly customer, then decline it as mule activity, and don't check any further rules.",
      ),
    ).toEqual({ fact: "event.customer.segment", op: "eq", value: "ELDERLY" });
  });

  test("an age band said in plain words", () => {
    expect(
      leafOf(
        "If the customer is aged 60 or more, then decline it as mule activity, and don't check any further rules.",
      ),
    ).toEqual({ fact: "event.customer.age_band", op: "eq", value: "60+" });
  });

  test("an age band said by its own name", () => {
    expect(
      leafOf(
        'If the age of the customer is "18-25", then decline it as mule activity, and don\'t check any further rules.',
      ),
    ).toEqual({ fact: "event.customer.age_band", op: "eq", value: "18-25" });
  });

  test("the customer's age band said by its own name", () => {
    expect(
      leafOf(
        'If the customer\'s age band is "18-25", then decline it as mule activity, and don\'t check any further rules.',
      ),
    ).toEqual({ fact: "event.customer.age_band", op: "eq", value: "18-25" });
  });
});

describe("the customer block", () => {
  test("the account has been inactive for 90 days", () => {
    expect(
      leafOf(
        "If the customer's account has been inactive for 90 days or more, then decline it as a dormant reactivation, and don't check any further rules.",
      ),
    ).toEqual({
      fact: "event.customer.last_active_days",
      op: "gte",
      value: 90,
    });
  });

  test("the customer's segment", () => {
    expect(
      leafOf(
        'If the customer\'s segment is "STUDENT", then decline it as mule activity, and don\'t check any further rules.',
      ),
    ).toEqual({ fact: "event.customer.segment", op: "eq", value: "STUDENT" });
  });
});
