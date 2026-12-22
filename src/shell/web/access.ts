import type { Api } from "grammy";
import type { ChatAdminsCache } from "../chat-admins.js";
import type { Logger } from "../logger.js";

/**
 * Хто що бачить у вебі. Права не зберігаються, а рахуються на кожен запит з
 * тих самих джерел, що й для команд у чаті: адмін бота з `ADMIN_USER_ID`,
 * адміни чату з `getChatAdministrators`, членство з `getChatMember`.
 * Кеш на 10 хвилин: хто вийшов із чату, втрачає доступ до нього за цей час.
 */
export type Access = {
  isBotAdmin: (userId: number) => boolean;
  isMember: (chatId: number, userId: number) => Promise<boolean>;
  isChatAdmin: (chatId: number, userId: number) => Promise<boolean>;
  /** Бачить налаштування й профілі чату: адмін бота або адмін цього чату. */
  canManageChat: (chatId: number, userId: number) => Promise<boolean>;
};

const MEMBER_STATUSES = new Set(["creator", "administrator", "member"]);

export function makeAccess(deps: {
  adminUserId: number | undefined;
  chatAdmins: ChatAdminsCache;
  api: Pick<Api, "getChatMember">;
  log: Logger;
  ttlMs?: number;
  now?: () => number;
}): Access {
  const ttlMs = deps.ttlMs ?? 10 * 60_000;
  const now = deps.now ?? Date.now;
  const memberCache = new Map<string, { at: number; value: boolean }>();

  const isBotAdmin = (userId: number) =>
    deps.adminUserId !== undefined && userId === deps.adminUserId;

  const isMember = async (chatId: number, userId: number) => {
    const key = `${chatId}:${userId}`;
    const hit = memberCache.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.value;
    let value = false;
    try {
      const m = await deps.api.getChatMember(chatId, userId);
      value = MEMBER_STATUSES.has(m.status) || (m.status === "restricted" && m.is_member);
    } catch (err) {
      deps.log.debug(
        { chatId, userId, err: err instanceof Error ? err.message : err },
        "web: getChatMember failed",
      );
    }
    memberCache.set(key, { at: now(), value });
    return value;
  };

  const isChatAdmin = async (chatId: number, userId: number) =>
    (await deps.chatAdmins.get(chatId)).admins.has(userId);

  return {
    isBotAdmin,
    isMember,
    isChatAdmin,
    canManageChat: async (chatId, userId) =>
      isBotAdmin(userId) || (await isChatAdmin(chatId, userId)),
  };
}
