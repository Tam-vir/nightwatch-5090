/**
 * The bank's money (PS section 10).
 *
 * The ledger is the only place balances change. It holds:
 *   - the available balance of every account of the night,
 *   - the open holds, each reserving an amount until an analyst decides,
 *   - the analyst capacity of each Dhaka hour,
 *   - the frozen accounts,
 *   - the payees an analyst has confirmed as fraudsters.
 *
 * Nothing here is asynchronous: the decide path must never await between
 * reading a balance and changing it, or two concurrent withdrawals could
 * both see the same money.
 */

import { dhakaHour } from "./time";
import type { AccountState, HoldRecord, SessionState } from "./types";

// ---------------------------------------------------------------------------
// Money in
// ---------------------------------------------------------------------------

/**
 * Credit an amount to an account.
 *
 * "Money coming in is always credited, even into a frozen account."
 */
export function credit(state: SessionState, accountId: string, amount: number): void {
  const account = state.accounts.get(accountId);
  if (!account) {
    return;
  }
  account.balance += amount;
}

// ---------------------------------------------------------------------------
// Money out
// ---------------------------------------------------------------------------

/**
 * Take an amount out of an account for good: an approved debit.
 *
 * The pipeline has already checked that the funds are there (step 3), so this
 * only has to move the money.
 */
export function debit(state: SessionState, accountId: string, amount: number): void {
  const account = state.accounts.get(accountId);
  if (!account) {
    return;
  }
  account.balance -= amount;
}

/**
 * Reserve an amount for a hold.
 *
 * "HOLD reserves it, which lowers the available balance until an analyst
 * decides."
 */
export function reserve(state: SessionState, hold: HoldRecord): void {
  const account = state.accounts.get(hold.accountId);
  if (account) {
    account.balance -= hold.amount;
  }
  state.holds.set(hold.seq, hold);
}

/**
 * Give a reserved amount back: a FRAUD verdict, or a hold that was given up.
 */
export function release(state: SessionState, seq: number): void {
  const hold = state.holds.get(seq);
  if (!hold || hold.status !== "open") {
    return;
  }
  hold.status = "released";
  const account = state.accounts.get(hold.accountId);
  if (account) {
    account.balance += hold.amount;
  }
}

/**
 * Make a reserved amount a final debit: a LEGIT verdict.
 *
 * On an INTERNAL transfer the reserved amount has been credited to the
 * receiving account only when the analyst says LEGIT, so the capture also
 * credits the receiver.
 */
export function capture(state: SessionState, seq: number): void {
  const hold = state.holds.get(seq);
  if (!hold || hold.status !== "open") {
    return;
  }
  hold.status = "captured";

  if (hold.rail === "INTERNAL" && hold.counterpartyAccountId !== undefined) {
    credit(state, hold.counterpartyAccountId, hold.amount);
  }
}

// ---------------------------------------------------------------------------
// Analyst capacity
// ---------------------------------------------------------------------------

/**
 * How many holds the analysts may still take in the Dhaka hour of `ts`.
 *
 * "The analysts can take at most hold_capacity_per_hour holds in each hour,
 * by the Dhaka clock, in which the held events happened."
 */
export function remainingCapacity(state: SessionState, tsMs: number): number {
  const used = state.capacity.get(dhakaHour(tsMs)) ?? 0;
  return Math.max(0, state.config.hold_capacity_per_hour - used);
}

/**
 * Take one unit of the hour's analyst capacity.
 *
 * "Capacity never comes back during that hour, not even when an analyst
 * resolves a hold."
 */
export function takeCapacity(state: SessionState, tsMs: number): void {
  const hour = dhakaHour(tsMs);
  state.capacity.set(hour, (state.capacity.get(hour) ?? 0) + 1);
}

// ---------------------------------------------------------------------------
// FREEZE
// ---------------------------------------------------------------------------

/** Is the account frozen? */
export function isFrozen(state: SessionState, accountId: string): boolean {
  return state.accounts.get(accountId)?.frozen ?? false;
}

/**
 * Freeze an account.
 *
 * "A freeze lasts for the rest of the night and cannot be undone."
 */
export function freeze(state: SessionState, accountId: string): void {
  const account = state.accounts.get(accountId);
  if (account) {
    account.frozen = true;
  }
}

// ---------------------------------------------------------------------------
// Fraudsters
// ---------------------------------------------------------------------------

/**
 * Mark a payee as a confirmed fraudster.
 *
 * "From then on, counterparty.confirmed_fraud is true for every transfer to
 * that payee."
 */
export function markFraudster(state: SessionState, payeeAccountId: string): void {
  state.fraudsters.add(payeeAccountId);
}

/** Has an analyst confirmed this payee as a fraudster? */
export function isFraudster(state: SessionState, payeeAccountId: string): boolean {
  return state.fraudsters.has(payeeAccountId);
}

// ---------------------------------------------------------------------------
// Reading a balance
// ---------------------------------------------------------------------------

/** The available balance of an account. */
export function balanceOf(state: SessionState, accountId: string): number | undefined {
  return state.accounts.get(accountId)?.balance;
}

/** The opening state of every account of the night. */
export function openAccounts(
  accounts: Array<{ account_id: string; customer_id: string; balance: number }>,
): Map<string, AccountState> {
  const opened = new Map<string, AccountState>();
  for (const account of accounts) {
    opened.set(account.account_id, {
      accountId: account.account_id,
      customerId: account.customer_id,
      balance: account.balance,
      frozen: false,
    });
  }
  return opened;
}
