import type { Db } from "../storage/db.js";

/**
 * Запити лише для читання, яких немає в сторах. Усі йдуть по наявних
 * індексах: messages(chat_id, sender_id, ts), messages(chat_id, ts),
 * llm_calls(ts). better-sqlite3 синхронний, тож повільний запит тут зупинив би
 * й бота — повних проходів по messages без chat_id тут немає.
 */

export type ChatRow = {
  chatId: number;
  title: string | null;
  joinedAt: number;
  leftAt: number | null;
  announce: boolean;
};

export type ChatActivity = { chatId: number; messages: number; lastTs: number | null };

export type PersonInChat = {
  userId: number;
  name: string | null;
  textMessages: number;
  lastTs: number;
};

export type DailyUsage = {
  day: string;
  kind: string;
  status: string;
  calls: number;
  weight: number;
  costUsd: number;
};

export type CacheStats = {
  model: string;
  calls: number;
  uncachedIn: number;
  cacheRead: number;
  cacheWrite: number;
  costUsd: number;
};

export type ErrorCount = { error: string; calls: number };

export type FoundUser = { userId: number; username: string | null; firstName: string | null };

export type Strike = { ts: number; chatId: number; reason: string | null };

export type WebQueries = {
  allChats: () => ChatRow[];
  activeGroupChats: () => ChatRow[];
  chat: (chatId: number) => ChatRow | null;
  chatActivity: (chatId: number, sinceTs: number) => ChatActivity;
  /** Чи писала людина в цьому чаті хоч раз (кандидат на «мої чати»). */
  hasWritten: (chatId: number, userId: number) => boolean;
  /** Скільки текстових повідомлень з sinceTs: те саме, що рахує «онови профілі». */
  textCount: (chatId: number, userId: number, sinceTs: number) => number;
  peopleInChat: (chatId: number, sinceTs: number) => PersonInChat[];
  dailyUsage: (sinceTs: number, botUserId: number) => DailyUsage[];
  cacheStats: (sinceTs: number, botUserId: number) => CacheStats[];
  errors: (sinceTs: number) => ErrorCount[];
  rateLimited: (sinceTs: number) => ErrorCount[];
  searchUsers: (q: string, limit: number) => FoundUser[];
  user: (userId: number) => FoundUser | null;
  strikes: (userId: number) => Strike[];
  userDailyLimit: (userId: number) => number | null;
};

type ChatDbRow = {
  chat_id: number;
  title: string | null;
  joined_at: number;
  left_at: number | null;
  announce: number;
};

const toChat = (r: ChatDbRow): ChatRow => ({
  chatId: r.chat_id,
  title: r.title,
  joinedAt: r.joined_at,
  leftAt: r.left_at,
  announce: r.announce === 1,
});

export function makeWebQueries(db: Db): WebQueries {
  const allChatsStmt = db.prepare(
    "SELECT chat_id, title, joined_at, left_at, announce FROM chats WHERE chat_id < 0 ORDER BY left_at IS NOT NULL, title COLLATE NOCASE, chat_id",
  );
  const chatStmt = db.prepare(
    "SELECT chat_id, title, joined_at, left_at, announce FROM chats WHERE chat_id = ?",
  );
  const activityStmt = db.prepare(
    "SELECT COUNT(*) AS n, MAX(ts) AS last FROM messages WHERE chat_id = ? AND ts >= ?",
  );
  const hasWrittenStmt = db.prepare(
    "SELECT 1 FROM messages WHERE chat_id = ? AND sender_id = ? LIMIT 1",
  );
  const textCountStmt = db.prepare(
    "SELECT COUNT(*) AS n FROM messages WHERE chat_id = ? AND sender_id = ? AND ts >= ? AND text != ''",
  );
  const peopleStmt = db.prepare(
    `SELECT sender_id, MAX(sender_name) AS name,
            SUM(CASE WHEN text IS NOT NULL AND text != '' THEN 1 ELSE 0 END) AS n, MAX(ts) AS last
     FROM messages WHERE chat_id = ? AND ts >= ?
     GROUP BY sender_id ORDER BY n DESC`,
  );
  const dailyStmt = db.prepare(
    `SELECT date(ts/1000, 'unixepoch', 'localtime') AS day,
       CASE WHEN user_id = @bot THEN 'chime'
            WHEN weight = 0 THEN 'w0:' || model
            WHEN weight = 1 THEN 'reply'
            ELSE 'heavy(w' || weight || ')' END AS kind,
       status, COUNT(*) AS calls, SUM(weight) AS weight, COALESCE(SUM(cost_usd), 0) AS cost
     FROM llm_calls WHERE ts >= @since
     GROUP BY day, kind, status ORDER BY day DESC, kind, status`,
  );
  const cacheStmt = db.prepare(
    `SELECT model, COUNT(*) AS calls,
       COALESCE(SUM(input_tokens), 0) AS uncached_in, COALESCE(SUM(cache_read_tokens), 0) AS cache_read,
       COALESCE(SUM(cache_write_tokens), 0) AS cache_write, COALESCE(SUM(cost_usd), 0) AS cost
     FROM llm_calls WHERE status = 'ok' AND weight = 1 AND user_id <> @bot AND ts >= @since
     GROUP BY model ORDER BY calls DESC`,
  );
  const errorsStmt = db.prepare(
    `SELECT substr(COALESCE(error_message, '?'), 1, 120) AS err, COUNT(*) AS n FROM llm_calls
     WHERE status = ? AND ts >= ? GROUP BY err ORDER BY n DESC LIMIT 20`,
  );
  const searchStmt = db.prepare(
    `SELECT user_id, username, first_name FROM users
     WHERE CAST(user_id AS TEXT) = @exact OR username LIKE @like ESCAPE '\\' OR first_name LIKE @like ESCAPE '\\'
     ORDER BY updated_at DESC LIMIT @limit`,
  );
  const userStmt = db.prepare("SELECT user_id, username, first_name FROM users WHERE user_id = ?");
  const strikesStmt = db.prepare(
    "SELECT ts, chat_id, reason FROM abuse_strikes WHERE user_id = ? ORDER BY ts DESC LIMIT 50",
  );
  const limitStmt = db.prepare("SELECT daily_limit FROM user_limits WHERE user_id = ?");

  type UserRow = { user_id: number; username: string | null; first_name: string | null };
  const toUser = (r: UserRow): FoundUser => ({
    userId: r.user_id,
    username: r.username,
    firstName: r.first_name,
  });

  return {
    allChats: () => (allChatsStmt.all() as ChatDbRow[]).map(toChat),
    activeGroupChats: () =>
      (allChatsStmt.all() as ChatDbRow[]).filter((r) => r.left_at === null).map(toChat),
    chat: (chatId) => {
      const r = chatStmt.get(chatId) as ChatDbRow | undefined;
      return r ? toChat(r) : null;
    },
    chatActivity: (chatId, sinceTs) => {
      const r = activityStmt.get(chatId, sinceTs) as { n: number; last: number | null };
      return { chatId, messages: r.n, lastTs: r.last };
    },
    hasWritten: (chatId, userId) => hasWrittenStmt.get(chatId, userId) !== undefined,
    textCount: (chatId, userId, sinceTs) =>
      (textCountStmt.get(chatId, userId, sinceTs) as { n: number }).n,
    peopleInChat: (chatId, sinceTs) =>
      (
        peopleStmt.all(chatId, sinceTs) as Array<{
          sender_id: number;
          name: string | null;
          n: number;
          last: number;
        }>
      ).map((r) => ({ userId: r.sender_id, name: r.name, textMessages: r.n, lastTs: r.last })),
    dailyUsage: (sinceTs, botUserId) =>
      (
        dailyStmt.all({ since: sinceTs, bot: botUserId }) as Array<{
          day: string;
          kind: string;
          status: string;
          calls: number;
          weight: number;
          cost: number;
        }>
      ).map((r) => ({
        day: r.day,
        kind: r.kind,
        status: r.status,
        calls: r.calls,
        weight: r.weight,
        costUsd: r.cost,
      })),
    cacheStats: (sinceTs, botUserId) =>
      (
        cacheStmt.all({ since: sinceTs, bot: botUserId }) as Array<{
          model: string;
          calls: number;
          uncached_in: number;
          cache_read: number;
          cache_write: number;
          cost: number;
        }>
      ).map((r) => ({
        model: r.model,
        calls: r.calls,
        uncachedIn: r.uncached_in,
        cacheRead: r.cache_read,
        cacheWrite: r.cache_write,
        costUsd: r.cost,
      })),
    errors: (sinceTs) =>
      (errorsStmt.all("error", sinceTs) as Array<{ err: string; n: number }>).map((r) => ({
        error: r.err,
        calls: r.n,
      })),
    rateLimited: (sinceTs) =>
      (errorsStmt.all("rate_limited", sinceTs) as Array<{ err: string; n: number }>).map((r) => ({
        error: r.err,
        calls: r.n,
      })),
    searchUsers: (q, limit) => {
      const trimmed = q.trim().replace(/^@/, "");
      if (!trimmed) return [];
      const like = `%${trimmed.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      return (searchStmt.all({ exact: trimmed, like, limit }) as UserRow[]).map(toUser);
    },
    user: (userId) => {
      const r = userStmt.get(userId) as UserRow | undefined;
      return r ? toUser(r) : null;
    },
    strikes: (userId) =>
      (
        strikesStmt.all(userId) as Array<{ ts: number; chat_id: number; reason: string | null }>
      ).map((r) => ({ ts: r.ts, chatId: r.chat_id, reason: r.reason })),
    userDailyLimit: (userId) =>
      (limitStmt.get(userId) as { daily_limit: number | null } | undefined)?.daily_limit ?? null,
  };
}
