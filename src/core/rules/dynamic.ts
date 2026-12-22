import type { Action, MessageInput, State } from "../types.js";

/**
 * Шаблон правила компілюємо обережно: невалідний regex у базі (записаний до
 * перевірки назв) не має валити matcher на кожному повідомленні — просто
 * пропускаємо це правило.
 */
function safeTest(pattern: string, text: string): boolean {
  try {
    return new RegExp(pattern).test(text);
  } catch {
    return false;
  }
}

export function matchDynamic(input: MessageInput, state: State): Action[] | null {
  for (const spec of state.dynamic) {
    if (safeTest(spec.pattern, input.text)) {
      const name = spec.pattern.replace(/\.(гіф|стікер)$/, "");
      return [
        spec.type === "gif"
          ? { kind: "send_animation", chatId: input.chatId, fileId: spec.fileId, name }
          : { kind: "send_sticker", chatId: input.chatId, fileId: spec.fileId, name },
      ];
    }
  }
  return null;
}
