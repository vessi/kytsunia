import { describe, expect, it } from "vitest";
import { makeLlmCallStore } from "../../../src/shell/storage/llm-calls.js";
import { makeModelPriceStore } from "../../../src/shell/storage/model-prices.js";
import { openTestDb } from "../../helpers/db.js";

const usage = {
  inputTokens: 1_000_000,
  outputTokens: 1_000_000,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
};

describe("model prices", () => {
  it("starts with the prices that used to live in pricing.ts", () => {
    const store = makeModelPriceStore(openTestDb());
    expect(Object.fromEntries(store.models().map((m) => [m, store.get(m)]))).toEqual({
      "claude-haiku-4-5-20251001": { input: 1, output: 5, cacheRead: 0.1 },
      "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1 },
      "claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3 },
      "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2 },
      "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5 },
      "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
      "claude-fable-5": { input: 10, output: 50, cacheRead: 1 },
      "claude-fable-5-1": { input: 10, output: 50, cacheRead: 0.25 },
    });
  });

  it("adds and updates a price, and costOf sees it at once", () => {
    const db = openTestDb();
    const store = makeModelPriceStore(db);
    const calls = makeLlmCallStore(db);
    const price = { input: 4, output: 20, cacheRead: 0.2 };

    expect(calls.costOf("claude-opus-5-6", usage)).toBeNull();
    expect(store.set("claude-opus-5-6", price, 7)).toBe(false);
    expect(calls.costOf("claude-opus-5-6", usage)).toBeCloseTo(24, 5);
    expect(store.set("claude-opus-5-6", { ...price, input: 3 }, 7)).toBe(true);
    expect(calls.costOf("claude-opus-5-6", usage)).toBeCloseTo(23, 5);
  });

  it("counts calls recorded without a price", () => {
    const calls = makeLlmCallStore(openTestDb());
    const base = { ts: 1, chatId: 1, userId: 1, userName: "A", triggerMsgId: 1, model: "m" };
    calls.record({ ...base, status: "ok" });
    calls.record({ ...base, status: "ok", costUsd: 0.5 });
    expect(calls.usageSummary(0).byModel).toEqual([
      { model: "m", calls: 2, costUsd: 0.5, unpriced: 1 },
    ]);
  });
});
