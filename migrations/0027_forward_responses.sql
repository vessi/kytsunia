-- Реакції на пересилання з каналів: канал -> гіфка чи стікер, якими Кицюня
-- відповідає на пересланий звідти пост. chat_id = 0 — діє в усіх чатах (ставить
-- адмін бота); інакше лише в цьому чаті (ставить адмін чату) і там переважає
-- спільну. Раніше реакції були зашиті в коді (FORWARD_RESPONSES); три рядки
-- нижче перенесено звідти 1-в-1 як спільні. title — назва каналу на момент
-- додавання, для людських відповідей; у перенесених її немає.
CREATE TABLE forward_responses (
  chat_id INTEGER NOT NULL,
  channel_id INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('gif', 'sticker')),
  file_id TEXT NOT NULL,
  title TEXT,
  created_at INTEGER NOT NULL,
  created_by_user_id INTEGER,
  PRIMARY KEY (chat_id, channel_id)
);

INSERT INTO forward_responses (chat_id, channel_id, type, file_id, title, created_at, created_by_user_id) VALUES
  (0, -1001049320233, 'gif', 'CgACAgIAAxkBAAMyZhvcglG35KbZrvNN8k70TELlRfoAAuQtAAJQ3LlJOsR-fNtFEyU0BA', NULL, strftime('%s', 'now') * 1000, NULL),
  (0, -1001360737249, 'sticker', 'CAACAgIAAxkBAANPZhwqWMsNeI3blUQrTDxXWxGj-TEAAtVAAAJlqAhLXy-cMxg3dys0BA', NULL, strftime('%s', 'now') * 1000, NULL),
  (0, -1001536630827, 'sticker', 'CAACAgIAAxkBAANUZhwsDlXK63Vp3pbvT7PZfNh1QVIAApBGAAKP5ghI6Q_53Kwo-Ug0BA', NULL, strftime('%s', 'now') * 1000, NULL);
