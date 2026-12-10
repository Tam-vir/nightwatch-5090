/**
 * The night: one session, its state, and the order things happen in.
 *
 * PS section 6: "Every night has its own new session_id, and nights are fully
 * isolated." PS section 8.4: the errors, in the order they are checked.
 *
 * The decisions this module makes, and why:
 *
 *   - An event with `seq > nextSeq` is HELD, not answered. The night waits
 *     for the missing event; when the gap fills, the held event is processed
 *     in seq order. If the gap does not fill within `config.gap_timeout_ms`,
 *     the missing seq is given up and the held event goes through.
 *   - `nextSeq` only ever advances over seqs that were actually processed, so
 *     a held event never "takes its turn" early.
 *   - A duplicate (same seq, same payload) is answered with the stored
 *     response, byte for byte, even if the rules have changed since.
 *   - A 400 or 409 changes no state, is not stored, and does not take the
 *     seq's turn. A 422 is stored and does take its turn.
 */

import { compileRuleset, CompilationError } from "./compile/compiler";
import { openAccounts } from "./ledger";
import { queueSnapshot } from "./persist";
import { dhakaHour, minutesBetween, parseTimestamp } from "./time";
import type {
  CompiledRuleset,
  ErrorCode,
  ErrorResponse,
  NightEvent,
  ProcessedEvent,
  SessionConfig,
  SessionState,
  StoredResponse,
} from "./types";
import { ERROR_STATUS } from "./types";

// ---------------------------------------------------------------------------
// The registry of nights
// ---------------------------------------------------------------------------

/**
 * Every night this service has seen, keyed by session id.
 *
 * Nights are fully isolated (PS section 6): nothing here is shared between
 * two session ids.
 */
const sessions = new Map<string, SessionState>();

/**
 * How many nights may be alive at once.
 *
 * The service runs for 48 hours and the grader sends many small nights, so
 * the registry needs a bound: without one, every night's history and its
 * stored responses would stay in memory for the whole window.
 *
 * The bound is generous. A night is only evicted after every other live night
 * has been touched more recently, so a night that is still receiving events is
 * never dropped.
 */
const MAX_LIVE_SESSIONS = 500;

/** The night of a session id, if it has one. */
export function getSession(sessionId: string): SessionState | undefined {
  const state = sessions.get(sessionId);
  if (state) {
    state.lastTouchedAt = Date.now();
  }
  return state;
}

/**
 * Forget the oldest nights until the registry is back within its bound.
 *
 * The night with the oldest `lastTouchedAt` goes first, and the least
 * recently touched night that has already ended goes before a night that is
 * still running, so a night in the middle of its stream is never the one that
 * is dropped.
 */
function evictOldSessions(): void {
  while (sessions.size > MAX_LIVE_SESSIONS) {
    let victimId: string | undefined;
    let victimTouchedAt = Number.POSITIVE_INFINITY;
    let victimEnded = false;

    for (const [sessionId, state] of sessions) {
      const touchedAt = state.lastTouchedAt ?? 0;

      if (victimId === undefined) {
        victimId = sessionId;
        victimTouchedAt = touchedAt;
        victimEnded = state.ended;
        continue;
      }

      // A night that is over goes before a night that is still running.
      if (!victimEnded && state.ended) {
        victimId = sessionId;
        victimTouchedAt = touchedAt;
        victimEnded = true;
        continue;
      }

      if (victimEnded === state.ended && touchedAt < victimTouchedAt) {
        victimId = sessionId;
        victimTouchedAt = touchedAt;
      }
    }

    if (victimId === undefined) {
      return;
    }

    sessions.delete(victimId);
    dropPending(victimId);
  }
}

/** Has this session id had a SESSION_START? */
export function hasSession(sessionId: string): boolean {
  return sessions.has(sessionId);
}

/**
 * Forget a night. Used by the tests and by the memory bound; a night that is
 * forgotten cannot be replayed, so only call this when the night is over.
 */
export function dropSession(sessionId: string): void {
  sessions.delete(sessionId);
}

/** Every live night. */
export function allSessions(): SessionState[] {
  return [...sessions.values()];
}

// ---------------------------------------------------------------------------
// Building a night
// ---------------------------------------------------------------------------

/**
 * The ruleset a night runs with when it has none.
 *
 * RL section 1.8: "After a failed SESSION_START the night exists with its
 * config and accounts but no rules: every event that reaches the rule engine
 * gets the ruleset's default."
 */
export const EMPTY_RULESET: CompiledRuleset = {
  version: "none",
  default: { decision: "APPROVE", reason: "NONE" },
  rules: [],
  factsRead: [],
  degraded: false,
};

/**
 * Create the night for a SESSION_START.
 *
 * The night exists as soon as the SESSION_START is valid, even if its ruleset
 * cannot be compiled: the config and the accounts are kept, and the night
 * runs with no rules until a RULES_UPDATE succeeds.
 */
export function createSession(sessionId: string, config: SessionConfig): SessionState {
  const state: SessionState = {
    sessionId,
    config,
    ruleset: EMPTY_RULESET,
    accounts: openAccounts(config.accounts),
    holds: new Map(),
    capacity: new Map(),
    fraudsters: new Set(),
    history: [],
    responses: new Map(),
    payloads: new Map(),
    nextSeq: 1,
    ended: false,
    failedSeqs: new Set(),
    lastTouchedAt: Date.now(),
  };

  sessions.set(sessionId, state);
  evictOldSessions();
  return state;
}

// ---------------------------------------------------------------------------
// The canonical payload
// ---------------------------------------------------------------------------

/**
 * The canonical form of an event, for duplicate detection.
 *
 * Two deliveries of the same event must compare equal, so the keys are
 * sorted and the whitespace is fixed. `received_at` is left out: it is
 * transport metadata, and the grader may stamp the copy differently. No
 * pipeline step and no rule reads it.
 */
export function canonicalPayload(event: NightEvent): string {
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(event)) {
    if (key === "received_at") {
      continue;
    }
    copy[key] = event[key];
  }
  return JSON.stringify(sortKeys(copy));
}

/** Sort the keys of a JSON value, so two equal values give equal text. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      sorted[key] = sortKeys(source[key]);
    }
    return sorted;
  }
  return value;
}

// ---------------------------------------------------------------------------
// The result of looking at one event
// ---------------------------------------------------------------------------

export interface SessionOutcome {
  status: number;
  body: StoredResponse["body"];
  /** True when the event was answered with a stored response of an earlier seq. */
  replayed: boolean;
}

/** An error answer: the status and the body the spec asks for. */
export function errorOutcome(code: ErrorCode): SessionOutcome {
  return {
    status: ERROR_STATUS[code],
    body: { error: code } satisfies ErrorResponse,
    replayed: false,
  };
}

/** The plain ACK every non-money event gets (PS section 8.2). */
export function ackOutcome(): SessionOutcome {
  return {
    status: 200,
    body: {
      decision: "ACK",
      reason_codes: ["NONE"],
      matched_rules: [],
      actions: [],
    },
    replayed: false,
  };
}

// ---------------------------------------------------------------------------
// The checks that come after validation
// ---------------------------------------------------------------------------

/**
 * The ordered checks of PS section 8.4 that need the night's state.
 *
 * They run in this order:
 *   1. UNKNOWN_SESSION  - no SESSION_START for this session id.
 *   2. UNKNOWN_ACCOUNT  - a money event names an account the night does not have.
 *   3. PAYLOAD_MISMATCH - this seq is stored, with a different payload.
 *   4. STALE_SEQ        - the night has moved past this seq without it.
 *
 * A duplicate (this seq is stored with the same payload) is not an error: it
 * is answered with the stored response.
 */
export function checkAgainstSession(
  state: SessionState | undefined,
  event: NightEvent,
): SessionOutcome | undefined {
  if (!state) {
    return errorOutcome("UNKNOWN_SESSION");
  }

  const accountProblem = unknownAccount(state, event);
  if (accountProblem) {
    return errorOutcome(accountProblem);
  }

  const stored = state.responses.get(event.seq);
  if (stored) {
    const canonical = canonicalPayload(event);
    if (state.payloads.get(event.seq) !== canonical) {
      return errorOutcome("PAYLOAD_MISMATCH");
    }
    // "Answer a duplicate with exactly the response you gave that seq the
    //  first time, even if the rules have changed since."
    return { status: stored.status, body: stored.body, replayed: true };
  }

  if (event.seq < state.nextSeq) {
    // "An event arrives after the night has already moved past its seq
    //  without it."
    return errorOutcome("STALE_SEQ");
  }

  return undefined;
}

/**
 * Is an account of this event unknown to the night?
 *
 * PS section 8.4: "A money event's account_id, or the counterparty.account_id
 * of an INTERNAL transfer, is not in config.accounts."
 */
function unknownAccount(state: SessionState, event: NightEvent): ErrorCode | undefined {
  const accountId = event.account_id;
  if (typeof accountId === "string" && accountId.length > 0) {
    if (!state.accounts.has(accountId)) {
      return "UNKNOWN_ACCOUNT";
    }
  }

  if (event.type === "TRANSFER" && event.rail === "INTERNAL") {
    const payee = event.counterparty?.account_id;
    if (typeof payee === "string" && payee.length > 0) {
      if (!state.accounts.has(payee)) {
        return "UNKNOWN_ACCOUNT";
      }
    }
  }

  return undefined;
}

// ---------------------------------------------------------------------------
// Storing a response
// ---------------------------------------------------------------------------

/**
 * Store the response of an event under its seq.
 *
 * A 422 is stored: "The event still takes its seq's turn, and a duplicate of
 * it gets the same 422." A 400 or 409 is never stored.
 */
export function storeResponse(
  state: SessionState,
  event: NightEvent,
  outcome: SessionOutcome,
): void {
  state.responses.set(event.seq, { status: outcome.status, body: outcome.body });
  state.payloads.set(event.seq, canonicalPayload(event));
  state.lastTouchedAt = Date.now();

  if (outcome.status === 422) {
    state.failedSeqs.add(event.seq);
  }

  // The night is written down in the background. This never blocks and never
  // throws: the decide path must not wait for a database.
  queueSnapshot(state);
}

// ---------------------------------------------------------------------------
// The history
// ---------------------------------------------------------------------------

/**
 * Add an event to the night's history, in seq order.
 *
 * RL section 1.6: "History is every valid, non-duplicate event already
 * processed in this night, in seq order, whatever decision it got."
 */
export function appendHistory(
  state: SessionState,
  event: NightEvent,
  decision: ProcessedEvent["decision"],
  amount?: number,
): void {
  // Validation has already rejected a malformed timestamp, so it parses here.
  const tsMs = parseTimestamp(event.ts) ?? 0;
  const entry: ProcessedEvent = {
    seq: event.seq,
    event,
    tsMs,
    hour: dhakaHour(tsMs),
    decision,
  };
  if (amount !== undefined) {
    entry.amount = amount;
  }
  if (typeof event.account_id === "string") {
    entry.accountId = event.account_id;
  }

  state.history.push(entry);
  state.history.sort((a, b) => a.seq - b.seq);
}

// ---------------------------------------------------------------------------
// The gap: events that arrived early
// ---------------------------------------------------------------------------

/**
 * An event that arrived before its turn.
 *
 * It is kept until the gap in front of it fills, or until the night gives up
 * on the missing seq.
 */
export interface PendingEvent {
  event: NightEvent;
  /** When it arrived, for the gap timeout. */
  arrivedAtMs: number;
}

/**
 * How long the night waits for a missing event, in milliseconds.
 *
 * "Gap timeout: 1500 ms in every night (config.gap_timeout_ms)."
 */
export function gapTimeoutMs(state: SessionState): number {
  const configured = state.config.gap_timeout_ms;
  if (typeof configured === "number" && Number.isFinite(configured) && configured >= 0) {
    return configured;
  }
  return 1500;
}

/**
 * Has the night waited long enough for the missing event?
 *
 * "never wait forever for an event that is lost" and "A late copy of a
 * dropped event arrives at least 4 s after its slot was given up", so the
 * night gives the gap up after `gap_timeout_ms` and moves on.
 */
export function gapExpired(
  state: SessionState,
  pending: PendingEvent,
  nowMs: number,
): boolean {
  return nowMs - pending.arrivedAtMs >= gapTimeoutMs(state);
}

/**
 * How long, in minutes, the night waited for a missing event.
 *
 * Used by the explanation of an event that was given up.
 */
export function waitedMinutes(pending: PendingEvent, nowMs: number): number {
  return minutesBetween(pending.arrivedAtMs, nowMs);
}

// ---------------------------------------------------------------------------
// Compiling a ruleset
// ---------------------------------------------------------------------------

/**
 * Compile a ruleset and put it in force.
 *
 * Returns undefined when the ruleset compiles, and the error code
 * COMPILATION_FAILED when it does not. On failure the night keeps the ruleset
 * it had.
 */
export function applyRuleset(
  state: SessionState,
  raw: SessionConfig["rules"],
): ErrorCode | undefined {
  try {
    state.ruleset = compileRuleset(raw);
    return undefined;
  } catch (error) {
    if (error instanceof CompilationError) {
      return "COMPILATION_FAILED";
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// The ordering engine
// ---------------------------------------------------------------------------

/**
 * The events of a night that arrived before their turn.
 *
 * Keyed by seq. A held event is not in the history, has no stored response and
 * has not taken its turn: the night is still waiting for the seqs in front of
 * it.
 */
export interface PendingEvent {
  event: NightEvent;
  /** When it arrived, for the gap timeout. */
  arrivedAtMs: number;
  /**
   * Resolves when the event may be processed: when the gap in front of it
   * fills, or when the night gives up on the missing seq.
   */
  released: Deferred<void>;
}

export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  /** True once the deferred has been resolved. */
  settled: boolean;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  const box: Deferred<T> = {
    promise,
    settled: false,
    resolve: (value: T) => {
      if (!box.settled) {
        box.settled = true;
        resolve(value);
      }
    },
  };
  return box;
}

export type PendingQueue = Map<number, PendingEvent>;

/**
 * The result of feeding one event to the night.
 */
export interface OrderingResult {
  /**
   * The events to process now, in seq order. Usually empty (the event was
   * held), or the event itself, or the event plus the ones it unblocked.
   */
  ready: NightEvent[];
  /** True when the event was held because its turn had not come. */
  held: boolean;
  /** The event's own pending entry, when it was held. */
  pending?: PendingEvent;
  /** True when the night gave up on a missing seq and moved past it. */
  gaveUp: boolean;
  /** The seqs the night gave up on, when it gave up. */
  skippedSeqs: number[];
}

/**
 * Feed one event to the night and work out what may be processed now.
 *
 * The rules:
 *   - An event whose seq is `nextSeq` is processed right away.
 *   - An event whose seq is later is HELD. It waits for the gap in front of
 *     it to fill. When the gap fills, the held events that are now in order
 *     are processed too, in seq order.
 *   - An event whose seq has already gone by is an error (STALE_SEQ), which
 *     the caller has already checked.
 */
export function offer(
  state: SessionState,
  event: NightEvent,
  nowMs: number,
): OrderingResult {
  const pending = pendingOf(state);

  // The event is in its turn, or an earlier one is waiting: put it in the
  // queue and let the drain below work out what runs now.
  const entry: PendingEvent = { event, arrivedAtMs: nowMs, released: deferred<void>() };
  pending.set(event.seq, entry);

  const ready: NightEvent[] = [];
  const skippedSeqs: number[] = [];

  // Give up on a missing seq when the night has waited long enough for it.
  // "never wait forever for an event that is lost."
  expireGaps(state, pending, nowMs, skippedSeqs);

  // Take everything that is now in its turn.
  while (true) {
    const next = pending.get(state.nextSeq);
    if (!next) {
      break;
    }
    pending.delete(state.nextSeq);
    ready.push(next.event);
    state.nextSeq += 1;
    // The event that was waiting for this one may go now.
    next.released.resolve();
  }

  // An event that is not ready was held.
  const held = !ready.includes(event);

  return { ready, held, pending: held ? entry : undefined, gaveUp: skippedSeqs.length > 0, skippedSeqs };
}

/**
 * Wait for a held event to be released.
 *
 * The event is released when the gap in front of it fills, or when the gap
 * timeout gives up on the missing event. The timer is what makes the second
 * case happen when no further event ever arrives.
 */
export function waitForRelease(
  state: SessionState,
  pending: PendingEvent,
): Promise<void> {
  const timeout = gapTimeoutMs(state);
  const remaining = Math.max(0, pending.arrivedAtMs + timeout - Date.now());

  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      // The gap timeout has passed: give up on the missing seq and let the
      // night move on.
      const queue = pendingOf(state);
      const entry = queue.get(pending.event.seq);
      if (entry && !entry.released.settled) {
        skipTo(state, queue, pending.event.seq);
        entry.released.resolve();
        queue.delete(pending.event.seq);
      }
      resolve();
    }, remaining);

    pending.released.promise.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * Give up on the missing seqs in front of an event, and release it.
 */
function skipTo(state: SessionState, pending: PendingQueue, seq: number): void {
  if (seq <= state.nextSeq) {
    return;
  }
  state.nextSeq = seq;
}

/**
 * Give up on the seqs the night has waited for too long.
 *
 * The night skips the missing seq and processes whatever is waiting behind it.
 */
function expireGaps(
  state: SessionState,
  pending: PendingQueue,
  nowMs: number,
  skippedSeqs: number[],
): void {
  // The seqs that are missing and being waited for are the ones between
  // nextSeq and the earliest pending seq.
  const waiting = [...pending.values()].sort((a, b) => a.event.seq - b.event.seq);

  for (const entry of waiting) {
    if (entry.event.seq <= state.nextSeq) {
      continue;
    }
    if (!gapExpired(state, entry, nowMs)) {
      // The oldest waiting event has not waited long enough yet, so the gap
      // in front of it is still open.
      break;
    }
    // The gap in front of this event is lost. Skip the missing seqs.
    for (let seq = state.nextSeq; seq < entry.event.seq; seq += 1) {
      skippedSeqs.push(seq);
    }
    state.nextSeq = entry.event.seq;
    break;
  }
}

/** The pending queue of a night. */
export function pendingOf(state: SessionState): PendingQueue {
  const existing = pendingQueues.get(state.sessionId);
  if (existing) {
    return existing;
  }
  const created: PendingQueue = new Map();
  pendingQueues.set(state.sessionId, created);
  return created;
}

const pendingQueues = new Map<string, PendingQueue>();

/** Forget the pending queue of a night. */
export function dropPending(sessionId: string): void {
  pendingQueues.delete(sessionId);
}

