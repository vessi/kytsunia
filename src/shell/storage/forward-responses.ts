import type { ForwardResponse, ForwardResponses } from "../../core/types.js";
import type { Logger } from "../logger.js";
import type { Db } from "./db.js";

interface ForwardResponseRow {
  chat_id: number;
  channel_id: number;
  type: "gif" | "sticker";
  file_id: string;
  title: string | null;
}

// chat_id спільних реакцій: справжній чат нульового id не має.
const GLOBAL = 0;
const EMPTY: ReadonlyMap<number, ForwardResponse> = new Map();

/**
 * Два скоупи, як в ігнорі: спільний (chatId = null, ставить адмін бота) і на
 * чат (ставить адмін чату). Кеш завантажується один раз на старті; зміни
 * спочатку пишуться в базу, потім у кеш.
 */
export type ForwardResponseStore = {
  // Віддає сам кеш, а не копію: читається на кожному повідомленні.
  forChat: (chatId: number) => ForwardResponses;
  set: (chatId: number | null, response: ForwardResponse, createdByUserId?: number | null) => void;
  remove: (chatId: number | null, channelId: number) => boolean;
};

export function makeForwardResponseStore(db: Db, log: Logger): ForwardResponseStore {
  const rows = db
    .prepare(
      "SELECT chat_id, channel_id, type, file_id, title FROM forward_responses ORDER BY created_at, channel_id",
    )
    .all() as ForwardResponseRow[];

  const cache = new Map<number, Map<number, ForwardResponse>>();
  const put = (chatId: number, response: ForwardResponse) => {
    const inChat = cache.get(chatId) ?? new Map<number, ForwardResponse>();
    inChat.set(response.channelId, response);
    cache.set(chatId, inChat);
  };
  for (const r of rows) {
    put(r.chat_id, {
      channelId: r.channel_id,
      type: r.type,
      fileId: r.file_id,
      // exactOptionalPropertyTypes: undefined не присвоюємо — ключа просто немає.
      ...(r.title ? { title: r.title } : {}),
    });
  }

  log.info({ count: rows.length }, "forward responses loaded");

  const upsertStmt = db.prepare(`
    INSERT INTO forward_responses (chat_id, channel_id, type, file_id, title, created_at, created_by_user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(chat_id, channel_id) DO UPDATE SET
      type = excluded.type, file_id = excluded.file_id, title = excluded.title,
      created_at = excluded.created_at, created_by_user_id = excluded.created_by_user_id
  `);
  const deleteStmt = db.prepare(
    "DELETE FROM forward_responses WHERE chat_id = ? AND channel_id = ?",
  );

  return {
    forChat: (chatId) => ({
      global: cache.get(GLOBAL) ?? EMPTY,
      chat: cache.get(chatId) ?? EMPTY,
    }),

    set: (chatId, response, createdByUserId = null) => {
      const key = chatId ?? GLOBAL;
      upsertStmt.run(
        key,
        response.channelId,
        response.type,
        response.fileId,
        response.title ?? null,
        Date.now(),
        createdByUserId,
      );
      put(key, response);
    },

    remove: (chatId, channelId) => {
      const key = chatId ?? GLOBAL;
      if (deleteStmt.run(key, channelId).changes === 0) return false;
      cache.get(key)?.delete(channelId);
      return true;
    },
  };
}
