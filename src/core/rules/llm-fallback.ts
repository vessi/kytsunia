import type { Action, MessageInput, State } from "../types.js";

const NAMED = /(К|к)ицюн[яюіе]/i;
// Звернення: імʼя на початку («Кицюня, …»), в кінці («…, Кицюня!») або кличний
// відмінок посеред фрази, виділений комами («та ну, Кицюню, серйозно»). Імʼя
// посеред фрази без цього («Кицюня знову тупить», «я кицюню люблю») — згадка.
// Без прапорця u клас \W вважав би кирилицю не-літерами, тому явні \p{L}\p{N}.
const ADDRESSED =
  /^[^\p{L}\p{N}]*(К|к)ицюн[яюіе]|(К|к)ицюн[яюіе][^\p{L}\p{N}]*$|,\s*(К|к)ицюн[юе]\s*,/iu;

// Telegram-username: латиниця/цифри/підкреслення. Перед `@` допускаємо тільки
// початок рядка або не-словесний символ — щоб не ловити email-подібні рядки
// (`user@kytsynia_bot`) як mention.
function isMentioned(text: string, username: string): boolean {
  const escaped = username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|\\W)@${escaped}(?!\\w)`, "i").test(text);
}

export function matchLlmFallback(input: MessageInput, state: State): Action[] | null {
  // Особисті повідомлення: у Telegram chat.id приватного чату дорівнює
  // user.id співрозмовника. Там звертатися до Кицюні по імені не треба.
  const isPrivate = input.chatId === input.senderId;

  const isNamed = NAMED.test(input.text);
  const isAddressed = isNamed && ADDRESSED.test(input.text);

  const isMention =
    state.policy.botUsername !== undefined && isMentioned(input.text, state.policy.botUsername);

  const isReplyToBot =
    state.policy.botUserId !== undefined && input.replyTo?.authorId === state.policy.botUserId;

  if (isPrivate || isAddressed || isMention || isReplyToBot) {
    return [{ kind: "invoke_llm_reply", replyTo: input.messageId }];
  }
  if (isNamed) return [{ kind: "invoke_llm_reply", replyTo: input.messageId, mention: true }];
  return null;
}
