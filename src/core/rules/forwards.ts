import type { Action, MessageInput, State } from "../types.js";

export function matchForward(input: MessageInput, state: State): Action[] | null {
  if (input.forwardOrigin?.kind !== "channel") return null;
  const { chatId: channelId } = input.forwardOrigin;
  const { chat, global } = state.forwardResponses;
  const response = chat.get(channelId) ?? global.get(channelId);
  if (!response) return null;

  return [
    response.type === "gif"
      ? {
          kind: "send_animation",
          chatId: input.chatId,
          fileId: response.fileId,
          replyTo: input.messageId,
        }
      : {
          kind: "send_sticker",
          chatId: input.chatId,
          fileId: response.fileId,
          replyTo: input.messageId,
        },
  ];
}
