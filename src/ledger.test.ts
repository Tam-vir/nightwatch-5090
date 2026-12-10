/**
 * The bank's money (PS section 10).
 */

import { describe, expect, test } from "bun:test";
import {
  balanceOf,
  capture,
  credit,
  debit,
  freeze,
  isFraudster,
  isFrozen,
  markFraudster,
  openAccounts,
  release,
  remainingCapacity,
  reserve,
  takeCapacity,
} from "./ledger";
import type { HoldRecord, SessionState } from "./types";

/** 2026-12-10T23:20:00+06:00, in epoch milliseconds. */
const HOUR_23 = Date.UTC(2026, 11, 10, 17, 20, 0);
/** 2026-12-11T00:05:00+06:00 - the next Dhaka hour. */
const HOUR_00 = Date.UTC(2026, 11, 10, 18, 5, 0);

function makeState(overrides: Partial<SessionState> = {}): SessionState {
  const accounts = openAccounts([
    { account_id: "A-113", customer_id: "C-113", balance: 80000 },
    { account_id: "A-200", customer_id: "C-200", balance: 5000 },
  ]);

  const state: SessionState = {
    sessionId: "S-014",
    config: {
      hold_capacity_per_hour: 2,
      gap_timeout_ms: 1500,
      accounts: [
        { account_id: "A-113", customer_id: "C-113", balance: 80000 },
        { account_id: "A-200", customer_id: "C-200", balance: 5000 },
      ],
      rules: { version: "R-1", default: { decision: "APPROVE", reason: "NONE" }, rules: [] },
    },
    ruleset: {
      version: "R-1",
      default: { decision: "APPROVE", reason: "NONE" },
      rules: [],
      factsRead: [],
      degraded: false,
    },
    accounts,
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

  return { ...state, ...overrides };
}

function hold(seq: number, overrides: Partial<HoldRecord> = {}): HoldRecord {
  return {
    seq,
    accountId: "A-113",
    amount: 15000,
    status: "open",
    ...overrides,
  };
}

describe("money in", () => {
  test("credits the account", () => {
    const state = makeState();
    credit(state, "A-113", 80000);
    expect(balanceOf(state, "A-113")).toBe(160000);
  });

  test("credits even into a frozen account", () => {
    const state = makeState();
    freeze(state, "A-113");
    credit(state, "A-113", 5000);
    expect(balanceOf(state, "A-113")).toBe(85000);
  });

  test("ignores an unknown account", () => {
    const state = makeState();
    credit(state, "A-999", 5000);
    expect(balanceOf(state, "A-999")).toBeUndefined();
  });
});

describe("money out", () => {
  test("an approved debit takes the amount away", () => {
    const state = makeState();
    debit(state, "A-113", 15000);
    expect(balanceOf(state, "A-113")).toBe(65000);
  });

  test("a hold reserves the amount", () => {
    const state = makeState();
    reserve(state, hold(6));
    expect(balanceOf(state, "A-113")).toBe(65000);
    expect(state.holds.get(6)?.status).toBe("open");
  });

  test("a released hold gives the amount back", () => {
    const state = makeState();
    reserve(state, hold(6));
    release(state, 6);
    expect(balanceOf(state, "A-113")).toBe(80000);
    expect(state.holds.get(6)?.status).toBe("released");
  });

  test("a captured hold keeps the amount away", () => {
    const state = makeState();
    reserve(state, hold(6));
    capture(state, 6);
    expect(balanceOf(state, "A-113")).toBe(65000);
    expect(state.holds.get(6)?.status).toBe("captured");
  });

  test("a captured INTERNAL transfer credits the receiver", () => {
    const state = makeState();
    reserve(
      state,
      hold(6, { rail: "INTERNAL", counterpartyAccountId: "A-200", amount: 5000 }),
    );
    capture(state, 6);
    expect(balanceOf(state, "A-113")).toBe(75000);
    expect(balanceOf(state, "A-200")).toBe(10000);
  });

  test("a held INTERNAL transfer credits nobody until the analyst says LEGIT", () => {
    const state = makeState();
    reserve(
      state,
      hold(6, { rail: "INTERNAL", counterpartyAccountId: "A-200", amount: 5000 }),
    );
    expect(balanceOf(state, "A-200")).toBe(5000);
    release(state, 6);
    expect(balanceOf(state, "A-200")).toBe(5000);
  });

  test("releasing twice changes nothing the second time", () => {
    const state = makeState();
    reserve(state, hold(6));
    release(state, 6);
    release(state, 6);
    expect(balanceOf(state, "A-113")).toBe(80000);
  });

  test("capturing a released hold changes nothing", () => {
    const state = makeState();
    reserve(state, hold(6));
    release(state, 6);
    capture(state, 6);
    expect(balanceOf(state, "A-113")).toBe(80000);
    expect(state.holds.get(6)?.status).toBe("released");
  });

  test("a verdict for a hold that was never taken changes nothing", () => {
    const state = makeState();
    release(state, 99);
    capture(state, 99);
    expect(balanceOf(state, "A-113")).toBe(80000);
  });
});

describe("analyst capacity", () => {
  test("starts at the configured capacity", () => {
    const state = makeState();
    expect(remainingCapacity(state, HOUR_23)).toBe(2);
  });

  test("a hold takes one unit of the hour's capacity", () => {
    const state = makeState();
    takeCapacity(state, HOUR_23);
    expect(remainingCapacity(state, HOUR_23)).toBe(1);
  });

  test("the hours have their own capacity", () => {
    const state = makeState();
    takeCapacity(state, HOUR_23);
    takeCapacity(state, HOUR_23);
    expect(remainingCapacity(state, HOUR_23)).toBe(0);
    expect(remainingCapacity(state, HOUR_00)).toBe(2);
  });

  test("capacity never comes back when a hold is resolved", () => {
    const state = makeState();
    reserve(state, hold(6));
    takeCapacity(state, HOUR_23);
    release(state, 6);
    expect(remainingCapacity(state, HOUR_23)).toBe(1);
  });

  test("the hour is the Dhaka hour of the event", () => {
    const state = makeState();
    // 2026-12-11T00:30:00+06:00 is still the 23rd in UTC.
    const halfPastMidnight = Date.UTC(2026, 11, 10, 18, 30, 0);
    takeCapacity(state, halfPastMidnight);
    expect(remainingCapacity(state, halfPastMidnight)).toBe(1);
    expect(remainingCapacity(state, HOUR_23)).toBe(2);
  });
});

describe("FREEZE", () => {
  test("freezes an account", () => {
    const state = makeState();
    expect(isFrozen(state, "A-113")).toBe(false);
    freeze(state, "A-113");
    expect(isFrozen(state, "A-113")).toBe(true);
  });

  test("cannot be undone", () => {
    const state = makeState();
    freeze(state, "A-113");
    freeze(state, "A-113");
    expect(isFrozen(state, "A-113")).toBe(true);
  });

  test("an unknown account is not frozen", () => {
    const state = makeState();
    expect(isFrozen(state, "A-999")).toBe(false);
  });
});

describe("the fraudsters", () => {
  test("a confirmed payee is remembered", () => {
    const state = makeState();
    expect(isFraudster(state, "X-771")).toBe(false);
    markFraudster(state, "X-771");
    expect(isFraudster(state, "X-771")).toBe(true);
  });

  test("marking twice changes nothing more", () => {
    const state = makeState();
    markFraudster(state, "X-771");
    markFraudster(state, "X-771");
    expect(state.fraudsters.size).toBe(1);
  });
});
