/**
 * The built-in facts (RL section 2).
 *
 * Unlike the features, these are not windows over the history: each one is
 * read off the current event, the session's state, or both.
 *
 * Their scopes decide when they exist at all:
 *   - `money_out`             only on a money-out event.
 *   - `money_out_with_geo`    only on a money-out event that carries a geo.
 *   - `transfer`              only on a TRANSFER.
 *
 * A fact outside its scope is missing, not false.
 */

import { MONEY_OUT_TYPES } from "../lexicon";
import { daysSinceOnDhakaCalendar, dhakaHour, minutesBetween } from "../time";
import { balanceOf, isFraudster } from "../ledger";
import { readPath } from "./features";
import type { FactValue, NightEvent, ProcessedEvent, SessionState } from "../types";

/** Is the event one that takes money out of the account? */
export function isMoneyOut(event: NightEvent): boolean {
  return (MONEY_OUT_TYPES as readonly string[]).includes(event.type);
}

/**
 * Compute the built-in facts the live ruleset reads.
 *
 * Only the keywords in `wanted` are computed.
 */
export function computeBuiltIns(
  wanted: Iterable<string>,
  state: SessionState,
  event: NightEvent,
  tsMs: number,
  history: ProcessedEvent[],
): Record<string, FactValue> {
  const facts: Record<string, FactValue> = {};

  for (const keyword of wanted) {
    const value = computeBuiltIn(keyword, state, event, tsMs, history);
    if (value !== undefined) {
      facts[keyword] = value;
    }
  }

  return facts;
}

/**
 * Compute one built-in fact. Returns undefined when it is missing.
 */
export function computeBuiltIn(
  keyword: string,
  state: SessionState,
  event: NightEvent,
  tsMs: number,
  history: ProcessedEvent[],
): FactValue | undefined {
  const moneyOut = isMoneyOut(event);

  switch (keyword) {
    case "account.balance": {
      // "What the customer could still spend from account_id just before this
      //  event. Money-out events only."
      if (!moneyOut) {
        return undefined;
      }
      const balance = balanceOf(state, event.account_id ?? "");
      return balance;
    }

    case "txn.hour": {
      // "The hour a clock in Dhaka showed when the event happened, 0-23."
      if (!moneyOut) {
        return undefined;
      }
      return dhakaHour(tsMs);
    }

    case "txn.geo_is_home": {
      // "Whether geo is exactly customer.home_geo. Money-out events that carry
      //  a geo; missing on the others."
      if (!moneyOut) {
        return undefined;
      }
      const geo = event.geo;
      const homeGeo = event.customer?.home_geo;
      if (geo === undefined || geo === null || homeGeo === undefined || homeGeo === null) {
        return undefined;
      }
      return geo === homeGeo;
    }

    case "txn.amount_pct_of_monthly_avg": {
      // "floor(amount x 100 / max(1, avg_monthly_out)). Money-out events only."
      if (!moneyOut) {
        return undefined;
      }
      const amount = event.amount;
      const average = event.customer?.avg_monthly_out;
      if (typeof amount !== "number" || typeof average !== "number") {
        return undefined;
      }
      return Math.floor((amount * 100) / Math.max(1, average));
    }

    case "counterparty.is_new": {
      // "Whether this is a transfer to a payee this customer has never paid
      //  before: first_seen is null. Transfers only."
      if (event.type !== "TRANSFER") {
        return undefined;
      }
      const firstSeen = event.counterparty?.first_seen;
      if (firstSeen === undefined) {
        return undefined;
      }
      return firstSeen === null;
    }

    case "counterparty.first_seen_days": {
      // "How many days ago, counted on a calendar in Dhaka, the customer first
      //  paid this payee. Missing if first_seen is null. Transfers only."
      if (event.type !== "TRANSFER") {
        return undefined;
      }
      const firstSeen = event.counterparty?.first_seen;
      if (firstSeen === undefined || firstSeen === null) {
        return undefined;
      }
      return daysSinceOnDhakaCalendar(firstSeen, tsMs);
    }

    case "counterparty.confirmed_fraud": {
      // "Whether the bank's analysts have confirmed this payee as a fraudster."
      if (event.type !== "TRANSFER") {
        return undefined;
      }
      const payee = event.counterparty?.account_id;
      if (payee === undefined || payee === null) {
        return undefined;
      }
      return isFraudster(state, payee);
    }

    case "counterparty.mins_since_beneficiary_add": {
      // "Full minutes that had passed, when this event happened, since this
      //  customer last added this payee as a beneficiary. Missing if never."
      if (event.type !== "TRANSFER") {
        return undefined;
      }
      const payee = event.counterparty?.account_id;
      if (payee === undefined || payee === null) {
        return undefined;
      }
      const customerId = event.customer?.id;

      let latestMs: number | undefined;
      for (const entry of history) {
        const added = entry.event;
        if (added.type !== "BENEFICIARY_ADD") {
          continue;
        }
        if (added.customer?.id !== customerId) {
          continue;
        }
        if (added.beneficiary?.account_id !== payee) {
          continue;
        }
        if (latestMs === undefined || entry.tsMs > latestMs) {
          latestMs = entry.tsMs;
        }
      }

      if (latestMs === undefined) {
        return undefined;
      }
      return minutesBetween(latestMs, tsMs);
    }

    default:
      return undefined;
  }
}

/** Read an event field by its dotted path, for the `event.*` facts. */
export function readEventField(event: NightEvent, path: string): FactValue | undefined {
  const value = readPath(event, path);
  if (value === undefined || value === null) {
    return undefined;
  }
  return value as FactValue;
}
