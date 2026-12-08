import { describe, expect, it } from "vitest";
import { checkLimits } from "../../../src/shell/llm/limits.js";

function store(
  global: { used: number; cap: number },
  user: { used: number; limit: number | null },
) {
  return {
    checkGlobalRate: () => ({ ...global, allowed: global.used < global.cap }),
    checkUserRate: () => ({
      ...user,
      allowed: user.limit === null || user.used < user.limit,
    }),
  };
}

describe("checkLimits", () => {
  const user = { userId: 1, defaultDailyLimit: 15 };

  it("passes when both have room for the weight", () => {
    expect(
      checkLimits(store({ used: 0, cap: 150 }, { used: 0, limit: 15 }), {
        weight: 3,
        globalDailyCap: 150,
        user,
      }),
    ).toBe("ok");
  });

  it("refuses the last global slots to a heavy call", () => {
    expect(
      checkLimits(store({ used: 148, cap: 150 }, { used: 0, limit: 15 }), {
        weight: 3,
        globalDailyCap: 150,
        user,
      }),
    ).toBe("global_cap");
  });

  it("tells «not enough» apart from «nothing left»", () => {
    const s = (used: number) => store({ used: 0, cap: 150 }, { used, limit: 15 });
    expect(checkLimits(s(13), { weight: 3, globalDailyCap: 150, user })).toBe("user_short");
    expect(checkLimits(s(15), { weight: 3, globalDailyCap: 150, user })).toBe("user_limit");
  });

  it("checks only the global cap without a user", () => {
    expect(
      checkLimits(store({ used: 149, cap: 150 }, { used: 99, limit: 1 }), {
        weight: 1,
        globalDailyCap: 150,
      }),
    ).toBe("ok");
  });
});
