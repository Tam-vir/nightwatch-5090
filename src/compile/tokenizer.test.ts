import { describe, expect, test } from "bun:test";
import { tokenize } from "./tokenizer";

describe("tokenize", () => {
  test("splits words", () => {
    const tokens = tokenize("decline it as an account takeover");
    expect(tokens.map((t) => t.text)).toEqual([
      "decline",
      "it",
      "as",
      "an",
      "account",
      "takeover",
    ]);
  });

  test("reads numbers in digits, including negatives", () => {
    const tokens = tokenize("the amount is 50000 Taka or more, or -5");
    const numbers = tokens.filter((t) => t.kind === "number");
    expect(numbers.map((t) => t.number)).toEqual([50000, -5]);
  });

  test("keeps quoted values exactly, with case and spacing", () => {
    const tokens = tokenize('the memo is "  Cash Out  " or "GROCERY"');
    const quoted = tokens.filter((t) => t.kind === "quoted");
    expect(quoted.map((t) => t.text)).toEqual(["  Cash Out  ", "GROCERY"]);
  });

  test("keeps hyphens inside words", () => {
    const tokens = tokenize("transfers, MFS cash-outs, card payments or bill payments");
    const words = tokens.filter((t) => t.kind === "word").map((t) => t.text);
    expect(words).toContain("cash-outs");
  });

  test("keeps parentheses as punctuation", () => {
    const tokens = tokenize("outgoing payments (transfers, MFS cash-outs) in 10 minutes");
    expect(tokens.filter((t) => t.kind === "punct").map((t) => t.text)).toEqual(["(", ",", ")"]);
  });

  test("separates a negative number from a hyphenated word", () => {
    const tokens = tokenize("cash-outs -5");
    expect(tokens.filter((t) => t.kind === "number").map((t) => t.number)).toEqual([-5]);
  });

  test("handles an empty string", () => {
    expect(tokenize("")).toEqual([]);
  });
});
