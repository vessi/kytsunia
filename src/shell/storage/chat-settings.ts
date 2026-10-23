import type { Db } from "./db.js";

// Один рядок на чат, поля незалежні: скидання моделі не чіпає персону і навпаки.
export type ChatSettingsStore = {
  // null — перевизначення немає, працює модель за замовчуванням.
  getModel: (chatId: number) => string | null;
  setModel: (chatId: number, model: string, updatedByUserId?: number | null) => void;
  // true, якщо перевизначення було.
  clearModel: (chatId: number) => boolean;
  // null — персона з коду.
  getPersona: (chatId: number) => string | null;
  setPersona: (chatId: number, persona: string, updatedByUserId?: number | null) => void;
  clearPersona: (chatId: number) => boolean;
  // Стеля повідомлень у дайджесті. null — дефолт з KYTSUNIA_DIGEST_MAX_COUNT.
  getDigestMaxCount: (chatId: number) => number | null;
  setDigestMaxCount: (chatId: number, max: number, updatedByUserId?: number | null) => void;
  clearDigestMaxCount: (chatId: number) => boolean;
  // Модель дайджесту. null — KYTSUNIA_DIGEST_MODEL; від моделі відповідей не залежить.
  getDigestModel: (chatId: number) => string | null;
  // Шанс влізти в розмову на кожне повідомлення, 0..1. 0 — мовчить (дефолт).
  getChimeChance: (chatId: number) => number;
  // Шанс відповісти на згадку імені посеред фрази; null — за замовчуванням (завжди).
  getMentionChance: (chatId: number) => number | null;
  setMentionChance: (chatId: number, chance: number, updatedByUserId?: number | null) => void;
  clearMentionChance: (chatId: number) => boolean;
  setChimeChance: (chatId: number, chance: number, updatedByUserId?: number | null) => void;
  setDigestModel: (chatId: number, model: string, updatedByUserId?: number | null) => void;
  clearDigestModel: (chatId: number) => boolean;
  // Крок самоеволюції промпту: після скількох повідомлень людей робити крок.
  // null — еволюція в цьому чаті вимкнена.
  getEvolveEvery: (chatId: number) => number | null;
  setEvolveEvery: (chatId: number, every: number, updatedByUserId?: number | null) => void;
  clearEvolveEvery: (chatId: number) => boolean;
};

export function makeChatSettingsStore(db: Db): ChatSettingsStore {
  const getStmt = db.prepare(
    "SELECT model, persona, digest_max_count, digest_model, chime_chance, evolve_every, mention_chance FROM chat_settings WHERE chat_id = ?",
  );
  type Column =
    | "model"
    | "persona"
    | "digest_max_count"
    | "digest_model"
    | "chime_chance"
    | "mention_chance"
    | "evolve_every";
  const upsert = (column: Column) =>
    db.prepare(
      `INSERT INTO chat_settings (chat_id, ${column}, updated_at, updated_by_user_id)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(chat_id) DO UPDATE SET
         ${column} = excluded.${column},
         updated_at = excluded.updated_at,
         updated_by_user_id = excluded.updated_by_user_id`,
    );
  const clear = (column: Column) =>
    db.prepare(
      `UPDATE chat_settings SET ${column} = NULL, updated_at = ?
       WHERE chat_id = ? AND ${column} IS NOT NULL`,
    );
  const setModelStmt = upsert("model");
  const setPersonaStmt = upsert("persona");
  const clearModelStmt = clear("model");
  const clearPersonaStmt = clear("persona");
  const setDigestMaxStmt = upsert("digest_max_count");
  const clearDigestMaxStmt = clear("digest_max_count");
  const setDigestModelStmt = upsert("digest_model");
  const clearDigestModelStmt = clear("digest_model");
  const setChimeStmt = upsert("chime_chance");
  const setEvolveStmt = upsert("evolve_every");
  const setMentionStmt = upsert("mention_chance");
  const clearMentionStmt = clear("mention_chance");
  const clearEvolveStmt = clear("evolve_every");

  const get = (chatId: number) =>
    getStmt.get(chatId) as
      | {
          model: string | null;
          persona: string | null;
          digest_max_count: number | null;
          digest_model: string | null;
          chime_chance: number | null;
          evolve_every: number | null;
          mention_chance: number | null;
        }
      | undefined;

  return {
    getModel: (chatId) => get(chatId)?.model ?? null,
    setModel: (chatId, model, updatedByUserId = null) => {
      setModelStmt.run(chatId, model, Date.now(), updatedByUserId);
    },
    clearModel: (chatId) => clearModelStmt.run(Date.now(), chatId).changes > 0,

    getPersona: (chatId) => get(chatId)?.persona ?? null,
    setPersona: (chatId, persona, updatedByUserId = null) => {
      setPersonaStmt.run(chatId, persona, Date.now(), updatedByUserId);
    },
    clearPersona: (chatId) => clearPersonaStmt.run(Date.now(), chatId).changes > 0,

    getDigestMaxCount: (chatId) => get(chatId)?.digest_max_count ?? null,
    setDigestMaxCount: (chatId, max, updatedByUserId = null) => {
      setDigestMaxStmt.run(chatId, max, Date.now(), updatedByUserId);
    },
    clearDigestMaxCount: (chatId) => clearDigestMaxStmt.run(Date.now(), chatId).changes > 0,

    getDigestModel: (chatId) => get(chatId)?.digest_model ?? null,
    getChimeChance: (chatId) => get(chatId)?.chime_chance ?? 0,
    setChimeChance: (chatId, chance, updatedByUserId = null) => {
      setChimeStmt.run(chatId, chance, Date.now(), updatedByUserId);
    },
    getMentionChance: (chatId) => get(chatId)?.mention_chance ?? null,
    setMentionChance: (chatId, chance, updatedByUserId = null) => {
      setMentionStmt.run(chatId, chance, Date.now(), updatedByUserId);
    },
    clearMentionChance: (chatId) => clearMentionStmt.run(Date.now(), chatId).changes > 0,

    setDigestModel: (chatId, model, updatedByUserId = null) => {
      setDigestModelStmt.run(chatId, model, Date.now(), updatedByUserId);
    },
    clearDigestModel: (chatId) => clearDigestModelStmt.run(Date.now(), chatId).changes > 0,

    getEvolveEvery: (chatId) => get(chatId)?.evolve_every ?? null,
    setEvolveEvery: (chatId, every, updatedByUserId = null) => {
      setEvolveStmt.run(chatId, every, Date.now(), updatedByUserId);
    },
    clearEvolveEvery: (chatId) => clearEvolveStmt.run(Date.now(), chatId).changes > 0,
  };
}
