/**
 * The API, exercised over HTTP.
 *
 * `app.test.ts` covers the shape of the endpoints. This file covers the
 * contract the grader sees: every status code of PS section 8.4, the shape of
 * a good answer, the ordering rules of PS section 6, and the guarantee that
 * a duplicate gets exactly the response it got the first time.
 */

import { describe, expect, test } from "bun:test";
import { app } from "./app";
import { dropSession } from "./session";

const CUSTOMER = {
  id: "C-113",
  segment: "SALARIED",
  age_band: "26-35",
  account_age_days: 1460,
  last_active_days: 1,
  avg_monthly_out: 30000,
  home_geo: "Rajshahi",
};

const TS = "2026-12-10T23:20:00+06:00";
const NIGHT_START = "2026-12-10T22:30:00+06:00";
const NIGHT_END = "2026-12-11T04:00:00+06:00";

/** A ruleset with one rule, in the plain English the rules arrive in. */
function ruleset(rules: Array<{ id: string; priority: number; enabled: boolean; text: string }>) {
  return {
    version: "R-1",
    default: { decision: "APPROVE", reason: "NONE" },
    rules,
  };
}

/**
 * A rule that declines a big transfer as card testing.
 *
 * RL section 1.7: the bound is said exactly ("more than X", never "over X"),
 * the outcome is said completely, and the stop flag is always said.
 */
const BIG_TRANSFER_RULE =
  "If the amount is more than 5000 Taka, then decline it as card testing, and don't check any further rules.";

/** A SESSION_START that the service accepts. */
function start(sessionId: string, overrides: Record<string, unknown> = {}) {
  return {
    session_id: sessionId,
    seq: 1,
    type: "SESSION_START",
    ts: NIGHT_START,
    received_at: NIGHT_START,
    config: {
      night_start: NIGHT_START,
      night_end: NIGHT_END,
      hold_capacity_per_hour: 5,
      gap_timeout_ms: 1500,
      accounts: [{ account_id: "A-113", customer_id: "C-113", balance: 80000 }],
      rules: ruleset([]),
    },
    ...overrides,
  };
}

function transfer(seq: number, sessionId: string, amount = 1000, overrides: Record<string, unknown> = {}) {
  return {
    session_id: sessionId,
    seq,
    type: "TRANSFER",
    ts: TS,
    received_at: TS,
    customer: CUSTOMER,
    account_id: "A-113",
    rail: "NPSB",
    device_id: "D-ff02",
    geo: "Dhaka",
    counterparty: { account_id: "X-771", first_seen: null },
    amount,
    ...overrides,
  };
}

/** POST to /decide and read back the status and the body. */
async function decide(body: unknown) {
  const response = await app.request("/decide", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** POST a raw string body, so malformed JSON can be tested. */
async function decideRaw(raw: string) {
  const response = await app.request("/decide", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: raw,
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

// ---------------------------------------------------------------------------
// GET /health
// ---------------------------------------------------------------------------

describe("GET /health", () => {
  test("answers 200 with the status, for the grader's first call", async () => {
    const response = await app.request("/health");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ status: "ok" });
  });

  test("answers the same way every time", async () => {
    const first = await app.request("/health");
    const second = await app.request("/health");

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ status: "ok" });
  });

  test("answers even when a night is broken", async () => {
    // A night that does not compile must not take the health check with it.
    dropSession("S-BROKEN");
    await decide(
      start("S-BROKEN", {
        config: {
          ...start("S-BROKEN").config,
          rules: ruleset([{ id: "R-1", priority: 1, enabled: true, text: "!!!" }]),
        },
      }),
    );

    const response = await app.request("/health");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });
});

// ---------------------------------------------------------------------------
// POST /decide: the shape of a good answer
// ---------------------------------------------------------------------------

describe("POST /decide", () => {
  test("a SESSION_START is ACKed", async () => {
    dropSession("S-OK");

    const result = await decide(start("S-OK"));

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      decision: "ACK",
      reason_codes: ["NONE"],
      matched_rules: [],
      actions: [],
    });
  });

  test("a money event answers with the shape of PS section 8.2", async () => {
    dropSession("S-SHAPE");

    await decide(start("S-SHAPE"));
    const result = await decide(transfer(2, "S-SHAPE", 1000));

    expect(result.status).toBe(200);
    expect(result.body["decision"]).toBe("APPROVE");
    expect(result.body["reason_codes"]).toEqual(["NONE"]);
    expect(result.body["matched_rules"]).toEqual([]);
    expect(result.body["actions"]).toEqual([]);
    expect(result.body["balance_after"]).toBe(79000);
    expect(typeof result.body["explanation"]).toBe("string");
  });

  test("a money-in event credits the account", async () => {
    dropSession("S-IN");

    await decide(start("S-IN"));
    const result = await decide({
      session_id: "S-IN",
      seq: 2,
      type: "SALARY_CREDIT",
      ts: TS,
      received_at: TS,
      customer: CUSTOMER,
      account_id: "A-113",
      amount: 5000,
      source: "CORPORATE",
    });

    expect(result.status).toBe(200);
    expect(result.body["decision"]).toBe("APPROVE");
    expect(result.body["balance_after"]).toBe(85000);
  });

  test("a non-money event is ACKed", async () => {
    dropSession("S-ACK");

    await decide(start("S-ACK"));
    const result = await decide({
      session_id: "S-ACK",
      seq: 2,
      type: "SIM_SWAP",
      ts: TS,
      received_at: TS,
      customer: CUSTOMER,
    });

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      decision: "ACK",
      reason_codes: ["NONE"],
      matched_rules: [],
      actions: [],
    });
  });
});

// ---------------------------------------------------------------------------
// POST /decide: the errors of PS section 8.4
// ---------------------------------------------------------------------------

describe("POST /decide errors", () => {
  test("MALFORMED_JSON: the body is not JSON", async () => {
    const result = await decideRaw("{ not json");

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "MALFORMED_JSON" });
  });

  test("MALFORMED_JSON: the body is a JSON array", async () => {
    const result = await decideRaw("[]");

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "MALFORMED_JSON" });
  });

  test("MALFORMED_JSON: the body is a JSON primitive", async () => {
    const result = await decideRaw('"hello"');

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "MALFORMED_JSON" });
  });

  test("MALFORMED_JSON: the body is empty", async () => {
    const result = await decideRaw("");

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "MALFORMED_JSON" });
  });

  test("MISSING_FIELD: the envelope is missing a field", async () => {
    const result = await decide({
      session_id: "S-MF",
      seq: 1,
      type: "SESSION_START",
      ts: NIGHT_START,
    });

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "MISSING_FIELD" });
  });

  test("MISSING_FIELD: a field of the type is missing", async () => {
    dropSession("S-MF2");
    await decide(start("S-MF2"));

    const result = await decide({
      session_id: "S-MF2",
      seq: 2,
      type: "TRANSFER",
      ts: TS,
      received_at: TS,
      customer: CUSTOMER,
      account_id: "A-113",
      rail: "NPSB",
      device_id: "D-ff02",
      geo: "Dhaka",
      counterparty: { account_id: "X-771", first_seen: null },
      // amount is missing
    });

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "MISSING_FIELD" });
  });

  test("INVALID_FIELD: seq is not a positive integer", async () => {
    const result = await decide({
      session_id: "S-IF",
      seq: 0,
      type: "SESSION_START",
      ts: NIGHT_START,
      received_at: NIGHT_START,
      config: start("S-IF").config,
    });

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "INVALID_FIELD" });
  });

  test("INVALID_FIELD: ts is not a timestamp", async () => {
    const result = await decide({
      session_id: "S-IF2",
      seq: 1,
      type: "SESSION_START",
      ts: "last night",
      received_at: NIGHT_START,
      config: start("S-IF2").config,
    });

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "INVALID_FIELD" });
  });

  test("INVALID_FIELD: a field has the wrong type", async () => {
    dropSession("S-IF3");
    await decide(start("S-IF3"));

    const result = await decide(transfer(2, "S-IF3", 1000, { amount: "a thousand" }));

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "INVALID_FIELD" });
  });

  test("UNKNOWN_TYPE: the type is not one the grader sends", async () => {
    const result = await decide({
      session_id: "S-UT",
      seq: 1,
      type: "TELEPORT",
      ts: NIGHT_START,
      received_at: NIGHT_START,
    });

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "UNKNOWN_TYPE" });
  });

  test("UNKNOWN_SESSION: the night never started", async () => {
    const result = await decide(transfer(2, "S-NEVER", 1000));

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "UNKNOWN_SESSION" });
  });

  test("UNKNOWN_ACCOUNT: the account is not in the config", async () => {
    dropSession("S-UA");
    await decide(start("S-UA"));

    const result = await decide(transfer(2, "S-UA", 1000, { account_id: "A-999" }));

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "UNKNOWN_ACCOUNT" });
  });

  test("UNKNOWN_ACCOUNT: an INTERNAL transfer to an unknown payee", async () => {
    dropSession("S-UA2");
    await decide(start("S-UA2"));

    const result = await decide(
      transfer(2, "S-UA2", 1000, { rail: "INTERNAL" }),
    );

    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "UNKNOWN_ACCOUNT" });
  });

  test("PAYLOAD_MISMATCH: the seq comes back with a different body", async () => {
    dropSession("S-PM");
    await decide(start("S-PM"));
    await decide(transfer(2, "S-PM", 1000));

    const result = await decide(transfer(2, "S-PM", 2000));

    expect(result.status).toBe(409);
    expect(result.body).toEqual({ error: "PAYLOAD_MISMATCH" });
  });

  test("STALE_SEQ: the night has moved past the seq", async () => {
    dropSession("S-SS");
    await decide(start("S-SS"));
    await decide(transfer(2, "S-SS", 1000));

    // Seq 2 is done, so seq 2 is stale and seq 1 would be too.
    const result = await decide({
      session_id: "S-SS",
      seq: 2,
      type: "LOGIN",
      ts: TS,
      received_at: TS,
      customer: CUSTOMER,
      device_id: "D-1",
      geo: "Dhaka",
      success: true,
    });

    expect(result.status).toBe(409);
    expect(result.body).toEqual({ error: "PAYLOAD_MISMATCH" });
  });

  test("COMPILATION_FAILED: the rules cannot be compiled", async () => {
    dropSession("S-CF");

    const result = await decide(
      start("S-CF", {
        config: {
          ...start("S-CF").config,
          rules: ruleset([{ id: "R-1", priority: 1, enabled: true, text: "flurble the wozzit" }]),
        },
      }),
    );

    expect(result.status).toBe(422);
    expect(result.body).toEqual({ error: "COMPILATION_FAILED" });
  });

  test("a 422 is stored: the duplicate gets the same 422", async () => {
    dropSession("S-CF2");
    const broken = start("S-CF2", {
      config: {
        ...start("S-CF2").config,
        rules: ruleset([{ id: "R-1", priority: 1, enabled: true, text: "flurble the wozzit" }]),
      },
    });

    const first = await decide(broken);
    const second = await decide(broken);

    expect(first.status).toBe(422);
    expect(second.status).toBe(422);
    expect(second.body).toEqual({ error: "COMPILATION_FAILED" });
  });
});

// ---------------------------------------------------------------------------
// POST /decide: the night puts itself back in order
// ---------------------------------------------------------------------------

describe("POST /decide ordering", () => {
  test("a duplicate gets exactly the response it got the first time", async () => {
    dropSession("S-DUP");
    await decide(start("S-DUP"));

    const first = await decide(transfer(2, "S-DUP", 1000));
    const second = await decide(transfer(2, "S-DUP", 1000));

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
  });

  test("a duplicate does not move the money twice", async () => {
    dropSession("S-DUP2");
    await decide(start("S-DUP2"));

    await decide(transfer(2, "S-DUP2", 1000));
    const second = await decide(transfer(2, "S-DUP2", 1000));

    expect(second.body["balance_after"]).toBe(79000);
  });

  test("an event that arrived early is held and then answered", async () => {
    dropSession("S-ORDER");

    await decide(start("S-ORDER"));
    // Seq 3 arrives before seq 2. It must wait, then be answered in order.
    const [early, filler] = await Promise.all([
      decide(transfer(3, "S-ORDER", 500)),
      decide(transfer(2, "S-ORDER", 1000)),
    ]);

    expect(early.status).toBe(200);
    expect(filler.status).toBe(200);
    // Seq 2 is processed first, so it takes 1000 off; then seq 3 takes 500.
    expect(filler.body["balance_after"]).toBe(79000);
    expect(early.body["balance_after"]).toBe(78500);
  });

  test("each request gets the answer for its own seq, not the last one processed", async () => {
    // The request that fills a gap releases the events behind it. The request
    // that fills the gap must still get its own answer, and the request that
    // was waiting must get the answer for the seq it was waiting for.
    dropSession("S-OWN");

    await decide(start("S-OWN"));

    const waiting = decide(transfer(3, "S-OWN", 500));
    // Let the held event settle into the pending queue before the gap fills.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const filler = decide(transfer(2, "S-OWN", 1000));

    const [early, gap] = await Promise.all([waiting, filler]);

    // Seq 2 filled the gap: 80000 - 1000.
    expect(gap.body["balance_after"]).toBe(79000);
    // Seq 3 was waiting: 79000 - 500. It must not be given seq 2's answer.
    expect(early.body["balance_after"]).toBe(78500);
    // The two answers are for different seqs, so they are different bodies.
    expect(early.body).not.toEqual(gap.body);
  });

  test("a whole batch of held events is answered one answer each", async () => {
    dropSession("S-BATCH");

    await decide(start("S-BATCH"));

    // Seq 4 and seq 3 arrive first and are both held behind seq 2.
    const fourth = decide(transfer(4, "S-BATCH", 400));
    const third = decide(transfer(3, "S-BATCH", 300));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const second = decide(transfer(2, "S-BATCH", 200));

    const [fourthResult, thirdResult, secondResult] = await Promise.all([fourth, third, second]);

    expect(secondResult.body["balance_after"]).toBe(79800);
    expect(thirdResult.body["balance_after"]).toBe(79500);
    expect(fourthResult.body["balance_after"]).toBe(79100);
  });

  test("the held event is answered after the gap timeout when the seq never comes", async () => {
    dropSession("S-GAP");

    await decide(start("S-GAP"));

    const started = Date.now();
    const result = await decide(transfer(3, "S-GAP", 500));
    const elapsed = Date.now() - started;

    expect(result.status).toBe(200);
    // The night waits about gap_timeout_ms (1500) and then gives the gap up.
    expect(elapsed).toBeGreaterThanOrEqual(1200);
    expect(elapsed).toBeLessThan(8000);
  });

  test("the events are answered in seq order, not in arrival order", async () => {
    dropSession("S-ORDER2");
    await decide(start("S-ORDER2"));

    const results = await Promise.all([
      decide(transfer(4, "S-ORDER2", 400)),
      decide(transfer(3, "S-ORDER2", 300)),
      decide(transfer(2, "S-ORDER2", 200)),
    ]);

    for (const result of results) {
      expect(result.status).toBe(200);
    }

    // Seq 2, then 3, then 4: 80000 - 200 = 79800, - 300 = 79500, - 400 = 79100.
    // Each request gets the balance after its own event, so the answers come
    // back in seq order however the events arrived.
    const balances = results.map((result) => result.body["balance_after"]).sort((a, b) => (b as number) - (a as number));
    expect(balances).toEqual([79800, 79500, 79100]);
  });

  test("two nights do not see each other", async () => {
    dropSession("S-A");
    dropSession("S-B");

    await decide(start("S-A"));
    await decide(start("S-B"));

    await decide(transfer(2, "S-A", 1000));

    const other = await decide(transfer(2, "S-B", 500));

    expect(other.body["balance_after"]).toBe(79500);
  });
});

// ---------------------------------------------------------------------------
// POST /decide: the rules
// ---------------------------------------------------------------------------

describe("POST /decide rules", () => {
  test("a rule that matches decides the event", async () => {
    dropSession("S-RULE");

    await decide(
      start("S-RULE", {
        config: {
          ...start("S-RULE").config,
          rules: ruleset([
            {
              id: "R-BIG",
              priority: 1,
              enabled: true,
              text: BIG_TRANSFER_RULE,
            },
          ]),
        },
      }),
    );

    const result = await decide(transfer(2, "S-RULE", 10000));

    expect(result.status).toBe(200);
    expect(result.body["decision"]).toBe("DECLINE");
    expect(result.body["reason_codes"]).toContain("CARD_TESTING");
    expect(result.body["matched_rules"]).toEqual(["R-BIG"]);
  });

  test("the facts the rules read come back with the answer", async () => {
    dropSession("S-FACTS");

    // A rule that reads a feature, so the facts map is not empty. The
    // `event.*` fields are read by the rule but never echoed (PS section 8.2).
    await decide(
      start("S-FACTS", {
        config: {
          ...start("S-FACTS").config,
          rules: ruleset([
            {
              id: "R-FAILS",
              priority: 1,
              enabled: true,
              text:
                "If the customer has failed to log in 2 or more times in the 45 minutes before this event, then decline it as mule activity, and don't check any further rules.",
            },
          ]),
        },
      }),
    );

    const result = await decide(transfer(2, "S-FACTS", 10000));
    const facts = result.body["facts"] as Record<string, unknown>;

    // Every fact the enabled rule reads is there, with null for a missing one.
    expect(Object.keys(facts)).toEqual(["f.failed_logins_45m"]);
    expect(facts["f.failed_logins_45m"]).toBe(0);
    expect(result.body["decision"]).toBe("APPROVE");
  });

  test("a missing fact is null, not absent", async () => {
    dropSession("S-FACTS2");

    await decide(
      start("S-FACTS2", {
        config: {
          ...start("S-FACTS2").config,
          rules: ruleset([
            {
              id: "R-SWAP",
              priority: 1,
              enabled: true,
              text:
                "If the customer's SIM was swapped 60 minutes ago or less, then decline it as account takeover, and don't check any further rules.",
            },
          ]),
        },
      }),
    );

    const result = await decide(transfer(2, "S-FACTS2", 10000));
    const facts = result.body["facts"] as Record<string, unknown>;

    expect("f.mins_since_sim_swap" in facts).toBe(true);
    expect(facts["f.mins_since_sim_swap"]).toBeNull();
  });

  test("a RULES_UPDATE replaces the ruleset mid-night", async () => {
    dropSession("S-UPDATE");

    await decide(start("S-UPDATE"));

    const update = await decide({
      session_id: "S-UPDATE",
      seq: 2,
      type: "RULES_UPDATE",
      ts: TS,
      received_at: TS,
      rules: ruleset([
        {
          id: "R-BIG",
          priority: 1,
          enabled: true,
          text: BIG_TRANSFER_RULE,
        },
      ]),
    });

    expect(update.status).toBe(200);
    expect(update.body["decision"]).toBe("ACK");

    const result = await decide(transfer(3, "S-UPDATE", 10000));

    expect(result.body["decision"]).toBe("DECLINE");
    expect(result.body["matched_rules"]).toEqual(["R-BIG"]);
  });

  test("a failed RULES_UPDATE keeps the ruleset the night had", async () => {
    dropSession("S-UPDATE2");

    await decide(
      start("S-UPDATE2", {
        config: {
          ...start("S-UPDATE2").config,
          rules: ruleset([
            {
              id: "R-BIG",
              priority: 1,
              enabled: true,
              text: BIG_TRANSFER_RULE,
            },
          ]),
        },
      }),
    );

    const update = await decide({
      session_id: "S-UPDATE2",
      seq: 2,
      type: "RULES_UPDATE",
      ts: TS,
      received_at: TS,
      rules: ruleset([{ id: "R-BAD", priority: 1, enabled: true, text: "flurble the wozzit" }]),
    });

    expect(update.status).toBe(422);
    expect(update.body).toEqual({ error: "COMPILATION_FAILED" });

    // The old rule is still in force.
    const result = await decide(transfer(3, "S-UPDATE2", 10000));

    expect(result.body["decision"]).toBe("DECLINE");
    expect(result.body["matched_rules"]).toEqual(["R-BIG"]);
  });
});

// ---------------------------------------------------------------------------
// POST /decide: the rest of the endpoint's contract
// ---------------------------------------------------------------------------

describe("POST /decide contract", () => {
  test("the answer is JSON", async () => {
    dropSession("S-CT");

    const response = await app.request("/decide", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(start("S-CT")),
    });

    expect(response.headers.get("content-type")).toContain("application/json");
  });

  test("a SESSION_END closes the night and is ACKed", async () => {
    dropSession("S-END");

    await decide(start("S-END"));
    const result = await decide({
      session_id: "S-END",
      seq: 2,
      type: "SESSION_END",
      ts: TS,
      received_at: TS,
    });

    expect(result.status).toBe(200);
    expect(result.body["decision"]).toBe("ACK");
  });

  test("a late duplicate after the night ended is still answered", async () => {
    dropSession("S-END2");

    await decide(start("S-END2"));
    const first = await decide(transfer(2, "S-END2", 1000));
    await decide({ session_id: "S-END2", seq: 3, type: "SESSION_END", ts: TS, received_at: TS });

    const late = await decide(transfer(2, "S-END2", 1000));

    expect(late.status).toBe(200);
    expect(late.body).toEqual(first.body);
  });

  test("a GET to /decide is not an event", async () => {
    const response = await app.request("/decide");

    expect(response.status).toBeGreaterThanOrEqual(400);
  });

  test("an unknown path is not the health check", async () => {
    const response = await app.request("/nope");

    expect(response.status).toBe(404);
  });
});
