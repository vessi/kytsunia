-- Ціни моделей, USD за мільйон токенів. Раніше були зашиті в pricing.ts, тож
-- нова модель вимагала релізу. Тепер адмін задає ціну командою «Кицюня, ціна
-- моделі». Джерело: https://platform.claude.com/docs/en/about-claude/pricing
-- Запис у кеш окремо не зберігаємо: він рахується від ціни входу (pricing.ts).
CREATE TABLE model_prices (
  model TEXT PRIMARY KEY,
  input REAL NOT NULL,
  output REAL NOT NULL,
  cache_read REAL NOT NULL,
  updated_at INTEGER NOT NULL,
  -- NULL — ціна з міграції, а не від адміна.
  updated_by_user_id INTEGER
);

INSERT INTO model_prices (model, input, output, cache_read, updated_at) VALUES
  ('claude-haiku-4-5-20251001', 1, 5, 0.1, strftime('%s', 'now') * 1000),
  ('claude-haiku-4-5', 1, 5, 0.1, strftime('%s', 'now') * 1000),
  ('claude-sonnet-4-6', 3, 15, 0.3, strftime('%s', 'now') * 1000),
  ('claude-sonnet-5', 2, 10, 0.2, strftime('%s', 'now') * 1000),
  ('claude-opus-5', 5, 25, 0.5, strftime('%s', 'now') * 1000),
  ('claude-opus-5-5', 4, 20, 0.2, strftime('%s', 'now') * 1000),
  ('claude-fable-5', 10, 50, 1, strftime('%s', 'now') * 1000),
  ('claude-fable-5-1', 10, 50, 0.25, strftime('%s', 'now') * 1000);
