import type { RecentMessageRow } from "../storage/messages.js";
import { renderTranscript } from "./digest.js";
import { displayWithHandle } from "./names.js";

/**
 * «Кицюня, контекст 300. …» — відповідь із довгим вікном історії.
 */

/** Скільки повідомлень брати: від 1 до стелі. */
export function clampContextCount(requested: number, maxCount: number): number {
  return Math.min(Math.max(requested, 1), maxCount);
}

/**
 * Вага в добових лімітах росте з розміром вікна, бо з ним росте й ціна: один
 * слот за саму відповідь і по слоту за кожні messagesPerSlot повідомлень.
 */
export function contextWeight(count: number, messagesPerSlot: number): number {
  return 1 + Math.ceil(count / messagesPerSlot);
}

/**
 * Хронологічний транскрипт, у якому видно гілки: рядки пронумеровані, а
 * відповідь має позначку «↪ 42». Групувати за гілками не варто: розмови
 * переплітаються, і порядок подій губився б. Ціль поза вікном — «↪ Імʼя».
 * Хендл стоїть лише при першій появі людини, щоб не платити за нього щоразу.
 */
export function renderThreadedTranscript(
  rows: readonly RecentMessageRow[],
  describe: (uniqueId: string) => string | null,
  usernameOf: (userId: number) => string | null,
): string {
  const numberOf = new Map<number, number>();
  for (const [i, row] of rows.entries()) {
    for (const id of row.memberIds) numberOf.set(id, i + 1);
  }
  const introduced = new Set<number>();

  return renderTranscript(rows, describe, (row, i) => {
    const name = introduced.has(row.senderId)
      ? row.senderName
      : displayWithHandle(row.senderName, usernameOf(row.senderId));
    introduced.add(row.senderId);
    if (row.replyToId === null) return `${i + 1} ${name}`;
    const target = numberOf.get(row.replyToId) ?? row.replyToAuthorName;
    return target ? `${i + 1} ↪ ${target} ${name}` : `${i + 1} ${name}`;
  });
}
