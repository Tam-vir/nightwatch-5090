/**
 * The shared vocabulary of the desk (RL section 1.7).
 *
 * Every keyword of the table is named by its meaning, never by a code name.
 * This module holds the phrase fragments that name those meanings, so the
 * compiler's phrase patterns and the wording it recognises for operators,
 * connectors and outcomes all live in one place.
 */

/**
 * The four kinds of outgoing payment. RL section 1.7: "Outgoing payments are
 * always said with their four kinds."
 */
export const OUTGOING_KINDS = [
  ["transfer", "transfers"],
  ["mfs", "mobile-financial-service", "mobile-financial-services"],
  ["cash-out", "cash-outs", "cashout", "cashouts", "cash"],
  ["card", "cards"],
  ["payment", "payments"],
  ["bill", "bills"],
] as const;

/** Singular forms of the four kinds, for phrases like "a transfer". */
export const OUTGOING_KIND_SINGULAR = [
  ["transfer", "transfers"],
  ["mfs", "cash-out", "cashouts", "cashout"],
  ["card", "cards"],
  ["bill", "bills"],
] as const;

/** Phrases that name the four kinds as a set: "(transfers, MFS cash-outs, card payments or bill payments)". */
export const OUTGOING_KIND_LIST = [
  "transfers",
  "mfs",
  "cash-outs",
  "cashouts",
  "cash-out",
  "card",
  "payments",
  "bill",
];

/** Words that name a customer in the desk's speech. */
export const CUSTOMER_WORDS = [
  "customer",
  "account-holder",
  "account",
  "client",
  "user",
  "person",
  "holder",
];

/** Words that name the payee of a transfer. */
export const PAYEE_WORDS = [
  "payee",
  "counterparty",
  "beneficiary",
  "recipient",
  "payees",
];

/** Words that name the device. */
export const DEVICE_WORDS = ["device", "devices", "handset", "phone", "phones", "handset-id"];

/** Words that name a card. */
export const CARD_WORDS = ["card", "cards"];

/** Words that name the MFS agent. */
export const AGENT_WORDS = ["agent", "agents"];

/** Words that name a merchant. */
export const MERCHANT_WORDS = ["merchant", "merchants"];

/** Words that name a bill / biller. */
export const BILLER_WORDS = ["bill", "bills", "biller", "billers"];

/** Words that name a city or district. */
export const GEO_WORDS = ["geo", "city", "district", "location", "place"];

/** Words that name a memo. */
export const MEMO_WORDS = ["memo", "memos", "note", "notes", "reference", "references", "message"];

/** Words that name a password reset. */
export const RESET_WORDS = ["password", "pin", "credentials"];

/** Words that name a login. */
export const LOGIN_WORDS = ["login", "logins", "sign-in", "signin", "log-in"];

/** Words that name a SIM swap. */
export const SIM_WORDS = ["sim", "sim-card", "simcard", "sim-card"];

/** Words that name a device change. */
export const DEVICE_CHANGE_WORDS = ["device-change", "device-changes", "device-change"];

/** Words that mean "earlier than now". */
export const RECENT_WORDS = ["last", "latest", "most", "recent", "previous", "previously"];

/** Words that mean a count or a number of things. */
export const COUNT_WORDS = ["number", "count", "amount", "how", "many", "total"];

/** Words that mean "different from each other". */
export const DISTINCT_WORDS = ["different", "distinct", "unique", "separate"];

/** Words that mean a sum. */
export const SUM_WORDS = ["sum", "total", "combined", "aggregate"];

/** Words that mean the largest one. */
export const MAX_WORDS = ["largest", "highest", "biggest", "maximum", "max", "greatest"];

/** Words that mean a value that is small. */
export const SMALL_WORDS = ["small", "tiny", "low-value", "little", "cheap", "low"];

/** Words that mean a value that is big. */
export const BIG_WORDS = ["big", "large", "huge", "high-value"];

/** Connectors that join conditions. */
export const AND_WORDS = ["and"];
export const OR_WORDS = ["or"];
export const BOTH_WORDS = ["both"];
export const EITHER_WORDS = ["either"];
