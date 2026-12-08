import type { LlmCallStore } from "../storage/llm-calls.js";

/**
 * Одна перевірка добових лімітів для всіх входів у модель (відповідь, пошук,
 * дайджест, «розкажи про учасників», «влазь»). Важкий виклик важить weight
 * слотів, тому перевіряємо запас на weight, а не «чи лишився хоч один»:
 * інакше останній слот дня пішов би на виклик, що коштує як кілька.
 *
 *  - "global_cap" — не вистачає спільної стелі;
 *  - "user_limit" — людина вичерпала ліміт повністю;
 *  - "user_short" — слоти ще є, але менше за weight (є що сказати прямо).
 */
export type LimitVerdict = "ok" | "global_cap" | "user_limit" | "user_short";

export function checkLimits(
  store: Pick<LlmCallStore, "checkGlobalRate" | "checkUserRate">,
  opts: {
    weight: number;
    globalDailyCap: number;
    // Без користувача (репліки «влазь») — лише глобальна стеля.
    user?: { userId: number; defaultDailyLimit: number };
  },
): LimitVerdict {
  const global = store.checkGlobalRate(opts.globalDailyCap);
  if (!global.allowed || global.cap - global.used < opts.weight) return "global_cap";
  if (!opts.user) return "ok";
  const user = store.checkUserRate(opts.user.userId, opts.user.defaultDailyLimit);
  if (!user.allowed) return "user_limit";
  if (user.limit !== null && user.limit - user.used < opts.weight) return "user_short";
  return "ok";
}
