/**
 * The night engine: one event in, one response out.
 *
 * This is where the pieces meet:
 *   - `validate.ts`  has already said the event is well formed.
 *   - `session.ts`   owns the night: its accounts, its ruleset, its history,
 *                    and the order in which its events are processed.
 *   - `pipeline.ts`  turns a money event into a decision.
 *   - `ledger.ts`    moves the money.
 *
 * Nothing here is asynchronous. The decide path must not await between
 * reading a balance and changing it, or two concurrent withdrawals could
 * both see the same money (PS section 12: bursts of up to about 30 requests).
 */

import { capture, markFraudster, release } from "./ledger";
import { isMoneyEvent, runPipeline } from "./pipeline";
import {
  ackOutcome,
  appendHistory,
  applyRuleset,
  canonicalPayload,
  checkAgainstSession,
  createSession,
  dropPending,
  dropSession,
  errorOutcome,
  getSession,
  offer,
  pendingOf,
  storeResponse,
  waitForRelease,
  type SessionOutcome,
} from "./session";
import type {
  DecisionResponse,
  ErrorCode,
  NightEvent,
  SessionState,
} from "./types";

// ---------------------------------------------------------------------------
// The result of deciding one event
// ---------------------------------------------------------------------------

export interface DecideResult {
  status: number;
  body: DecisionResponse | { error: ErrorCode };
  /** True when the response was a stored one, replayed for a duplicate. */
  replayed: boolean;
}

// ---------------------------------------------------------------------------
// Deciding one event
// ---------------------------------------------------------------------------

/**
 * Decide one event.
 *
 * The event has already been validated: it is a well-formed event of a known
 * type. What is left is the checks that need the night's state, and the
 * decision itself.
 *
 * The call may wait: an event that arrived before its turn is held until the
 * gap in front of it fills, or until the night's gap timeout gives up on the
 * missing event (PS section 6.2: "Each /decide call is answered within 8s,
 * including events you hold back").
 */
export async function decide(event: NightEvent): Promise<DecideResult> {
  // The SESSION_START creates the night. It is the one event that can arrive
  // without a night to belong to.
  if (event.type === "SESSION_START") {
    return decideSessionStart(event);
  }

  const state = getSession(event.session_id);

  // The checks of PS section 8.4 that need the night.
  const problem = checkAgainstSession(state, event);
  if (problem) {
    return { status: problem.status, body: problem.body, replayed: problem.replayed };
  }

  // From here the night exists and the event is new.
  const session = state as SessionState;

  // The event may have arrived early: its turn has not come yet. The night
  // holds it until the gap in front of it fills, or until the gap timeout
  // gives up on the missing event.
  const ordering = offer(session, event, Date.now());

  if (ordering.held && ordering.pending) {
    await waitForRelease(session, ordering.pending);

    // The event may have been processed by the request that filled the gap.
    // If it was, the response is already stored.
    const stored = session.responses.get(event.seq);
    if (stored) {
      return { status: stored.status, body: stored.body, replayed: true };
    }

    // The gap timeout gave up on the missing event: process this one now.
    const outcome = decideNew(session, event);
    storeResponse(session, event, outcome);
    return { status: outcome.status, body: outcome.body, replayed: false };
  }

  // Process the event, and any event it unblocked, in seq order.
  for (const ready of ordering.ready) {
    decideNew(session, ready);
  }

  // The answer is the one stored under this event's own seq. Filling a gap can
  // release a whole batch of held events, and each of them is answered by the
  // request that was waiting for it - not by the request that filled the gap.
  const stored = session.responses.get(event.seq);
  if (!stored) {
    // Nothing was ready: the event is still waiting.
    return {
      status: 200,
      body: { decision: "ACK", reason_codes: ["NONE"], matched_rules: [], actions: [] },
      replayed: false,
    };
  }

  return { status: stored.status, body: stored.body, replayed: false };
}

/**
 * The SESSION_START: create the night.
 *
 * A SESSION_START that arrives twice is a duplicate like any other event, so
 * it is checked against the night it would create.
 */
function decideSessionStart(event: NightEvent): DecideResult {
  const existing = getSession(event.session_id);

  if (existing) {
    // The night already exists: this is a duplicate (answered with the stored
    // response) or a mismatch (409).
    const problem = checkAgainstSession(existing, event);
    if (problem) {
      return { status: problem.status, body: problem.body, replayed: problem.replayed };
    }
  }

  const config = event.config;
  if (!config) {
    const outcome = errorOutcome("MISSING_FIELD");
    return { status: outcome.status, body: outcome.body, replayed: false };
  }

  const state = createSession(event.session_id, config);

  // RL section 1.8: a ruleset that cannot be compiled answers 422, and the
  // night still exists with its config and accounts but no rules.
  const failure = applyRuleset(state, config.rules);
  if (failure) {
    const outcome = errorOutcome(failure);
    storeResponse(state, event, outcome);
    return { status: outcome.status, body: outcome.body, replayed: false };
  }

  const outcome = ackOutcome();
  storeResponse(state, event, outcome);
  appendHistory(state, event, "ACK");
  state.nextSeq = event.seq + 1;
  return { status: outcome.status, body: outcome.body, replayed: false };
}

/**
 * Decide an event that is new to the night.
 *
 * The event's seq is in its turn: the ordering engine has already put it
 * here, in seq order.
 */
function decideNew(state: SessionState, event: NightEvent): SessionOutcome {
  switch (event.type) {
    case "RULES_UPDATE":
      return applyRulesUpdate(state, event);

    case "ANALYST_VERDICT":
      return applyAnalystVerdict(state, event);

    case "SESSION_END":
      return endSession(state, event);

    default:
      return applyEvent(state, event);
  }
}

/**
 * A RULES_UPDATE: a complete replacement of the ruleset.
 *
 * RL section 1.8: "After a failed RULES_UPDATE the previous ruleset stays in
 * force." A 422 does take its seq's turn.
 */
function applyRulesUpdate(state: SessionState, event: NightEvent): SessionOutcome {
  const raw = event.rules;

  if (!raw) {
    const outcome = errorOutcome("MISSING_FIELD");
    storeResponse(state, event, outcome);
    return outcome;
  }

  const failure = applyRuleset(state, raw);
  if (failure) {
    const outcome = errorOutcome(failure);
    storeResponse(state, event, outcome);
    // The night keeps the ruleset it had. The event still takes its turn.
    appendHistory(state, event, "ACK");
    return outcome;
  }

  const outcome = ackOutcome();
  storeResponse(state, event, outcome);
  appendHistory(state, event, "ACK");
  return outcome;
}

/**
 * An ANALYST_VERDICT: resolve an earlier hold.
 *
 * PS section 10.4: "If your stored decision for that event was HOLD and the
 * hold is still open: FRAUD returns the reserved amount to the sender
 * (released); LEGIT turns the reservation into a final debit (captured), and
 * on an INTERNAL transfer credits the receiving account."
 *
 * "In every other case the verdict has no money effect."
 *
 * "A FRAUD verdict on a TRANSFER also tells you that its payee
 * (counterparty.account_id) is a fraudster, whatever you decided about that
 * transfer."
 */
function applyAnalystVerdict(state: SessionState, event: NightEvent): SessionOutcome {
  const refSeq = event.ref_seq;
  const verdict = event.verdict;

  if (typeof refSeq === "number") {
    const hold = state.holds.get(refSeq);
    if (hold && hold.status === "open") {
      if (verdict === "FRAUD") {
        release(state, refSeq);
      } else if (verdict === "LEGIT") {
        capture(state, refSeq);
      }
    }

    // The fraudster marking does not depend on the hold being open.
    if (verdict === "FRAUD") {
      const referenced = findEventBySeq(state, refSeq);
      if (referenced && referenced.type === "TRANSFER") {
        const payee = referenced.counterparty?.account_id;
        if (typeof payee === "string" && payee.length > 0) {
          markFraudster(state, payee);
        }
      }
    }
  }

  const outcome = ackOutcome();
  storeResponse(state, event, outcome);
  appendHistory(state, event, "ACK");
  return outcome;
}

/**
 * The SESSION_END: the night is over.
 *
 * The night stays readable for a while, so a late duplicate of an earlier
 * event can still be answered with its stored response.
 */
function endSession(state: SessionState, event: NightEvent): SessionOutcome {
  const outcome = ackOutcome();
  storeResponse(state, event, outcome);
  appendHistory(state, event, "ACK");
  state.ended = true;
  return outcome;
}

/**
 * An ordinary event: run it through the pipeline, or ACK it.
 */
function applyEvent(state: SessionState, event: NightEvent): SessionOutcome {
  let body: DecisionResponse;

  if (isMoneyEvent(event)) {
    body = runPipeline(state, event);
  } else {
    body = {
      decision: "ACK",
      reason_codes: ["NONE"],
      matched_rules: [],
      actions: [],
    };
  }

  const outcome: SessionOutcome = { status: 200, body, replayed: false };
  storeResponse(state, event, outcome);
  appendHistory(state, event, body.decision, typeof event.amount === "number" ? event.amount : undefined);
  return outcome;
}

/**
 * The event of a seq, from the history.
 *
 * An ANALYST_VERDICT may name an event that was never processed, or one that
 * is still in the future; both are simply not found.
 */
export function findEventBySeq(state: SessionState, seq: number): NightEvent | undefined {
  for (const entry of state.history) {
    if (entry.seq === seq) {
      return entry.event;
    }
  }
  return undefined;
}

/**
 * Forget a night entirely: its state, its pending events and its stored
 * responses. Used to bound memory over the long evaluation window.
 */
export function forgetSession(sessionId: string): void {
  dropPending(sessionId);
  dropSession(sessionId);
}

/** The canonical payload of an event. Re-exported for the HTTP layer. */
export { canonicalPayload };
