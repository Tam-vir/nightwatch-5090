/**
 * Subject matching: an English phrase -> a keyword of the table.
 *
 * The desk never says a code name (RL section 1.7). It says what it means:
 * "the customer's SIM was swapped 60 minutes ago or less" is
 * `f.mins_since_sim_swap`. So each keyword gets a list of phrase patterns
 * that describe it, matched most-specific-first.
 *
 * A pattern is a list of alternatives; each alternative is a sequence of word
 * groups. A group is a list of acceptable words (any of them matches). Between
 * groups, filler words may be skipped (see SKIPPABLE). Matching is done on
 * word stems so "swapped" matches "swap" and "payments" matches "payment".
 *
 * The patterns are intentionally *concept* patterns, not literal ones: the
 * hidden nights say the same things in other words, so the pattern has to
 * capture the meaning ("the number of outgoing payments ... in the 10 minutes
 * before this one") rather than one fixed sentence.
 */

import { ALL_FEATURES, BUILT_IN_FACTS, EVENT_FIELDS } from "../lexicon";
import {
  CARD_WORDS,
  COUNT_WORDS,
  CUSTOMER_WORDS,
  DEVICE_WORDS,
  DISTINCT_WORDS,
  LOGIN_WORDS,
  MAX_WORDS,
  MEMO_WORDS,
  RECENT_WORDS,
  SMALL_WORDS,
  SUM_WORDS,
} from "./vocab";

export interface SubjectPattern {
  /** The keyword this pattern resolves to. */
  keyword: string;
  /**
   * Alternatives, tried in order. Each alternative is a sequence of word
   * groups; a group is a list of acceptable words (any of them matches).
   */
  alternatives: WordGroup[][];
}

/** A group of interchangeable words; any one of them matches the slot. */
export type WordGroup = string[];

export interface SubjectMatch {
  keyword: string;
  /** The token index where the match started. */
  start: number;
  /** The token index just past the match. */
  end: number;
}

/** Pseudo-group: a number in digits. */
export const NUMBER_GROUP = "<NUMBER>";

/** Pseudo-group: a bound phrase ("or more", "at least", ...). */
export const BOUND_GROUP = "<BOUND>";

/**
 * Pseudo-group: the name of a login, in any of the desk's spellings:
 * "login", "log in", "sign-in", "sign in".
 */
export const LOGIN_GROUP = "<LOGIN>";

/**
 * Pseudo-group: the name of a cash-out, in any of the desk's spellings:
 * "MFS cash-out", "mobile financial service cash-out", "cash-out",
 * "withdrawal".
 */
export const CASH_OUT_GROUP = "<CASH_OUT>";

/**
 * Pseudo-group: the name of an MFS agent, in any of the desk's spellings:
 * "MFS agent", "cash-out agent", "agent".
 */
export const AGENT_GROUP = "<AGENT>";

/**
 * Pseudo-group: the list of the four kinds of outgoing payment, as the desk
 * always says it: "transfers, MFS cash-outs, card payments or bill payments".
 */
export const OUTGOING_LIST_GROUP = "<OUTGOING_KINDS>";

/**
 * Pseudo-group: the same list, but optional. The desk sometimes names the four
 * kinds and sometimes just says "outgoing payments"; both mean the same thing.
 */
export const OPTIONAL_OUTGOING_LIST_GROUP = "<OUTGOING_KINDS?>";

// ---------------------------------------------------------------------------
// Helpers that build the common shapes
// ---------------------------------------------------------------------------

/**
 * Pseudo-group: "the same account", "of the same account", "from that
 * account", "of this account".
 *
 * The preposition and the article come and go, so the phrase needs its own
 * matcher rather than a fixed list of word groups.
 */
export const SAME_ACCOUNT_GROUP = "<SAME_ACCOUNT>";

/** Pseudo-group: "the same customer" and its variations. */
export const SAME_CUSTOMER_GROUP = "<SAME_CUSTOMER>";

/** Pseudo-group: "the same card" and its variations. */
export const SAME_CARD_GROUP = "<SAME_CARD>";

/** Pseudo-group: "the same device" and its variations. */
export const SAME_DEVICE_GROUP = "<SAME_DEVICE>";

/** Pseudo-group: "the same customer" or "the same account". */
export const SAME_CUSTOMER_OR_ACCOUNT_GROUP = "<SAME_CUSTOMER_OR_ACCOUNT>";

const ACCOUNT_NOUNS = ["account", "account-id", "accountid"];
const CUSTOMER_NOUNS = [...CUSTOMER_WORDS, "customers", "clients"];
const CARD_NOUNS = [...CARD_WORDS];
const DEVICE_NOUNS = [...DEVICE_WORDS];

const PREPOSITIONS = ["of", "on", "from", "by", "in", "for", "to", "with", "using"];
const ARTICLES = ["the", "this", "that", "their", "its", "his", "her"];
const SAME_WORDS = ["same", "own"];

/**
 * Match "the same X" and its variations at `index`.
 *
 * The words may come as "of the same X", "from that X", "of this X" or just
 * "the same X". Return the index just past the phrase, or null.
 */
function matchSame(tokens: string[], index: number, nouns: string[]): number | null {
  let cursor = index;

  // A preposition may lead: "of the same account".
  if (tokens[cursor] !== undefined && PREPOSITIONS.some((p) => stemsMatch(tokens[cursor]!, p))) {
    cursor += 1;
  }

  // An article may follow: "of the same account".
  if (tokens[cursor] !== undefined && ARTICLES.some((a) => stemsMatch(tokens[cursor]!, a))) {
    cursor += 1;
  }

  // "same" may be there: "the same account".
  if (
    tokens[cursor] !== undefined &&
    SAME_WORDS.some((s) => stemsMatch(tokens[cursor]!, s))
  ) {
    cursor += 1;
  }

  // The noun ends it: "account", "customer", "card", "device".
  const noun = tokens[cursor];
  if (noun === undefined || !nouns.some((n) => stemsMatch(noun, n))) {
    return null;
  }

  return cursor + 1;
}

/** "in the N minutes before this one". */
function windowMinutes(minutes: number): WordGroup[] {
  return [
    ["in", "over", "within", "during", "for"],
    ["the", "last", "past", "previous"],
    [String(minutes)],
    ["minutes", "minute", "mins", "min"],
    ["before", "preceding", "prior", "ahead"],
    ["this", "the", "that"],
    ["one", "event", "payment", "transaction", "transfer"],
  ];
}


/** "in the N minutes before this one" (the shorter variant). */
function windowMinutesShort(minutes: number): WordGroup[] {
  return [
    ["in", "over", "within", "during", "for"],
    [String(minutes)],
    ["minutes", "minute", "mins", "min"],
    ["before", "preceding", "prior"],
    ["this", "the", "that"],
    ["one", "event", "payment", "transaction"],
  ];
}

/** "in the N minutes before this event". */
function windowMinutesEvent(minutes: number): WordGroup[] {
  return [
    ["in", "over", "within", "during", "for"],
    ["the", "last", "past", "previous"],
    [String(minutes)],
    ["minutes", "minute", "mins", "min"],
    ["before", "preceding", "prior"],
    ["this", "the", "that"],
    ["event", "one", "payment", "transaction"],
  ];
}

// ---------------------------------------------------------------------------
// Feature subjects
// ---------------------------------------------------------------------------

const FEATURE_PATTERNS: SubjectPattern[] = [
  // --- outgoing payment counts: f.out_count_{N}m -----------------------------
  ...[10, 15, 20, 25, 30].map(
    (n): SubjectPattern => ({
      keyword: `f.out_count_${n}m`,
      alternatives: [
        [
          [...COUNT_WORDS],
          ["of"],
          ["outgoing", "outbound", "money", "sending", "out", "debit"],
          ["payments", "payment", "transactions", "transaction", "sends", "send"],
          [OPTIONAL_OUTGOING_LIST_GROUP],
          [SAME_ACCOUNT_GROUP],
          ...windowMinutes(n),
        ],
        [
          [...COUNT_WORDS],
          ["of"],
          ["outgoing", "outbound", "money", "sending", "out", "debit"],
          ["payments", "payment", "transactions", "transaction", "sends", "send"],
          [OPTIONAL_OUTGOING_LIST_GROUP],
          [SAME_ACCOUNT_GROUP],
          ...windowMinutesShort(n),
        ],
        [
          ["the", "this", "its"],
          ["account", "customer", "client"],
          ["has", "have", "had"],
          ["already", "previously", "before"],
          ["sent", "made", "done"],
          [...COUNT_WORDS],
          ["of"],
          ["outgoing", "outbound", "money"],
          ["payments", "payment", "transactions", "transaction"],
          [OPTIONAL_OUTGOING_LIST_GROUP],
          [SAME_ACCOUNT_GROUP],
          ...windowMinutes(n),
        ],
        [
          ["the", "this", "its"],
          ["account", "customer", "client"],
          ["has", "have", "had", "already"],
          ["made", "sent", "done"],
          [BOUND_GROUP],
          [NUMBER_GROUP],
          ["outgoing", "money"],
          ["payment", "payments", "transaction", "transactions"],
          [OPTIONAL_OUTGOING_LIST_GROUP],
          [SAME_ACCOUNT_GROUP],
          ...windowMinutes(n),
        ],
        // "this account already made at least 1 outgoing payment (...) in the 10 minutes"
        // — no "of the same account" tail.
        [
          ["the", "this", "its"],
          ["account", "customer", "client"],
          ["has", "have", "had", "already"],
          ["made", "sent", "done"],
          [BOUND_GROUP],
          [NUMBER_GROUP],
          ["outgoing", "money"],
          ["payment", "payments", "transaction", "transactions"],
          [OPTIONAL_OUTGOING_LIST_GROUP],
          ...windowMinutes(n),
        ],
        [
          ["the", "this", "its"],
          ["account", "customer", "client"],
          ["has", "have", "had", "already"],
          ["made", "sent", "done"],
          [BOUND_GROUP],
          [NUMBER_GROUP],
          ["outgoing", "money"],
          ["payment", "payments", "transaction", "transactions"],
          [OPTIONAL_OUTGOING_LIST_GROUP],
          ...windowMinutesEvent(n),
        ],
        [
          ["the", "this", "its"],
          ["account", "customer", "client"],
          ["has", "have", "had", "already"],
          ["made", "sent", "done"],
          [...COUNT_WORDS],
          ["of"],
          ["outgoing", "money"],
          ["payment", "payments", "transaction", "transactions"],
          [OPTIONAL_OUTGOING_LIST_GROUP],
          [SAME_ACCOUNT_GROUP],
          ...windowMinutesShort(n),
        ],
        // "the account has already sent 1 or more outgoing payments (...)"
        // The bound sits inside the phrase; the subject still ends with the
        // window, so the comparison reads the bound from inside the subject.
        [
          ["the", "this", "its"],
          ["account", "customer", "client"],
          ["has", "have", "had"],
          ["already", "previously", "before"],
          ["sent", "made", "done"],
          [NUMBER_GROUP],
          [BOUND_GROUP],
          ["outgoing", "money", "outbound"],
          ["payment", "payments", "transaction", "transactions"],
          [OPTIONAL_OUTGOING_LIST_GROUP],
          ...windowMinutes(n),
        ],
        [
          ["the", "this", "its"],
          ["account", "customer", "client"],
          ["has", "have", "had"],
          ["already", "previously", "before"],
          ["sent", "made", "done"],
          [NUMBER_GROUP],
          [BOUND_GROUP],
          ["outgoing", "money", "outbound"],
          ["payment", "payments", "transaction", "transactions"],
          [OPTIONAL_OUTGOING_LIST_GROUP],
          ...windowMinutesShort(n),
        ],
      ],
    }),
  ),

  // --- f.out_cnt_60m ---------------------------------------------------------
  {
    keyword: "f.out_cnt_60m",
    alternatives: [
      [
        [...COUNT_WORDS],
        ["of"],
        ["outgoing", "outbound", "money", "sending", "out", "debit"],
        ["payments", "payment", "transactions", "transaction", "sends", "send"],
        [OPTIONAL_OUTGOING_LIST_GROUP],
        [SAME_ACCOUNT_GROUP],
        ...windowMinutes(60),
      ],
      [
        [...COUNT_WORDS],
        ["of"],
        ["outgoing", "outbound", "money", "sending", "out", "debit"],
        ["payments", "payment", "transactions", "transaction", "sends", "send"],
        [OPTIONAL_OUTGOING_LIST_GROUP],
        [SAME_ACCOUNT_GROUP],
        ...windowMinutesShort(60),
      ],
    ],
  },

  // --- f.out_sum_30m_inc ----------------------------------------------------
  // The only difference from `f.out_sum_30m` is that the current event counts
  // too, so the desk says so: "including this one", "counting this one". It
  // comes first so that it claims the text before the plain feature does.
  {
    keyword: "f.out_sum_30m_inc",
    alternatives: [
      // "the sum of the amounts of outgoing payments from the same account
      // including this one in the 30 minutes before this one"
      [
        [...SUM_WORDS],
        ["of"],
        ["amounts", "amount", "money", "taka"],
        ["of"],
        ["outgoing", "outbound", "money", "sending", "out", "debit"],
        ["payments", "payment", "transactions", "transaction"],
        [OPTIONAL_OUTGOING_LIST_GROUP],
        [SAME_ACCOUNT_GROUP],
        ["including", "counting", "with"],
        ["this", "the"],
        ["one", "event", "payment", "transaction"],
        ...windowMinutes(30),
      ],
      // "including this one, the total of the money of outgoing payments ..."
      [
        ["including", "counting", "with"],
        ["this", "the"],
        ["one", "event", "payment", "transaction"],
        [...SUM_WORDS],
        ["of"],
        ["amounts", "amount", "money", "taka"],
        ["of"],
        ["outgoing", "outbound", "money", "sending", "out", "debit"],
        ["payments", "payment", "transactions", "transaction"],
        [OPTIONAL_OUTGOING_LIST_GROUP],
        [SAME_ACCOUNT_GROUP],
        ...windowMinutes(30),
      ],
    ],
  },

  // --- f.out_sum_{N}m -------------------------------------------------------
  ...[15, 30, 60, 90].map(
    (n): SubjectPattern => ({
      keyword: `f.out_sum_${n}m`,
      alternatives: [
        [
          [...SUM_WORDS],
          ["of"],
          ["amounts", "amount", "money", "taka"],
          ["of"],
          ["outgoing", "outbound", "money", "sending", "out", "debit"],
          ["payments", "payment", "transactions", "transaction"],
          [OPTIONAL_OUTGOING_LIST_GROUP],
          [SAME_ACCOUNT_GROUP],
          ...windowMinutes(n),
        ],
        [
          [...SUM_WORDS],
          ["of"],
          ["amounts", "amount", "money", "taka"],
          ["of"],
          ["outgoing", "outbound", "money", "sending", "out", "debit"],
          ["payments", "payment", "transactions", "transaction"],
          [OPTIONAL_OUTGOING_LIST_GROUP],
          [SAME_ACCOUNT_GROUP],
          ...windowMinutesShort(n),
        ],
      ],
    }),
  ),

  // --- f.out_new_sum_90m ----------------------------------------------------
  {
    keyword: "f.out_new_sum_90m",
    alternatives: [
      [
        [...SUM_WORDS],
        ["of"],
        ["amounts", "amount", "money", "taka"],
        ["of"],
        ["transfers", "transfer", "payments", "payment"],
        ["to"],
        ["new", "never-paid", "unseen", "first-time"],
        ["payees", "payee", "counterparties", "counterparty"],
        [SAME_ACCOUNT_GROUP],
        ...windowMinutes(90),
      ],
    ],
  },

  // --- failed logins: f.failed_logins_{N}m, f.failed_25m ---------------------
  ...[20, 30, 45, 60, 25].map(
    (n): SubjectPattern => ({
      keyword: n === 25 ? "f.failed_25m" : `f.failed_logins_${n}m`,
      alternatives: [
        // "the customer has failed to log in 2 or more times in the 45 minutes"
        [
          ["the", "this", "its", "their", "his", "her"],
          ["customer", "account", "client", "user", "person"],
          ["has", "have", "had"],
          ["failed", "unsuccessful", "unsuccessfully", "bad", "wrong"],
          [LOGIN_GROUP],
          [NUMBER_GROUP],
          [BOUND_GROUP],
          ["times", "time", "attempts", "attempt", "tries", "try"],
          ...windowMinutes(n),
        ],
        [
          ["the", "this", "its", "their", "his", "her"],
          ["customer", "account", "client", "user", "person"],
          ["has", "have", "had"],
          ["failed", "unsuccessful", "unsuccessfully", "bad", "wrong"],
          [LOGIN_GROUP],
          [NUMBER_GROUP],
          [BOUND_GROUP],
          ["times", "time", "attempts", "attempt", "tries", "try"],
          ...windowMinutesEvent(n),
        ],
        // "failed to log in 2 or more times of the customer in the 45 minutes"
        [
          ["failed", "unsuccessful", "unsuccessfully", "bad", "wrong"],
          [LOGIN_GROUP],
          [NUMBER_GROUP],
          [BOUND_GROUP],
          ["times", "time", "attempts", "attempt", "tries", "try"],
          [SAME_CUSTOMER_GROUP],
          ...windowMinutes(n),
        ],
        [
          ["failed", "unsuccessful", "unsuccessfully", "bad", "wrong"],
          [LOGIN_GROUP],
          [NUMBER_GROUP],
          [BOUND_GROUP],
          ["times", "time", "attempts", "attempt", "tries", "try"],
          [SAME_CUSTOMER_GROUP],
          ...windowMinutesEvent(n),
        ],
        // "failed to log in attempts of the customer in the 30 minutes"
        [
          ["failed", "unsuccessful", "unsuccessfully", "bad", "wrong"],
          [LOGIN_GROUP],
          ["attempts", "attempt", "tries", "try", "times", "time"],
          [SAME_CUSTOMER_GROUP],
          ...windowMinutes(n),
        ],
        [
          ["failed", "unsuccessful", "unsuccessfully", "bad", "wrong"],
          [LOGIN_GROUP],
          ["attempts", "attempt", "tries", "try", "times", "time"],
          [SAME_CUSTOMER_GROUP],
          ...windowMinutesEvent(n),
        ],
        // "the number of failed logins of the customer in the 30 minutes"
        [
          [...COUNT_WORDS],
          ["of"],
          ["failed", "unsuccessful"],
          [...LOGIN_WORDS],
          ["attempts", "attempt", "tries", "try", "times", "time"],
          [SAME_CUSTOMER_GROUP],
          ...windowMinutes(n),
        ],
        [
          [...COUNT_WORDS],
          ["of"],
          ["failed", "unsuccessful"],
          [...LOGIN_WORDS],
          ["attempts", "attempt", "tries", "try", "times", "time"],
          [SAME_CUSTOMER_GROUP],
          ...windowMinutesEvent(n),
        ],
        // "the number of failed logins of the same customer in the 45 minutes"
        // — no "attempts" word.
        [
          [...COUNT_WORDS],
          ["of"],
          ["failed", "unsuccessful"],
          [...LOGIN_WORDS],
          [SAME_CUSTOMER_GROUP],
          ...windowMinutes(n),
        ],
        [
          [...COUNT_WORDS],
          ["of"],
          ["failed", "unsuccessful"],
          [...LOGIN_WORDS],
          [SAME_CUSTOMER_GROUP],
          ...windowMinutesEvent(n),
        ],
      ],
    }),
  ),

  // --- minutes since --------------------------------------------------------
  {
    keyword: "f.mins_since_sim_swap",
    alternatives: [
      [
        ["sim", "sim-card", "simcard"],
        ["was", "were", "is", "has", "have", "been", "got"],
        ["swapped", "replaced", "changed", "renewed", "swap", "replace"],
      ],
      [
        ["sim", "sim-card", "simcard"],
        ["swap", "replacement", "change"],
        ["was", "were", "is", "has", "have", "been", "happened", "occurred", "took", "place"],
      ],
      [
        ["latest", "last", "most", "recent"],
        ["sim", "sim-card", "simcard"],
        ["swap", "swapping", "replacement"],
        ["was", "were", "is", "has", "have", "been"],
      ],
      [
        ["sim", "sim-card", "simcard"],
        ["change", "swap"],
        ["happened", "occurred", "took", "place", "was", "were"],
      ],
      // "the latest SIM swap of the same customer"
      [
        ["latest", "last", "most", "recent"],
        ["sim", "sim-card", "simcard"],
        ["swap", "swapping", "replacement", "change", "changes"],
        [SAME_CUSTOMER_OR_ACCOUNT_GROUP],
      ],
      // "how many minutes ago the SIM of the same customer was swapped"
      [
        ["sim", "sim-card", "simcard"],
        [SAME_CUSTOMER_OR_ACCOUNT_GROUP],
        ["was", "were", "has", "have", "had", "is"],
        ["swapped", "replaced", "changed", "renewed"],
      ],
    ],
  },
  {
    keyword: "f.mins_since_login",
    alternatives: [
      [
        ["latest", "last", "most", "recent"],
        ["successful", "succeeded", "working", "worked", "good"],
        [...LOGIN_WORDS],
      ],
      [
        ["latest", "last", "most", "recent"],
        [...LOGIN_WORDS],
      ],
      [
        ["logged", "logged-in", "loggedin", "signed", "signed-in", "signedin"],
        ["in", "into"],
      ],
      // "the latest login of the same customer"
      [
        ["latest", "last", "most", "recent"],
        [...LOGIN_WORDS],
        [SAME_CUSTOMER_OR_ACCOUNT_GROUP],
      ],
    ],
  },
  {
    keyword: "f.mins_since_fail",
    alternatives: [
      [
        ["latest", "last", "most", "recent"],
        ["failed", "unsuccessful", "unsuccessfully"],
        [...LOGIN_WORDS],
        ["attempt", "attempts"],
      ],
      [
        ["failed", "unsuccessful", "unsuccessfully"],
        ["to", "log", "logs"],
        ["in", "into"],
      ],
      // "the latest failed login of the same customer"
      [
        ["latest", "last", "most", "recent"],
        ["failed", "unsuccessful", "unsuccessfully"],
        [...LOGIN_WORDS],
        [SAME_CUSTOMER_OR_ACCOUNT_GROUP],
      ],
      // "the last unsuccessful login of the same customer"
      [
        ["latest", "last", "most", "recent"],
        ["unsuccessful", "failed", "unsuccessfully"],
        [...LOGIN_WORDS],
        ["attempt", "attempts"],
        [SAME_CUSTOMER_OR_ACCOUNT_GROUP],
      ],
    ],
  },
  {
    keyword: "f.mins_since_out",
    alternatives: [
      [
        ["latest", "last", "most", "recent"],
        ["outgoing", "outbound", "money", "debit"],
        ["payment", "payments", "transaction", "transactions"],
      ],
      [
        ["latest", "last", "most", "recent"],
        ["outgoing", "outbound", "money", "debit"],
        ["transfer", "transfers", "cash-out", "cash-outs", "cashouts"],
      ],
      [
        ["latest", "last", "most", "recent"],
        ["outgoing", "outbound", "money", "debit"],
        ["transfer", "transfers", "cash-out", "cash-outs", "cashouts", "card", "cards", "bill", "bills"],
      ],
      // "the latest outgoing payment of the same account"
      [
        ["latest", "last", "most", "recent"],
        ["outgoing", "outbound", "money", "debit"],
        ["payment", "payments", "transaction", "transactions", "transfer", "transfers"],
        [SAME_CUSTOMER_OR_ACCOUNT_GROUP],
      ],
      // "the same account last made an outgoing payment"
      [
        [SAME_CUSTOMER_OR_ACCOUNT_GROUP],
        ["last", "most", "recent"],
        ["made", "sent", "did"],
        ["an", "a", "the"],
        ["outgoing", "outbound", "money", "debit"],
        ["payment", "payments", "transaction", "transactions", "transfer", "transfers"],
      ],
    ],
  },
  {
    keyword: "f.mins_since_reset",
    alternatives: [
      [
        ["latest", "last", "most", "recent"],
        ["password", "pin", "credential", "credentials"],
        ["reset", "resets", "change", "changes"],
      ],
      // "the latest password reset of the same customer"
      [
        ["latest", "last", "most", "recent"],
        ["password", "pin", "credential", "credentials"],
        ["reset", "resets"],
        [SAME_CUSTOMER_OR_ACCOUNT_GROUP],
      ],
      // "how many minutes ago the password of the same customer was last reset"
      [
        ["password", "pin", "credential", "credentials"],
        [SAME_CUSTOMER_OR_ACCOUNT_GROUP],
        ["was", "were", "has", "have", "had", "is"],
        ["last", "most", "recent"],
        ["reset", "resets", "changed"],
      ],
    ],
  },
  {
    keyword: "f.mins_since_device_change",
    alternatives: [
      [
        ["latest", "last", "most", "recent"],
        ["device", "devices", "handset", "phone"],
        ["change", "changes", "swap", "swaps", "migration", "replacement"],
      ],
      [
        ["moved", "migrated", "switched"],
        ["the", "this", "account", "customer"],
        ["to", "onto"],
        ["a", "an", "the", "new"],
        ["device", "handset", "phone"],
      ],
      // "the latest device change of the same customer"
      [
        ["latest", "last", "most", "recent"],
        ["device", "devices", "handset", "phone"],
        ["change", "changes", "swap", "swaps", "migration", "replacement"],
        [SAME_CUSTOMER_OR_ACCOUNT_GROUP],
      ],
      // "the device of the same customer was changed"
      [
        ["device", "devices", "handset", "phone"],
        [SAME_CUSTOMER_OR_ACCOUNT_GROUP],
        ["was", "were", "has", "have", "had", "is"],
        ["changed", "swapped", "replaced", "switched", "migrated", "updated"],
      ],
      // "how many minutes ago the device of the same customer was changed"
      [
        ["device", "devices", "handset", "phone"],
        [SAME_CUSTOMER_OR_ACCOUNT_GROUP],
        ["was", "were", "has", "have", "had", "is"],
        ["changed", "swapped", "replaced", "switched", "migrated", "updated"],
      ],
    ],
  },

  // --- latest values --------------------------------------------------------
  {
    keyword: "f.last_memo",
    alternatives: [
      [
        [...RECENT_WORDS],
        [...MEMO_WORDS],
        ["of", "on", "in", "from", "with"],
        ["the", "a", "an", "their", "his", "her", "this", "that"],
        ["last", "latest", "most", "recent", "previous"],
        ["transfer", "transfers"],
      ],
      // "the memo of the latest transfer from the same account"
      [
        [...MEMO_WORDS],
        ["of", "on", "in", "from", "with"],
        ["the", "a", "an", "their", "his", "her", "this", "that"],
        ["last", "latest", "most", "recent", "previous"],
        ["transfer", "transfers"],
        [SAME_ACCOUNT_GROUP],
      ],
      // "the last memo of a transfer from the same account"
      [
        ["last", "latest", "most", "recent", "previous"],
        [...MEMO_WORDS],
        ["of", "on", "in", "from", "with"],
        ["the", "a", "an", "their", "his", "her", "this", "that"],
        ["transfer", "transfers"],
        [SAME_ACCOUNT_GROUP],
      ],
    ],
  },
  {
    keyword: "f.last_out_memo",
    alternatives: [
      [
        [...RECENT_WORDS],
        [...MEMO_WORDS],
        ["of", "on", "in", "from", "with"],
        ["the", "a", "an", "their", "his", "her", "this", "that"],
        ["last", "latest", "most", "recent", "previous"],
        ["transfer", "transfers", "cash-out", "cash-outs", "cashouts"],
      ],
      // "the memo of the latest outgoing payment from the same account"
      [
        [...MEMO_WORDS],
        ["of", "on", "in", "from", "with"],
        ["the", "a", "an", "their", "his", "her", "this", "that"],
        ["last", "latest", "most", "recent", "previous"],
        ["outgoing", "money", "outbound", "out"],
        ["payment", "payments", "transaction", "transactions"],
        [SAME_ACCOUNT_GROUP],
      ],
      // "the last memo of an outgoing payment from the same account"
      [
        ["last", "latest", "most", "recent", "previous"],
        [...MEMO_WORDS],
        ["of", "on", "in", "from", "with"],
        ["the", "a", "an", "their", "his", "her", "this", "that"],
        ["outgoing", "money", "outbound", "out"],
        ["payment", "payments", "transaction", "transactions"],
        [SAME_ACCOUNT_GROUP],
      ],
    ],
  },
  {
    keyword: "f.last_reset_method",
    alternatives: [
      [
        [...RECENT_WORDS],
        ["password", "pin"],
        ["reset", "resets", "method", "methods", "way", "ways"],
      ],
      [
        [...RECENT_WORDS],
        ["method", "methods", "way", "ways"],
        ["of", "in", "for"],
        ["the", "a", "an", "their", "his", "her"],
        ["last", "latest", "most", "recent", "previous"],
        ["password", "pin"],
        ["reset", "resets"],
      ],
      // "the method of the latest password reset of the same customer"
      [
        ["the", "this"],
        ["method", "methods", "way", "ways"],
        ["of", "in", "for"],
        ["the", "a", "an", "their", "his", "her", "this"],
        ["last", "latest", "most", "recent", "previous"],
        ["password", "pin"],
        ["reset", "resets"],
        [SAME_CUSTOMER_GROUP],
      ],
      // "the last reset method of the same customer"
      [
        ["last", "latest", "most", "recent", "previous"],
        ["reset", "resets"],
        ["method", "methods", "way", "ways"],
        [SAME_CUSTOMER_GROUP],
      ],
    ],
  },
  {
    keyword: "f.new_device",
    alternatives: [
      [
        ["new", "latest", "current", "replacement", "changed-to"],
        [...DEVICE_WORDS],
        ["id", "ids", "of", "on", "for", "to"],
        ["latest", "last", "most", "recent"],
        ["device", "device-change", "change", "changes"],
      ],
      // "the new device of the latest device change of the same customer"
      [
        ["the", "this"],
        ["new", "latest", "current", "replacement"],
        [...DEVICE_WORDS],
        ["of", "on", "for", "to"],
        ["latest", "last", "most", "recent"],
        ["device", "device-change"],
        ["change", "changes", "swap", "swaps", "replacement"],
        [SAME_CUSTOMER_GROUP],
      ],
      // "the new device of the latest device change of the same customer",
      // with the change named in one word.
      [
        ["the", "this"],
        ["new", "latest", "current", "replacement"],
        [...DEVICE_WORDS],
        ["of", "on", "for", "to"],
        ["latest", "last", "most", "recent"],
        ["device-change", "change", "changes"],
        [SAME_CUSTOMER_GROUP],
      ],
      // "the last replacement device of the same customer"
      [
        ["last", "latest", "most", "recent"],
        ["new", "replacement", "current"],
        [...DEVICE_WORDS],
        [SAME_CUSTOMER_GROUP],
      ],
    ],
  },

  // --- device features ------------------------------------------------------
  {
    keyword: "f.dev_fail_30m",
    alternatives: [
      [
        ["failed", "unsuccessful"],
        [...LOGIN_WORDS],
        ["attempts", "attempt", "on", "from"],
        [SAME_DEVICE_GROUP],
        ...windowMinutes(30),
      ],
      // "the number of failed logins on the same device in the 30 minutes"
      [
        [...COUNT_WORDS],
        ["of"],
        ["failed", "unsuccessful"],
        [...LOGIN_WORDS],
        ["attempts", "attempt", "tries", "try", "times", "time"],
        [SAME_DEVICE_GROUP],
        ...windowMinutes(30),
      ],
      [
        [...COUNT_WORDS],
        ["of"],
        ["failed", "unsuccessful"],
        [...LOGIN_WORDS],
        ["attempts", "attempt", "tries", "try", "times", "time"],
        [SAME_DEVICE_GROUP],
        ...windowMinutesEvent(30),
      ],
    ],
  },
  {
    keyword: "f.dev_big_60m",
    alternatives: [
      [
        ["big", "large", "huge", "high-value", "amounts", "amount", "value"],
        ["of", "at", "for", "worth", "above", "over", "at-least"],
        ["least", "more", "above", "over", "10000", "at-least"],
        ["transfers", "transfer", "cash-outs", "cashouts", "cash-out"],
        [SAME_DEVICE_GROUP],
        ...windowMinutes(60),
      ],
      // "the number of outgoing payments of 10000 or more on the same device"
      [
        [...COUNT_WORDS],
        ["of"],
        ["outgoing", "outbound", "money"],
        ["payments", "payment", "transactions", "transaction"],
        ["of", "for", "worth", "with", "at-least", "above"],
        [NUMBER_GROUP],
        [BOUND_GROUP],
        [SAME_DEVICE_GROUP],
        ...windowMinutes(60),
      ],
      [
        [...COUNT_WORDS],
        ["of"],
        ["outgoing", "outbound", "money"],
        ["payments", "payment", "transactions", "transaction"],
        ["of", "for", "worth", "with", "at-least", "above"],
        [NUMBER_GROUP],
        [BOUND_GROUP],
        [SAME_DEVICE_GROUP],
        ...windowMinutesEvent(60),
      ],
    ],
  },
  {
    keyword: "f.dev_people_60m",
    alternatives: [
      [
        [...COUNT_WORDS],
        ["of"],
        [...DISTINCT_WORDS],
        ["customers", "customer", "people", "persons", "users", "user", "accounts", "account"],
        ["logged", "logging", "in", "transferred", "transfers", "made", "sending"],
        ["in", "on", "from", "using", "by", "with"],
        [SAME_DEVICE_GROUP],
        ...windowMinutes(60),
      ],
      // "the number of different people on the same device in the 60 minutes"
      [
        [...COUNT_WORDS],
        ["of"],
        [...DISTINCT_WORDS],
        ["customers", "customer", "people", "persons", "users", "user", "accounts", "account"],
        [SAME_DEVICE_GROUP],
        ...windowMinutes(60),
      ],
      [
        [...COUNT_WORDS],
        ["of"],
        [...DISTINCT_WORDS],
        ["customers", "customer", "people", "persons", "users", "user", "accounts", "account"],
        [SAME_DEVICE_GROUP],
        ...windowMinutesEvent(60),
      ],
    ],
  },
  {
    keyword: "f.devices_60m",
    alternatives: [
      [
        [...COUNT_WORDS],
        ["of"],
        [...DISTINCT_WORDS],
        ["devices", "device", "handsets", "handset", "phones", "phone"],
        ["logged", "logging", "in", "used", "from"],
        ["by", "for", "from", "of", "on"],
        [SAME_CUSTOMER_GROUP],
        ...windowMinutes(60),
      ],
      // "the number of different devices used by the same customer"
      [
        [...COUNT_WORDS],
        ["of"],
        [...DISTINCT_WORDS],
        ["devices", "device", "handsets", "handset", "phones", "phone"],
        ["used", "logged", "logging", "in", "from"],
        ["by", "for", "from", "of", "on"],
        [SAME_CUSTOMER_GROUP],
        ...windowMinutes(60),
      ],
      // "the number of distinct devices the same customer logged in from"
      [
        [...COUNT_WORDS],
        ["of"],
        [...DISTINCT_WORDS],
        ["devices", "device", "handsets", "handset", "phones", "phone"],
        [SAME_CUSTOMER_GROUP],
        ["logged", "logging", "in", "used"],
        ["in", "from"],
        ...windowMinutes(60),
      ],
      [
        [...COUNT_WORDS],
        ["of"],
        [...DISTINCT_WORDS],
        ["devices", "device", "handsets", "handset", "phones", "phone"],
        [SAME_CUSTOMER_GROUP],
        ...windowMinutes(60),
      ],
      [
        [...COUNT_WORDS],
        ["of"],
        [...DISTINCT_WORDS],
        ["devices", "device", "handsets", "handset", "phones", "phone"],
        [SAME_CUSTOMER_GROUP],
        ...windowMinutesEvent(60),
      ],
    ],
  },

  // --- card features --------------------------------------------------------
  ...[
    { keyword: "f.card_30m", minutes: 30 },
    { keyword: "f.card_cnt_5m", minutes: 5 },
    { keyword: "f.card_count_10m", minutes: 10 },
    { keyword: "f.card_txn_15m", minutes: 15 },
  ].map(
    ({ keyword, minutes }): SubjectPattern => ({
      keyword,
      alternatives: [
        [
          [...COUNT_WORDS],
          ["of"],
          ["card", "cards"],
          ["payments", "payment", "transactions", "transaction", "charges", "charge"],
          [SAME_CARD_GROUP],
          ...windowMinutes(minutes),
        ],
        [
          [...COUNT_WORDS],
          ["of"],
          ["card", "cards"],
          ["payments", "payment", "transactions", "transaction", "charges", "charge"],
          [SAME_CARD_GROUP],
          ...windowMinutesShort(minutes),
        ],
        [
          [...COUNT_WORDS],
          ["of"],
          ["card", "cards"],
          ["payments", "payment", "transactions", "transaction", "charges", "charge"],
          [SAME_CARD_GROUP],
          ...windowMinutesEvent(minutes),
        ],
      ],
    }),
  ),
  {
    keyword: "f.small_card_10m",
    alternatives: [
      // "the number of small card payments on the same card"
      //
      // The word "small" carries the feature's own filter ("whose amount is at
      // most 100"), so the subject must not swallow the number: a bound inside
      // the subject would be read as the rule's own comparison.
      [
        [...COUNT_WORDS],
        ["of"],
        [...SMALL_WORDS],
        ["card", "cards"],
        ["payments", "payment", "charges", "charge", "transactions"],
        [SAME_CARD_GROUP],
        ...windowMinutes(10),
      ],
    ],
  },
  ...[
    { keyword: "f.card_max_30m", minutes: 30 },
    { keyword: "f.card_max_120m", minutes: 120 },
  ].map(
    ({ keyword, minutes }): SubjectPattern => ({
      keyword,
      alternatives: [
        [
          [...MAX_WORDS],
          ["card", "cards"],
          ["payment", "payments", "transaction", "transactions", "charge", "charges"],
          ["of", "on", "in", "from", "for"],
          ["the", "this", "that", "same"],
          ["card", "cards"],
          ...windowMinutes(minutes),
        ],
        [
          [...MAX_WORDS],
          ["card", "cards"],
          ["payment", "payments", "transaction", "transactions", "charge", "charges"],
          ["of", "on", "in", "from", "for"],
          ["the", "this", "that", "same"],
          ["card", "cards"],
          ...windowMinutesShort(minutes),
        ],
        // "the largest amount of card payments on the same card"
        [
          [...MAX_WORDS],
          ["amount", "amounts", "value", "values", "spend", "spending"],
          ["of", "on", "in", "from", "for"],
          ["card", "cards"],
          ["payment", "payments", "transaction", "transactions", "charge", "charges"],
          [SAME_CARD_GROUP],
          ...windowMinutes(minutes),
        ],
        [
          [...MAX_WORDS],
          ["amount", "amounts", "value", "values", "spend", "spending"],
          ["of", "on", "in", "from", "for"],
          ["card", "cards"],
          ["payment", "payments", "transaction", "transactions", "charge", "charges"],
          [SAME_CARD_GROUP],
          ...windowMinutesEvent(minutes),
        ],
      ],
    }),
  ),
  {
    keyword: "f.tr_max_60m",
    alternatives: [
      [
        [...MAX_WORDS],
        ["transfer", "transfers"],
        ["of", "on", "in", "from", "for"],
        ["the", "this", "that", "same"],
        ["account", "customer", "client"],
        ...windowMinutes(60),
      ],
      // "the largest amount of transfers from the same account"
      [
        [...MAX_WORDS],
        ["amount", "amounts", "value", "values", "spend", "spending"],
        ["of", "on", "in", "from", "for"],
        ["transfer", "transfers"],
        [SAME_ACCOUNT_GROUP],
        ...windowMinutes(60),
      ],
      [
        [...MAX_WORDS],
        ["amount", "amounts", "value", "values", "spend", "spending"],
        ["of", "on", "in", "from", "for"],
        ["transfer", "transfers"],
        [SAME_ACCOUNT_GROUP],
        ...windowMinutesEvent(60),
      ],
    ],
  },

  // --- cash-out features ----------------------------------------------------
  {
    keyword: "f.cashouts_10m",
    alternatives: [
      [
        [...COUNT_WORDS],
        ["of"],
        [CASH_OUT_GROUP],
        ["on", "from", "by", "of"],
        [SAME_ACCOUNT_GROUP],
        ...windowMinutes(10),
      ],
      [
        [...COUNT_WORDS],
        ["of"],
        [CASH_OUT_GROUP],
        ["on", "from", "by", "of"],
        [SAME_ACCOUNT_GROUP],
        ...windowMinutesShort(10),
      ],
      [
        [...COUNT_WORDS],
        ["of"],
        [CASH_OUT_GROUP],
        [SAME_ACCOUNT_GROUP],
        ...windowMinutes(10),
      ],
      [
        [...COUNT_WORDS],
        ["of"],
        [CASH_OUT_GROUP],
        [SAME_ACCOUNT_GROUP],
        ...windowMinutesEvent(10),
      ],
    ],
  },
  {
    keyword: "f.cash_count_60m",
    alternatives: [
      [
        [...COUNT_WORDS],
        ["of"],
        [CASH_OUT_GROUP],
        ["on", "from", "by", "of"],
        [SAME_CUSTOMER_GROUP],
        ...windowMinutes(60),
      ],
      // "the number of MFS cash-outs by the same customer"
      [
        [...COUNT_WORDS],
        ["of"],
        [CASH_OUT_GROUP],
        ["by", "from", "of", "on", "made"],
        [SAME_CUSTOMER_GROUP],
        ...windowMinutes(60),
      ],
      [
        [...COUNT_WORDS],
        ["of"],
        [CASH_OUT_GROUP],
        ["by", "from", "of", "on", "made"],
        [SAME_CUSTOMER_GROUP],
        ...windowMinutesEvent(60),
      ],
    ],
  },
  {
    keyword: "f.cash_max_45m",
    alternatives: [
      [
        [...MAX_WORDS],
        [CASH_OUT_GROUP],
        ["of", "on", "in", "from", "for"],
        ["the", "this", "that", "same"],
        ["account", "customer", "client"],
        ...windowMinutes(45),
      ],
      // "the largest amount of MFS cash-outs from the same account"
      [
        [...MAX_WORDS],
        ["amount", "amounts", "value", "values", "spend", "spending"],
        ["of", "on", "in", "from", "for"],
        [CASH_OUT_GROUP],
        [SAME_ACCOUNT_GROUP],
        ...windowMinutes(45),
      ],
      [
        [...MAX_WORDS],
        ["amount", "amounts", "value", "values", "spend", "spending"],
        ["of", "on", "in", "from", "for"],
        [CASH_OUT_GROUP],
        [SAME_ACCOUNT_GROUP],
        ...windowMinutesEvent(45),
      ],
    ],
  },

  // --- bill features --------------------------------------------------------
  {
    keyword: "f.bills_20m",
    alternatives: [
      [
        [...COUNT_WORDS],
        ["of"],
        ["bill", "bills"],
        ["payments", "payment", "charges", "charge"],
        ["on", "from", "by", "of"],
        [SAME_ACCOUNT_GROUP],
        ...windowMinutes(20),
      ],
      // "the number of bill payments from the same account"
      [
        [...COUNT_WORDS],
        ["of"],
        ["bill", "bills"],
        ["payments", "payment", "charges", "charge"],
        [SAME_ACCOUNT_GROUP],
        ...windowMinutes(20),
      ],
      [
        [...COUNT_WORDS],
        ["of"],
        ["bill", "bills"],
        ["payments", "payment", "charges", "charge"],
        [SAME_ACCOUNT_GROUP],
        ...windowMinutesEvent(20),
      ],
    ],
  },

  // --- customer aggregate ---------------------------------------------------
  {
    keyword: "f.cust_amt_60m",
    alternatives: [
      [
        [...SUM_WORDS],
        ["of"],
        ["amounts", "amount", "money", "taka"],
        ["of"],
        ["transfers", "transfer", "logins", "login", "payments", "payment"],
        ["by", "from", "of", "on", "made"],
        [SAME_CUSTOMER_GROUP],
        ...windowMinutes(60),
      ],
      // "the sum of the amounts of the same customer"
      [
        [...SUM_WORDS],
        ["of"],
        ["amounts", "amount", "money", "taka"],
        [SAME_CUSTOMER_GROUP],
        ...windowMinutes(60),
      ],
      [
        [...SUM_WORDS],
        ["of"],
        ["amounts", "amount", "money", "taka"],
        [SAME_CUSTOMER_GROUP],
        ...windowMinutesEvent(60),
      ],
    ],
  },

  // --- distinct senders to a payee -----------------------------------------
  // The four features differ only in the window and in whether the current
  // event counts, so the desk says them differently. Each gets its own wording
  // so that exactly one keyword of the table fits.
  ...[
    {
      keyword: "f.senders_15m",
      minutes: 15,
      nouns: ["senders", "sender"],
      verbs: ["sent", "sending", "send"],
    },
    {
      keyword: "f.cp_senders_30m",
      minutes: 30,
      nouns: ["senders", "sender"],
      verbs: ["sent", "sending", "send"],
    },
    {
      keyword: "f.senders_to_cp_60m",
      minutes: 60,
      nouns: ["senders", "sender"],
      verbs: ["sent", "sending", "send"],
    },
    {
      keyword: "f.payers_60m",
      minutes: 60,
      nouns: ["payers", "payer"],
      verbs: ["paid", "paying", "pay"],
    },
  ].flatMap(
    ({ keyword, minutes, nouns, verbs }): SubjectPattern[] => [
      {
        keyword,
        alternatives: [
          // "the number of senders to the same payee in the N minutes"
          [
            [...COUNT_WORDS],
            ["of"],
            [...DISTINCT_WORDS],
            [...nouns],
            ["to", "into", "sending", "paying"],
            ["the", "this", "that", "same"],
            ["payee", "payees", "account", "accounts", "counterparty"],
            ...windowMinutes(minutes),
          ],
          // "the number of distinct accounts that sent to the same payee"
          [
            [...COUNT_WORDS],
            ["of"],
            [...DISTINCT_WORDS],
            ["accounts", "account", "people", "persons"],
            ["that", "which", "who", "have", "has", "had"],
            [...verbs],
            ["to", "into", "sending", "paying"],
            ["the", "this", "that", "same"],
            ["payee", "payees", "account", "accounts", "counterparty"],
            ...windowMinutes(minutes),
          ],
          // "the number of distinct accounts that paid the same payee"
          [
            [...COUNT_WORDS],
            ["of"],
            [...DISTINCT_WORDS],
            ["accounts", "account", "people", "persons"],
            ["that", "which", "who", "have", "has", "had"],
            [...verbs],
            ["the", "this", "that", "same"],
            ["payee", "payees", "account", "accounts", "counterparty"],
            ...windowMinutes(minutes),
          ],
          [
            [...COUNT_WORDS],
            ["of"],
            [...DISTINCT_WORDS],
            [...nouns],
            ["that", "which", "who", "have", "has", "had"],
            [...verbs],
            ["to", "into", "sending", "paying"],
            ["the", "this", "that", "same"],
            ["payee", "payees", "account", "accounts", "counterparty"],
            ...windowMinutes(minutes),
          ],
          [
            [...COUNT_WORDS],
            ["of"],
            [...DISTINCT_WORDS],
            ["accounts", "account", "people", "persons"],
            ["that", "which", "who", "have", "has", "had"],
            [...verbs],
            ["to", "into", "sending", "paying"],
            ["the", "this", "that", "same"],
            ["payee", "payees", "account", "accounts", "counterparty"],
            ...windowMinutesShort(minutes),
          ],
          [
            [...COUNT_WORDS],
            ["of"],
            [...DISTINCT_WORDS],
            [...nouns],
            ["to", "into", "sending", "paying"],
            ["the", "this", "that", "same"],
            ["payee", "payees", "account", "accounts", "counterparty"],
            ...windowMinutesEvent(minutes),
          ],
          [
            [...COUNT_WORDS],
            ["of"],
            [...DISTINCT_WORDS],
            [...nouns],
            ["that", "which", "who", "have", "has", "had"],
            [...verbs],
            ["to", "into", "sending", "paying"],
            ["the", "this", "that", "same"],
            ["payee", "payees", "account", "accounts", "counterparty"],
            ...windowMinutesEvent(minutes),
          ],
        ],
      },
    ],
  ),

  // --- agent ---------------------------------------------------------------
  {
    keyword: "f.agents_90m",
    alternatives: [
      [
        [...COUNT_WORDS],
        ["of"],
        [...DISTINCT_WORDS],
        ["agents", "agent", "mfs-agents", "cash-out-agents"],
        ["that", "which", "who"],
        ["have", "has", "had", "paid", "paid-out", "served"],
        ["paid", "paid-out", "served", "for", "on", "from", "at", "to"],
        ["the", "same", "this"],
        ["account", "customer", "client"],
        ...windowMinutes(90),
      ],
      // "the number of different MFS agents that have paid for the same account"
      [
        [...COUNT_WORDS],
        ["of"],
        [...DISTINCT_WORDS],
        [AGENT_GROUP],
        ["that", "which", "who"],
        ["have", "has", "had", "paid", "paid-out", "served"],
        ["paid", "paid-out", "served", "for", "on", "from", "at", "to"],
        ["the", "same", "this"],
        ["account", "customer", "client"],
        ...windowMinutes(90),
      ],
      [
        [...COUNT_WORDS],
        ["of"],
        [...DISTINCT_WORDS],
        [AGENT_GROUP],
        ["that", "which", "who"],
        ["have", "has", "had", "paid", "paid-out", "served"],
        ["paid", "paid-out", "served", "for", "on", "from", "at", "to"],
        ["the", "same", "this"],
        ["account", "customer", "client"],
        ...windowMinutesEvent(90),
      ],
      // "the number of distinct cash-out agents that have served the same account"
      [
        [...COUNT_WORDS],
        ["of"],
        [...DISTINCT_WORDS],
        ["agents", "agent", "mfs-agents", "cash-out-agents"],
        ["that", "which", "who"],
        ["have", "has", "had", "paid", "paid-out", "served"],
        ["paid", "paid-out", "served", "for", "on", "from", "at", "to"],
        ["the", "same", "this"],
        ["account", "customer", "client"],
        ...windowMinutesEvent(90),
      ],
    ],
  },
];

// ---------------------------------------------------------------------------
// Built-in fact subjects
// ---------------------------------------------------------------------------

const BUILT_IN_PATTERNS: SubjectPattern[] = [
  {
    keyword: "counterparty.is_new",
    alternatives: [
      // "a payee they have never paid before" / "a payee this customer has never paid before"
      [
        ["payee", "payees", "counterparty", "recipient", "beneficiary"],
        ["that", "which", "who", "the", "this"],
        ["customer", "person", "account-holder", "account", "user"],
        ["has", "have", "had"],
        ["never", "not"],
        ["paid", "transferred", "sent", "before"],
      ],
      // "a payee they have never paid before"
      [
        ["payee", "payees", "counterparty", "recipient", "beneficiary"],
        ["they", "he", "she", "the", "this", "it"],
        ["has", "have", "had"],
        ["never", "not"],
        ["paid", "transferred", "sent", "before"],
      ],
      // "a payee they never paid before"
      [
        ["payee", "payees", "counterparty", "recipient", "beneficiary"],
        ["that", "which", "who", "the", "this"],
        ["customer", "person", "account-holder", "account", "user"],
        ["never", "not"],
        ["paid", "transferred", "sent", "before"],
      ],
      [
        ["payee", "payees", "counterparty", "recipient", "beneficiary"],
        ["they", "he", "she", "the", "this", "it"],
        ["never", "not"],
        ["paid", "transferred", "sent", "before"],
      ],
      [
        ["new", "unseen", "unknown", "first-time"],
        ["payee", "payees", "recipient", "counterparty"],
      ],
      [
        ["payee", "payees", "recipient", "counterparty"],
        ["never", "not"],
        ["paid", "sent", "transferred"],
        ["before", "previously", "yet", "earlier"],
      ],
      // "the payee is new"
      [
        ["payee", "payees", "recipient", "counterparty", "beneficiary"],
        ["is", "was"],
        ["new", "unseen", "unknown", "first-time", "brand-new"],
      ],
      // "the payee is a payee they have never paid before"
      [
        ["payee", "payees", "recipient", "counterparty", "beneficiary"],
        ["is", "was"],
        ["a", "an", "the"],
        ["payee", "payees", "counterparty", "recipient", "beneficiary"],
        ["that", "which", "who", "the", "this"],
        ["customer", "person", "account-holder", "account", "user", "they", "he", "she"],
        ["has", "have", "had"],
        ["never", "not"],
        ["paid", "transferred", "sent", "before"],
      ],
    ],
  },
  {
    keyword: "counterparty.confirmed_fraud",
    alternatives: [
      [
        ["payee", "payees", "counterparty", "recipient"],
        ["is", "was", "has", "have", "had"],
        ["confirmed", "known", "already", "flagged", "marked"],
        ["as", "by", "to", "for"],
        ["a", "an", "the"],
        ["fraudster", "fraud", "fraudsters", "scammer", "scammers"],
      ],
      // "the payee is a confirmed fraudster"
      [
        ["payee", "payees", "counterparty", "recipient"],
        ["is", "was", "has", "have", "had"],
        ["a", "an", "the"],
        ["confirmed", "known", "already", "flagged", "marked"],
        ["fraudster", "fraud", "fraudsters", "scammer", "scammers"],
      ],
      [
        ["payee", "payees", "counterparty", "recipient"],
        ["has", "have", "had", "is", "was"],
        ["a", "an", "the"],
        ["fraud", "fraudster", "fraudsters", "scammer", "scammers"],
        ["verdict", "on", "record", "flag"],
      ],
      [
        ["confirmed", "known", "already"],
        ["fraud", "fraudster", "fraudsters", "scammer", "scammers"],
        ["payee", "payees", "counterparty"],
      ],
      // "the payee has a fraud verdict on record"
      [
        ["payee", "payees", "counterparty", "recipient"],
        ["has", "have", "had", "is", "was"],
        ["a", "an", "the"],
        ["fraud", "fraudster", "fraudsters", "scammer", "scammers"],
        ["on", "in"],
        ["record", "file", "system", "list"],
      ],
    ],
  },
  {
    keyword: "counterparty.first_seen_days",
    alternatives: [
      [
        ["days", "day"],
        ["since", "ago"],
        ["the", "first"],
        ["payment", "transfer", "paid"],
        ["to", "of"],
        ["the", "this", "that", "same"],
        ["payee", "payees", "counterparty", "recipient"],
      ],
      // "the days since the payee was first seen"
      [
        ["days", "day"],
        ["since", "ago"],
        ["the", "this", "that", "same"],
        ["payee", "payees", "counterparty", "recipient"],
        ["was", "were", "has", "have", "had", "is"],
        ["first", "initially", "originally"],
        ["seen", "met", "paid", "known", "encountered"],
      ],
      // "the number of days since the payee was first seen"
      [
        ["number", "count", "how", "many"],
        ["of"],
        ["days", "day"],
        ["since", "ago"],
        ["the", "this", "that", "same"],
        ["payee", "payees", "counterparty", "recipient"],
        ["was", "were", "has", "have", "had", "is"],
        ["first", "initially", "originally"],
        ["seen", "met", "paid", "known", "encountered"],
      ],
    ],
  },
  {
    keyword: "counterparty.mins_since_beneficiary_add",
    alternatives: [
      [
        ["minutes", "mins", "min"],
        ["since", "ago", "after"],
        ["last", "latest", "most", "recent"],
        ["payee", "beneficiary", "payees", "beneficiaries"],
        ["was", "were", "has", "have", "been", "got", "added", "saved"],
        ["as", "to", "in"],
        ["a", "an", "the"],
        ["beneficiary", "payee", "beneficiaries", "payees"],
      ],
      // "the minutes since the beneficiary was added"
      [
        ["minutes", "mins", "min"],
        ["since", "ago", "after"],
        ["the", "this", "that", "same"],
        ["beneficiary", "beneficiaries", "payee", "payees"],
        ["was", "were", "has", "have", "had", "is", "got", "been"],
        ["added", "saved", "created", "registered", "made"],
      ],
      // "how many minutes ago the beneficiary was added"
      [
        ["beneficiary", "beneficiaries", "payee", "payees"],
        ["was", "were", "has", "have", "had", "is", "got", "been"],
        ["added", "saved", "created", "registered", "made"],
      ],
    ],
  },
  {
    keyword: "txn.geo_is_home",
    alternatives: [
      [
        ["the", "this", "event's", "transaction's", "payment's"],
        ["geo", "location", "city", "district", "place"],
        ["is", "was", "equals", "equal", "matches", "same"],
        ["the", "their", "his", "her", "its", "customer's", "home"],
        ["home", "usual", "home-geo", "homecity", "home-city", "regular", "normal"],
        ["geo", "city", "district", "location", "place", "one"],
      ],
      [
        ["from", "in", "at"],
        ["the", "their", "his", "her", "its", "customer's"],
        ["home", "usual", "home-geo", "regular", "normal"],
        ["city", "geo", "district", "location", "place"],
      ],
      [
        ["is", "was", "equals", "matches"],
        ["the", "their", "his", "her", "its", "customer's"],
        ["home", "usual"],
        ["geo", "city", "district", "location", "place"],
      ],
      // "the geo is the customer's home geo"
      [
        ["the", "this", "event's", "transaction's", "payment's"],
        ["geo", "location", "city", "district", "place"],
        ["is", "was", "equals", "matches"],
        ["the", "their", "his", "her", "its", "customer's"],
        ["home", "usual", "home-geo", "regular", "normal"],
        ["geo", "city", "district", "location", "place"],
      ],
      // "the geo of the transaction is the customer's home geo"
      [
        ["the", "this"],
        ["geo", "location", "city", "district", "place"],
        ["of", "for", "on", "in"],
        ["the", "this"],
        ["event", "transaction", "payment"],
        ["is", "was", "equals", "matches"],
        ["the", "their", "his", "her", "its", "customer's"],
        ["home", "usual", "home-geo", "regular", "normal"],
        ["geo", "city", "district", "location", "place"],
      ],
      // "the location of the transaction is the home geo of the customer"
      [
        ["the", "this"],
        ["geo", "location", "city", "district", "place"],
        ["of", "for", "on", "in"],
        ["the", "this"],
        ["event", "transaction", "payment"],
        ["is", "was", "equals", "matches"],
        ["the", "their", "his", "her", "its", "customer's"],
        ["home", "usual", "home-geo", "regular", "normal"],
        ["geo", "city", "district", "location", "place"],
        ["of", "for"],
        ["the", "this"],
        ["customer", "account-holder", "client"],
      ],
      // "the geo of the transaction is the customer's home geo"
      [
        ["the", "this"],
        ["geo", "location", "city", "district", "place"],
        ["of", "for", "on", "in"],
        ["the", "this"],
        ["event", "transaction", "payment"],
        ["is", "was", "equals", "matches"],
        ["the"],
        ["customer's", "customer", "client"],
        ["home", "usual", "home-geo", "regular", "normal"],
        ["geo", "city", "district", "location", "place"],
      ],
      // "the geo of the transaction is the customer's home city"
      [
        ["the", "this"],
        ["geo", "location", "city", "district", "place"],
        ["of", "for", "on", "in"],
        ["the", "this"],
        ["event", "transaction", "payment"],
        ["is", "was", "equals", "matches"],
        ["the"],
        ["customer's", "customer", "client"],
        ["home", "usual", "home-geo", "regular", "normal"],
        ["city", "geo", "district", "location", "place"],
      ],
    ],
  },
  {
    keyword: "txn.hour",
    alternatives: [
      [
        ["hour", "hour-of-day", "time-of-day"],
        ["of", "when"],
        ["the", "this"],
        ["event", "transaction", "txn", "payment"],
        ["happened", "occurred", "took", "place", "was", "is"],
      ],
      [
        ["hour", "hour-of-day", "time-of-day"],
        ["it", "this", "that"],
        ["happened", "occurred", "was"],
      ],
      [
        ["the", "this"],
        ["hour", "hour-of-day"],
        ["of", "when"],
        ["the", "this"],
        ["event", "transaction", "txn", "payment"],
        ["happened", "occurred", "took", "place", "was", "is"],
      ],
      // "the hour of the day of this event"
      [
        ["the", "this"],
        ["hour", "hour-of-day"],
        ["of", "in"],
        ["the", "this"],
        ["day", "daytime"],
        ["of", "for"],
        ["the", "this"],
        ["event", "transaction", "txn", "payment"],
      ],
      // "the hour of the transaction"
      [
        ["the", "this"],
        ["hour", "hour-of-day"],
        ["of", "for", "in"],
        ["the", "this"],
        ["transaction", "txn", "payment", "event"],
      ],
    ],
  },
  {
    keyword: "account.balance",
    alternatives: [
      [
        ["balance", "available", "funds", "money"],
        ["of", "in", "on"],
        ["the", "this", "that", "their"],
        ["account", "account-id", "accountid"],
        ["before", "just", "still", "remaining", "left"],
      ],
      [
        ["available", "remaining", "usable"],
        ["balance", "funds"],
      ],
      // "the balance of the account" / "the account balance"
      [
        ["balance", "funds"],
        ["of", "in", "on"],
        ["the", "this", "that", "their", "its"],
        ["account", "account-id", "accountid"],
      ],
      [
        ["the", "this", "that", "their", "its"],
        ["account", "account-id", "accountid"],
        ["balance", "funds"],
      ],
    ],
  },
  {
    keyword: "txn.amount_pct_of_monthly_avg",
    alternatives: [
      [
        ["percent", "percentage", "pct", "fraction", "share"],
        ["of", "in"],
        ["the", "this", "customer's", "their"],
        ["monthly", "average", "usual", "normal"],
        ["average", "outgoing", "spending", "amount"],
        ["compared", "versus", "vs", "of", "to", "against"],
        ["the", "this"],
        ["amount", "transaction", "payment"],
      ],
      // "the amount as a percentage of the monthly average"
      [
        ["the", "this"],
        ["amount", "transaction", "payment"],
        ["as", "is", "was"],
        ["a", "the", "an"],
        ["percent", "percentage", "pct", "fraction", "share"],
        ["of", "in"],
        ["the", "this", "customer's", "their"],
        ["monthly", "average", "usual", "normal"],
        ["average", "outgoing", "spending", "amount"],
      ],
      // "the percentage of the monthly average the amount is"
      [
        ["the", "this"],
        ["percent", "percentage", "pct", "fraction", "share"],
        ["of", "in"],
        ["the", "this", "customer's", "their"],
        ["monthly", "average", "usual", "normal"],
        ["average", "outgoing", "spending", "amount"],
        ["the", "this"],
        ["amount", "transaction", "payment"],
        ["is", "was"],
      ],
    ],
  },
];

// ---------------------------------------------------------------------------
// Event field subjects
// ---------------------------------------------------------------------------

const EVENT_FIELD_PATTERNS: SubjectPattern[] = [
  {
    keyword: "event.amount",
    alternatives: [
      [["amount"]],
      [["the", "this", "transaction's", "payment's"], ["amount"]],
    ],
  },
  { keyword: "event.rail", alternatives: [[["rail"], ["of", "used", "is", "was", "sent"]]] },
  {
    // A bare "the rail" or "the transfer rail".
    keyword: "event.rail",
    alternatives: [
      [["rail"], ["of", "used", "is", "was", "sent"]],
      [["the", "this"], ["rail"]],
      [["rail"]],
    ],
  },
  {
    // "the transfer was sent by RTGS", "the rail used was NPSB".
    keyword: "event.rail",
    alternatives: [
      [["transfer", "payment"], ["was", "is", "went", "went-through"], ["sent", "made", "sent-through", "routed", "done"]],
      [["rail"], ["used", "of", "for"], ["the", "this"], ["transfer", "payment"]],
    ],
  },
  {
    keyword: "event.memo",
    alternatives: [
      [["memo"], ["written", "on", "of", "in", "is", "says", "text", "contains", "mentions", "reads"]],
      [["the", "this"], ["memo"]],
      [["memo"]],
    ],
  },
  {
    keyword: "event.geo",
    alternatives: [[["geo", "location", "city", "district"], ["of", "where", "it", "was", "is"]]],
  },
  {
    keyword: "event.device_id",
    alternatives: [
      [["device"], ["used", "id", "of", "on", "was"]],
      [["the", "this"], ["device", "device-id"], ["id", "identifier", "used"]],
      [["the", "this"], ["device", "device-id"]],
    ],
  },
  {
    keyword: "event.success",
    alternatives: [
      [["login"], ["succeeded", "success", "successful", "worked", "was", "is"]],
      [["the", "login"], ["succeeded", "success", "successful", "worked", "was", "is"]],
    ],
  },
  {
    keyword: "event.entry_mode",
    alternatives: [[["entry", "entry-mode", "card-use", "usage"], ["mode", "was", "is", "how"]]],
  },
  {
    keyword: "event.customer.segment",
    alternatives: [
      [["customer's", "customer", "clients", "client"], ["segment", "category", "type", "group"]],
      [["the", "this"], ["customer's", "customer", "clients", "client"], ["segment", "category", "type", "group"]],
      [["the", "this"], ["segment", "category", "type", "group"], ["of", "for"], ["the", "this"], ["customer", "customer's", "client", "account-holder"]],
      // RL section 1.7: a segment "may be said in plain words that fit exactly
      // one value": "the customer is an elderly customer", "elderly customers".
      // The word after the noun must be a form of "be", so that a bare
      // "the customer" never matches here.
      [["customer", "customer's", "clients", "client"], ["is", "are", "was", "were", "be", "being"]],
    ],
  },
  {
    keyword: "event.customer.age_band",
    alternatives: [
      [["customer's", "customer"], ["age", "aged", "age-band", "ageband"]],
      // "the age of the customer is "18-25"". The trailing copula belongs to
      // the subject, or the leftover "customer is ..." would be matched again
      // as the customer's segment.
      [
        ["age", "aged", "age-band", "ageband"],
        ["of", "for"],
        ["the", "this"],
        ["customer", "customer's", "client"],
        ["is", "are", "was", "were"],
      ],
      [
        ["age", "aged", "age-band", "ageband"],
        ["of", "for"],
        ["the", "this"],
        ["customer", "customer's", "client"],
      ],
      [["the", "this"], ["customer's", "customer"], ["age", "aged", "age-band", "ageband"]],
      // "the customer is aged 60 or more", "customers aged 60 or more".
      // The age word must follow the noun, so that this wins over the segment
      // pattern, which also matches "the customer is ...".
      [["customer", "customer's", "clients", "client"], ["is", "are", "was", "were", "be"], ["aged", "age"]],
      [["customer", "customer's", "clients", "client"], ["aged", "age"]],
    ],
  },
  {
    keyword: "event.customer.home_geo",
    alternatives: [
      [["customer's", "customer"], ["home", "usual", "regular"], ["geo", "city", "district", "location"]],
      [["the", "this"], ["customer's", "customer"], ["home", "usual", "regular"], ["geo", "city", "district", "location"]],
      [["the", "this"], ["home", "usual", "regular"], ["geo", "city", "district", "location"], ["of", "for"], ["the", "this"], ["customer", "customer's", "client", "account-holder"]],
    ],
  },
  {
    keyword: "event.customer.avg_monthly_out",
    alternatives: [
      [["monthly"], ["average", "avg"], ["outgoing", "out", "spending", "amount"]],
      [["the", "this"], ["monthly", "average"], ["average", "avg"], ["outgoing", "out", "spending", "amount"]],
      [["the", "this"], ["monthly"], ["average", "avg"], ["outgoing", "out", "spending", "amount"]],
      [["the", "this"], ["average", "avg"], ["monthly"], ["outgoing", "out", "spending", "amount"]],
      [["the", "this"], ["average", "avg"], ["outgoing", "out", "spending"], ["amount", "value"]],
      // "the monthly average outgoing amount"
      [["monthly"], ["average", "avg"], ["outgoing", "out", "spending"], ["amount", "value"]],
      [["the", "this"], ["monthly"], ["average", "avg"], ["outgoing", "out", "spending"], ["amount", "value"]],
      [["the", "this"], ["average", "avg"], ["monthly"], ["outgoing", "out", "spending"], ["amount", "value"]],
      [["the", "this"], ["average"], ["avg"], ["outgoing", "out", "spending"], ["amount", "value"]],
    ],
  },
  {
    keyword: "event.customer.account_age_days",
    alternatives: [
      [["account"], ["age", "old", "opened"], ["in", "for"], ["days", "day"]],
      [["the", "this"], ["age", "old", "opened"], ["of", "for"], ["the", "this"], ["account", "customer"], ["in", "for"], ["days", "day"]],
    ],
  },
  {
    keyword: "event.customer.last_active_days",
    alternatives: [
      [["last", "previously"], ["active", "activity"], ["in", "for"], ["days", "day"]],
      [["the", "this"], ["days", "day"], ["since", "ago"], ["the", "this"], ["customer", "customer's", "client"], ["was", "were", "has", "have", "had", "is"], ["last", "previously", "most", "recent"], ["active", "activity"]],
      [["the", "this"], ["last", "previously", "most", "recent"], ["active", "activity"], ["days", "day"], ["of", "for"], ["the", "this"], ["customer", "customer's", "client"]],
      // "the customer's account has been inactive for 90 days",
      // "the customer has not been active for 90 days".
      [["the", "this"], ["customer's", "customer"], ["account", "has", "have", "had"], ["has", "have", "had", "is", "was", "been", "be"]],
      [["inactive", "dormant", "inactivity"], ["for", "in"], ["days", "day"]],
    ],
  },
  { keyword: "event.method", alternatives: [[["password"], ["was", "reset", "reset-method", "method"]]] },
  { keyword: "event.verdict", alternatives: [[["verdict"], ["was", "is", "of", "said"]]] },
  {
    keyword: "event.merchant.category",
    alternatives: [
      [["merchant's", "merchant"], ["category", "sells", "type"]],
      [["the", "this"], ["merchant's", "merchant"], ["category", "sells", "type"]],
      [["the", "this"], ["category", "type"], ["of", "for"], ["the", "this"], ["merchant's", "merchant"]],
    ],
  },
  {
    keyword: "event.merchant.country",
    alternatives: [
      [["merchant's", "merchant"], ["country"]],
      [["the", "this"], ["merchant's", "merchant"], ["country"]],
      [["the", "this"], ["country"], ["of", "for"], ["the", "this"], ["merchant's", "merchant"]],
    ],
  },
  {
    keyword: "event.biller_category",
    alternatives: [
      [["bill's", "bill", "biller"], ["category", "type", "kind"]],
      [["the", "this"], ["bill's", "bill", "biller"], ["category", "type", "kind"]],
      [["the", "this"], ["category", "type", "kind"], ["of", "for"], ["the", "this"], ["bill's", "bill", "biller"]],
    ],
  },
  {
    keyword: "event.source",
    alternatives: [
      [["salary"], ["came", "was", "from", "source", "paid", "by"]],
      [["the", "this"], ["source"], ["of", "for"], ["the", "this"], ["salary", "salary-payment"]],
      [["the", "this"], ["salary"], ["came", "was", "from", "paid", "by"]],
    ],
  },
  {
    keyword: "event.source_country",
    alternatives: [
      [["remittance"], ["came", "was", "from", "country"]],
      [["the", "this"], ["remittance"], ["came", "was", "from", "country"]],
      [["the", "this"], ["country"], ["of", "for"], ["the", "this"], ["remittance"]],
    ],
  },
  {
    keyword: "event.counterparty.account_id",
    alternatives: [
      [["payee's", "payee", "counterparty"], ["account", "account-id", "id"]],
      [["the", "this"], ["payee's", "payee", "counterparty"], ["account", "account-id"]],
      [["the", "this"], ["account", "account-id"], ["of", "for"], ["the", "this"], ["payee's", "payee", "counterparty"]],
    ],
  },
  {
    keyword: "event.counterparty.name",
    alternatives: [
      [["payee's", "payee", "counterparty"], ["name"]],
      [["the", "this"], ["payee's", "payee", "counterparty"], ["name"]],
      [["the", "this"], ["name"], ["of", "for"], ["the", "this"], ["payee's", "payee", "counterparty"]],
    ],
  },
  {
    keyword: "event.counterparty.bank",
    alternatives: [
      [["payee's", "payee", "counterparty"], ["bank"]],
      [["the", "this"], ["payee's", "payee", "counterparty"], ["bank"]],
      [["the", "this"], ["bank"], ["of", "for"], ["the", "this"], ["payee's", "payee", "counterparty"]],
    ],
  },
  {
    keyword: "event.counterparty.first_seen",
    alternatives: [
      [["payee", "counterparty"], ["was"], ["first"], ["paid", "seen"]],
      [["the", "this"], ["payee", "counterparty"], ["was"], ["first"], ["paid", "seen"]],
      [["the", "this"], ["first", "first-seen"], ["seen"], ["of", "for"], ["the", "this"], ["payee", "counterparty"]],
      // "the payee's first seen date", "the date this payee was first seen".
      [["payee's", "payee", "counterparty"], ["first"], ["seen", "paid"], ["date", "day"]],
      [["first", "first-seen"], ["seen", "paid"], ["date", "day"], ["of", "for"], ["the", "this"], ["payee", "counterparty"]],
      [["the", "this"], ["payee's", "payee", "counterparty"], ["first", "first-seen"], ["seen", "paid"], ["date", "day"]],
    ],
  },
  {
    keyword: "event.card_id",
    alternatives: [
      [["card"], ["used", "id", "number"]],
      [["the", "this"], ["card", "card-id"], ["id", "identifier", "number", "used"]],
    ],
  },
  {
    keyword: "event.agent_id",
    alternatives: [
      [["agent"], ["who", "that", "id", "paid"]],
      [["the", "this"], ["agent", "agent-id"], ["id", "identifier"]],
      [["the", "this"], ["agent"], ["who", "that", "paid"]],
    ],
  },
  {
    keyword: "event.new_device_id",
    alternatives: [
      [["new", "replacement"], ["device"], ["id", "after"]],
      [["the", "this"], ["new", "replacement"], ["device", "device-id"], ["id", "identifier"]],
      [["the", "this"], ["new", "replacement"], ["device", "device-id"]],
    ],
  },
  {
    keyword: "event.old_device_id",
    alternatives: [
      [["old", "previous"], ["device"], ["id", "before"]],
      [["the", "this"], ["old", "previous"], ["device", "device-id"], ["id", "identifier"]],
      [["the", "this"], ["old", "previous"], ["device", "device-id"]],
    ],
  },
  {
    keyword: "event.beneficiary.account_id",
    alternatives: [
      [["beneficiary's", "beneficiary"], ["account", "account-id", "id"]],
      [["the", "this"], ["beneficiary's", "beneficiary"], ["account", "account-id"]],
      [["the", "this"], ["account", "account-id"], ["of", "for"], ["the", "this"], ["beneficiary's", "beneficiary"]],
    ],
  },
  {
    keyword: "event.beneficiary.bank",
    alternatives: [
      [["beneficiary's", "beneficiary"], ["bank"]],
      [["the", "this"], ["beneficiary's", "beneficiary"], ["bank"]],
      [["the", "this"], ["bank"], ["of", "for"], ["the", "this"], ["beneficiary's", "beneficiary"]],
    ],
  },
  {
    keyword: "event.beneficiary.name",
    alternatives: [
      [["beneficiary's", "beneficiary"], ["name"]],
      [["the", "this"], ["beneficiary's", "beneficiary"], ["name"]],
      [["the", "this"], ["name"], ["of", "for"], ["the", "this"], ["beneficiary's", "beneficiary"]],
    ],
  },
  { keyword: "event.ref_seq", alternatives: [[["ref", "referenced", "reference"], ["seq", "sequence"]]] },
  {
    keyword: "event.type",
    alternatives: [
      [["the"], ["type", "event-type", "kind"], ["of"], ["the", "this"], ["event", "transaction", "payment"]],
      [["the", "this"], ["event", "transaction", "payment"], ["type", "kind"]],
    ],
  },
  {
    keyword: "event.account_id",
    alternatives: [
      [["the", "this"], ["account", "account-id", "accountid"], ["of"], ["the", "this"], ["sender", "customer"]],
      [["the", "this"], ["sender's", "sender", "customer's", "customer"], ["account", "account-id", "accountid"]],
    ],
  },
  {
    keyword: "event.customer.id",
    alternatives: [
      [["the", "this"], ["customer", "customer-id"], ["id", "identifier"]],
      [["the", "this"], ["customer's", "customer"], ["id", "identifier"]],
    ],
  },
  {
    keyword: "event.merchant.id",
    alternatives: [
      [["the", "this"], ["merchant", "merchant-id"], ["id", "identifier"]],
      [["the", "this"], ["merchant's", "merchant"], ["id", "identifier"]],
    ],
  },
];

// ---------------------------------------------------------------------------
// The full ordered pattern list
// ---------------------------------------------------------------------------

/**
 * Most specific first. Built-in facts and features are matched before event
 * fields, because the phrase "the customer's SIM was swapped 60 minutes ago"
 * contains "customer" and would otherwise look like `event.customer.segment`.
 */
export const SUBJECT_PATTERNS: SubjectPattern[] = [
  ...BUILT_IN_PATTERNS,
  ...FEATURE_PATTERNS,
  ...EVENT_FIELD_PATTERNS,
];

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/**
 * Words that may be skipped between two matched groups.
 *
 * These must be pure filler: a word that carries meaning in any pattern (like
 * "was" or "is") may not be here, or the skip would eat it.
 *
 * "and" and "or" are deliberately not here. They are the connectors between
 * two clauses, so a subject that starts before one of them would swallow it
 * and the grouping of the condition would be lost.
 */
const SKIPPABLE = new Set([
  "the",
  "a",
  "an",
  ",",
  "of",
  "in",
  "on",
  "at",
  "to",
  "for",
  "from",
  "by",
  "with",
  "that",
  "this",
  "their",
  "his",
  "her",
  "its",
  "same",
  "own",
  "also",
  "any",
  "some",
]);

/**
 * Match a subject pattern against a token window.
 *
 * Returns the end index (exclusive) of the match, or null. Groups may be
 * separated by skippable words.
 *
 * Two pseudo-groups match multi-word phrases:
 *   `<NUMBER>`  a numeric token, e.g. "60"
 *   `<BOUND>`   a bound phrase, e.g. "or more", "or less", "more than",
 *               "at least", "at most"
 */
/** Does a group match this word? */
function groupMatches(group: WordGroup, word: string): boolean {
  // The optional outgoing-kinds list may match nothing at all, so the filler
  // skip must never step over a word on its account.
  if (group.includes(OPTIONAL_OUTGOING_LIST_GROUP)) {
    return true;
  }

  // A pseudo-group matches by its own matcher, but the filler skip needs to
  // know when a word could *start* the group, so it does not eat it.
  if (group.includes(BOUND_GROUP)) {
    if (BOUND_START_WORDS.has(word)) {
      return true;
    }
  }

  if (group.includes(LOGIN_GROUP)) {
    if (LOGIN_START_WORDS.has(word)) {
      return true;
    }
  }

  if (group.includes(CASH_OUT_GROUP)) {
    if (CASH_OUT_START_WORDS.has(word)) {
      return true;
    }
  }

  if (group.includes(AGENT_GROUP)) {
    if (AGENT_START_WORDS.has(word)) {
      return true;
    }
  }

  if (
    group.includes(SAME_ACCOUNT_GROUP) ||
    group.includes(SAME_CUSTOMER_GROUP) ||
    group.includes(SAME_CARD_GROUP) ||
    group.includes(SAME_DEVICE_GROUP) ||
    group.includes(SAME_CUSTOMER_OR_ACCOUNT_GROUP)
  ) {
    if (SAME_START_WORDS.has(word)) {
      return true;
    }
  }

  if (group.includes(NUMBER_GROUP)) {
    if (/^-?\d+$/.test(word)) {
      return true;
    }
  }

  return group.some((candidate) => stemsMatch(word, candidate));
}

/** Words that can begin a "the same X" phrase. */
const SAME_START_WORDS = new Set([
  "of",
  "on",
  "from",
  "by",
  "in",
  "for",
  "to",
  "with",
  "using",
  "the",
  "this",
  "that",
  "their",
  "its",
  "his",
  "her",
  "same",
  "own",
  "account",
  "accounts",
  "customer",
  "customers",
  "client",
  "clients",
  "user",
  "person",
  "holder",
  "card",
  "cards",
  "device",
  "devices",
  "handset",
  "phone",
  "phones",
]);

/** Words that can begin a bound phrase. */
const BOUND_START_WORDS = new Set([
  "or",
  "at",
  "no",
  "not",
  "more",
  "less",
  "greater",
  "fewer",
  "most",
  "least",
]);

/** Words that can begin the name of a login. */
const LOGIN_START_WORDS = new Set([
  "login",
  "logins",
  "log",
  "logged",
  "log-in",
  "signin",
  "sign-in",
  "sign",
  "signed",
]);

/** Words that can begin the name of a cash-out. */
const CASH_OUT_START_WORDS = new Set([
  "mfs",
  "mobile",
  "cash-out",
  "cashout",
  "cash-outs",
  "cashouts",
  "withdrawal",
  "withdrawals",
]);

/** Words that can begin the name of an MFS agent. */
const AGENT_START_WORDS = new Set([
  "agent",
  "agents",
  "mfs",
  "mobile",
  "cash-out",
  "cashout",
]);

export function matchAlternative(tokens: string[], start: number, groups: WordGroup[]): number | null {
  let cursor = start;

  for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
    const group = groups[groupIndex]!;

    // Skip filler between groups. The skip stops as soon as the current group
    // could match the word, so a group like ["in"] is not eaten by the skip,
    // and a leading article ("the number of ...") is stepped over.
    while (
      cursor < tokens.length &&
      SKIPPABLE.has(tokens[cursor]!) &&
      !groupMatches(group, tokens[cursor]!)
    ) {
      cursor += 1;
    }

    if (cursor >= tokens.length) {
      return null;
    }

    // Pseudo-groups.
    if (group.includes(NUMBER_GROUP)) {
      if (!/^-?\d+$/.test(tokens[cursor]!)) {
        return null;
      }
      cursor += 1;
      continue;
    }

    if (group.includes(BOUND_GROUP)) {
      const bound = matchBound(tokens, cursor);
      if (bound === null) {
        return null;
      }
      cursor = bound;
      continue;
    }

    if (group.includes(OUTGOING_LIST_GROUP)) {
      const list = matchOutgoingKinds(tokens, cursor);
      if (list === null) {
        return null;
      }
      cursor = list;
      continue;
    }

    if (group.includes(OPTIONAL_OUTGOING_LIST_GROUP)) {
      // Match the list only when it is really there; otherwise move on.
      const list = matchOutgoingKinds(tokens, cursor);
      if (list !== null) {
        cursor = list;
      }
      continue;
    }

    if (group.includes(LOGIN_GROUP)) {
      const login = matchLogin(tokens, cursor);
      if (login === null) {
        return null;
      }
      cursor = login;
      continue;
    }

    if (group.includes(CASH_OUT_GROUP)) {
      const cashOut = matchCashOut(tokens, cursor);
      if (cashOut === null) {
        return null;
      }
      cursor = cashOut;
      continue;
    }

    if (group.includes(AGENT_GROUP)) {
      const agent = matchAgent(tokens, cursor);
      if (agent === null) {
        return null;
      }
      cursor = agent;
      continue;
    }

    if (group.includes(SAME_ACCOUNT_GROUP)) {
      const same = matchSame(tokens, cursor, ACCOUNT_NOUNS);
      if (same === null) {
        return null;
      }
      cursor = same;
      continue;
    }

    if (group.includes(SAME_CUSTOMER_GROUP)) {
      const same = matchSame(tokens, cursor, CUSTOMER_NOUNS);
      if (same === null) {
        return null;
      }
      cursor = same;
      continue;
    }

    if (group.includes(SAME_CARD_GROUP)) {
      const same = matchSame(tokens, cursor, CARD_NOUNS);
      if (same === null) {
        return null;
      }
      cursor = same;
      continue;
    }

    if (group.includes(SAME_DEVICE_GROUP)) {
      const same = matchSame(tokens, cursor, DEVICE_NOUNS);
      if (same === null) {
        return null;
      }
      cursor = same;
      continue;
    }

    if (group.includes(SAME_CUSTOMER_OR_ACCOUNT_GROUP)) {
      const same = matchSame(tokens, cursor, [
        ...CUSTOMER_NOUNS,
        "account",
        "accounts",
        "user",
        "person",
        "holder",
      ]);
      if (same === null) {
        return null;
      }
      cursor = same;
      continue;
    }

    const word = tokens[cursor]!;

    if (!groupMatches(group, word)) {
      return null;
    }

    cursor += 1;
  }

  return cursor;
}

/**
 * Match the list of the four kinds of outgoing payment at `index`.
 *
 * The desk always says them all: "transfers, MFS cash-outs, card payments or
 * bill payments". The words are separated by commas and "or", and the list may
 * be wrapped in parentheses. Return the index just past the list, or null.
 */
function matchOutgoingKinds(tokens: string[], index: number): number | null {
  let cursor = index;

  // An opening parenthesis is optional.
  if (tokens[cursor] === "(") {
    cursor += 1;
  }

  // The list must name all four kinds, in the desk's order.
  const kinds: Array<{ words: string[]; optional?: boolean }> = [
    { words: ["transfer", "transfers"] },
    { words: ["mfs", "mobile"] },
    { words: ["cash-out", "cash-outs", "cashout", "cashouts"] },
    { words: ["card", "cards"] },
    { words: ["payment", "payments"] },
    { words: ["bill", "bills"] },
    { words: ["payment", "payments"] },
  ];

  for (let index2 = 0; index2 < kinds.length; index2 += 1) {
    const kind = kinds[index2]!;

    // Skip separators: commas, "or", "and", parentheses.
    while (cursor < tokens.length && isSeparator(tokens[cursor]!)) {
      cursor += 1;
    }

    if (cursor >= tokens.length) {
      return null;
    }

    // The list may name its first item with an article: "(a transfer, ...)".
    if (index2 === 0) {
      while (
        cursor < tokens.length &&
        (tokens[cursor] === "a" || tokens[cursor] === "an" || tokens[cursor] === "the")
      ) {
        cursor += 1;
      }
      if (cursor >= tokens.length) {
        return null;
      }
    }

    const word = tokens[cursor]!;
    if (!kind.words.some((candidate) => stemsMatch(word, candidate))) {
      return null;
    }

    cursor += 1;
  }

  // A closing parenthesis is optional.
  if (tokens[cursor] === ")") {
    cursor += 1;
  }

  return cursor;
}

/** Words that separate the items of the outgoing-kinds list. */
function isSeparator(word: string): boolean {
  return word === "," || word === "or" || word === "and" || word === "(" || word === ")";
}

/**
 * Match the name of an MFS agent at `index`: "MFS agent", "cash-out agent",
 * "agent", "agents".
 * Return the index just past it, or null.
 */
function matchAgent(tokens: string[], index: number): number | null {
  const word = tokens[index];
  if (word === undefined) {
    return null;
  }

  const agentWords = ["agent", "agents", "mfs-agent", "mfs-agents", "cash-out-agent", "cash-out-agents"];
  const isAgent = (value: string | undefined): boolean =>
    value !== undefined && agentWords.some((candidate) => stemsMatch(value, candidate));

  // "MFS agent", "cash-out agent".
  if (stemsMatch(word, "mfs") || stemsMatch(word, "mobile") || stemsMatch(word, "cash-out")) {
    if (isAgent(tokens[index + 1])) {
      return index + 2;
    }
  }

  // "agent", "agents".
  if (isAgent(word)) {
    return index + 1;
  }

  return null;
}

/**
 * Match the name of a login at `index`: "login", "log in", "sign-in", "sign in".
 * Return the index just past it, or null.
 */
function matchLogin(tokens: string[], index: number): number | null {
  const word = tokens[index];
  if (word === undefined) {
    return null;
  }

  // The two-word forms: "log in", "sign in", "logged in", "signed in".
  const twoWord: Array<[string, string]> = [
    ["log", "in"],
    ["sign", "in"],
    ["logged", "in"],
    ["signed", "in"],
    ["log", "into"],
    ["sign", "into"],
  ];

  for (const [first, second] of twoWord) {
    if (stemsMatch(word, first) && tokens[index + 1] === second) {
      return index + 2;
    }
  }

  // The one-word forms: "login", "logins", "sign-in", "signin".
  if (LOGIN_WORDS.some((candidate) => stemsMatch(word, candidate))) {
    return index + 1;
  }

  return null;
}

/**
 * Match the name of a cash-out at `index`.
 *
 * The desk says "MFS cash-out", "mobile financial service cash-out",
 * "cash-out" or "withdrawal", so the phrase is up to four words long.
 * Return the index just past it, or null.
 */
function matchCashOut(tokens: string[], index: number): number | null {
  const word = tokens[index];
  if (word === undefined) {
    return null;
  }

  const cashOutWords = [
    "cash-out",
    "cashout",
    "cash-outs",
    "cashouts",
    "withdrawal",
    "withdrawals",
  ];

  // "mobile financial service cash-out".
  if (stemsMatch(word, "mobile")) {
    const service = tokens[index + 1];
    const kind = tokens[index + 2];
    const tail = tokens[index + 3];
    if (
      service !== undefined &&
      stemsMatch(service, "financial") &&
      kind !== undefined &&
      stemsMatch(kind, "service") &&
      tail !== undefined &&
      cashOutWords.some((candidate) => stemsMatch(tail, candidate))
    ) {
      return index + 4;
    }
  }

  // "MFS cash-out", "mobile cash-out".
  if (stemsMatch(word, "mfs") || stemsMatch(word, "mobile")) {
    const tail = tokens[index + 1];
    if (tail !== undefined && cashOutWords.some((candidate) => stemsMatch(tail, candidate))) {
      return index + 2;
    }
  }

  // "cash-out", "withdrawal".
  if (cashOutWords.some((candidate) => stemsMatch(word, candidate))) {
    return index + 1;
  }

  return null;
}

/** Match a bound phrase at `index`; return the index just past it, or null. */
function matchBound(tokens: string[], index: number): number | null {
  const word = tokens[index]!;
  const next = tokens[index + 1] ?? "";
  const afterNext = tokens[index + 2] ?? "";

  // "or more" / "or less" / "or fewer" (the number comes before).
  if (word === "or" && (next === "more" || next === "less" || next === "fewer")) {
    return index + 2;
  }

  // "at least" / "at most".
  if (word === "at" && (next === "least" || next === "most")) {
    return index + 2;
  }

  // "no more than" / "not more than" / "not less than".
  if (
    (word === "no" || word === "not") &&
    (next === "more" || next === "less") &&
    afterNext === "than"
  ) {
    return index + 3;
  }

  // "more than" / "less than" / "greater than" / "fewer than".
  if (
    (word === "more" || word === "less" || word === "greater" || word === "fewer") &&
    next === "than"
  ) {
    return index + 2;
  }

  return null;
}

/**
 * Compare two words ignoring a trailing "s", so "payment" matches
 * "payments" and "swap" matches "swapped".
 *
 * A quoted value keeps its quotes in the compiler's word list, so the quotes
 * are stripped before the comparison.
 */
export function stemsMatch(word: string, candidate: string): boolean {
  const bare = (value: string): string =>
    value.startsWith('"') && value.endsWith('"') && value.length > 1
      ? value.slice(1, -1)
      : value;

  const left = bare(word);
  const right = bare(candidate);

  if (left === right) {
    return true;
  }

  const singular = (value: string): string =>
    value.endsWith("s") && !value.endsWith("ss") ? value.slice(0, -1) : value;

  return singular(left) === singular(right);
}

/**
 * Find the subject of a clause.
 *
 * `tokens` is the clause as lowercase words. The match is LEFTMOST-LONGEST: the
 * earliest start wins, and among matches at the same start the longest wins.
 *
 * One exception: an event field never wins over a built-in or a feature that
 * *contains* it. "the sum of the amounts of outgoing payments" is a feature,
 * not the event field "the amount" that hides inside it. The event field is
 * only taken when no richer subject covers it.
 */
export function matchSubject(tokens: string[], start = 0, end = tokens.length): SubjectMatch | null {
  // The best match per kind, so an event field can be overruled by a richer
  // subject that contains it.
  let bestEventField: SubjectMatch | null = null;
  let bestRich: SubjectMatch | null = null;

  for (const pattern of SUBJECT_PATTERNS) {
    const isEventField = EVENT_FIELD_PATTERNS.includes(pattern);

    for (const alternative of pattern.alternatives) {
      for (let begin = start; begin < end; begin += 1) {
        const finish = matchAlternative(tokens, begin, alternative);
        if (finish === null || finish > end) {
          continue;
        }

        const match: SubjectMatch = { keyword: pattern.keyword, start: begin, end: finish };

        if (isEventField) {
          if (isBetter(match, bestEventField)) {
            bestEventField = match;
          }
        } else if (isBetter(match, bestRich)) {
          bestRich = match;
        }
      }
    }
  }

  // A richer subject that covers the event field wins; otherwise the one that
  // starts earlier wins.
  if (bestRich !== null && bestEventField !== null) {
    const covers = bestRich.start <= bestEventField.start && bestRich.end >= bestEventField.end;
    if (covers) {
      return bestRich;
    }
    return bestRich.start <= bestEventField.start ? bestRich : bestEventField;
  }

  return bestRich ?? bestEventField;
}

/** Is `candidate` a better match than `current`? Leftmost, then longest. */
function isBetter(candidate: SubjectMatch, current: SubjectMatch | null): boolean {
  if (current === null) {
    return true;
  }
  if (candidate.start !== current.start) {
    return candidate.start < current.start;
  }
  return candidate.end - candidate.start > current.end - current.start;
}

// ---------------------------------------------------------------------------
// Sanity: every keyword the patterns can produce must exist in the table
// ---------------------------------------------------------------------------

const KNOWN_KEYWORDS = new Set<string>([
  ...ALL_FEATURES.map((spec) => spec.keyword),
  ...BUILT_IN_FACTS.map((spec) => spec.keyword),
  ...EVENT_FIELDS.map((spec) => spec.keyword),
]);

for (const pattern of SUBJECT_PATTERNS) {
  if (!KNOWN_KEYWORDS.has(pattern.keyword)) {
    throw new Error(`subject pattern references unknown keyword: ${pattern.keyword}`);
  }
}
