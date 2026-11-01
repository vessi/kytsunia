-- Повнотекстовий індекс по тексту повідомлень для «Кицюня, пригадай …».
-- Окрема FTS5-таблиця з копією тексту, а не external content над messages:
-- у messages складений PRIMARY KEY, тож її rowid неявний і може змінитись
-- після VACUUM, а FTS5 external content тримається саме за rowid.
-- chat_id і msg_id UNINDEXED: вони лише для фільтра й join-у, не для пошуку.
-- unicode61 ділить по юнікодних межах слів, тож кирилиця працює; стемінгу
-- для української немає, тому запити йдуть префіксами («сінабон*»).
CREATE VIRTUAL TABLE messages_fts USING fts5(
  chat_id UNINDEXED,
  msg_id UNINDEXED,
  text,
  tokenize = 'unicode61 remove_diacritics 2'
);

INSERT INTO messages_fts (chat_id, msg_id, text)
  SELECT chat_id, msg_id, text FROM messages WHERE text IS NOT NULL AND text != '';

CREATE TRIGGER messages_fts_ai AFTER INSERT ON messages
  WHEN new.text IS NOT NULL AND new.text != ''
BEGIN
  INSERT INTO messages_fts (chat_id, msg_id, text) VALUES (new.chat_id, new.msg_id, new.text);
END;

-- Правка тексту (edited_message): прибрати стару версію й записати нову.
CREATE TRIGGER messages_fts_au AFTER UPDATE OF text ON messages
BEGIN
  DELETE FROM messages_fts WHERE chat_id = old.chat_id AND msg_id = old.msg_id;
  INSERT INTO messages_fts (chat_id, msg_id, text)
    SELECT new.chat_id, new.msg_id, new.text WHERE new.text IS NOT NULL AND new.text != '';
END;

CREATE TRIGGER messages_fts_ad AFTER DELETE ON messages
BEGIN
  DELETE FROM messages_fts WHERE chat_id = old.chat_id AND msg_id = old.msg_id;
END;
