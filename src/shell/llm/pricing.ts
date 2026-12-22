// USD за мільйон токенів. Самі ціни живуть у таблиці model_prices.
export type ModelPrice = {
  input: number;
  output: number;
  cacheRead: number;
};

// Пошук тарифікується окремо від токенів: $10 за 1000 запитів, для всіх моделей.
const WEB_SEARCH_USD = 0.01;

// Запис у кеш в усіх моделей рахується від ціни входу й залежить лише від
// тривалості, тож у таблиці його немає. Знижка на читання в різних моделей
// різна — вона в таблиці є.
const CACHE_WRITE_5M_FACTOR = 1.25;
const CACHE_WRITE_1H_FACTOR = 2;

/** «вхід $4, вихід $20, читання кешу $0.2 за мільйон токенів». */
export function formatPrice(p: ModelPrice): string {
  return `вхід $${p.input}, вихід $${p.output}, читання кешу $${p.cacheRead} за мільйон токенів`;
}

export type Usage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  // Усі записані в кеш токени, обидві тривалості разом.
  cacheWriteTokens: number;
  // Скільки з них записано на годину; решта — на 5 хвилин.
  cacheWrite1hTokens?: number;
  webSearchRequests?: number;
};

/** null — ціна моделі невідома: краще чесне «без ціни», ніж $0. */
export function calculateCost(price: ModelPrice | null, usage: Usage): number | null {
  if (!price) return null;

  const inputUsd = (usage.inputTokens * price.input) / 1_000_000;
  const outputUsd = (usage.outputTokens * price.output) / 1_000_000;
  const cacheReadUsd = (usage.cacheReadTokens * price.cacheRead) / 1_000_000;
  const write1h = usage.cacheWrite1hTokens ?? 0;
  const write5m = usage.cacheWriteTokens - write1h;
  const cacheWriteUsd =
    ((write5m * CACHE_WRITE_5M_FACTOR + write1h * CACHE_WRITE_1H_FACTOR) * price.input) / 1_000_000;
  const webSearchUsd = (usage.webSearchRequests ?? 0) * WEB_SEARCH_USD;

  return inputUsd + outputUsd + cacheReadUsd + cacheWriteUsd + webSearchUsd;
}
