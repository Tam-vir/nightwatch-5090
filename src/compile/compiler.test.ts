import { describe, expect, test } from "bun:test";
import { compileRule, compileRuleset } from "./compiler";

/**
 * The gold compiled rules from RL section 1.7 (Night 0, P-03).
 * The compiler must reproduce these exactly.
 */

const R1_TEXT =
  "If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules.";

const R2_ATO_03_TEXT =
  "If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.";

describe("gold: ruleset R-1", () => {
  const rule = compileRule({ id: "R-ATO-02", priority: 10, enabled: true, text: R1_TEXT });

  test("compiles the condition exactly", () => {
    expect(rule.when).toEqual({
      all: [
        { fact: "f.mins_since_sim_swap", op: "lte", value: 60 },
        { fact: "counterparty.is_new", op: "eq", value: true },
        {
          any: [
            { fact: "event.amount", op: "gte", value: 50000 },
            { fact: "f.out_count_10m", op: "gte", value: 1 },
          ],
        },
      ],
    });
  });

  test("compiles the outcome exactly", () => {
    expect(rule.then).toEqual({
      decision: "DECLINE",
      reason: "ACCOUNT_TAKEOVER",
      freeze: true,
    });
    expect(rule.stop).toBe(true);
  });

  test("reads the right facts", () => {
    expect(rule.factsRead.sort()).toEqual(
      ["counterparty.is_new", "f.mins_since_sim_swap", "f.out_count_10m"].sort(),
    );
  });

  test("is not degraded", () => {
    expect(rule.degraded).toBe(false);
  });
});

describe("gold: ruleset R-2, rule R-ATO-03", () => {
  const rule = compileRule({ id: "R-ATO-03", priority: 20, enabled: true, text: R2_ATO_03_TEXT });

  test("compiles the condition exactly", () => {
    expect(rule.when).toEqual({
      all: [
        { fact: "f.failed_logins_45m", op: "gte", value: 2 },
        { fact: "f.mins_since_sim_swap", op: "lte", value: 60 },
      ],
    });
  });

  test("compiles the outcome exactly, with no freeze key on a HOLD rule", () => {
    expect(rule.then).toEqual({ decision: "HOLD", reason: "ACCOUNT_TAKEOVER" });
    expect(rule.then.freeze).toBeUndefined();
    expect(rule.stop).toBe(false);
  });

  test("reads the right facts", () => {
    expect(rule.factsRead.sort()).toEqual(
      ["f.failed_logins_45m", "f.mins_since_sim_swap"].sort(),
    );
  });
});

describe("gold: the R-2 ruleset as a whole", () => {
  const ruleset = compileRuleset({
    version: "R-2",
    default: { decision: "APPROVE", reason: "NONE" },
    rules: [
      {
        id: "R-ATO-02",
        priority: 10,
        enabled: true,
        text:
          "Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules.",
      },
      { id: "R-ATO-03", priority: 20, enabled: true, text: R2_ATO_03_TEXT },
    ],
  });

  test("the rephrased R-ATO-02 compiles to the same condition as R-1's", () => {
    const r1 = compileRule({ id: "R-ATO-02", priority: 10, enabled: true, text: R1_TEXT });
    expect(ruleset.rules[0]!.when).toEqual(r1.when);
  });

  test("the facts set is the union over the enabled rules", () => {
    expect(ruleset.factsRead.sort()).toEqual(
      [
        "counterparty.is_new",
        "f.failed_logins_45m",
        "f.mins_since_sim_swap",
        "f.out_count_10m",
      ].sort(),
    );
  });

  test("event.amount is not in the facts set", () => {
    expect(ruleset.factsRead).not.toContain("event.amount");
  });

  test("neither rule is degraded", () => {
    expect(ruleset.degraded).toBe(false);
  });
});
