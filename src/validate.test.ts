/**
 * Validation (PS section 8.4).
 *
 * Every error code must be reachable, and the checks must run in the order the
 * problem statement lists them, so that an event with more than one problem
 * always gets the same answer.
 */

import { describe, expect, test } from "bun:test";
import {
  parseBody,
  validateEvent,
  validateConfig,
  type Validated,
} from "./validate";
import type { ErrorCode, NightEvent } from "./types";

/** A complete, valid TRANSFER event. Every test edits a copy of this. */
function validTransfer(): Record<string, unknown> {
  return {
    session_id: "S-014",
    seq: 6,
    type: "TRANSFER",
    ts: "2026-12-10T23:20:00+06:00",
    received_at: "2026-12-10T23:20:03+06:00",
    customer: {
      id: "C-113",
      segment: "SALARIED",
      age_band: "26-35",
      account_age_days: 1460,
      last_active_days: 1,
      avg_monthly_out: 30000,
      home_geo: "Rajshahi",
    },
    account_id: "A-113",
    amount: 15000,
    rail: "NPSB",
    device_id: "D-ff02",
    geo: "Dhaka",
    counterparty: {
      account_id: "X-771",
      bank: "Eastern Bank",
      name: "Rakib Traders",
      first_seen: null,
    },
    memo: "invest bonus",
  };
}

/** The error a validation gives, or null when the event is accepted. */
function errorOf(body: unknown): ErrorCode | null {
  const parsed = parseBody(JSON.stringify(body));
  if (!parsed.ok) {
    return parsed.error;
  }
  const validated = validateEvent(parsed.value);
  return validated.ok ? null : validated.error;
}

describe("the body", () => {
  test("is malformed when it is not JSON", () => {
    const parsed = parseBody("{not json");
    expect(parsed.ok).toBe(false);
    expect(parsed.ok === false && parsed.error).toBe("MALFORMED_JSON");
  });

  test("is malformed when it is not a JSON object", () => {
    for (const body of ["[]", '"hello"', "42", "null", "true"]) {
      const parsed = parseBody(body);
      expect(parsed.ok).toBe(false);
      expect(parsed.ok === false && parsed.error).toBe("MALFORMED_JSON");
    }
  });

  test("is accepted when it is a JSON object", () => {
    const parsed = parseBody('{"a":1}');
    expect(parsed.ok).toBe(true);
  });
});

describe("the ordered checks", () => {
  test("MISSING_FIELD comes before INVALID_FIELD", () => {
    // Both the envelope's seq and its type are wrong: the missing field wins.
    const event = validTransfer();
    delete event.seq;
    event.type = 42 as unknown as string;
    expect(errorOf(event)).toBe("MISSING_FIELD");
  });

  test("MISSING_FIELD comes before UNKNOWN_TYPE", () => {
    // The envelope's own missing field is found before the type is looked at.
    const event = validTransfer();
    delete event.seq;
    event.type = "TELEPORT";
    expect(errorOf(event)).toBe("MISSING_FIELD");
  });

  test("INVALID_FIELD comes before UNKNOWN_TYPE", () => {
    const event = validTransfer();
    event.seq = 0;
    event.type = "TELEPORT";
    expect(errorOf(event)).toBe("INVALID_FIELD");
  });

  test("UNKNOWN_TYPE comes before the fields of the type", () => {
    // The fields of a type nobody has heard of cannot be required, so the
    // unknown type is the answer.
    const event = validTransfer();
    event.type = "TELEPORT";
    expect(errorOf(event)).toBe("UNKNOWN_TYPE");
  });

  test("a missing field of a known type comes before an invalid one", () => {
    const event = validTransfer();
    delete event.rail;
    event.amount = 0;
    expect(errorOf(event)).toBe("MISSING_FIELD");
  });
});

describe("MISSING_FIELD", () => {
  test("an absent envelope field", () => {
    for (const field of ["session_id", "seq", "type", "ts", "received_at"]) {
      const event = validTransfer();
      delete event[field];
      expect(errorOf(event)).toBe("MISSING_FIELD");
    }
  });

  test("an envelope field present with null", () => {
    const event = validTransfer();
    event.ts = null;
    expect(errorOf(event)).toBe("MISSING_FIELD");
  });

  test("a field of the type", () => {
    // The fields of a TRANSFER (PS section 7.3): customer, account_id, amount,
    // rail, device_id, geo, counterparty. Only `memo` may be absent.
    for (const field of [
      "customer",
      "account_id",
      "amount",
      "rail",
      "device_id",
      "geo",
      "counterparty",
    ]) {
      const event = validTransfer();
      delete event[field];
      expect(errorOf(event)).toBe("MISSING_FIELD");
    }
  });

  test("memo may be absent on a transfer", () => {
    const event = validTransfer();
    delete event.memo;
    expect(errorOf(event)).toBe(null);
  });

  test("a field of the customer block", () => {
    for (const field of [
      "id",
      "segment",
      "age_band",
      "account_age_days",
      "last_active_days",
      "avg_monthly_out",
      "home_geo",
    ]) {
      const event = validTransfer();
      const customer = { ...(event.customer as Record<string, unknown>) };
      delete customer[field];
      event.customer = customer;
      expect(errorOf(event)).toBe("MISSING_FIELD");
    }
  });

  test("the counterparty's first_seen key itself", () => {
    const event = validTransfer();
    const counterparty = { ...(event.counterparty as Record<string, unknown>) };
    delete counterparty.first_seen;
    event.counterparty = counterparty;
    expect(errorOf(event)).toBe("MISSING_FIELD");
  });

  test("memo may be absent or null", () => {
    const absent = validTransfer();
    delete absent.memo;
    expect(errorOf(absent)).toBeNull();

    const nulled = validTransfer();
    nulled.memo = null;
    expect(errorOf(nulled)).toBeNull();
  });
});

describe("INVALID_FIELD", () => {
  test("a non-integer or non-positive amount", () => {
    for (const amount of [0, -5, 1.5, "100", null]) {
      const event = validTransfer();
      event.amount = amount;
      const error = errorOf(event);
      // `null` is a missing field, not an invalid one.
      expect(error).toBe(amount === null ? "MISSING_FIELD" : "INVALID_FIELD");
    }
  });

  test("an unknown rail", () => {
    const event = validTransfer();
    event.rail = "SWIFT";
    expect(errorOf(event)).toBe("INVALID_FIELD");
  });

  test("a malformed timestamp", () => {
    for (const ts of ["2026-12-10", "not a time", "2026-12-10T23:20:00"]) {
      const event = validTransfer();
      event.ts = ts;
      expect(errorOf(event)).toBe("INVALID_FIELD");
    }
  });

  test("a non-integer seq", () => {
    const event = validTransfer();
    event.seq = 1.5;
    expect(errorOf(event)).toBe("INVALID_FIELD");
  });

  test("a wrong type on a customer field", () => {
    const event = validTransfer();
    const customer = { ...(event.customer as Record<string, unknown>) };
    customer.segment = "GOBLIN";
    event.customer = customer;
    expect(errorOf(event)).toBe("INVALID_FIELD");
  });

  test("a negative account_age_days", () => {
    const event = validTransfer();
    const customer = { ...(event.customer as Record<string, unknown>) };
    customer.account_age_days = -1;
    event.customer = customer;
    expect(errorOf(event)).toBe("INVALID_FIELD");
  });

  test("an unknown entry_mode", () => {
    const event = validTransfer();
    event.type = "CARD_TXN";
    event.card_id = "C-1";
    event.merchant = { id: "M-1", category: "GROCERY", country: "BD" };
    event.entry_mode = "CARRIER_PIGEON";
    expect(errorOf(event)).toBe("INVALID_FIELD");
  });

  test("a bad verdict", () => {
    const event = validTransfer();
    event.type = "ANALYST_VERDICT";
    event.ref_seq = 6;
    event.verdict = "MAYBE";
    expect(errorOf(event)).toBe("INVALID_FIELD");
  });

  test("a bad first_seen date", () => {
    const event = validTransfer();
    const counterparty = { ...(event.counterparty as Record<string, unknown>) };
    counterparty.first_seen = "10-12-2026";
    event.counterparty = counterparty;
    expect(errorOf(event)).toBe("INVALID_FIELD");
  });
});

describe("UNKNOWN_TYPE", () => {
  test("a type that is not one of the event types", () => {
    const event = validTransfer();
    event.type = "TELEPORT";
    expect(errorOf(event)).toBe("UNKNOWN_TYPE");
  });

  test("a type in the wrong case", () => {
    const event = validTransfer();
    event.type = "transfer";
    expect(errorOf(event)).toBe("UNKNOWN_TYPE");
  });
});

describe("the session config", () => {
  function validConfig(): Record<string, unknown> {
    return {
      night_start: "2026-12-10T22:30:00+06:00",
      night_end: "2026-12-11T04:00:00+06:00",
      hold_capacity_per_hour: 5,
      gap_timeout_ms: 1500,
      accounts: [{ account_id: "A-113", customer_id: "C-113", balance: 80000 }],
      rules: {
        version: "R-1",
        default: { decision: "APPROVE", reason: "NONE" },
        rules: [],
      },
    };
  }

  test("accepts a complete config", () => {
    const result = validateConfig(validConfig());
    expect(result.ok).toBe(true);
  });

  test("rejects a missing field", () => {
    for (const field of [
      "night_start",
      "night_end",
      "hold_capacity_per_hour",
      "gap_timeout_ms",
      "accounts",
      "rules",
    ]) {
      const config = validConfig();
      delete config[field];
      const result = validateConfig(config);
      expect(result.ok === false && result.error).toBe("MISSING_FIELD");
    }
  });

  test("rejects an account without a balance", () => {
    const config = validConfig();
    config.accounts = [{ account_id: "A-113", customer_id: "C-113" }];
    const result = validateConfig(config);
    expect(result.ok === false && result.error).toBe("INVALID_FIELD");
  });

  test("rejects a ruleset without rules", () => {
    const config = validConfig();
    config.rules = { version: "R-1", default: { decision: "APPROVE", reason: "NONE" } };
    const result = validateConfig(config);
    expect(result.ok === false && result.error).toBe("INVALID_FIELD");
  });
});

describe("the ruleset", () => {
  test("accepts the Night 0 ruleset", () => {
    const result = validateEvent({
      session_id: "S-014",
      seq: 1,
      type: "RULES_UPDATE",
      ts: "2026-12-10T23:10:00+06:00",
      received_at: "2026-12-10T23:10:00+06:00",
      rules: {
        version: "R-2",
        default: { decision: "APPROVE", reason: "NONE" },
        rules: [
          {
            id: "R-ATO-03",
            priority: 20,
            enabled: true,
            text: "If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.",
          },
        ],
      },
    });
    expect(result.ok).toBe(true);
  });

  test("rejects a rule without a text", () => {
    const result = validateEvent({
      session_id: "S-014",
      seq: 5,
      type: "RULES_UPDATE",
      ts: "2026-12-10T23:10:00+06:00",
      received_at: "2026-12-10T23:10:00+06:00",
      rules: {
        version: "R-2",
        default: { decision: "APPROVE", reason: "NONE" },
        rules: [{ id: "R-1", priority: 1, enabled: true }],
      },
    });
    expect(result.ok === false && result.error).toBe("INVALID_FIELD");
  });
});

describe("every event type", () => {
  const CUSTOMER = {
    id: "C-113",
    segment: "SALARIED",
    age_band: "26-35",
    account_age_days: 1460,
    last_active_days: 1,
    avg_monthly_out: 30000,
    home_geo: "Rajshahi",
  };

  const CASES: Array<{ type: string; fields: Record<string, unknown> }> = [
    {
      type: "ANALYST_VERDICT",
      fields: { ref_seq: 6, verdict: "FRAUD" },
    },
    {
      type: "BENEFICIARY_ADD",
      fields: {
        customer: CUSTOMER,
        beneficiary: { account_id: "B-1", bank: "DBBL", name: "Ali" },
      },
    },
    {
      type: "BILL_PAY",
      fields: {
        customer: CUSTOMER,
        account_id: "A-113",
        amount: 500,
        biller_category: "UTILITY",
      },
    },
    {
      type: "CARD_TXN",
      fields: {
        customer: CUSTOMER,
        account_id: "A-113",
        amount: 500,
        card_id: "C-1",
        merchant: { id: "M-1", category: "GROCERY", country: "BD" },
        entry_mode: "POS",
      },
    },
    {
      type: "DEVICE_CHANGE",
      fields: { customer: CUSTOMER, old_device_id: "D-0", new_device_id: "D-2" },
    },
    {
      type: "LOGIN",
      fields: { customer: CUSTOMER, device_id: "D-1", geo: "Dhaka", success: true },
    },
    {
      type: "MFS_CASHOUT",
      fields: {
        customer: CUSTOMER,
        account_id: "A-113",
        amount: 5000,
        agent_id: "AG-1",
        geo: "Dhaka",
      },
    },
    {
      type: "PASSWORD_RESET",
      fields: { customer: CUSTOMER, device_id: "D-1", method: "OTP" },
    },
    {
      type: "REMITTANCE_IN",
      fields: {
        customer: CUSTOMER,
        account_id: "A-113",
        amount: 50000,
        source_country: "AE",
      },
    },
    {
      type: "SALARY_CREDIT",
      fields: {
        customer: CUSTOMER,
        account_id: "A-113",
        amount: 80000,
        source: "ACME",
      },
    },
    { type: "SESSION_END", fields: {} },
    { type: "SIM_SWAP", fields: { customer: CUSTOMER } },
  ];

  test("accepts a complete event of each type", () => {
    for (const testCase of CASES) {
      const event = {
        session_id: "S-014",
        seq: 2,
        type: testCase.type,
        ts: "2026-12-10T23:00:00+06:00",
        received_at: "2026-12-10T23:00:01+06:00",
        ...testCase.fields,
      };
      const result = validateEvent(event);
      expect(result.ok === true).toBe(true);
    }
  });
});

describe("the validated event", () => {
  test("carries the parsed fields", () => {
    const parsed = parseBody(JSON.stringify(validTransfer()));
    if (!parsed.ok) {
      throw new Error("the body should parse");
    }
    const result = validateEvent(parsed.value);
    if (!result.ok) {
      throw new Error("the event should be valid");
    }
    const event: NightEvent = result.value;
    expect(event.seq).toBe(6);
    expect(event.type).toBe("TRANSFER");
    expect(event.amount).toBe(15000);
    expect(event.counterparty?.account_id).toBe("X-771");
  });

  test("is a Validated result the session can use", () => {
    const check = (result: Validated<number>): string =>
      result.ok ? "ok" : result.error;
    expect(check({ ok: true, value: 1 })).toBe("ok");
    expect(check({ ok: false, error: "STALE_SEQ" })).toBe("STALE_SEQ");
  });
});
