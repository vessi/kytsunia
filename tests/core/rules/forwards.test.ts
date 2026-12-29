import { describe, expect, it } from "vitest";
import { matchForward } from "../../../src/core/rules/forwards.js";
import type { ForwardResponse, MessageInput, State } from "../../../src/core/types.js";

function buildInput(overrides: Partial<MessageInput> = {}): MessageInput {
  return {
    text: "",
    messageId: 100,
    chatId: 200,
    senderId: 300,
    senderName: "Test",
    ts: 1_000_000,
    kind: "text",
    ...overrides,
  };
}

function buildState(
  global: Map<number, ForwardResponse>,
  chat: Map<number, ForwardResponse> = new Map(),
): State {
  return {
    dynamic: [],
    policy: {},
    optedOutUserIds: new Set(),
    ignoredUserIds: new Set(),
    forwardResponses: { global, chat },
  };
}

describe("matchForward", () => {
  it("returns null for non-forward message", () => {
    const state = buildState(new Map([[-10, { channelId: -10, type: "gif", fileId: "G" }]]));
    expect(matchForward(buildInput(), state)).toBeNull();
  });

  it("returns null for forward from unknown channel", () => {
    const state = buildState(new Map());
    const input = buildInput({
      kind: "forward",
      forwardOrigin: { kind: "channel", chatId: -999999 },
    });
    expect(matchForward(input, state)).toBeNull();
  });

  it("returns send_animation for a channel with a gif reaction", () => {
    const state = buildState(new Map([[-10, { channelId: -10, type: "gif", fileId: "G" }]]));
    const input = buildInput({
      kind: "forward",
      forwardOrigin: { kind: "channel", chatId: -10 },
      messageId: 50,
      chatId: 100,
    });
    expect(matchForward(input, state)).toEqual([
      { kind: "send_animation", chatId: 100, fileId: "G", replyTo: 50 },
    ]);
  });

  it("returns send_sticker for a channel with a sticker reaction", () => {
    const state = buildState(new Map([[-10, { channelId: -10, type: "sticker", fileId: "S" }]]));
    const input = buildInput({
      kind: "forward",
      forwardOrigin: { kind: "channel", chatId: -10 },
      messageId: 50,
      chatId: 100,
    });
    expect(matchForward(input, state)).toEqual([
      { kind: "send_sticker", chatId: 100, fileId: "S", replyTo: 50 },
    ]);
  });

  it("prefers the chat's own reaction over the shared one", () => {
    const state = buildState(
      new Map([[-10, { channelId: -10, type: "gif", fileId: "SHARED" }]]),
      new Map([[-10, { channelId: -10, type: "sticker", fileId: "OWN" }]]),
    );
    const input = buildInput({
      kind: "forward",
      forwardOrigin: { kind: "channel", chatId: -10 },
      messageId: 50,
      chatId: 100,
    });
    expect(matchForward(input, state)).toEqual([
      { kind: "send_sticker", chatId: 100, fileId: "OWN", replyTo: 50 },
    ]);
  });
});
