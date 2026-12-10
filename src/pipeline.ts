/**
 * The decision pipeline (PS section 10.2).
 *
 * Every valid, new money event goes through these steps in this order:
 *
 *   1. Money coming in. Credit the amount; respond APPROVE with ["NONE"].
 *   2. Frozen account. account_id is frozen: DECLINE with ["ACCOUNT_FROZEN"].
 *   3. Funds. Available balance lower than amount: DECLINE with
 *      ["INSUFFICIENT_FUNDS"].
 *   4. Rule engine. Evaluate the live ruleset.
 *   5. Hold capacity. A HOLD with this hour's capacity used up becomes
 *      APPROVE with ["HOLD_CAPACITY_EXCEEDED"].
 *   6. Freeze. A final DECLINE with a matched rule that says "freeze the
 *      account" freezes it.
 *   7. Apply and store.
 *
 * "The first step that produces a response ends the pipeline, except that
 * steps 5-7 always follow step 4."
 *
 * The rules are evaluated in priority order: "Lower is evaluated first. Ties
 * are broken by id in ascending code-point order." A rule that matches and
 * stops ends the evaluation; a rule that matches and does not stop is
 * recorded and the evaluation goes on.
 */

import { computeBuiltIns, readEventField } from "./engine/facts";
import { computeFeatures } from "./engine/features";
import { evaluate } from "./engine/evaluate";
import {
  credit,
  debit,
  freeze,
  isFrozen,
  remainingCapacity,
  reserve,
  takeCapacity,
} from "./ledger";
import { parseTimestamp } from "./time";
import type {
  CompiledRule,
  Condition,
  Decision,
  DecisionResponse,
  FactResult,
  FactValue,
  FreezeAction,
  NightEvent,
  ReasonCode,
  SessionState,
} from "./types";
import { MONEY_IN_TYPES, MONEY_OUT_TYPES } from "./lexicon";
import { isMoneyOut } from "./engine/facts";

/** Is this event one that brings money in? */
export function isMoneyIn(event: NightEvent): boolean {
  return (MONEY_IN_TYPES as readonly string[]).includes(event.type);
}

/** Is this event one that takes money out? */
export function isMoneyOutEvent(event: NightEvent): boolean {
  return isMoneyOut(event);
}

// ---------------------------------------------------------------------------
// The rules, in evaluation order
// ---------------------------------------------------------------------------

/**
 * The enabled rules of the live ruleset, in the order they are evaluated.
 *
 * "Lower is evaluated first. Ties are broken by id in ascending code-point
 * order."
 */
export function rulesInOrder(state: SessionState): CompiledRule[] {
  return [...state.ruleset.rules].sort((a, b) => {
    if (a.priority !== b.priority) {
      return a.priority - b.priority;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

// ---------------------------------------------------------------------------
// The facts
// ---------------------------------------------------------------------------

/**
 * The facts the live rules read, for this event.
 *
 * PS section 8.2: "Every response that reached the rule engine carries the
 * value of every feature and every built-in fact that an enabled rule of the
 * live ruleset reads, computed for this event, with null for a missing
 * value."
 *
 * A missing value is null here, not absent: the key is always there.
 *
 * The `event.*` fields are NOT in this map: they are not echoed in the
 * response. They are read off the event when a rule is evaluated, by
 * `evaluationMap`.
 */
export function computeFacts(state: SessionState, event: NightEvent, tsMs: number): Record<string, FactResult> {
  const wanted = state.ruleset.factsRead;
  const facts: Record<string, FactResult> = {};

  const features = computeFeatures(wanted, state.history, event, tsMs);
  const builtIns = computeBuiltIns(wanted, state, event, tsMs, state.history);

  for (const keyword of wanted) {
    const value: FactValue | undefined = features[keyword] ?? builtIns[keyword];
    facts[keyword] = value === undefined ? null : value;
  }

  return facts;
}

/**
 * The map a rule is evaluated against.
 *
 * It holds the graded facts and the `event.*` fields the rules read. The
 * event fields are read off the current event by their dotted path; a path
 * that is absent, or whose value is null, is missing (RL section 1.5).
 */
export function evaluationMap(
  state: SessionState,
  event: NightEvent,
  tsMs: number,
  facts: Record<string, FactResult>,
): Record<string, FactResult | undefined> {
  const map: Record<string, FactResult | undefined> = { ...facts };

  for (const keyword of eventFieldsRead(state)) {
    const value = readEventField(event, keyword.slice("event.".length));
    map[keyword] = value === undefined ? null : value;
  }

  return map;
}

/**
 * The `event.*` fields the live rules read.
 *
 * The ruleset's `factsRead` holds only the features and built-in facts, so
 * the event fields are collected from the rules themselves.
 */
function eventFieldsRead(state: SessionState): string[] {
  const fields = new Set<string>();

  for (const rule of state.ruleset.rules) {
    collectEventFields(rule.when, fields);
  }

  return [...fields];
}

/**
 * Every `event.*` field a condition reads.
 *
 * `collectFactsRead` in the lexicon deliberately leaves the event fields out,
 * because they are not echoed in the response.
 */
function collectEventFields(condition: Condition, into: Set<string>): void {
  if ("fact" in condition) {
    if (condition.fact.startsWith("event.")) {
      into.add(condition.fact);
    }
    return;
  }
  if ("all" in condition) {
    for (const child of condition.all) {
      collectEventFields(child, into);
    }
    return;
  }
  if ("any" in condition) {
    for (const child of condition.any) {
      collectEventFields(child, into);
    }
    return;
  }
  collectEventFields(condition.not, into);
}

// ---------------------------------------------------------------------------
// The rule engine (step 4)
// ---------------------------------------------------------------------------

export interface RuleOutcome {
  decision: Decision;
  reasons: ReasonCode[];
  matchedRules: string[];
  /** True when a matched DECLINE rule said to freeze the account. */
  freeze: boolean;
}

/**
 * Evaluate the live ruleset against the facts.
 *
 * "Rules are graded by their effect", and RL section 1.2: "If this rule
 * matches, no later rule is evaluated."
 */
export function runRules(
  state: SessionState,
  facts: Record<string, FactResult | undefined>,
): RuleOutcome {
  const matchedRules: string[] = [];
  const reasons: ReasonCode[] = [];
  let decision: Decision | undefined;
  let freeze = false;

  for (const rule of rulesInOrder(state)) {
    if (!evaluate(rule.when, facts)) {
      continue;
    }

    matchedRules.push(rule.id);

    if (rule.then.reason !== "NONE" && !reasons.includes(rule.then.reason)) {
      reasons.push(rule.then.reason);
    }

    // The first match that stops ends the evaluation. A match that does not
    // stop is recorded, and the evaluation goes on; the decision of the LAST
    // matching rule that is not stopped by an earlier one wins.
    if (rule.stop) {
      decision = rule.then.decision;
      freeze = rule.then.decision === "DECLINE" && rule.then.freeze === true;
      break;
    }

    decision = rule.then.decision;
    freeze = rule.then.decision === "DECLINE" && rule.then.freeze === true;
  }

  if (decision === undefined) {
    // No rule matched: the ruleset's default decides.
    decision = state.ruleset.default.decision;
    if (state.ruleset.default.reason !== "NONE") {
      reasons.push(state.ruleset.default.reason);
    }
  }

  return { decision, reasons, matchedRules, freeze };
}

// ---------------------------------------------------------------------------
// The explanation
// ---------------------------------------------------------------------------

/**
 * The human-readable explanation of a decision.
 *
 * Not scored (PS section 8.2), but it must be faithful to the rules and facts
 * that produced it. The shape used here is the one the sample night shows:
 *
 *   "HOLD by R-ATO-03 (ACCOUNT_TAKEOVER); facts: f.a=1, f.b=2."
 */
export function explain(
  decision: Decision,
  reasons: ReasonCode[],
  matchedRules: string[],
  facts: Record<string, FactResult>,
): string {
  const reason = reasons.length > 0 ? reasons.join(",") : "NONE";
  const who = matchedRules.length > 0 ? ` by ${matchedRules.join(",")}` : "";

  const pairs = Object.entries(facts).map(([key, value]) => `${key}=${formatValue(value)}`);

  if (pairs.length === 0) {
    return `${decision}${who} (${reason}).`;
  }

  return `${decision}${who} (${reason}); facts: ${pairs.join(", ")}.`;
}

/** A fact value, as it is written in the explanation. */
function formatValue(value: FactResult): string {
  if (value === null) {
    return "null";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    return String(value);
  }
  return JSON.stringify(value);
}

// ---------------------------------------------------------------------------
// The pipeline
// ---------------------------------------------------------------------------

/**
 * Run one money event through the pipeline and apply its money effect.
 *
 * Returns the response body. The caller stores it under the event's seq.
 */
export function runPipeline(state: SessionState, event: NightEvent): DecisionResponse {
  const tsMs = parseTimestamp(event.ts) ?? 0;
  const accountId = typeof event.account_id === "string" ? event.account_id : "";
  const amount = typeof event.amount === "number" ? event.amount : 0;

  // Step 1: money coming in.
  if (isMoneyIn(event)) {
    if (accountId) {
      credit(state, accountId, amount);
    }
    const balanceAfter = accountId ? state.accounts.get(accountId)?.balance : undefined;
    return {
      decision: "APPROVE",
      reason_codes: ["NONE"],
      matched_rules: [],
      actions: [],
      ...(balanceAfter === undefined ? {} : { balance_after: balanceAfter }),
    };
  }

  // Step 2: a frozen account.
  if (accountId && isFrozen(state, accountId)) {
    const balanceAfter = state.accounts.get(accountId)?.balance;
    return {
      decision: "DECLINE",
      reason_codes: ["ACCOUNT_FROZEN"],
      matched_rules: [],
      actions: [],
      ...(balanceAfter === undefined ? {} : { balance_after: balanceAfter }),
    };
  }

  // Step 3: not enough money.
  const available = state.accounts.get(accountId)?.balance ?? 0;
  if (amount > available) {
    return {
      decision: "DECLINE",
      reason_codes: ["INSUFFICIENT_FUNDS"],
      matched_rules: [],
      actions: [],
      balance_after: available,
    };
  }

  // Step 4: the rule engine.
  const facts = computeFacts(state, event, tsMs);
  const outcome = runRules(state, evaluationMap(state, event, tsMs, facts));

  let decision = outcome.decision;
  let reasonCodes: ReasonCode[] = outcome.reasons.length > 0 ? outcome.reasons : ["NONE"];
  const matchedRules = outcome.matchedRules;

  // Step 5: hold capacity.
  if (decision === "HOLD" && remainingCapacity(state, tsMs) <= 0) {
    decision = "APPROVE";
    reasonCodes = ["HOLD_CAPACITY_EXCEEDED"];
  }

  // Step 6: freeze.
  const actions: FreezeAction[] = [];
  if (decision === "DECLINE" && outcome.freeze && accountId) {
    actions.push({ type: "FREEZE", account_id: accountId });
    freeze(state, accountId);
  }

  // Step 7: apply the money effect.
  if (decision === "APPROVE") {
    debit(state, accountId, amount);
    // "An approved INTERNAL transfer credits the receiving A- account
    // immediately. A held one credits it only if an analyst later says
    // LEGIT." (PS section 10.1)
    creditInternalReceiver(state, event, amount);
  } else if (decision === "HOLD") {
    reserve(state, {
      seq: event.seq,
      accountId,
      amount,
      counterpartyAccountId:
        event.type === "TRANSFER" && event.rail === "INTERNAL"
          ? event.counterparty?.account_id
          : undefined,
      rail: typeof event.rail === "string" ? event.rail : undefined,
      status: "open",
    });
    takeCapacity(state, tsMs);
  }

  const balanceAfter = state.accounts.get(accountId)?.balance;

  return {
    decision,
    reason_codes: reasonCodes,
    matched_rules: matchedRules,
    actions,
    ...(balanceAfter === undefined ? {} : { balance_after: balanceAfter }),
    facts,
    explanation: explain(decision, reasonCodes, matchedRules, facts),
  };
}

/**
 * Credit the receiving account of an approved INTERNAL transfer.
 *
 * "An approved INTERNAL transfer credits the receiving A- account
 * immediately." (PS section 10.1) The receiver is only credited when it is
 * one of the night's accounts: an internal transfer to an account the night
 * does not have is an UNKNOWN_ACCOUNT, answered before the pipeline.
 */
function creditInternalReceiver(state: SessionState, event: NightEvent, amount: number): void {
  if (event.type !== "TRANSFER" || event.rail !== "INTERNAL") {
    return;
  }

  const receiver = event.counterparty?.account_id;
  if (typeof receiver !== "string" || receiver.length === 0) {
    return;
  }

  credit(state, receiver, amount);
}

// ---------------------------------------------------------------------------
// The events that are not money
// ---------------------------------------------------------------------------

/**
 * Run an event that carries no money through the night.
 *
 * A non-money event still updates the night's state: it may be a RULES_UPDATE,
 * an ANALYST_VERDICT or a SIM_SWAP, all of which the later events read.
 */
export function runNonMoney(state: SessionState, event: NightEvent): DecisionResponse {
  return {
    decision: "ACK",
    reason_codes: ["NONE"],
    matched_rules: [],
    actions: [],
  };
}

/** Is this event one that carries money? */
export function isMoneyEvent(event: NightEvent): boolean {
  if (isMoneyIn(event)) {
    return true;
  }
  return (MONEY_OUT_TYPES as readonly string[]).includes(event.type);
}
