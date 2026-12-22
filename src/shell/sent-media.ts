import type { Context } from "grammy";
import type { Message } from "grammy/types";
import type { InvokeLlmDeps } from "./llm/invoke.js";
import type { MessageEditor } from "./storage/messages.js";

export const SENT_MEDIA_PREFIX = "[надіслала ";

export type SentMediaDeps = Pick<
  InvokeLlmDeps,
  | "appendMessage"
  | "botUserId"
  | "botName"
  | "describePhoto"
  | "describeMaxPerReply"
  | "visionEnabled"
  | "log"
> & { editMessage: MessageEditor };

export function sentMediaText(
  kind: "sticker" | "animation",
  name: string | undefined,
  note: string | undefined,
): string {
  const what = kind === "sticker" ? "стікер" : "гіфку";
  return `${SENT_MEDIA_PREFIX}${what}${name ? ` «${name}»` : ""}${note ? `: ${note}` : ""}]`;
}

/**
 * Що показати моделі описів. Статичний стікер — це webp, його видно цілим;
 * анімований стікер і гіфка — файли, яких модель не читає, тож беремо мініатюру.
 */
function describable(sent: Message): { fileId: string; uniqueId: string } | null {
  const s = sent.sticker;
  const file =
    s && !s.is_animated && !s.is_video ? s : (s?.thumbnail ?? sent.animation?.thumbnail ?? null);
  return file ? { fileId: file.file_id, uniqueId: file.file_unique_id } : null;
}

/**
 * Записує в історію стікер чи гіфку, які надіслало правило: інакше модель не
 * знає, що їх надіслала, і заперечує це. Рядок пишемо одразу, а опис (один
 * виклик моделі на файл, далі з кешу photo_descriptions) дописуємо, щойно він
 * готовий, щоб не тримати обробку наступних повідомлень. Помилки лише в лог:
 * стікер уже в чаті. Проміс повертається для тестів, чекати на нього не треба.
 */
export async function recordSentMedia(
  ctx: Context,
  sent: Message,
  action: { chatId: number; replyTo?: number; name?: string },
  deps: SentMediaDeps,
): Promise<void> {
  const kind = sent.sticker ? "sticker" : "animation";
  try {
    deps.appendMessage({
      chatId: action.chatId,
      messageId: sent.message_id,
      ts: sent.date * 1000,
      senderId: deps.botUserId,
      senderName: deps.botName,
      // Поки опису немає, настрій стікера передає хоча б його емодзі.
      text: sentMediaText(kind, action.name, sent.sticker?.emoji),
      kind,
      ...(action.replyTo !== undefined
        ? {
            replyTo: {
              messageId: action.replyTo,
              authorId: ctx.from?.id ?? 0,
              authorName: ctx.from?.first_name ?? "",
            },
          }
        : {}),
    });

    const file = describable(sent);
    if (!file) return;
    const described = await deps.describePhoto(
      file,
      {
        chatId: action.chatId,
        userId: ctx.from?.id ?? 0,
        userName: ctx.from?.first_name ?? "",
      },
      {
        allowGenerate: deps.visionEnabled && deps.describeMaxPerReply > 0,
        request:
          kind === "sticker"
            ? "Це стікер. Опиши одним коротким реченням, що на ньому і який у нього настрій."
            : "Це кадр із гіфки. Опиши одним коротким реченням, що на ньому і який у нього настрій.",
      },
    );
    if (!described) return;
    deps.editMessage(
      action.chatId,
      sent.message_id,
      sentMediaText(kind, action.name, described.text),
    );
  } catch (err) {
    deps.log.warn(
      { err: err instanceof Error ? err.message : err, chatId: action.chatId },
      "failed to record sent media",
    );
  }
}
