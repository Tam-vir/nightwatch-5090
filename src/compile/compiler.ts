/**
 * The rule compiler: English -> an executable rule.
 *
 * RL section 1.1: "The desk speaks its rules... Your job is to link each
 * phrase of the text to its keyword; rebuild the exact rule (condition,
 * outcome and stop) in the language of this section; and run it exactly."
 *
 * The compile has four steps:
 *   A. Split the text into the CONDITION and the OUTCOME. The outcome may come
 *      first or last, in one sentence or two.
 *   B. Find the subject phrases inside the condition.
 *   C. Read the operator and value from the gap between consecutive subjects,
 *      and build the group tree from the connectors between them.
 *   D. Validate the result.
 *
 * Step B comes before step C because a subject phrase may itself contain an
 * operator word: "60 minutes ago OR LESS" is one subject, and "50000 Taka OR
 * MORE" is one subject. Splitting on "or" first would tear them apart.
 *
 * Failure policy (see the plan):
 *   - The OUTCOME cannot be parsed -> CompilationError. We genuinely cannot
 *     represent the rule, so the ruleset is rejected with 422.
 *   - A CONDITION clause cannot be parsed -> the clause degrades to an
 *     always-false leaf and the rule is flagged `degraded`. The ruleset still
 *     loads, so the `facts` set is still populated and the decisions match the
 *     default. This is strictly better than rejecting the whole ruleset.
 */

import { ENUM_VALUES, collectFactsRead } from "../lexicon";
import type {
  Condition,
  CompiledOutcome,
  CompiledRule,
  CompiledRuleset,
  Decision,
  Operator,
  RawRule,
  RawRuleset,
  ReasonCode,
} from "../types";
import { tokenize, type Token } from "./tokenizer";
import { matchSubject } from "./subjects";

export class CompilationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CompilationError";
  }
}

// ---------------------------------------------------------------------------
// Outcome vocabulary (RL section 1.7)
// ---------------------------------------------------------------------------

const DECISION_WORDS: Record<string, Decision> = {
  approve: "APPROVE",
  hold: "HOLD",
  decline: "DECLINE",
};

/**
 * Is this word a decision word here?
 *
 * RL section 1.7: the decision is said as "approve it", "hold it (for the
 * analysts)" or "decline it" - the word is always followed by "it". That
 * matters, because "hold" is also an ordinary word: "if all of these hold:
 * ..." names the shape of the condition, not a decision.
 */
function isDecisionWord(words: string[], index: number): Decision | undefined {
  const decision = DECISION_WORDS[words[index]!];
  if (decision === undefined) {
    return undefined;
  }

  // "approve it", "hold it", "decline it".
  if (words[index + 1] !== "it") {
    return undefined;
  }

  return decision;
}

const REASON_WORDS: Record<string, ReasonCode> = {
  "account takeover": "ACCOUNT_TAKEOVER",
  "mule activity": "MULE_ACTIVITY",
  "social engineering scam": "SOCIAL_ENGINEERING_SCAM",
  "card testing": "CARD_TESTING",
  "dormant reactivation": "DORMANT_REACTIVATION",
};

/**
 * The reason phrase, as the desk says it: "as an account takeover",
 * "as mule activity", "as a social engineering scam", "as card testing",
 * "as a dormant reactivation".
 */
const REASON_PHRASES: Array<{ words: string[]; reason: ReasonCode }> = [
  { words: ["account", "takeover"], reason: "ACCOUNT_TAKEOVER" },
  { words: ["mule", "activity"], reason: "MULE_ACTIVITY" },
  { words: ["social", "engineering", "scam"], reason: "SOCIAL_ENGINEERING_SCAM" },
  { words: ["card", "testing"], reason: "CARD_TESTING" },
  { words: ["dormant", "reactivation"], reason: "DORMANT_REACTIVATION" },
];

/** Words that may sit between "as" and the reason phrase. */
const REASON_ARTICLE = new Set(["a", "an", "the"]);

const STOP_PHRASES: Array<{ words: string[]; stop: boolean }> = [
  { words: ["don't", "check", "any", "further", "rules"], stop: true },
  { words: ["do", "not", "check", "any", "further", "rules"], stop: true },
  { words: ["dont", "check", "any", "further", "rules"], stop: true },
  { words: ["keep", "checking", "the", "rest"], stop: false },
  { words: ["keep", "checking", "on"], stop: false },
];

const FREEZE_WORDS = ["freeze", "the", "account"];

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * The compiler's view of the text: one lowercase word per token, except that
 * a quoted value keeps its quotes and its exact case, so the value readers
 * can tell an open text value from a plain word and can compare it exactly.
 */
function wordsOf(tokens: Token[]): string[] {
  return tokens.map((token) =>
    token.kind === "quoted" ? `"${token.text}"` : token.lower,
  );
}

/** Compile one rule's text into an executable rule. */
export function compileRule(raw: RawRule): CompiledRule {
  const tokens = tokenize(raw.text);
  const lower = wordsOf(tokens);

  const split = splitOutcome(lower);

  const outcome = parseOutcome(split.outcomeWords);
  if (!outcome) {
    throw new CompilationError(`cannot parse outcome of rule ${raw.id}`);
  }

  const { condition, degraded } = parseCondition(split.conditionWords);
  const factsRead = collectFactsRead(condition);

  return {
    id: raw.id,
    priority: raw.priority,
    enabled: raw.enabled,
    when: condition,
    then: outcome.then,
    stop: outcome.stop,
    factsRead: [...factsRead],
    degraded,
  };
}

/** Compile a whole ruleset. */
export function compileRuleset(raw: RawRuleset): CompiledRuleset {
  const rules: CompiledRule[] = [];

  for (const rawRule of raw.rules) {
    // A disabled rule is skipped completely (RL section 1.2), so its text is
    // irrelevant and must not be able to fail the ruleset.
    if (!rawRule.enabled) {
      continue;
    }

    rules.push(compileRule(rawRule));
  }

  const factsRead = new Set<string>();
  for (const rule of rules) {
    for (const fact of rule.factsRead) {
      factsRead.add(fact);
    }
  }

  return {
    version: raw.version,
    default: {
      decision: (raw.default?.decision as Decision) ?? "APPROVE",
      reason: (raw.default?.reason as ReasonCode) ?? "NONE",
    },
    rules,
    factsRead: [...factsRead],
    degraded: rules.some((rule) => rule.degraded),
  };
}

// ---------------------------------------------------------------------------
// Step A: split the outcome from the condition
// ---------------------------------------------------------------------------

interface OutcomeSplit {
  conditionWords: string[];
  outcomeWords: string[];
}

/**
 * The outcome is always said completely, once (RL section 1.7). It is
 * recognised by its vocabulary: a decision word, a reason phrase, "freeze the
 * account", and one of the stop phrases.
 *
 * The outcome may come first ("Decline it as an account takeover and freeze
 * the account when three things come together: ...") or last ("..., then
 * decline it as an account takeover, freeze the account, and don't check any
 * further rules.").
 */
function splitOutcome(words: string[]): OutcomeSplit {
  const decisionIndices: number[] = [];
  for (let index = 0; index < words.length; index += 1) {
    if (isDecisionWord(words, index) !== undefined) {
      decisionIndices.push(index);
    }
  }

  if (decisionIndices.length === 0) {
    throw new CompilationError("rule text contains no decision word");
  }

  // The outcome carries a reason phrase, so prefer a decision word that is
  // followed by one.
  let chosen = -1;
  for (const index of decisionIndices) {
    if (hasReasonPhrase(words, index)) {
      chosen = index;
      break;
    }
  }
  if (chosen === -1) {
    chosen = decisionIndices[decisionIndices.length - 1]!;
  }

  // Does the outcome come first? It does when the chosen decision word is
  // near the start and no condition marker separates it from the front.
  const outcomeIsAtStart = chosen <= 1;

  let outcomeEnd = words.length;
  if (outcomeIsAtStart) {
    const boundary = findConditionStart(words, chosen + 1);
    if (boundary > 0) {
      outcomeEnd = boundary;
    }
  }

  const outcomeWords = words.slice(chosen, outcomeEnd);
  const conditionWords = outcomeIsAtStart ? words.slice(outcomeEnd) : words.slice(0, chosen);

  return { conditionWords, outcomeWords };
}

/** Is there a reason phrase at or after `index`? */
function hasReasonPhrase(words: string[], index: number): boolean {
  for (let start = index; start < words.length; start += 1) {
    if (words[start] === "as") {
      const found = matchReasonPhrase(words, start + 1);
      if (found !== null) {
        return true;
      }
    }
    if (words[start] === "with" && words[start + 1] === "no" && words[start + 2] === "fraud") {
      return true;
    }
  }
  return false;
}

/**
 * Match a reason phrase at `index`, allowing an article before it.
 *
 * Returns the index just past the phrase, or null.
 */
function matchReasonPhrase(words: string[], index: number): number | null {
  let cursor = index;

  if (cursor < words.length && REASON_ARTICLE.has(words[cursor]!)) {
    cursor += 1;
  }

  for (const phrase of REASON_PHRASES) {
    if (matchesAt(words, cursor, phrase.words)) {
      return cursor + phrase.words.length;
    }
  }

  return null;
}

/**
 * Where does the condition start, given that the outcome came first?
 * Look for "when", "if", "in case", "as soon as".
 */
function findConditionStart(words: string[], from: number): number {
  for (let index = from; index < words.length; index += 1) {
    const word = words[index]!;
    if (word === "when" || word === "if" || word === "unless" || word === "wherever") {
      return index;
    }
    if (word === "as" && words[index + 1] === "soon" && words[index + 2] === "as") {
      return index;
    }
    if (word === "in" && words[index + 1] === "case") {
      return index;
    }
  }
  return -1;
}

// ---------------------------------------------------------------------------
// Step A2: parse the outcome
// ---------------------------------------------------------------------------

interface ParsedOutcome {
  then: CompiledOutcome;
  stop: boolean;
}

function parseOutcome(words: string[]): ParsedOutcome | null {
  if (words.length === 0) {
    return null;
  }

  let decision: Decision | null = null;
  let reason: ReasonCode = "NONE";
  let freeze = false;
  let stop: boolean | null = null;

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!;

    if (decision === null && isDecisionWord(words, index) !== undefined) {
      decision = isDecisionWord(words, index)!;
      continue;
    }

    if (word === "as" && decision !== null) {
      const end = matchReasonPhrase(words, index + 1);
      if (end !== null) {
        for (const phrase of REASON_PHRASES) {
          if (matchesAt(words, index + 1, phrase.words)) {
            reason = phrase.reason;
            break;
          }
          if (
            index + 2 < words.length &&
            REASON_ARTICLE.has(words[index + 1]!) &&
            matchesAt(words, index + 2, phrase.words)
          ) {
            reason = phrase.reason;
            break;
          }
        }
        index = end - 1;
        continue;
      }
    }

    if (word === "with" && words[index + 1] === "no" && words[index + 2] === "fraud") {
      reason = "NONE";
      index += 2;
      continue;
    }

    if (matchesAt(words, index, FREEZE_WORDS)) {
      freeze = true;
      index += FREEZE_WORDS.length - 1;
      continue;
    }

    let matchedStop = false;
    for (const phrase of STOP_PHRASES) {
      if (matchesAt(words, index, phrase.words)) {
        stop = phrase.stop;
        index += phrase.words.length - 1;
        matchedStop = true;
        break;
      }
    }
    if (matchedStop) {
      continue;
    }
  }

  if (decision === null) {
    return null;
  }

  // The stop flag is always said (RL section 1.7). If it is missing, the rule
  // keeps checking the rest.
  if (stop === null) {
    stop = false;
  }

  const then: CompiledOutcome = { decision, reason };
  // Freeze is only ever on DECLINE rules. A HOLD rule omits the key.
  if (freeze && decision === "DECLINE") {
    then.freeze = true;
  }

  return { then, stop };
}

function matchesAt(words: string[], index: number, phrase: string[]): boolean {
  for (let offset = 0; offset < phrase.length; offset += 1) {
    if (words[index + offset] !== phrase[offset]) {
      return false;
    }
  }
  return true;
}


// ---------------------------------------------------------------------------
// Steps B & C: find the subjects, then read the operators between them
// ---------------------------------------------------------------------------

const ALWAYS_FALSE: Condition = { fact: "__unparsed__", op: "eq", value: false };

/**
 * Facts whose phrase already says what the value is.
 *
 * "a payee they have never paid before" IS the statement "the payee is new",
 * so the value is true without the desk spelling it out.
 */
const IMPLIED_TRUE_FACTS = new Set([
  "counterparty.is_new",
  "counterparty.confirmed_fraud",
  "txn.geo_is_home",
]);

interface FoundSubject {
  keyword: string;
  start: number;
  end: number;
}

/** A comparison, and how many words of the gap it used up. */
interface ReadComparison {
  op: Operator;
  value: unknown;
  /** How many words of the gap after the subject the comparison used. */
  consumed: number;
}

/**
 * Find every subject phrase in the condition.
 *
 * Each match is taken as far left as possible and non-overlapping, so
 * "the customer's SIM was swapped 60 minutes ago or less" is one subject that
 * includes its own boundary wording.
 */
function findSubjects(words: string[]): FoundSubject[] {
  const subjects: FoundSubject[] = [];
  let cursor = 0;

  while (cursor < words.length) {
    const match = matchSubject(words, cursor, words.length);

    if (!match) {
      cursor += 1;
      continue;
    }

    subjects.push({ keyword: match.keyword, start: match.start, end: match.end });
    cursor = match.end;
  }

  return subjects;
}

// ---------------------------------------------------------------------------
// The boundary wording (RL section 1.7)
// ---------------------------------------------------------------------------

interface BoundPhrase {
  words: string[];
  op: Operator;
}

/**
 * The bound phrases, longest first so "no more than" beats "more than".
 *
 * RL section 1.7 forbids the vague words ("over", "under", "above", "below",
 * "up to", "within", "between", "around", "about"), so only the exact
 * wording is honoured.
 */
const BOUND_PHRASES: BoundPhrase[] = [
  { words: ["no", "more", "than"], op: "lte" },
  { words: ["not", "more", "than"], op: "lte" },
  { words: ["not", "less", "than"], op: "gte" },
  { words: ["at", "least"], op: "gte" },
  { words: ["at", "most"], op: "lte" },
  { words: ["more", "than"], op: "gt" },
  { words: ["less", "than"], op: "lt" },
  { words: ["greater", "than"], op: "gt" },
  { words: ["fewer", "than"], op: "lt" },
  { words: ["or", "more"], op: "gte" },
  { words: ["or", "less"], op: "lte" },
  { words: ["or", "fewer"], op: "lte" },
];

/**
 * Read the operator and value of a subject.
 *
 * The comparison may sit inside the subject phrase ("the amount is 50000 Taka
 * OR MORE", "the customer has failed to log in 2 OR MORE times") or right
 * after it ("the SIM was swapped 60 minutes ago OR LESS"). Both are read from
 * the same window: the subject's own words followed by the gap.
 */
function readComparison(
  keyword: string,
  subjectWords: string[],
  gap: string[],
): ReadComparison | null {
  const window = [...subjectWords, ...gap];
  const subjectLength = subjectWords.length;

  // How many gap words a match at window index `end` (exclusive) used.
  const used = (end: number): number => Math.max(0, end - subjectLength);

  // The age band has its own plain words: RL section 1.7 says "aged 60 or
  // more" is the value "60+", not a number. This is read before the numeric
  // bounds, which would otherwise turn it into "60 or more".
  if (keyword === "event.customer.age_band") {
    const band = readAgeBand(window, subjectLength);
    if (band !== undefined) {
      return band;
    }
  }

  // `is_missing`: "is missing" or "is missing or null".
  for (let index = 0; index < window.length; index += 1) {
    if (window[index] === "missing") {
      return { op: "is_missing", value: null, consumed: used(index + 1) };
    }
  }

  // `contains_any`: "contains any of these, ignoring case: ...".
  for (let index = 0; index < window.length; index += 1) {
    if (window[index] === "contains") {
      const values = collectQuotedValues(window.slice(index + 1));
      if (values.length > 0) {
        return { op: "contains_any", value: values, consumed: used(window.length) };
      }
    }
  }

  // `in` / `not_in`: "is one of ...", "is none of ...".
  for (let index = 0; index < window.length - 1; index += 1) {
    if (window[index] === "one" && window[index + 1] === "of") {
      const values = collectValues(window.slice(index + 2));
      if (values.length > 0) {
        return { op: "in", value: values, consumed: used(index + 2 + values.length) };
      }
    }
    if (window[index] === "none" && window[index + 1] === "of") {
      const values = collectValues(window.slice(index + 2));
      if (values.length > 0) {
        return { op: "not_in", value: values, consumed: used(index + 2 + values.length) };
      }
    }
  }

  // `neq`: "is not equal to X", "is something other than X".
  for (let index = 0; index < window.length - 2; index += 1) {
    if (window[index] === "not" && window[index + 1] === "equal" && window[index + 2] === "to") {
      const read = readValue(window.slice(index + 3));
      if (read !== undefined) {
        return { op: "neq", value: read.value, consumed: used(index + 3 + read.used) };
      }
    }
    if (window[index] === "other" && window[index + 1] === "than") {
      const read = readValue(window.slice(index + 2));
      if (read !== undefined) {
        return { op: "neq", value: read.value, consumed: used(index + 2 + read.used) };
      }
    }
  }

  // Numeric boundaries. The number may sit before the bound ("50000 Taka OR
  // MORE", "60 minutes ago OR LESS") or after it ("at least 50000").
  for (const bound of BOUND_PHRASES) {
    for (let index = 0; index + bound.words.length <= window.length; index += 1) {
      if (!matchesAt(window, index, bound.words)) {
        continue;
      }

      const boundEnd = index + bound.words.length;

      // The number before the bound, closest wins.
      for (let back = index - 1; back >= index - 4 && back >= 0; back -= 1) {
        if (/^-?\d+$/.test(window[back]!)) {
          return {
            op: bound.op,
            value: Number(window[back]),
            consumed: used(boundEnd),
          };
        }
      }

      // The number after the bound.
      for (let forward = boundEnd; forward < boundEnd + 3 && forward < window.length; forward += 1) {
        if (/^-?\d+$/.test(window[forward]!)) {
          return {
            op: bound.op,
            value: Number(window[forward]),
            consumed: used(forward + 1),
          };
        }
      }
    }
  }

  // Plain equality: "is X".
  for (let index = 0; index < window.length - 1; index += 1) {
    if (window[index] !== "is") {
      continue;
    }
    if (window[index + 1] === "missing") {
      continue;
    }
    const read = readValue(window.slice(index + 1));
    if (read !== undefined) {
      return { op: "eq", value: read.value, consumed: used(index + 1 + read.used) };
    }
  }

  // A published enum value said in plain words, with no "is": "the transfer
  // was sent by RTGS", "the customer is an elderly customer".
  //
  // RL section 1.7: "Published enum values ... may be said in plain words
  // that fit exactly one value." The words may sit in the gap after the
  // subject, with an article in front of them.
  const bare = readBareEnumValue(gap);
  if (bare !== undefined) {
    return { op: "eq", value: bare.value, consumed: used(bare.used) };
  }

  return null;
}

/**
 * Read an age band said in plain words.
 *
 * RL section 1.7: "aged 60 or more" is the age band "60+". The published
 * bands are "18-25", "26-35", "36-45", "46-59" and "60+", so the desk says
 * the band either by its own name or by the age it starts at.
 */
function readAgeBand(
  window: string[],
  subjectLength: number,
): ReadComparison | undefined {
  const used = (end: number): number => Math.max(0, end - subjectLength);

  for (let index = 0; index < window.length; index += 1) {
    const word = window[index]!;

    // The band said by its own name: "60+", "26-35".
    if (AGE_BAND_VALUES.has(word)) {
      return { op: "eq", value: word, consumed: used(index + 1) };
    }

    // "aged 60 or more", "aged 60", "60 or older".
    if (/^\d+$/.test(word)) {
      const age = Number(word);
      const next = window[index + 1];
      const after = window[index + 2];
      if (next === "or" && (after === "more" || after === "older" || after === "above")) {
        return { op: "eq", value: ageBandFor(age), consumed: used(index + 3) };
      }
      if (next === "or" && after === "less") {
        // "aged 45 or less" is the band below 46.
        return { op: "eq", value: ageBandBelow(age), consumed: used(index + 3) };
      }
    }
  }

  return undefined;
}

/** The age band that starts at `age`. */
function ageBandFor(age: number): string {
  for (const band of AGE_BAND_VALUES) {
    if (band.endsWith("+")) {
      const start = Number(band.slice(0, -1));
      if (age >= start) {
        return band;
      }
      continue;
    }
    const [low, high] = band.split("-").map(Number);
    if (age >= (low ?? 0) && age <= (high ?? 0)) {
      return band;
    }
  }
  return `${age}+`;
}

/** The age band just below `age`. */
function ageBandBelow(age: number): string {
  const bands = [...AGE_BAND_VALUES].filter((band) => !band.endsWith("+"));
  for (const band of bands) {
    const [low, high] = band.split("-").map(Number);
    if (age >= (low ?? 0) && age <= (high ?? 0)) {
      return band;
    }
  }
  return `${age}+`;
}

/** The published age bands (RL section 2). */
const AGE_BAND_VALUES = new Set(["18-25", "26-35", "36-45", "46-59", "60+"]);

/**
 * Read a published enum value out of a gap, when the gap holds nothing else.
 *
 * Only the first meaningful word of the gap is looked at, and it must name
 * exactly one enum value of the whole table. The gap must not reach past the
 * end of the clause, so a gap holding a whole clause is never mistaken for a
 * value.
 *
 * The number of gap words the value used is returned with it, so that the
 * connector that follows the value ("and", "or") is not swallowed: "the
 * customer is elderly, and the rail is RTGS" must keep its "and".
 */
function readBareEnumValue(gap: string[]): { value: string; used: number } | undefined {
  for (let index = 0; index < gap.length; index += 1) {
    const word = gap[index]!;
    // The end of the clause: the value is not here.
    if (CLAUSE_BOUNDARY_WORDS.has(word)) {
      return undefined;
    }
    // Skip the articles and the words that merely introduce the value.
    if (word === "a" || word === "an" || word === "the") {
      continue;
    }
    if (word === "by" || word === "of" || word === "on" || word === "in" || word === "to") {
      continue;
    }
    const value = resolveEnumValue(word);
    if (value === undefined) {
      return undefined;
    }
    return { value, used: index + 1 };
  }

  return undefined;
}

/**
 * Read a value from the words.
 *
 * Numbers are in digits; open text values are in double quotes; published enum
 * values may be said in plain words; booleans are true/false.
 *
 * The number of words the value used is returned with it, so that the
 * connector that follows the value is not swallowed. "the customer is elderly,
 * and the rail is RTGS" must keep its "and".
 */
function readValue(words: string[]): { value: unknown; used: number } | undefined {
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!;
    if (/^-?\d+$/.test(word)) {
      return { value: Number(word), used: index + 1 };
    }
  }

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!;
    if (word.startsWith('"')) {
      return { value: word.slice(1, -1), used: index + 1 };
    }
  }

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!;
    if (word === "true") {
      return { value: true, used: index + 1 };
    }
    if (word === "false") {
      return { value: false, used: index + 1 };
    }
    if (word === "null") {
      return { value: null, used: index + 1 };
    }
  }

  const enumValue = resolveEnumValue(words[0] ?? "");
  if (enumValue !== undefined) {
    return { value: enumValue, used: 1 };
  }

  return undefined;
}

/** Collect the quoted values in a list. */
function collectQuotedValues(words: string[]): string[] {
  return words
    .filter((word) => word.startsWith('"'))
    .map((word) => word.slice(1, -1));
}

/**
 * Collect the values in a list: quoted values first, then plain enum words.
 *
 * RL section 1.7: "Every element, in order: 'is one of', 'is none of', also
 * for a list of one element." The elements are separated by commas and by
 * "or"/"and" alike - "is one of NPSB, BEFTN or RTGS" is a list of three. The
 * list ends where the clause ends, so a word that opens the next clause stops
 * it.
 */
function collectValues(words: string[]): unknown[] {
  const quoted = collectQuotedValues(words);
  if (quoted.length > 0) {
    return quoted;
  }

  const values: unknown[] = [];
  for (const word of words) {
    // The separators between elements are not values.
    if (word === "and" || word === "or" || word === ",") {
      continue;
    }
    // A word that opens the next clause ends the list.
    if (CLAUSE_BOUNDARY_WORDS.has(word)) {
      break;
    }
    if (word.startsWith('"')) {
      values.push(word.slice(1, -1));
      continue;
    }
    if (/^-?\d+$/.test(word)) {
      values.push(Number(word));
      continue;
    }
    if (word === "true" || word === "false") {
      values.push(word === "true");
      continue;
    }
    const enumValue = resolveEnumValue(word);
    if (enumValue !== undefined) {
      values.push(enumValue);
      continue;
    }
    break;
  }

  return values;
}

/**
 * Words that open the next clause, so that a list of values ends here.
 */
const CLAUSE_BOUNDARY_WORDS = new Set([
  "either",
  "both",
  "when",
  "if",
  "then",
  "unless",
  "because",
  "while",
  "once",
  "top",
  "check",
  "checking",
  "freeze",
  "keep",
  "decline",
  "approve",
  "hold",
]);

/**
 * Resolve a plain-word enum value, e.g. "RTGS" -> "RTGS", "elderly" ->
 * "ELDERLY", "60+" -> "60+".
 */
export function resolveEnumValue(word: string): string | undefined {
  const upper = word.toUpperCase();

  for (const values of Object.values(ENUM_VALUES)) {
    for (const value of values) {
      if (value.toUpperCase() === upper) {
        return value;
      }
    }
  }

  return undefined;
}

// ---------------------------------------------------------------------------
// The condition tree
// ---------------------------------------------------------------------------

/**
 * Parse the condition into a group tree.
 *
 * The structure comes from the CONNECTORS between subjects, not from the
 * subjects themselves:
 *   - "either X or Y"  -> any[ X, Y ]
 *   - "both X and Y"   -> all[ X, Y ]
 *   - "all of these: X, Y" / "three things: X, Y" -> all[ X, Y ]
 *   - "any one of these: X, Y" -> any[ X, Y ]
 */
function parseCondition(words: string[]): { condition: Condition; degraded: boolean } {
  let degraded = false;

  // "it is not the case that ..." wraps the whole group it covers.
  const negationIndex = findNegation(words);
  let negated = false;
  let body = words;

  if (negationIndex >= 0) {
    negated = true;
    body = words.slice(negationIndex + 1);
  }

  const subjects = findSubjects(body);

  if (subjects.length === 0) {
    // No subject at all. Either the condition is empty, or it is text we do
    // not understand. An empty condition is legal and always matches.
    if (body.every((word) => isFiller(word))) {
      return { condition: { all: [] }, degraded };
    }
    degraded = true;
    return { condition: negated ? { not: ALWAYS_FALSE } : ALWAYS_FALSE, degraded };
  }

  // Read every leaf, and keep the connector that follows it.
  const leaves: Condition[] = [];
  const connectors: string[][] = [];

  for (let index = 0; index < subjects.length; index += 1) {
    const subject = subjects[index]!;
    const next = subjects[index + 1];

    const gap = next ? body.slice(subject.end, next.start) : body.slice(subject.end);
    const subjectWords = body.slice(subject.start, subject.end);

    const comparison = readComparison(subject.keyword, subjectWords, gap);

    let consumed = gap.length;

    if (comparison) {
      consumed = Math.min(comparison.consumed, gap.length);
      leaves.push({
        fact: subject.keyword,
        op: comparison.op,
        value: comparison.value as Condition extends { value: infer V } ? V : never,
      });
    } else if (IMPLIED_TRUE_FACTS.has(subject.keyword) && !saysNo(gap)) {
      // "a payee they have never paid before" is the statement "is new = true".
      // The subject phrase carries the whole meaning, so the gap after it is
      // only the connector to the next clause.
      consumed = 0;
      leaves.push({ fact: subject.keyword, op: "eq", value: true });
    } else {
      degraded = true;
      leaves.push(ALWAYS_FALSE);
    }

    connectors.push(gap.slice(consumed));
  }

  const condition = buildGroup(body, subjects, leaves, connectors);

  return { condition: negated ? { not: condition } : condition, degraded };
}

/** Does the gap say the opposite ("is not", "isn't", "not")? */
function saysNo(gap: string[]): boolean {
  for (const word of gap) {
    if (word === "not" || word === "isn't" || word === "never") {
      return true;
    }
  }
  return false;
}

/** Where does "it is not the case that" start? */
function findNegation(words: string[]): number {
  for (let index = 0; index + 4 < words.length; index += 1) {
    if (
      words[index] === "it" &&
      words[index + 1] === "is" &&
      words[index + 2] === "not" &&
      words[index + 3] === "the" &&
      words[index + 4] === "case"
    ) {
      return index;
    }
  }
  return -1;
}

function isFiller(word: string): boolean {
  return FILLER_WORDS.has(word);
}

const FILLER_WORDS = new Set([
  "the",
  "a",
  "an",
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
  "these",
  "those",
  "it",
  "its",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "has",
  "have",
  "had",
  "and",
  "or",
  "but",
  "as",
  "if",
  "when",
  "then",
  "than",
  "so",
  "such",
  "same",
  "any",
  "all",
  "their",
  "there",
  "which",
  "who",
  "what",
  "either",
  "both",
  "top",
  "things",
  "come",
  "together",
  "once",
  "matches",
  "check",
  "further",
  "rules",
  "rest",
  "keep",
  "checking",
]);

// ---------------------------------------------------------------------------
// Building the group tree
// ---------------------------------------------------------------------------

interface GroupBuilder {
  kind: "all" | "any";
  items: Array<Condition | GroupBuilder>;
}

/**
 * Build the group tree from the connectors between the subjects.
 *
 * "A and B and either C or D" -> all[ A, B, any[C, D] ]
 * "either A or B"            -> any[ A, B ]
 * "A and B"                  -> all[ A, B ]
 *
 * The words before the first subject may name the shape of the whole group:
 * "all of these:", "any one of these:", "three things:", "both", "either".
 * RL section 1.7 says the groups nest, so the prefix is read as a sequence of
 * shape directives rather than scanned: "all of these hold: either A or B,
 * and C" is all[ any[A, B], C ], not any[ A, B, C ].
 */
function buildGroup(
  body: string[],
  subjects: FoundSubject[],
  leaves: Condition[],
  connectors: string[][],
): Condition {
  if (leaves.length === 1) {
    return leaves[0]!;
  }

  const prefix = body.slice(0, subjects[0]!.start);
  const shape = readPrefixShape(prefix);

  const root: GroupBuilder = { kind: shape.kind, items: [] };
  const stack: GroupBuilder[] = [root];

  for (let index = 0; index < leaves.length; index += 1) {
    // `connectors[i]` holds the words between leaf i and leaf i+1, so the
    // connector that precedes leaf `index` is `connectors[index - 1]`.
    const connector = index > 0 ? connectors[index - 1] ?? [] : [];

    if (index === 0 && shape.opensEither) {
      // "either X or Y" opens an any-group inside the named group.
      const group: GroupBuilder = { kind: "any", items: [] };
      root.items.push(group);
      stack.push(group);
    } else if (index > 0) {
      if (connector.includes("either")) {
        // "either X or Y" opens an any-group.
        const group: GroupBuilder = { kind: "any", items: [] };
        stack[stack.length - 1]!.items.push(group);
        stack.push(group);
      } else if (connector.includes("or")) {
        // A bare "or" continues the any-group we are in. When the first
        // connector is an "or", the whole group is an any-group, so the root
        // itself becomes one and the leaf before it joins it.
        if (stack[stack.length - 1]!.kind !== "any") {
          if (index === 1 && stack.length === 1) {
            // "A or B or C": the group is an any-group from the start.
            root.kind = "any";
          } else {
            const group: GroupBuilder = { kind: "any", items: [] };
            stack[stack.length - 1]!.items.push(group);
            stack.push(group);
          }
        }
      } else if (connector.includes("and")) {
        // "and" closes any-groups and returns to the enclosing all-group.
        while (stack.length > 1 && stack[stack.length - 1]!.kind === "any") {
          stack.pop();
        }
      }
    }

    stack[stack.length - 1]!.items.push(leaves[index]!);
  }

  return finishGroup(root);
}

/** The shape the words before the first subject name. */
interface PrefixShape {
  /** The kind of the group they open. */
  kind: "all" | "any";
  /** True when an "either" follows the cue and opens a nested any-group. */
  opensEither: boolean;
}

/**
 * Read the shape of the group from the words before the first subject.
 *
 * The cues of RL section 1.7:
 *   - "all of these: ..."   opens an all-group
 *   - "any one of these: ..." opens an any-group
 *   - "three things: ..."   opens an all-group
 *   - "both ..."            opens an all-group
 *   - "either ..."          opens an any-group
 *
 * A cue and an "either" can sit together: "all of these hold: either A or B,
 * and C" opens an all-group and then, inside it, an any-group.
 */
function readPrefixShape(prefix: string[]): PrefixShape {
  let kind: "all" | "any" = "all";
  let cueFound = false;

  for (const word of prefix) {
    if (word === "any") {
      // "any one of these" - the any-group.
      kind = "any";
      cueFound = true;
      continue;
    }
    if (word === "all" || word === "both") {
      kind = "all";
      cueFound = true;
      continue;
    }
    if (word === "either") {
      if (cueFound) {
        // The "either" comes after the cue, so it opens a nested any-group.
        return { kind, opensEither: true };
      }
      // A bare "either" names the shape of the group itself.
      return { kind: "any", opensEither: false };
    }
  }

  return { kind, opensEither: false };
}

/** Turn the builder tree into the condition language. */
function finishGroup(group: GroupBuilder): Condition {
  if (group.items.length === 1 && group.kind === "all") {
    return finishItem(group.items[0]!);
  }

  return group.kind === "all"
    ? { all: group.items.map(finishItem) }
    : { any: group.items.map(finishItem) };
}

/** One item of a group is either a leaf or a nested group. */
function finishItem(item: Condition | GroupBuilder): Condition {
  return "fact" in item ? item : finishGroup(item as GroupBuilder);
}
