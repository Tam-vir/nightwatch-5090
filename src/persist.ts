/**
 * Writing the night down, without waiting for it.
 *
 * The night lives in memory: that is the authoritative state, and the decide
 * path never awaits a database. The writes go to MongoDB in the background, so
 * that the night can be looked at afterwards.
 *
 * Three rules, all of them from the plan:
 *   - Nothing in here is ever awaited from the decide path. A write is
 *     queued and drained on the event loop.
 *   - The service must work with Mongo disabled or unreachable. A failing
 *     write is logged and dropped; the night carries on.
 *   - The queue is capped, so a dead database cannot grow memory without
 *     bound over the 48-hour window.
 */

import { getDatabase } from "./database";
import type { SessionState } from "./types";

/** The most writes that may be waiting at once. */
const MAX_QUEUE = 500;

/** How many writes are flushed at once. */
const BATCH_SIZE = 50;

/** How long the queue waits before it is drained, in milliseconds. */
const FLUSH_INTERVAL_MS = 250;

/** A write that is waiting to go out. */
interface WriteTask {
  sessionId: string;
  snapshot: SessionSnapshot;
}

/**
 * What is written down about a night.
 *
 * A plain snapshot, so the write does not hold on to the live state and does
 * not change while it is being written.
 */
export interface SessionSnapshot {
  session_id: string;
  version: number;
  ruleset_version: string;
  ruleset_degraded: boolean;
  accounts: Array<{
    account_id: string;
    customer_id: string;
    balance: number;
    frozen: boolean;
  }>;
  holds: Array<{
    seq: number;
    account_id: string;
    amount: number;
    status: string;
  }>;
  capacity: Array<{ hour: number; used: number }>;
  fraudsters: string[];
  processed_seqs: number[];
  responses: Record<string, unknown>;
  updated_at: string;
}

/** The queue of writes that are waiting. */
const queue: WriteTask[] = [];

/** True when the queue is being drained. */
let draining = false;

/** The drain that is running right now, if there is one. */
let inFlight: Promise<void> | undefined;

/** The timer of the drain loop. */
let timer: ReturnType<typeof setTimeout> | undefined;

/** How many writes have been dropped because the queue was full. */
let dropped = 0;

/** How many writes have failed. */
let failed = 0;

/** Whether MongoDB is worth trying at all. */
function enabled(): boolean {
  return Boolean(process.env.MONGODB_URI);
}

// ---------------------------------------------------------------------------
// The snapshot
// ---------------------------------------------------------------------------

/**
 * The snapshot of a night.
 */
export function snapshotOf(state: SessionState): SessionSnapshot {
  return {
    session_id: state.sessionId,
    version: state.nextSeq,
    ruleset_version: state.ruleset.version,
    ruleset_degraded: state.ruleset.degraded,
    accounts: [...state.accounts.values()].map((account) => ({
      account_id: account.accountId,
      customer_id: account.customerId,
      balance: account.balance,
      frozen: account.frozen,
    })),
    holds: [...state.holds.values()].map((hold) => ({
      seq: hold.seq,
      account_id: hold.accountId,
      amount: hold.amount,
      status: hold.status,
    })),
    capacity: [...state.capacity.entries()].map(([hour, used]) => ({ hour, used })),
    fraudsters: [...state.fraudsters],
    processed_seqs: state.history.map((entry) => entry.seq),
    responses: Object.fromEntries(
      [...state.responses.entries()].map(([seq, stored]) => [String(seq), stored.body]),
    ),
    updated_at: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// The queue
// ---------------------------------------------------------------------------

/**
 * Queue a snapshot of a night to be written.
 *
 * Never throws and never blocks: the caller is on the decide path.
 */
export function queueSnapshot(state: SessionState): void {
  if (!enabled()) {
    return;
  }

  try {
    queue.push({ sessionId: state.sessionId, snapshot: snapshotOf(state) });
  } catch (error) {
    // Building the snapshot must never break a decision.
    console.error("[persist] could not queue a snapshot:", error);
    return;
  }

  // The queue is capped: the oldest write is dropped when it is full, so a
  // dead database cannot grow memory without bound.
  while (queue.length > MAX_QUEUE) {
    queue.shift();
    dropped += 1;
  }

  scheduleDrain();
}

/**
 * Drain the queue on the event loop.
 */
function scheduleDrain(): void {
  if (timer !== undefined || draining) {
    return;
  }

  timer = setTimeout(() => {
    timer = undefined;
    inFlight = drain();
    void inFlight;
  }, FLUSH_INTERVAL_MS);

  // The timer must not keep the process alive on its own.
  if (typeof timer === "object" && timer !== null && "unref" in timer) {
    (timer as { unref: () => void }).unref();
  }
}

/**
 * Write the queued snapshots out.
 */
async function drain(): Promise<void> {
  if (draining) {
    return;
  }
  draining = true;

  try {
    while (queue.length > 0) {
      const batch = queue.splice(0, BATCH_SIZE);
      await writeBatch(batch);
    }
  } catch (error) {
    // A database that is down must not take the service with it.
    failed += batchLength();
    console.error("[persist] a write failed, dropping it:", error);
  } finally {
    draining = false;
    if (queue.length > 0) {
      scheduleDrain();
    }
  }
}

/** How many writes are still waiting. */
function batchLength(): number {
  return queue.length;
}

/**
 * Write one batch of snapshots.
 */
async function writeBatch(batch: WriteTask[]): Promise<void> {
  let database;
  try {
    database = await getDatabase();
  } catch (error) {
    // Mongo is not configured or not reachable: the night carries on without
    // it.
    failed += batch.length;
    console.error("[persist] the database is not available, dropping the write:", error);
    return;
  }

  const sessions = database.collection("sessions");

  for (const task of batch) {
    try {
      await sessions.updateOne(
        { session_id: task.sessionId },
        { $set: task.snapshot },
        { upsert: true },
      );
    } catch (error) {
      failed += 1;
      console.error(`[persist] could not write the night ${task.sessionId}:`, error);
    }
  }
}

// ---------------------------------------------------------------------------
// The counters
// ---------------------------------------------------------------------------

/** How many writes are waiting. */
export function queueLength(): number {
  return queue.length;
}

/**
 * Throw away the writes that are waiting.
 *
 * Used by the tests, and by the shutdown path when the database is not worth
 * waiting for.
 */
export function clearQueue(): void {
  queue.length = 0;
}

/** How many writes have been dropped because the queue was full. */
export function droppedCount(): number {
  return dropped;
}

/** How many writes have failed. */
export function failedCount(): number {
  return failed;
}

/**
 * Write everything that is waiting, right now.
 *
 * Used on shutdown: the SIGTERM handler gives the queue a chance to go out
 * before the process goes.
 */
export async function flush(): Promise<void> {
  if (timer !== undefined) {
    clearTimeout(timer);
    timer = undefined;
  }
  // Wait for the drain that is already running, then drain what is left.
  if (inFlight) {
    await inFlight.catch(() => undefined);
  }
  await drain();
}

/** Forget the counters. Used by the tests. */
export function resetCounters(): void {
  dropped = 0;
  failed = 0;
}
