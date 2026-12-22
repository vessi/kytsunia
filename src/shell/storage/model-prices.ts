import type { ModelPrice } from "../llm/pricing.js";
import type { Db } from "./db.js";

export type ModelPriceStore = {
  // null — ціни немає: виклики цієї моделі рахуються, але без вартості.
  get: (model: string) => ModelPrice | null;
  // true, якщо ціна вже була і її оновлено.
  set: (model: string, price: ModelPrice, updatedByUserId?: number | null) => boolean;
  // Id моделей, для яких є ціна.
  models: () => string[];
};

export function makeModelPriceStore(db: Db): ModelPriceStore {
  const getStmt = db.prepare(
    `SELECT input, output, cache_read as cacheRead
     FROM model_prices WHERE model = ?`,
  );
  const setStmt = db.prepare(
    `INSERT INTO model_prices
       (model, input, output, cache_read, updated_at, updated_by_user_id)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(model) DO UPDATE SET
       input = excluded.input,
       output = excluded.output,
       cache_read = excluded.cache_read,
       updated_at = excluded.updated_at,
       updated_by_user_id = excluded.updated_by_user_id`,
  );
  const modelsStmt = db.prepare("SELECT model FROM model_prices ORDER BY model");

  const get = (model: string) => (getStmt.get(model) as ModelPrice | undefined) ?? null;

  return {
    get,
    set: (model, price, updatedByUserId = null) => {
      const existed = get(model) !== null;
      setStmt.run(model, price.input, price.output, price.cacheRead, Date.now(), updatedByUserId);
      return existed;
    },
    models: () => (modelsStmt.all() as Array<{ model: string }>).map((r) => r.model),
  };
}
