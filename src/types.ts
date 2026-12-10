/**
 * Shared types for the Night Watch rule engine.
 *
 * References are to the problem statement (PS) and the rule language (RL) PDFs:
 *   - PS section 7  = request schema
 *   - PS section 8  = response schema and errors
 *   - PS section 10 = bank mechanics
 *   - RL section 1  = the rule language
 */

// ---------------------------------------------------------------------------
// Primitive value types
// ---------------------------------------------------------------------------

/** A JSON value that can live in a fact or a rule value. */
export type FactValue =
  | string
  | number
  | boolean
  | null
  | FactValue[]
  | { [key: string]: FactValue };

/** `null` is used in `facts` for a missing value. */
export type FactResult = FactValue;

// ---------------------------------------------------------------------------
// Condition forms (RL section 1.3)
// ---------------------------------------------------------------------------

export type Operator =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "in"
  | "not_in"
  | "contains_any"
  | "is_missing";

export interface LeafCondition {
  fact: string;
  op: Operator;
  value: FactValue;
}

export interface AllCondition {
  all: Condition[];
}

export interface AnyCondition {
  any: Condition[];
}

export interface NotCondition {
  not: Condition;
}

export type Condition = LeafCondition | AllCondition | AnyCondition | NotCondition;

export type Decision = "APPROVE" | "HOLD" | "DECLINE";

export type RuleDecision = Decision | "ACK";

export type ReasonCode =
  | "ACCOUNT_TAKEOVER"
  | "MULE_ACTIVITY"
  | "SOCIAL_ENGINEERING_SCAM"
  | "CARD_TESTING"
  | "DORMANT_REACTIVATION"
  | "NONE"
  | "ACCOUNT_FROZEN"
  | "INSUFFICIENT_FUNDS"
  | "HOLD_CAPACITY_EXCEEDED";

export interface CompiledOutcome {
  decision: Decision;
  reason: ReasonCode;
  /** Only on DECLINE rules. A HOLD rule omits this key entirely. */
  freeze?: boolean;
}

export interface CompiledRule {
  id: string;
  priority: number;
  enabled: boolean;
  when: Condition;
  then: CompiledOutcome;
  stop: boolean;
  /**
   * The features and built-in facts this rule reads, excluding `event.*` fields.
   * PS section 8.2: the response's `facts` is the union over enabled rules of
   * the live ruleset.
   */
  factsRead: string[];
  /** True when a condition clause could not be compiled and was degraded. */
  degraded: boolean;
}

export interface CompiledRuleset {
  version: string;
  default: { decision: Decision; reason: ReasonCode };
  rules: CompiledRule[];
  /** Union of `factsRead` over the ENABLED rules only. */
  factsRead: string[];
  degraded: boolean;
}

// ---------------------------------------------------------------------------
// Ruleset as received from the grader (RL section 1.1)
// ---------------------------------------------------------------------------

export interface RawRule {
  id: string;
  priority: number;
  enabled: boolean;
  text: string;
}

export interface RawRuleset {
  version: string;
  default: { decision: string; reason: string };
  rules: RawRule[];
}

// ---------------------------------------------------------------------------
// Events (PS section 7)
// ---------------------------------------------------------------------------

export type EventType =
  | "ANALYST_VERDICT"
  | "BENEFICIARY_ADD"
  | "BILL_PAY"
  | "CARD_TXN"
  | "DEVICE_CHANGE"
  | "LOGIN"
  | "MFS_CASHOUT"
  | "PASSWORD_RESET"
  | "REMITTANCE_IN"
  | "RULES_UPDATE"
  | "SALARY_CREDIT"
  | "SESSION_END"
  | "SESSION_START"
  | "SIM_SWAP"
  | "TRANSFER";

export interface CustomerBlock {
  id: string;
  segment?: string;
  age_band?: string;
  account_age_days?: number;
  last_active_days?: number;
  avg_monthly_out?: number;
  home_geo?: string;
}

export interface CounterpartyBlock {
  account_id: string;
  bank?: string;
  name?: string;
  first_seen?: string | null;
}

export interface BeneficiaryBlock {
  account_id: string;
  bank?: string;
  name?: string;
}

export interface MerchantBlock {
  id?: string;
  category?: string;
  country?: string;
}

export interface SessionConfig {
  night_start?: string;
  night_end?: string;
  hold_capacity_per_hour: number;
  gap_timeout_ms: number;
  accounts: Array<{ account_id: string; customer_id: string; balance: number }>;
  rules: RawRuleset;
}

export interface NightEvent {
  session_id: string;
  seq: number;
  type: string;
  ts: string;
  received_at: string;
  customer?: CustomerBlock;
  account_id?: string;
  amount?: number;
  rail?: string;
  device_id?: string;
  geo?: string;
  memo?: string | null;
  agent_id?: string;
  card_id?: string;
  entry_mode?: string;
  biller_category?: string;
  source?: string;
  source_country?: string;
  success?: boolean;
  old_device_id?: string;
  new_device_id?: string;
  method?: string;
  ref_seq?: number;
  verdict?: string;
  counterparty?: CounterpartyBlock;
  beneficiary?: BeneficiaryBlock;
  merchant?: MerchantBlock;
  config?: SessionConfig;
  rules?: RawRuleset;
  [key: string]: unknown;
}

/** A history entry: the event plus what the engine did with it. */
export interface ProcessedEvent {
  seq: number;
  event: NightEvent;
  /** Epoch milliseconds of `ts`. */
  tsMs: number;
  /** Dhaka clock hour of `ts`, 0-23. */
  hour: number;
  decision: RuleDecision;
  /** Present on money-out events. */
  amount?: number;
  accountId?: string;
}

// ---------------------------------------------------------------------------
// Response (PS section 8)
// ---------------------------------------------------------------------------

export interface FreezeAction {
  type: "FREEZE";
  account_id: string;
}

export interface DecisionResponse {
  decision: RuleDecision;
  reason_codes: ReasonCode[];
  matched_rules: string[];
  actions: FreezeAction[];
  balance_after?: number;
  facts?: Record<string, FactResult>;
  explanation?: string;
}

export type ErrorCode =
  | "MALFORMED_JSON"
  | "MISSING_FIELD"
  | "INVALID_FIELD"
  | "UNKNOWN_TYPE"
  | "UNKNOWN_SESSION"
  | "UNKNOWN_ACCOUNT"
  | "PAYLOAD_MISMATCH"
  | "STALE_SEQ"
  | "COMPILATION_FAILED";

export interface ErrorResponse {
  error: ErrorCode;
}

export const ERROR_STATUS: Record<ErrorCode, number> = {
  MALFORMED_JSON: 400,
  MISSING_FIELD: 400,
  INVALID_FIELD: 400,
  UNKNOWN_TYPE: 400,
  UNKNOWN_SESSION: 400,
  UNKNOWN_ACCOUNT: 400,
  PAYLOAD_MISMATCH: 409,
  STALE_SEQ: 409,
  COMPILATION_FAILED: 422,
};

// ---------------------------------------------------------------------------
// Ledger and session state
// ---------------------------------------------------------------------------

export interface AccountState {
  accountId: string;
  customerId: string;
  /** Available balance: opening minus approved debits, minus reserved holds, plus credits. */
  balance: number;
  frozen: boolean;
}

export type HoldStatus = "open" | "captured" | "released";

export interface HoldRecord {
  seq: number;
  accountId: string;
  amount: number;
  /** INTERNAL transfers credit the receiver only when the hold is captured. */
  counterpartyAccountId?: string;
  rail?: string;
  status: HoldStatus;
}

export interface SessionState {
  sessionId: string;
  config: SessionConfig;
  ruleset: CompiledRuleset;
  accounts: Map<string, AccountState>;
  holds: Map<number, HoldRecord>;
  /** Dhaka hour -> number of final holds taken. */
  capacity: Map<number, number>;
  /** Payee account ids confirmed as fraudsters by an analyst. */
  fraudsters: Set<string>;
  /** Valid, non-duplicate events in seq order. */
  history: ProcessedEvent[];
  /** seq -> the exact response body to replay for a duplicate. */
  responses: Map<number, StoredResponse>;
  /** seq -> canonical payload, for duplicate vs. mismatch detection. */
  payloads: Map<number, string>;
  /** The next seq to process. */
  nextSeq: number;
  /** Set once SESSION_END has been processed. */
  ended: boolean;
  /** Sequence numbers that were answered with a 422; they took their turn. */
  failedSeqs: Set<number>;
  /** When the night was last touched, for the memory bound. */
  lastTouchedAt?: number;
}

export interface StoredResponse {
  status: number;
  body: DecisionResponse | ErrorResponse;
}
