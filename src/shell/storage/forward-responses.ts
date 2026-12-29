import type { ForwardResponse } from "../../core/types.js";
import type { Logger } from "../logger.js";
import type { Db } from "./db.js";

interface ForwardResponseRow {
  channel_id: number;
  type: "gif" | "sticker";
  file_id: string;
  title: string | null;
}

export type ForwardResponseStore = {
  // Кеш завантажується один раз на старті; заміни спочатку пишуть в базу,
  // потім у кеш. all() віддає сам кеш — копію не робимо, читають на кожному
  // повідомленні.
  all: () => ReadonlyMap<number, ForwardResponse>;
  set: (response: ForwardResponse, createdByUserId?: number | null) => void;
  remove: (channelId: number) => boolean;
};

export function makeForwardResponseStore(db: Db, log: Logger): ForwardResponseStore {
  const rows = db
    .prepare(
      "SELECT channel_id, type, file_id, title FROM forward_responses ORDER BY created_at, channel_id",
    )
    .all() as ForwardResponseRow[];

  const cache = new Map<number, ForwardResponse>();
  for (const r of rows) {
    cache.set(r.channel_id, {
      channelId: r.channel_id,
      type: r.type,
      fileId: r.file_id,
      // exactOptionalPropertyTypes: undefined не присвоюємо — ключа просто немає.
      ...(r.title ? { title: r.title } : {}),
    });
  }

  log.info({ count: cache.size }, "forward responses loaded");

  const upsertStmt = db.prepare(`
    INSERT INTO forward_responses (channel_id, type, file_id, title, created_at, created_by_user_id)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(channel_id) DO UPDATE SET
      type = excluded.type, file_id = excluded.file_id, title = excluded.title,
      created_at = excluded.created_at, created_by_user_id = excluded.created_by_user_id
  `);
  const deleteStmt = db.prepare("DELETE FROM forward_responses WHERE channel_id = ?");

  return {
    all: () => cache,

    set: (response, createdByUserId = null) => {
      upsertStmt.run(
        response.channelId,
        response.type,
        response.fileId,
        response.title ?? null,
        Date.now(),
        createdByUserId,
      );
      cache.set(response.channelId, response);
    },

    remove: (channelId) => {
      const result = deleteStmt.run(channelId);
      if (result.changes === 0) return false;
      cache.delete(channelId);
      return true;
    },
  };
}
