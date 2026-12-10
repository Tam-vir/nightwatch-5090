/**
 * The features (RL section 2).
 *
 * Every feature is checked against a synthetic history, with the awkward
 * cases in mind: the window's ends, the current event counting or not,
 * missing versus zero, and events that lack the field a feature needs.
 */

import { describe, expect, test } from "bun:test";
import { computeFeature } from "./features";
import { computeBuiltIn } from "./facts";
import { ALL_FEATURES, FEATURE_BY_KEYWORD } from "../lexicon";
import { openAccounts } from "../ledger";
import type { NightEvent, ProcessedEvent, SessionState } from "../types";

/** 2026-12-10T23:20:00+06:00, in epoch milliseconds. */
const NOW = Date.UTC(2026, 11, 10, 17, 20, 0);

const MINUTE = 60_000;

function minutesAgo(minutes: number): number {
  return NOW - minutes * MINUTE;
}

const CUSTOMER = {
  id: "C-113",
  segment: "SALARIED",
  age_band: "26-35",
  account_age_days: 1460,
  last_active_days: 1,
  avg_monthly_out: 30000,
  home_geo: "Rajshahi",
};

/** Build an event with the given fields over the defaults. */
function event(overrides: Partial<NightEvent> = {}): NightEvent {
  return {
    session_id: "S-014",
    seq: 1,
    type: "TRANSFER",
    ts: "2026-12-10T23:20:00+06:00",
    received_at: "2026-12-10T23:20:03+06:00",
    customer: CUSTOMER,
    account_id: "A-113",
    ...overrides,
  } as NightEvent;
}

/** A history entry. */
function entry(seq: number, minutesBefore: number, overrides: Partial<NightEvent>): ProcessedEvent {
  const tsMs = minutesAgo(minutesBefore);
  return {
    seq,
    event: event({ seq, ...overrides }),
    tsMs,
    hour: 23,
    decision: "APPROVE",
  };
}

/** Compute one feature over a history. */
function feature(keyword: string, history: ProcessedEvent[], current: NightEvent = event()) {
  const spec = FEATURE_BY_KEYWORD.get(keyword);
  if (!spec) {
    throw new Error(`no such feature: ${keyword}`);
  }
  return computeFeature(spec, history, current, NOW);
}

function makeState(): SessionState {
  return {
    sessionId: "S-014",
    config: {
      hold_capacity_per_hour: 5,
      gap_timeout_ms: 1500,
      accounts: [{ account_id: "A-113", customer_id: "C-113", balance: 80000 }],
      rules: { version: "R-1", default: { decision: "APPROVE", reason: "NONE" }, rules: [] },
    },
    ruleset: {
      version: "R-1",
      default: { decision: "APPROVE", reason: "NONE" },
      rules: [],
      factsRead: [],
      degraded: false,
    },
    accounts: openAccounts([
      { account_id: "A-113", customer_id: "C-113", balance: 80000 },
    ]),
    holds: new Map(),
    capacity: new Map(),
    fraudsters: new Set(),
    history: [],
    responses: new Map(),
    payloads: new Map(),
    nextSeq: 1,
    ended: false,
    failedSeqs: new Set(),
  };
}

describe("the counts", () => {
  test("count the events of the right type", () => {
    const history = [
      entry(1, 5, { type: "TRANSFER", account_id: "A-113" }),
      entry(2, 6, { type: "MFS_CASHOUT", account_id: "A-113" }),
      entry(3, 7, { type: "LOGIN" }),
    ];
    expect(feature("f.out_cnt_60m", history)).toBe(2);
    expect(feature("f.cashouts_10m", history)).toBe(1);
  });

  test("count only the events of the same key", () => {
    const history = [
      entry(1, 5, { type: "TRANSFER", account_id: "A-113" }),
      entry(2, 6, { type: "TRANSFER", account_id: "A-999" }),
    ];
    expect(feature("f.out_cnt_60m", history)).toBe(1);
  });

  test("count only the events inside the window", () => {
    const history = [
      entry(1, 5, { type: "TRANSFER", account_id: "A-113" }),
      entry(2, 25, { type: "TRANSFER", account_id: "A-113" }),
    ];
    expect(feature("f.out_count_10m", history)).toBe(1);
    expect(feature("f.out_count_30m", history)).toBe(2);
  });

  test("the window's ends are included", () => {
    const history = [
      entry(1, 10, { type: "TRANSFER", account_id: "A-113" }),
      entry(2, 10.001, { type: "TRANSFER", account_id: "A-113" }),
    ];
    expect(feature("f.out_count_10m", history)).toBe(1);
  });

  test("a count with nothing to count is 0, not missing", () => {
    expect(feature("f.out_cnt_60m", [])).toBe(0);
    expect(feature("f.failed_logins_45m", [])).toBe(0);

    const card = event({ type: "CARD_TXN", card_id: "C-1", amount: 100 });
    expect(feature("f.card_30m", [], card)).toBe(0);
  });

  test("the current event does not count, unless the table says so", () => {
    const history = [
      entry(1, 5, { type: "TRANSFER", account_id: "A-113" }),
    ];
    const current = event({ type: "TRANSFER", account_id: "A-113" });
    // f.out_count_10m: "The current event does not count."
    expect(feature("f.out_count_10m", history, current)).toBe(1);
    // f.out_sum_30m_inc: "The current event also counts if it qualifies."
    expect(feature("f.out_sum_30m_inc", history, current)).toBe(0 + 0);
  });

  test("a filter that fails keeps the event out", () => {
    const history = [
      entry(1, 5, { type: "TRANSFER", account_id: "A-113", amount: 5000 }),
      entry(2, 6, { type: "TRANSFER", account_id: "A-113", amount: 15000 }),
    ];
    // f.dev_big_60m counts transfers of 10000 or more on the same device.
    const current = event({ type: "TRANSFER", account_id: "A-113", device_id: "D-1" });
    const withDevice = history.map((e) => ({
      ...e,
      event: { ...e.event, device_id: "D-1" },
    }));
    expect(feature("f.dev_big_60m", withDevice, current)).toBe(1);
  });

  test("an event without the filtered field does not count", () => {
    const history = [
      entry(1, 5, { type: "LOGIN", device_id: "D-1", success: false }),
      entry(2, 6, { type: "LOGIN", device_id: "D-1", success: true }),
    ];
    const current = event({ type: "LOGIN", device_id: "D-1", customer: CUSTOMER });
    // f.dev_fail_30m counts failed logins on the same device.
    expect(feature("f.dev_fail_30m", history, current)).toBe(1);
  });

  test("f.failed_logins_{N}m counts only the failed logins", () => {
    const history = [
      entry(1, 5, { type: "LOGIN", success: false }),
      entry(2, 6, { type: "LOGIN", success: false }),
      entry(3, 7, { type: "LOGIN", success: true }),
    ];
    expect(feature("f.failed_logins_45m", history)).toBe(2);
    expect(feature("f.failed_logins_20m", history)).toBe(2);
    expect(feature("f.failed_logins_60m", history)).toBe(2);
  });

  test("f.failed_25m counts the failed logins of the same customer", () => {
    const history = [
      entry(1, 5, { type: "LOGIN", success: false }),
      entry(2, 6, { type: "LOGIN", success: false }),
      entry(3, 7, { type: "LOGIN", success: false }),
    ];
    expect(feature("f.failed_25m", history)).toBe(3);
  });

  test("f.small_card_10m counts only the small card payments", () => {
    const history = [
      entry(1, 5, { type: "CARD_TXN", card_id: "C-1", amount: 50 }),
      entry(2, 6, { type: "CARD_TXN", card_id: "C-1", amount: 100 }),
      entry(3, 7, { type: "CARD_TXN", card_id: "C-1", amount: 500 }),
    ];
    const current = event({ type: "CARD_TXN", card_id: "C-1", amount: 10 });
    expect(feature("f.small_card_10m", history, current)).toBe(2);
  });
});

describe("the sums", () => {
  test("add the amounts", () => {
    const history = [
      entry(1, 5, { type: "TRANSFER", account_id: "A-113", amount: 1000 }),
      entry(2, 6, { type: "TRANSFER", account_id: "A-113", amount: 2500 }),
    ];
    expect(feature("f.out_sum_30m", history)).toBe(3500);
  });

  test("a sum with nothing to add is 0", () => {
    expect(feature("f.out_sum_30m", [])).toBe(0);
  });

  test("events without an amount are skipped", () => {
    const history = [
      entry(1, 5, { type: "TRANSFER", account_id: "A-113", amount: 1000 }),
      entry(2, 6, { type: "TRANSFER", account_id: "A-113" }),
    ];
    expect(feature("f.out_sum_30m", history)).toBe(1000);
  });

  test("f.out_sum_30m_inc adds the current event", () => {
    const history = [
      entry(1, 5, { type: "TRANSFER", account_id: "A-113", amount: 1000 }),
    ];
    const current = event({ type: "TRANSFER", account_id: "A-113", amount: 2500 });
    expect(feature("f.out_sum_30m_inc", history, current)).toBe(3500);
    expect(feature("f.out_sum_30m", history, current)).toBe(1000);
  });

  test("f.cust_amt_60m sums the transfers and logins of the customer", () => {
    const history = [
      entry(1, 5, { type: "TRANSFER", amount: 1000 }),
      entry(2, 6, { type: "LOGIN", amount: 200 }),
      entry(3, 7, { type: "MFS_CASHOUT", amount: 5000 }),
    ];
    expect(feature("f.cust_amt_60m", history)).toBe(1200);
  });

  test("f.out_new_sum_90m only adds the transfers to new payees", () => {
    const history = [
      entry(1, 5, {
        type: "TRANSFER",
        account_id: "A-113",
        amount: 1000,
        counterparty: { account_id: "X-1", bank: "B", name: "N", first_seen: null },
      }),
      entry(2, 6, {
        type: "TRANSFER",
        account_id: "A-113",
        amount: 5000,
        counterparty: { account_id: "X-2", bank: "B", name: "N", first_seen: "2026-01-01" },
      }),
    ];
    expect(feature("f.out_new_sum_90m", history)).toBe(1000);
  });
});

describe("the maxima", () => {
  test("take the largest amount", () => {
    const history = [
      entry(1, 5, { type: "TRANSFER", account_id: "A-113", amount: 1000 }),
      entry(2, 6, { type: "TRANSFER", account_id: "A-113", amount: 2500 }),
      entry(3, 7, { type: "TRANSFER", account_id: "A-113", amount: 500 }),
    ];
    expect(feature("f.tr_max_60m", history)).toBe(2500);
  });

  test("a maximum with nothing to take is missing, not 0", () => {
    expect(feature("f.tr_max_60m", [])).toBeUndefined();
    expect(feature("f.card_max_30m", [])).toBeUndefined();
    expect(feature("f.cash_max_45m", [])).toBeUndefined();
  });

  test("f.card_max_120m counts the current event", () => {
    const history = [
      entry(1, 5, { type: "CARD_TXN", card_id: "C-1", amount: 1000 }),
    ];
    const current = event({ type: "CARD_TXN", card_id: "C-1", amount: 5000 });
    expect(feature("f.card_max_120m", history, current)).toBe(5000);
    expect(feature("f.card_max_30m", history, current)).toBe(1000);
  });
});

describe("the distinct counts", () => {
  test("count the different values", () => {
    const history = [
      entry(1, 5, { type: "MFS_CASHOUT", account_id: "A-113", agent_id: "AG-1" }),
      entry(2, 6, { type: "MFS_CASHOUT", account_id: "A-113", agent_id: "AG-1" }),
      entry(3, 7, { type: "MFS_CASHOUT", account_id: "A-113", agent_id: "AG-2" }),
    ];
    expect(feature("f.agents_90m", history)).toBe(2);
  });

  test("a distinct count with nothing to count is 0", () => {
    expect(feature("f.agents_90m", [])).toBe(0);
  });

  test("f.agents_90m counts the current event", () => {
    const history = [
      entry(1, 5, { type: "MFS_CASHOUT", account_id: "A-113", agent_id: "AG-1" }),
    ];
    const current = event({
      type: "MFS_CASHOUT",
      account_id: "A-113",
      agent_id: "AG-2",
    });
    expect(feature("f.agents_90m", history, current)).toBe(2);
  });

  test("the senders family counts the senders of the same payee", () => {
    const history = [
      entry(1, 5, {
        type: "TRANSFER",
        account_id: "A-1",
        counterparty: { account_id: "P-1", bank: "B", name: "N", first_seen: null },
      }),
      entry(2, 6, {
        type: "TRANSFER",
        account_id: "A-1",
        counterparty: { account_id: "P-1", bank: "B", name: "N", first_seen: null },
      }),
      entry(3, 7, {
        type: "TRANSFER",
        account_id: "A-2",
        counterparty: { account_id: "P-1", bank: "B", name: "N", first_seen: null },
      }),
      entry(4, 8, {
        type: "TRANSFER",
        account_id: "A-1",
        counterparty: { account_id: "P-2", bank: "B", name: "N", first_seen: null },
      }),
    ];
    const current = event({
      type: "TRANSFER",
      account_id: "A-1",
      counterparty: { account_id: "P-1", bank: "B", name: "N", first_seen: null },
    });

    // Only transfers to P-1 count.
    expect(feature("f.senders_15m", history, current)).toBe(2);
    expect(feature("f.cp_senders_30m", history, current)).toBe(2);
    expect(feature("f.senders_to_cp_60m", history, current)).toBe(2);
    // f.payers_60m does not count the current event.
    expect(feature("f.payers_60m", history, current)).toBe(2);
  });

  test("f.dev_people_60m counts the customers of the same device", () => {
    const history = [
      entry(1, 5, { type: "LOGIN", device_id: "D-1" }),
      entry(2, 6, { type: "LOGIN", device_id: "D-1" }),
      entry(3, 7, { type: "LOGIN", device_id: "D-2" }),
    ];
    const current = event({ type: "LOGIN", device_id: "D-1" });
    expect(feature("f.dev_people_60m", history, current)).toBe(1);
  });

  test("f.devices_60m counts the devices of the same customer", () => {
    const history = [
      entry(1, 5, { type: "LOGIN", device_id: "D-1" }),
      entry(2, 6, { type: "LOGIN", device_id: "D-2" }),
      entry(3, 7, { type: "LOGIN", device_id: "D-1" }),
    ];
    const current = event({ type: "LOGIN", device_id: "D-1" });
    expect(feature("f.devices_60m", history, current)).toBe(2);
  });
});

describe("the latest values", () => {
  test("read the field of the latest event", () => {
    const history = [
      entry(1, 6, { type: "TRANSFER", account_id: "A-113", memo: "first" }),
      entry(2, 5, { type: "TRANSFER", account_id: "A-113", memo: "second" }),
    ];
    expect(feature("f.last_memo", history)).toBe("second");
  });

  test("a latest value with no event is missing", () => {
    expect(feature("f.last_memo", [])).toBeUndefined();
    expect(feature("f.new_device", [])).toBeUndefined();
  });

  test("a latest value whose event has no field is missing", () => {
    const history = [
      entry(1, 5, { type: "TRANSFER", account_id: "A-113" }),
    ];
    expect(feature("f.last_memo", history)).toBeUndefined();
  });

  test("f.last_out_memo also reads the cash-outs", () => {
    const history = [
      entry(1, 6, { type: "TRANSFER", account_id: "A-113", memo: "transfer" }),
      entry(2, 5, { type: "MFS_CASHOUT", account_id: "A-113", memo: "cash" }),
    ];
    expect(feature("f.last_out_memo", history)).toBe("cash");
    expect(feature("f.last_memo", history)).toBe("transfer");
  });

  test("f.new_device reads the new device of the latest change", () => {
    const history = [
      entry(1, 6, { type: "DEVICE_CHANGE", new_device_id: "D-1" }),
      entry(2, 5, { type: "DEVICE_CHANGE", new_device_id: "D-2" }),
    ];
    expect(feature("f.new_device", history)).toBe("D-2");
  });

  test("f.last_reset_method reads the method of the latest reset", () => {
    const history = [
      entry(1, 6, { type: "PASSWORD_RESET", method: "OTP" }),
      entry(2, 5, { type: "PASSWORD_RESET", method: "CALL_CENTER" }),
    ];
    expect(feature("f.last_reset_method", history)).toBe("CALL_CENTER");
  });
});

describe("the minutes since", () => {
  test("count the whole minutes since the latest event", () => {
    const history = [entry(1, 15, { type: "SIM_SWAP" })];
    expect(feature("f.mins_since_sim_swap", history)).toBe(15);
  });

  test("round down", () => {
    const history = [
      {
        seq: 1,
        event: event({ type: "SIM_SWAP" }),
        tsMs: NOW - (90 * MINUTE + 500),
        hour: 23,
        decision: "ACK" as const,
      },
    ];
    expect(feature("f.mins_since_sim_swap", history)).toBe(90);
  });

  test("a minutes-since with no event is missing", () => {
    expect(feature("f.mins_since_sim_swap", [])).toBeUndefined();
    expect(feature("f.mins_since_login", [])).toBeUndefined();
  });

  test("f.mins_since_fail looks at the failed logins only", () => {
    const history = [
      entry(1, 5, { type: "LOGIN", success: false }),
      entry(2, 20, { type: "LOGIN", success: true }),
    ];
    expect(feature("f.mins_since_fail", history)).toBe(5);
    expect(feature("f.mins_since_login", history)).toBe(20);
  });

  test("f.mins_since_out looks at every money-out event", () => {
    const history = [
      entry(1, 5, { type: "TRANSFER", account_id: "A-113", amount: 100 }),
      entry(2, 30, { type: "CARD_TXN", account_id: "A-113", amount: 100 }),
    ];
    expect(feature("f.mins_since_out", history)).toBe(5);
  });

  test("f.mins_since_device_change looks at the device changes", () => {
    const history = [entry(1, 45, { type: "DEVICE_CHANGE", new_device_id: "D-2" })];
    expect(feature("f.mins_since_device_change", history)).toBe(45);
  });

  test("f.mins_since_reset looks at the password resets", () => {
    const history = [entry(1, 10, { type: "PASSWORD_RESET", method: "OTP" })];
    expect(feature("f.mins_since_reset", history)).toBe(10);
  });
});

describe("the built-in facts", () => {
  test("account.balance is what the customer could still spend", () => {
    const state = makeState();
    const current = event({ type: "TRANSFER", account_id: "A-113", amount: 100 });
    expect(computeBuiltIn("account.balance", state, current, NOW, [])).toBe(80000);
  });

  test("account.balance is missing on a money-in event", () => {
    const state = makeState();
    const current = event({ type: "SALARY_CREDIT", account_id: "A-113", amount: 100 });
    expect(computeBuiltIn("account.balance", state, current, NOW, [])).toBeUndefined();
  });

  test("txn.hour is the Dhaka hour", () => {
    const state = makeState();
    const current = event({ type: "TRANSFER", account_id: "A-113", amount: 100 });
    expect(computeBuiltIn("txn.hour", state, current, NOW, [])).toBe(23);
  });

  test("txn.hour is missing on a money-in event", () => {
    const state = makeState();
    const current = event({ type: "SALARY_CREDIT", account_id: "A-113", amount: 100 });
    expect(computeBuiltIn("txn.hour", state, current, NOW, [])).toBeUndefined();
  });

  test("txn.geo_is_home compares geo with the customer's home geo", () => {
    const state = makeState();
    const atHome = event({
      type: "TRANSFER",
      account_id: "A-113",
      amount: 100,
      geo: "Rajshahi",
    });
    const away = event({
      type: "TRANSFER",
      account_id: "A-113",
      amount: 100,
      geo: "Dhaka",
    });
    expect(computeBuiltIn("txn.geo_is_home", state, atHome, NOW, [])).toBe(true);
    expect(computeBuiltIn("txn.geo_is_home", state, away, NOW, [])).toBe(false);
  });

  test("txn.geo_is_home is missing on a card payment", () => {
    const state = makeState();
    const current = event({ type: "CARD_TXN", account_id: "A-113", amount: 100 });
    expect(computeBuiltIn("txn.geo_is_home", state, current, NOW, [])).toBeUndefined();
  });

  test("txn.amount_pct_of_monthly_avg floors the percentage", () => {
    const state = makeState();
    const current = event({ type: "TRANSFER", account_id: "A-113", amount: 15000 });
    // 15000 x 100 / 30000 = 50
    expect(computeBuiltIn("txn.amount_pct_of_monthly_avg", state, current, NOW, [])).toBe(50);
  });

  test("txn.amount_pct_of_monthly_avg divides by at least 1", () => {
    const state = makeState();
    const current = event({
      type: "TRANSFER",
      account_id: "A-113",
      amount: 15,
      customer: { ...CUSTOMER, avg_monthly_out: 0 },
    });
    expect(computeBuiltIn("txn.amount_pct_of_monthly_avg", state, current, NOW, [])).toBe(1500);
  });

  test("counterparty.is_new is first_seen being null", () => {
    const state = makeState();
    const newPayee = event({
      type: "TRANSFER",
      account_id: "A-113",
      amount: 100,
      counterparty: { account_id: "X-1", bank: "B", name: "N", first_seen: null },
    });
    const knownPayee = event({
      type: "TRANSFER",
      account_id: "A-113",
      amount: 100,
      counterparty: { account_id: "X-1", bank: "B", name: "N", first_seen: "2026-01-01" },
    });
    expect(computeBuiltIn("counterparty.is_new", state, newPayee, NOW, [])).toBe(true);
    expect(computeBuiltIn("counterparty.is_new", state, knownPayee, NOW, [])).toBe(false);
  });

  test("counterparty.is_new is missing on a card payment", () => {
    const state = makeState();
    const current = event({ type: "CARD_TXN", account_id: "A-113", amount: 100 });
    expect(computeBuiltIn("counterparty.is_new", state, current, NOW, [])).toBeUndefined();
  });

  test("counterparty.first_seen_days counts days on the Dhaka calendar", () => {
    const state = makeState();
    const current = event({
      type: "TRANSFER",
      account_id: "A-113",
      amount: 100,
      counterparty: { account_id: "X-1", bank: "B", name: "N", first_seen: "2026-12-01" },
    });
    expect(computeBuiltIn("counterparty.first_seen_days", state, current, NOW, [])).toBe(9);
  });

  test("counterparty.first_seen_days is missing when first_seen is null", () => {
    const state = makeState();
    const current = event({
      type: "TRANSFER",
      account_id: "A-113",
      amount: 100,
      counterparty: { account_id: "X-1", bank: "B", name: "N", first_seen: null },
    });
    expect(computeBuiltIn("counterparty.first_seen_days", state, current, NOW, [])).toBeUndefined();
  });

  test("counterparty.confirmed_fraud reads the fraudsters of the night", () => {
    const state = makeState();
    state.fraudsters.add("X-771");
    const current = event({
      type: "TRANSFER",
      account_id: "A-113",
      amount: 100,
      counterparty: { account_id: "X-771", bank: "B", name: "N", first_seen: null },
    });
    expect(computeBuiltIn("counterparty.confirmed_fraud", state, current, NOW, [])).toBe(true);
  });

  test("counterparty.mins_since_beneficiary_add looks for the beneficiary add", () => {
    const state = makeState();
    const history = [
      {
        seq: 1,
        event: event({
          type: "BENEFICIARY_ADD",
          beneficiary: { account_id: "X-771", bank: "B", name: "N" },
        }),
        tsMs: NOW - 30 * MINUTE,
        hour: 22,
        decision: "ACK" as const,
      },
    ];
    const current = event({
      type: "TRANSFER",
      account_id: "A-113",
      amount: 100,
      counterparty: { account_id: "X-771", bank: "B", name: "N", first_seen: null },
    });
    expect(computeBuiltIn("counterparty.mins_since_beneficiary_add", state, current, NOW, history)).toBe(
      30,
    );
  });

  test("counterparty.mins_since_beneficiary_add is missing when never added", () => {
    const state = makeState();
    const current = event({
      type: "TRANSFER",
      account_id: "A-113",
      amount: 100,
      counterparty: { account_id: "X-771", bank: "B", name: "N", first_seen: null },
    });
    expect(computeBuiltIn("counterparty.mins_since_beneficiary_add", state, current, NOW, [])).toBeUndefined();
  });
});

describe("the whole table", () => {
  test("every feature has a spec and a keyword", () => {
    for (const spec of ALL_FEATURES) {
      expect(spec.keyword.startsWith("f.")).toBe(true);
      expect(FEATURE_BY_KEYWORD.get(spec.keyword)).toBe(spec);
    }
  });

  test("no two features share a keyword", () => {
    const keywords = ALL_FEATURES.map((spec) => spec.keyword);
    expect(new Set(keywords).size).toBe(keywords.length);
  });

  test("every feature computes without throwing on an empty history", () => {
    // The current event carries every key the table can ask about, so the
    // features are missing only where the table says they are. The features
    // that count the current event see it, so they count it.
    const current = event({
      type: "TRANSFER",
      account_id: "A-113",
      card_id: "C-1",
      device_id: "D-1",
      agent_id: "AG-1",
      amount: 100,
      counterparty: { account_id: "P-1", bank: "B", name: "N", first_seen: null },
    });

    for (const spec of ALL_FEATURES) {
      const value = computeFeature(spec, [], current, NOW);
      const countsCurrent = spec.includeCurrent && spec.eventTypes.includes("TRANSFER");

      if (spec.missingIfNone) {
        // A maximum, a latest value and a "minutes since" are missing when
        // there is nothing to measure.
        expect(value === undefined || value === 100).toBe(true);
        continue;
      }

      if (countsCurrent) {
        // The current event counts: 1 for a count or a distinct count, and
        // its own amount for a sum.
        expect(value === 1 || value === 100).toBe(true);
        continue;
      }

      // A count, a sum or a distinct count is 0.
      expect(value).toBe(0);
    }
  });

  test("a feature is missing when the current event has no value at the key", () => {
    // "If the current event has no value there, the feature is missing."
    const current = event({ type: "CARD_TXN", amount: 100 });
    delete current.card_id;

    expect(computeFeature(FEATURE_BY_KEYWORD.get("f.card_30m")!, [], current, NOW)).toBeUndefined();
    expect(computeFeature(FEATURE_BY_KEYWORD.get("f.out_cnt_60m")!, [], current, NOW)).toBe(0);
  });
});
