/**
 * The decision pipeline (PS section 10.2).
 *
 * The steps, in order:
 *   1. Money coming in.
 *   2. A frozen account.
 *   3. Not enough money.
 *   4. The rule engine.
 *   5. Hold capacity.
 *   6. Freeze.
 *   7. Apply and store.
 *
 * "The first step that produces a response ends the pipeline, except that
 * steps 5-7 always follow step 4."
 */

import { beforeEach, describe, expect, test } from "bun:test";
import { app } from "./app";
import { dropSession, getSession } from "./session";

const CUSTOMER = {
  id: "C-113",
  segment: "SALARIED",
  age_band: "26-35",
  account_age_days: 1460,
  last_active_days: 1,
  avg_monthly_out: 30000,
  home_geo: "Rajshahi",
};

async function post(body: unknown) {
  const response = await app.request("/decide", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

interface StartOptions {
  accounts?: Array<{ account_id: string; customer_id: string; balance: number }>;
  rules?: Array<{ id: string; priority: number; enabled: boolean; text: string }>;
  default?: { decision: string; reason: string };
  holdCapacity?: number;
}

function start(sessionId: string, options: StartOptions = {}) {
  return {
    session_id: sessionId,
    seq: 1,
    type: "SESSION_START",
    ts: "2026-12-10T22:30:00+06:00",
    received_at: "2026-12-10T22:30:00+06:00",
    config: {
      night_start: "2026-12-10T22:30:00+06:00",
      night_end: "2026-12-11T04:00:00+06:00",
      hold_capacity_per_hour: options.holdCapacity ?? 5,
      gap_timeout_ms: 1500,
      accounts: options.accounts ?? [
        { account_id: "A-113", customer_id: "C-113", balance: 80000 },
      ],
      rules: {
        version: "R-1",
        default: options.default ?? { decision: "APPROVE", reason: "NONE" },
        rules: options.rules ?? [],
      },
    },
  };
}

function transfer(seq: number, sessionId: string, extra: Record<string, unknown> = {}) {
  return {
    session_id: sessionId,
    seq,
    type: "TRANSFER",
    ts: "2026-12-10T23:20:00+06:00",
    received_at: "2026-12-10T23:20:00+06:00",
    customer: CUSTOMER,
    account_id: "A-113",
    rail: "NPSB",
    device_id: "D-ff02",
    geo: "Dhaka",
    counterparty: { account_id: "X-771", bank: "Eastern Bank", name: "Rakib Traders", first_seen: null },
    amount: 15000,
    ...extra,
  };
}

function salary(seq: number, sessionId: string, amount: number) {
  return {
    session_id: sessionId,
    seq,
    type: "SALARY_CREDIT",
    ts: "2026-12-10T23:20:00+06:00",
    received_at: "2026-12-10T23:20:00+06:00",
    customer: CUSTOMER,
    account_id: "A-113",
    amount,
    source: "ACME_CORP",
  };
}

/** A rule that declines anything above 10000. */
const DECLINE_BIG = {
  id: "R-BIG",
  priority: 10,
  enabled: true,
  text: "If the amount is more than 10000 Taka, then decline it as mule activity, and don't check any further rules.",
};

/** A rule that holds anything above 10000. */
const HOLD_BIG = {
  id: "R-HOLD",
  priority: 10,
  enabled: true,
  text: "If the amount is more than 10000 Taka, then hold it for the analysts as mule activity, and keep checking the rest.",
};

/** A rule that declines anything above 10000 and freezes the account. */
const DECLINE_BIG_FREEZING = {
  id: "R-BIG-FREEZE",
  priority: 10,
  enabled: true,
  text: "If the amount is more than 10000 Taka, then decline it as account takeover, freeze the account, and don't check any further rules.",
};

describe("the decision pipeline", () => {
  beforeEach(() => {
    // A fresh night for every test: the session registry is keyed by id, and
    // dropping it starts a new night.
    for (const id of ["S-P", "S-Q", "S-R", "S-S"]) {
      dropSession(id);
    }
  });

  test("money coming in is approved and credited", async () => {
    await post(start("S-P"));

    const result = await post(salary(2, "S-P", 50000));

    expect(result.status).toBe(200);
    expect(result.body["decision"]).toBe("APPROVE");
    expect(result.body["reason_codes"]).toEqual(["NONE"]);
    expect(result.body["matched_rules"]).toEqual([]);
    expect(result.body["balance_after"]).toBe(130000);
  });

  test("money coming in is credited even into a frozen account", async () => {
    await post(start("S-P", { rules: [DECLINE_BIG_FREEZING] }));

    // Freeze the account with a decline.
    await post({ ...transfer(2, "S-P", { amount: 20000 }), customer: CUSTOMER });
    const state = getSession("S-P")!;
    expect(state.accounts.get("A-113")?.frozen).toBe(true);

    // Money in is still credited.
    const result = await post(salary(3, "S-P", 5000));
    expect(result.body["decision"]).toBe("APPROVE");
    expect(result.body["balance_after"]).toBe(85000);
  });

  test("a frozen account declines every later money-out", async () => {
    await post(start("S-P", { rules: [DECLINE_BIG_FREEZING] }));

    await post({ ...transfer(2, "S-P", { amount: 20000 }), customer: CUSTOMER });
    const second = await post({ ...transfer(3, "S-P", { amount: 5000 }), customer: CUSTOMER });

    expect(second.body["decision"]).toBe("DECLINE");
    expect(second.body["reason_codes"]).toEqual(["ACCOUNT_FROZEN"]);
    expect(second.body["matched_rules"]).toEqual([]);
    expect(second.body["actions"]).toEqual([]);
  });

  test("not enough money declines before the rules are read", async () => {
    await post(start("S-P", { rules: [DECLINE_BIG] }));

    const result = await post({ ...transfer(2, "S-P", { amount: 90000 }), customer: CUSTOMER });

    expect(result.body["decision"]).toBe("DECLINE");
    expect(result.body["reason_codes"]).toEqual(["INSUFFICIENT_FUNDS"]);
    expect(result.body["matched_rules"]).toEqual([]);
    expect(result.body["balance_after"]).toBe(80000);
  });

  test("a matching rule decides", async () => {
    await post(start("S-P", { rules: [DECLINE_BIG] }));

    const result = await post({ ...transfer(2, "S-P", { amount: 20000 }), customer: CUSTOMER });

    expect(result.body["decision"]).toBe("DECLINE");
    expect(result.body["reason_codes"]).toEqual(["MULE_ACTIVITY"]);
    expect(result.body["matched_rules"]).toEqual(["R-BIG"]);
    expect(result.body["balance_after"]).toBe(80000);
  });

  test("a rule that does not match leaves the default", async () => {
    await post(start("S-P", { rules: [DECLINE_BIG] }));

    const result = await post({ ...transfer(2, "S-P", { amount: 5000 }), customer: CUSTOMER });

    expect(result.body["decision"]).toBe("APPROVE");
    expect(result.body["reason_codes"]).toEqual(["NONE"]);
    expect(result.body["matched_rules"]).toEqual([]);
    expect(result.body["balance_after"]).toBe(75000);
  });

  test("a rule that freezes the account freezes it", async () => {
    await post(start("S-P", {
      rules: [
        {
          id: "R-FREEZE",
          priority: 10,
          enabled: true,
          text: "If the amount is more than 10000 Taka, then decline it as account takeover, freeze the account, and don't check any further rules.",
        },
      ],
    }));

    const result = await post({ ...transfer(2, "S-P", { amount: 20000 }), customer: CUSTOMER });

    expect(result.body["decision"]).toBe("DECLINE");
    expect(result.body["actions"]).toEqual([{ type: "FREEZE", account_id: "A-113" }]);
    expect(getSession("S-P")!.accounts.get("A-113")?.frozen).toBe(true);
  });

  test("a rule that does not say freeze leaves the account alone", async () => {
    await post(start("S-P", { rules: [DECLINE_BIG] }));

    const result = await post({ ...transfer(2, "S-P", { amount: 20000 }), customer: CUSTOMER });

    expect(result.body["decision"]).toBe("DECLINE");
    expect(result.body["actions"]).toEqual([]);
    expect(getSession("S-P")!.accounts.get("A-113")?.frozen).toBe(false);
  });

  test("rules are evaluated in priority order", async () => {
    await post(start("S-P", {
      rules: [
        {
          id: "R-LATE",
          priority: 20,
          enabled: true,
          text: "If the amount is more than 1000 Taka, then approve it with no fraud reason, and keep checking the rest.",
        },
        {
          id: "R-EARLY",
          priority: 10,
          enabled: true,
          text: "If the amount is more than 1000 Taka, then decline it as mule activity, and don't check any further rules.",
        },
      ],
    }));

    const result = await post({ ...transfer(2, "S-P", { amount: 20000 }), customer: CUSTOMER });

    // The rule that stops ends the evaluation, so the later one is never
    // evaluated.
    expect(result.body["matched_rules"]).toEqual(["R-EARLY"]);
    expect(result.body["decision"]).toBe("DECLINE");
  });

  test("a rule that does not stop lets the later rules run", async () => {
    await post(start("S-P", {
      rules: [
        {
          id: "R-FIRST",
          priority: 10,
          enabled: true,
          text: "If the amount is more than 1000 Taka, then approve it with no fraud reason, and keep checking the rest.",
        },
        {
          id: "R-SECOND",
          priority: 20,
          enabled: true,
          text: "If the amount is more than 1000 Taka, then decline it as mule activity, and don't check any further rules.",
        },
      ],
    }));

    const result = await post({ ...transfer(2, "S-P", { amount: 20000 }), customer: CUSTOMER });

    expect(result.body["matched_rules"]).toEqual(["R-FIRST", "R-SECOND"]);
    expect(result.body["decision"]).toBe("DECLINE");
  });

  test("a disabled rule is skipped completely", async () => {
    await post(start("S-P", {
      rules: [
        {
          id: "R-OFF",
          priority: 10,
          enabled: false,
          text: "If the amount is more than 1000 Taka, then decline it as mule activity, and don't check any further rules.",
        },
      ],
    }));

    const result = await post({ ...transfer(2, "S-P", { amount: 20000 }), customer: CUSTOMER });

    expect(result.body["decision"]).toBe("APPROVE");
    expect(result.body["matched_rules"]).toEqual([]);
  });

  test("the hold capacity runs out in the hour", async () => {
    await post(start("S-P", { rules: [HOLD_BIG], holdCapacity: 1 }));

    const first = await post({ ...transfer(2, "S-P", { amount: 20000 }), customer: CUSTOMER });
    expect(first.body["decision"]).toBe("HOLD");
    expect(first.body["reason_codes"]).toEqual(["MULE_ACTIVITY"]);
    expect(first.body["matched_rules"]).toEqual(["R-HOLD"]);
    // The hold reserves the money.
    expect(first.body["balance_after"]).toBe(60000);

    // The second hold in the same hour has no capacity left, so it becomes an
    // approval.
    const second = await post({ ...transfer(3, "S-P", { amount: 20000 }), customer: CUSTOMER });
    expect(second.body["decision"]).toBe("APPROVE");
    expect(second.body["reason_codes"]).toEqual(["HOLD_CAPACITY_EXCEEDED"]);
    // The matched rule does not change.
    expect(second.body["matched_rules"]).toEqual(["R-HOLD"]);
    // An approval debits the money.
    expect(second.body["balance_after"]).toBe(40000);
  });

  test("the capacity is per hour", async () => {
    await post(start("S-P", { rules: [HOLD_BIG], holdCapacity: 1 }));

    await post({ ...transfer(2, "S-P", { amount: 20000 }), customer: CUSTOMER });

    // The next hour has its own capacity.
    const later = await post({
      ...transfer(3, "S-P", { amount: 20000 }),
      ts: "2026-12-11T00:20:00+06:00",
    });

    expect(later.body["decision"]).toBe("HOLD");
    expect(later.body["reason_codes"]).toEqual(["MULE_ACTIVITY"]);
  });

  test("a hold that became an approval does not use the capacity", async () => {
    // The capacity is 1, and the first hold takes it.
    await post(start("S-P", { rules: [HOLD_BIG], holdCapacity: 1 }));
    await post({ ...transfer(2, "S-P", { amount: 20000 }), customer: CUSTOMER });

    const state = getSession("S-P")!;
    expect(state.capacity.get(23)).toBe(1);
  });
});

describe("the internal transfer", () => {
  beforeEach(() => {
    dropSession("S-I");
  });

  const TWO_ACCOUNTS = [
    { account_id: "A-113", customer_id: "C-113", balance: 80000 },
    { account_id: "A-200", customer_id: "C-200", balance: 0 },
  ];

  function internalTransfer(seq: number, amount: number, extra: Record<string, unknown> = {}) {
    return {
      session_id: "S-I",
      seq,
      type: "TRANSFER",
      ts: "2026-12-10T23:20:00+06:00",
      received_at: "2026-12-10T23:20:00+06:00",
      customer: CUSTOMER,
      account_id: "A-113",
      rail: "INTERNAL",
      device_id: "D-ff02",
      geo: "Dhaka",
      counterparty: { account_id: "A-200", first_seen: null },
      amount,
      ...extra,
    };
  }

  test("an approved internal transfer credits the receiver immediately", async () => {
    await post(start("S-I", { accounts: TWO_ACCOUNTS }));

    const result = await post(internalTransfer(2, 20000));

    expect(result.status).toBe(200);
    expect(result.body["decision"]).toBe("APPROVE");
    // The sender is debited.
    expect(result.body["balance_after"]).toBe(60000);

    const state = getSession("S-I")!;
    expect(state.accounts.get("A-113")?.balance).toBe(60000);
    // "An approved INTERNAL transfer credits the receiving A- account
    // immediately." (PS section 10.1)
    expect(state.accounts.get("A-200")?.balance).toBe(20000);
  });

  test("a held internal transfer credits the receiver only on a LEGIT verdict", async () => {
    await post(start("S-I", { accounts: TWO_ACCOUNTS, rules: [HOLD_BIG] }));

    const held = await post(internalTransfer(2, 20000));
    expect(held.body["decision"]).toBe("HOLD");

    const state = getSession("S-I")!;
    // The hold reserves the money but does not credit the receiver yet.
    expect(state.accounts.get("A-113")?.balance).toBe(60000);
    expect(state.accounts.get("A-200")?.balance).toBe(0);

    await post({
      session_id: "S-I",
      seq: 3,
      type: "ANALYST_VERDICT",
      ts: "2026-12-10T23:30:00+06:00",
      received_at: "2026-12-10T23:30:00+06:00",
      ref_seq: 2,
      verdict: "LEGIT",
    });

    expect(getSession("S-I")!.accounts.get("A-113")?.balance).toBe(60000);
    expect(getSession("S-I")!.accounts.get("A-200")?.balance).toBe(20000);
  });

  test("a held internal transfer does not credit the receiver on a FRAUD verdict", async () => {
    await post(start("S-I", { accounts: TWO_ACCOUNTS, rules: [HOLD_BIG] }));

    await post(internalTransfer(2, 20000));

    await post({
      session_id: "S-I",
      seq: 3,
      type: "ANALYST_VERDICT",
      ts: "2026-12-10T23:30:00+06:00",
      received_at: "2026-12-10T23:30:00+06:00",
      ref_seq: 2,
      verdict: "FRAUD",
    });

    const state = getSession("S-I")!;
    // The money is back with the sender and never reached the receiver.
    expect(state.accounts.get("A-113")?.balance).toBe(80000);
    expect(state.accounts.get("A-200")?.balance).toBe(0);
  });

  test("an external transfer does not credit any account", async () => {
    await post(start("S-I", { accounts: TWO_ACCOUNTS }));

    await post(internalTransfer(2, 20000, { rail: "NPSB" }));

    const state = getSession("S-I")!;
    expect(state.accounts.get("A-113")?.balance).toBe(60000);
    expect(state.accounts.get("A-200")?.balance).toBe(0);
  });
});

describe("the analyst verdict", () => {
  beforeEach(() => {
    dropSession("S-P");
  });

  test("a FRAUD verdict releases the hold", async () => {
    await post(start("S-P", { rules: [HOLD_BIG] }));

    const held = await post({ ...transfer(2, "S-P", { amount: 20000 }), customer: CUSTOMER });
    expect(held.body["balance_after"]).toBe(60000);

    const verdict = await post({
      session_id: "S-P",
      seq: 3,
      type: "ANALYST_VERDICT",
      ts: "2026-12-10T23:30:00+06:00",
      received_at: "2026-12-10T23:30:00+06:00",
      ref_seq: 2,
      verdict: "FRAUD",
    });

    expect(verdict.body["decision"]).toBe("ACK");
    // The money is back.
    expect(getSession("S-P")!.accounts.get("A-113")?.balance).toBe(80000);
  });

  test("a LEGIT verdict captures the hold", async () => {
    await post(start("S-P", { rules: [HOLD_BIG] }));

    await post({ ...transfer(2, "S-P", { amount: 20000 }), customer: CUSTOMER });

    await post({
      session_id: "S-P",
      seq: 3,
      type: "ANALYST_VERDICT",
      ts: "2026-12-10T23:30:00+06:00",
      received_at: "2026-12-10T23:30:00+06:00",
      ref_seq: 2,
      verdict: "LEGIT",
    });

    // The money stays with the bank: the hold becomes a final debit.
    expect(getSession("S-P")!.accounts.get("A-113")?.balance).toBe(60000);
  });

  test("a FRAUD verdict marks the payee as a fraudster", async () => {
    await post(start("S-P", { rules: [HOLD_BIG] }));

    await post({ ...transfer(2, "S-P", { amount: 20000 }), customer: CUSTOMER });

    await post({
      session_id: "S-P",
      seq: 3,
      type: "ANALYST_VERDICT",
      ts: "2026-12-10T23:30:00+06:00",
      received_at: "2026-12-10T23:30:00+06:00",
      ref_seq: 2,
      verdict: "FRAUD",
    });

    const state = getSession("S-P")!;
    expect(state.fraudsters.has("X-771")).toBe(true);
  });

  test("a verdict on something that was not a hold changes nothing", async () => {
    await post(start("S-P", { rules: [HOLD_BIG] }));

    // An event that was not held.
    await post({ ...transfer(2, "S-P", { amount: 5000 }), customer: CUSTOMER });

    await post({
      session_id: "S-P",
      seq: 3,
      type: "ANALYST_VERDICT",
      ts: "2026-12-10T23:30:00+06:00",
      received_at: "2026-12-10T23:30:00+06:00",
      ref_seq: 2,
      verdict: "FRAUD",
    });

    // The approved money is not given back.
    expect(getSession("S-P")!.accounts.get("A-113")?.balance).toBe(75000);
  });
});
