import { describe, expect, it } from "vitest";
import { calculateCost } from "../../../src/shell/llm/pricing.js";

const HAIKU = { input: 1, output: 5, cacheRead: 0.1 };

describe("calculateCost", () => {
  it("returns null without a price", () => {
    expect(
      calculateCost(null, {
        inputTokens: 1000,
        outputTokens: 500,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }),
    ).toBeNull();
  });

  it("calculates Haiku 4.5 cost correctly", () => {
    const cost = calculateCost(HAIKU, {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
    expect(cost).toBeCloseTo(1.0 + 5.0, 5);
  });

  it("includes cache token costs", () => {
    const cost = calculateCost(HAIKU, {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 1_000_000,
      cacheWriteTokens: 1_000_000,
    });
    expect(cost).toBeCloseTo(0.1 + 1.25, 5);
  });

  it("charges 2x input for the hour-long cache and 1.25x for the rest", () => {
    const cost = calculateCost(HAIKU, {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 3_000_000,
      cacheWrite1hTokens: 2_000_000,
    });
    expect(cost).toBeCloseTo(2 * 2 + 1.25, 5);
  });

  it("adds $0.01 per web search on top of tokens", () => {
    const cost = calculateCost(
      { input: 2, output: 10, cacheRead: 0.2 },
      {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        webSearchRequests: 3,
      },
    );
    expect(cost).toBeCloseTo(0.03, 5);
  });
});
