/**
 * The session state machine: the night, its order, and its errors.
 *
 * The things that are easy to get wrong, all from PS section 8.4:
 *   - The order of the checks: UNKNOWN_SESSION, UNKNOWN_ACCOUNT,
 *     PAYLOAD_MISMATCH, STALE_SEQ.
 *   - A 400 or 409 changes no state, is not stored, and does not take the
 *     seq's turn. A 422 is stored and does take its turn.
 *   - A duplicate is answered with the very response it was given the first
 *     time, even if the rules have changed since.
 */

import { beforeEach, describe, expect, test } from "bun:test";
import { app } from "./app";
import { dropSession, getSession } from "./session";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const CUSTOMER = {
  id: "C-113",
  segment: "SALARIED",
  age_band: "26-35",
  account_age_days: 1460,
  last_active_days: 1,
  avg_monthly_out: 30000,
  home_geo: "Rajshahi",
};

const RULES = {
  version: "R-1",
  default: { decision: "APPROVE", reason: "NONE" },
  rules: [] as unknown[],
};

function start(sessionId: string, overrides: Record<string, unknown> = {}) {
  return {
    session_id: sessionId,
    seq: 1,
    type: "SESSION_START",
    ts: "2026-12-10T22:30:00+06:00",
    received_at: "2026-12-10T22:30:00+06:00",
    config: {
      night_start: "2026-12-10T22:30:00+06:00",
      night_end: "2026-12-11T04:00:00+06:00",
      hold_capacity_per_hour: 5,
      gap_timeout_ms: 1500,
      accounts: [{ account_id: "A-113", customer_id: "C-113", balance: 80000 }],
      rules: RULES,
    },
    ...overrides,
  };
}

async function post(body: unknown) {
  const response = await app.request("/decide", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

function login(seq: number, sessionId = "S-T", ts = "2026-12-10T22:40:00+06:00") {
  return {
    session_id: sessionId,
    seq,
    type: "LOGIN",
    ts,
    received_at: ts,
    customer: CUSTOMER,
    device_id: "D-ff02",
    geo: "Dhaka",
    success: false,
  };
}

function transfer(seq: number, sessionId = "S-T", amount = 15000) {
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
    amount,
    memo: "invest bonus",
  };
}

// ---------------------------------------------------------------------------
// The checks of PS section 8.4
// ---------------------------------------------------------------------------

describe("the checks that need the night", () => {
  beforeEach(() => {
    dropSession("S-T");
  });

  test("an event with no session is UNKNOWN_SESSION", async () => {
    const result = await post(login(1, "S-NEVER"));

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "UNKNOWN_SESSION" });
  });

  test("a money event on an unknown account is UNKNOWN_ACCOUNT", async () => {
    await post(start("S-T"));

    const result = await post({ ...transfer(2), account_id: "A-999" });

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "UNKNOWN_ACCOUNT" });
  });

  test("an INTERNAL transfer to an unknown account is UNKNOWN_ACCOUNT", async () => {
    await post(start("S-T"));

    const result = await post({
      ...transfer(2),
      rail: "INTERNAL",
      counterparty: { account_id: "X-999", first_seen: null },
    });

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "UNKNOWN_ACCOUNT" });
  });

  test("an INTERNAL transfer to a known account is fine", async () => {
    await post(start("S-T"));

    const result = await post({
      ...transfer(2),
      rail: "INTERNAL",
      counterparty: { account_id: "A-113", first_seen: null },
    });

    expect(result.status).toBe(200);
  });

  test("the same seq with a different payload is PAYLOAD_MISMATCH", async () => {
    await post(start("S-T"));
    await post(login(2));

    const result = await post(login(2, "S-T", "2026-12-10T23:40:00+06:00"));

    expect(result.status).toBe(409);
    expect(result.body).toEqual({ error: "PAYLOAD_MISMATCH" });
  });

  test("a seq the night has moved past is STALE_SEQ", async () => {
    await post(start("S-T"));
    await post(login(2));
    await post(login(3));

    // The night has moved past seq 1, and seq 1 is stored, so this is a
    // duplicate rather than a stale seq.
    const duplicate = await post(start("S-T"));
    expect(duplicate.status).toBe(200);

    // A seq that was never processed and that the night has moved past.
    const state = getSession("S-T")!;
    state.nextSeq = 10;

    const result = await post(login(5));
    expect(result.status).toBe(409);
    expect(result.body).toEqual({ error: "STALE_SEQ" });
  });
});

// ---------------------------------------------------------------------------
// Duplicates
// ---------------------------------------------------------------------------

describe("duplicates", () => {
  beforeEach(() => {
    dropSession("S-T");
  });

  test("a duplicate gets exactly the first answer", async () => {
    await post(start("S-T"));
    const first = await post(login(2));

    const second = await post(login(2));

    expect(second.status).toBe(first.status);
    expect(second.body).toEqual(first.body);
  });

  test("a duplicate is answered even after the rules change", async () => {
    await post(start("S-T"));
    const first = await post(login(2));

    // A ruleset that would answer differently.
    await post({
      session_id: "S-T",
      seq: 3,
      type: "RULES_UPDATE",
      ts: "2026-12-10T22:50:00+06:00",
      received_at: "2026-12-10T22:50:00+06:00",
      rules: {
        version: "R-2",
        default: { decision: "DECLINE", reason: "MULE_ACTIVITY" },
        rules: [],
      },
    });

    const duplicate = await post(login(2));

    expect(duplicate.status).toBe(first.status);
    expect(duplicate.body).toEqual(first.body);
  });

  test("a duplicate with a different received_at is still a duplicate", async () => {
    await post(start("S-T"));
    const first = await post(login(2));

    // The grader may stamp the copy differently; received_at is transport
    // metadata and no rule reads it.
    const duplicate = await post({ ...login(2), received_at: "2026-12-10T23:59:59+06:00" });

    expect(duplicate.status).toBe(first.status);
    expect(duplicate.body).toEqual(first.body);
  });

  test("a duplicate of a 422 gets the same 422", async () => {
    await post(start("S-T"));

    // A ruleset whose outcome cannot be read.
    const badRules = {
      version: "R-2",
      default: { decision: "APPROVE", reason: "NONE" },
      rules: [
        {
          id: "R-BAD",
          priority: 10,
          enabled: true,
          text: "If the amount is at least 1000 Taka, then do something unspecified with it.",
        },
      ],
    };

    const first = await post({
      session_id: "S-T",
      seq: 2,
      type: "RULES_UPDATE",
      ts: "2026-12-10T22:50:00+06:00",
      received_at: "2026-12-10T22:50:00+06:00",
      rules: badRules,
    });

    expect(first.status).toBe(422);
    expect(first.body).toEqual({ error: "COMPILATION_FAILED" });

    const duplicate = await post({
      session_id: "S-T",
      seq: 2,
      type: "RULES_UPDATE",
      ts: "2026-12-10T22:50:00+06:00",
      received_at: "2026-12-10T22:50:00+06:00",
      rules: badRules,
    });

    expect(duplicate.status).toBe(422);
    expect(duplicate.body).toEqual({ error: "COMPILATION_FAILED" });
  });

  test("a 400 is not stored, so the same seq later is a new event", async () => {
    await post(start("S-T"));

    // An invalid event: the amount is not a number.
    const invalid = await post({ ...transfer(2), amount: "a lot" });
    expect(invalid.status).toBe(400);

    // The same seq, valid now: it is a new event, not a duplicate.
    const valid = await post(transfer(2));
    expect(valid.status).toBe(200);
    expect(valid.body["decision"]).toBe("APPROVE");
  });
});

// ---------------------------------------------------------------------------
// The seq's turn
// ---------------------------------------------------------------------------

describe("the seq's turn", () => {
  beforeEach(() => {
    dropSession("S-T");
  });

  test("a 400 does not take the seq's turn", async () => {
    await post(start("S-T"));

    const invalid = await post({ ...transfer(2), amount: -5 });
    expect(invalid.status).toBe(400);

    // Seq 2 is still free.
    const valid = await post(transfer(2));
    expect(valid.status).toBe(200);
  });

  test("a 422 takes the seq's turn", async () => {
    await post(start("S-T"));

    const failed = await post({
      session_id: "S-T",
      seq: 2,
      type: "RULES_UPDATE",
      ts: "2026-12-10T22:50:00+06:00",
      received_at: "2026-12-10T22:50:00+06:00",
      rules: {
        version: "R-2",
        default: { decision: "APPROVE", reason: "NONE" },
        rules: [
          {
            id: "R-BAD",
            priority: 10,
            enabled: true,
            text: "If the amount is at least 1000 Taka, then do something unspecified with it.",
          },
        ],
      },
    });

    expect(failed.status).toBe(422);

    // The night moved past seq 2, so seq 3 is now the next one.
    const next = await post(login(3));
    expect(next.status).toBe(200);
    expect(next.body["decision"]).toBe("ACK");
  });

  test("a 409 does not take the seq's turn", async () => {
    await post(start("S-T"));
    await post(login(2));
    await post(login(3));

    // The same seq with a different payload.
    const mismatch = await post({ ...login(3), ts: "2026-12-10T23:40:00+06:00" });
    expect(mismatch.status).toBe(409);

    // The stored answer for seq 3 is still the first one, and the night has
    // moved on: seq 4 is the next one.
    const next = await post(login(4));
    expect(next.status).toBe(200);
    expect(next.body["decision"]).toBe("ACK");
  });
});

// ---------------------------------------------------------------------------
// Out-of-order
// ---------------------------------------------------------------------------

describe("out-of-order events", () => {
  beforeEach(() => {
    dropSession("S-T");
  });

  test("an early event waits for its turn and is answered in order", async () => {
    await post(start("S-T"));
    await post(login(2));

    // Seq 4 arrives before seq 3. It must wait.
    const early = post(login(4));
    // Seq 3 arrives and fills the gap.
    const gap = post(login(3));

    const [earlyResult, gapResult] = await Promise.all([early, gap]);

    expect(gapResult.status).toBe(200);
    expect(earlyResult.status).toBe(200);
    expect(earlyResult.body).toEqual({
      decision: "ACK",
      reason_codes: ["NONE"],
      matched_rules: [],
      actions: [],
    });

    // The history is in seq order.
    const state = getSession("S-T")!;
    expect(state.history.map((entry) => entry.seq)).toEqual([1, 2, 3, 4]);
  });

  test("an early event is given up on after the gap timeout", async () => {
    await post(start("S-T"));
    await post(login(2));

    // Seq 4 arrives and seq 3 is lost. The night waits for the gap timeout
    // and then moves on.
    const started = Date.now();
    const result = await post(login(4));
    const waited = Date.now() - started;

    expect(result.status).toBe(200);
    expect(waited).toBeGreaterThanOrEqual(1400);
    expect(waited).toBeLessThan(4000);

    const state = getSession("S-T")!;
    expect(state.history.map((entry) => entry.seq)).toEqual([1, 2, 4]);
  });

  test("a late copy of a lost event is STALE_SEQ", async () => {
    await post(start("S-T"));
    await post(login(2));

    // Seq 4 arrives, seq 3 is lost, the night gives up on seq 3.
    await post(login(4));

    // The late copy of seq 3 arrives at least 4 s later: the night has moved
    // past it.
    const late = await post(login(3));
    expect(late.status).toBe(409);
    expect(late.body).toEqual({ error: "STALE_SEQ" });
  });
});

// ---------------------------------------------------------------------------
// Isolation
// ---------------------------------------------------------------------------

describe("nights are isolated", () => {
  test("one night's money does not touch another's", async () => {
    dropSession("S-A");
    dropSession("S-B");

    await post(start("S-A"));
    await post(start("S-B"));

    await post({ ...transfer(2, "S-A"), amount: 30000 });

    const a = getSession("S-A")!;
    const b = getSession("S-B")!;

    expect(a.accounts.get("A-113")?.balance).toBe(50000);
    expect(b.accounts.get("A-113")?.balance).toBe(80000);
  });

  test("one night's rules do not reach another's events", async () => {
    dropSession("S-A");
    dropSession("S-B");

    await post(start("S-A"));
    await post(start("S-B"));

    // Only S-A gets a ruleset that declines.
    await post({
      session_id: "S-A",
      seq: 2,
      type: "RULES_UPDATE",
      ts: "2026-12-10T22:50:00+06:00",
      received_at: "2026-12-10T22:50:00+06:00",
      rules: {
        version: "R-2",
        default: { decision: "DECLINE", reason: "MULE_ACTIVITY" },
        rules: [],
      },
    });

    // S-B gets an ordinary event at seq 2, so both nights are in step.
    await post(login(2, "S-B"));

    const inA = await post({ ...transfer(3, "S-A"), amount: 30000 });
    const inB = await post({ ...transfer(3, "S-B"), amount: 30000 });

    expect(inA.body["decision"]).toBe("DECLINE");
    expect(inB.body["decision"]).toBe("APPROVE");
  });
});
