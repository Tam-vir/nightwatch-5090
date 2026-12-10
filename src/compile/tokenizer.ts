/**
 * Tokenizer for rule text.
 *
 * The desk writes plain English with a few conventions (RL section 1.7):
 *   - Numbers appear in digits, exactly as in the rule: `50000`, `60`, `-5`.
 *     "Taka" or "minutes" may follow.
 *   - Open text values are in double quotes, exactly, with case and spacing
 *     kept: `"Cash"`, `"GROCERY"`.
 *   - Parenthetical asides name the event types a feature counts:
 *     `(transfers, MFS cash-outs, card payments or bill payments)`.
 *
 * The tokenizer keeps the raw text of every token so the compiler can match
 * phrases against it.
 */

export type TokenKind = "word" | "number" | "quoted" | "punct";

export interface Token {
  kind: TokenKind;
  /** The token exactly as it appeared, for quoted values. */
  text: string;
  /** The lowercased word, for matching. */
  lower: string;
  /** The numeric value, for number tokens. */
  number?: number;
}

const PUNCTUATION = new Set([":", ";", ",", ".", "(", ")", "-", "?", "!", "/"]);

/** Words that carry no meaning in the grammar. */
export const STOP_WORDS = new Set([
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
]);

/**
 * Tokenize rule text.
 *
 * Hyphens inside words are kept (`MFS cash-out` -> `cash-out`), because the
 * keyword table spells event types that way in plain speech. A hyphen between
 * two numbers is treated as a minus sign.
 */
export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  while (index < text.length) {
    const char = text[index]!;

    if (char === " " || char === "\n" || char === "\r" || char === "\t") {
      index += 1;
      continue;
    }

    // Quoted value: "Cash", "GROCERY"
    if (char === '"') {
      const end = text.indexOf('"', index + 1);
      if (end === -1) {
        // Unterminated quote: treat the rest as a quoted token.
        const raw = text.slice(index + 1);
        tokens.push({ kind: "quoted", text: raw, lower: raw.toLowerCase() });
        break;
      }
      const raw = text.slice(index + 1, end);
      tokens.push({ kind: "quoted", text: raw, lower: raw.toLowerCase() });
      index = end + 1;
      continue;
    }

    // Number, possibly negative.
    if (isDigit(char) || (char === "-" && isDigit(text[index + 1] ?? ""))) {
      let end = index + 1;
      if (char === "-") {
        end = index + 2;
      }
      while (end < text.length && isDigit(text[end]!)) {
        end += 1;
      }
      const raw = text.slice(index, end);
      tokens.push({ kind: "number", text: raw, lower: raw, number: Number(raw) });
      index = end;
      continue;
    }

    // Punctuation.
    if (PUNCTUATION.has(char)) {
      tokens.push({ kind: "punct", text: char, lower: char });
      index += 1;
      continue;
    }

    // Word: letters, digits, and internal hyphens/apostrophes.
    let end = index;
    while (end < text.length && isWordChar(text[end]!)) {
      end += 1;
      // Keep an internal hyphen when a word character follows it.
      if (text[end] === "-" && isWordChar(text[end + 1] ?? "") && !isDigit(text[end + 1]!)) {
        end += 1;
      }
    }

    if (end === index) {
      // Unrecognised character: skip it.
      index += 1;
      continue;
    }

    const raw = text.slice(index, end);
    tokens.push({ kind: "word", text: raw, lower: raw.toLowerCase() });
    index = end;
  }

  return tokens;
}

function isDigit(char: string): boolean {
  return char >= "0" && char <= "9";
}

function isWordChar(char: string): boolean {
  return /[A-Za-z0-9_'-]/.test(char);
}

/** Render a token list back to readable text, for diagnostics. */
export function tokensToText(tokens: Token[]): string {
  return tokens.map((token) => token.text).join(" ");
}
