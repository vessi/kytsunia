-- Самоеволюція промпту під чат. Крок еволюції на чат: NULL — вимкнено,
-- N — крок після N повідомлень людей (не бота).
ALTER TABLE chat_settings ADD COLUMN evolve_every INTEGER;

-- Версії шару адаптації («як я поводжусь саме в цьому чаті»). Активна — з
-- найбільшою version для чату; відкат видаляє останню, скидання — всі.
CREATE TABLE chat_adaptations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  version INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  -- Сам шар, дописується в блок чату system prompt.
  text TEXT NOT NULL,
  -- Репліка «що змінилось», яку Кицюня сказала в чаті.
  note TEXT NOT NULL,
  -- Вікно повідомлень, за яким зроблено крок. to_ts — якір лічильника до
  -- наступного кроку.
  from_msg_id INTEGER NOT NULL,
  to_msg_id INTEGER NOT NULL,
  to_ts INTEGER NOT NULL,
  count INTEGER NOT NULL,
  -- 'auto' за лічильником чи 'manual' командою.
  trigger TEXT NOT NULL,
  model TEXT NOT NULL,
  cost_usd REAL
);
CREATE UNIQUE INDEX idx_chat_adaptations_chat_version ON chat_adaptations(chat_id, version);
