import { describe, expect, it } from "vitest";
import { matchLlmFallback } from "../../../src/core/rules/llm-fallback.js";
import type { MessageInput, State } from "../../../src/core/types.js";

function buildInput(overrides: Partial<MessageInput> = {}): MessageInput {
  return {
    text: "",
    messageId: 1,
    chatId: -100,
    senderId: 1,
    senderName: "x",
    ts: 0,
    kind: "text",
    ...overrides,
  };
}

function buildState(overrides: Partial<State["policy"]> = {}): State {
  return {
    dynamic: [],
    policy: { ...overrides },
    optedOutUserIds: new Set(),
    ignoredUserIds: new Set(),
    forwardResponses: { global: new Map(), chat: new Map() },
  };
}

describe("matchLlmFallback: addressing vs mention", () => {
  const direct = (text: string) => matchLlmFallback(buildInput({ text }), buildState());

  it("name at the start, at the end or in comma-separated vocative is a direct address", () => {
    for (const text of [
      "Кицюня, як справи?",
      "кицюня що думаєш",
      "дякую, Кицюня!",
      "та ну, Кицюню, ти серйозно",
      "...Кицюня",
    ]) {
      expect(direct(text), text).toEqual([{ kind: "invoke_llm_reply", replyTo: 1 }]);
    }
  });

  it("name in the middle of a phrase is a mention", () => {
    for (const text of [
      "а Кицюня сьогодні тупить",
      "знову кицюня щось вигадала",
      "я кицюню люблю, але тупить",
      "та ну Кицюню ти серйозно",
    ]) {
      expect(direct(text), text).toEqual([{ kind: "invoke_llm_reply", replyTo: 1, mention: true }]);
    }
  });

  it("reply to the bot or @mention is a direct address even with the name mid-phrase", () => {
    const state = buildState({ botUserId: 9, botUsername: "kytsunia_bot" });
    expect(
      matchLlmFallback(
        buildInput({
          text: "а Кицюня тупить",
          replyTo: { messageId: 5, authorId: 9, authorName: "K", text: "x" },
        }),
        state,
      ),
    ).toEqual([{ kind: "invoke_llm_reply", replyTo: 1 }]);
    expect(matchLlmFallback(buildInput({ text: "@kytsunia_bot Кицюня тупить" }), state)).toEqual([
      { kind: "invoke_llm_reply", replyTo: 1 },
    ]);
  });
});

describe("matchLlmFallback", () => {
  it("returns null for messages without addressing or reply", () => {
    expect(matchLlmFallback(buildInput({ text: "просто текст" }), buildState())).toBeNull();
  });

  it("matches any message in a private chat without addressing", () => {
    const result = matchLlmFallback(
      buildInput({ text: "привіт, як справи?", chatId: 42, senderId: 42 }),
      buildState(),
    );
    expect(result?.[0]?.kind).toBe("invoke_llm_reply");
  });

  it("still requires addressing when chat id differs from sender id", () => {
    expect(
      matchLlmFallback(
        buildInput({ text: "привіт, як справи?", chatId: -100, senderId: 42 }),
        buildState(),
      ),
    ).toBeNull();
  });

  it("matches Кицюня address", () => {
    const result = matchLlmFallback(
      buildInput({ text: "Кицюня, що думаєш про віскі?" }),
      buildState(),
    );
    expect(result?.[0]?.kind).toBe("invoke_llm_reply");
  });

  it("matches lowercase кицюне", () => {
    const result = matchLlmFallback(buildInput({ text: "кицюне розкажи щось" }), buildState());
    expect(result?.[0]?.kind).toBe("invoke_llm_reply");
  });

  it("does not match similar but unrelated text", () => {
    expect(matchLlmFallback(buildInput({ text: "кишеня має проблему" }), buildState())).toBeNull();
  });

  it("matches reply to bot's own message", () => {
    const input = buildInput({
      text: "а чого це так?",
      replyTo: { messageId: 50, authorId: 999, authorName: "Кицюня" },
    });
    const state = buildState({ botUserId: 999 });
    const result = matchLlmFallback(input, state);
    expect(result?.[0]?.kind).toBe("invoke_llm_reply");
  });

  it("does not match reply to a different user", () => {
    const input = buildInput({
      text: "та я не з тобою",
      replyTo: { messageId: 50, authorId: 123, authorName: "Andriy" },
    });
    const state = buildState({ botUserId: 999 });
    expect(matchLlmFallback(input, state)).toBeNull();
  });

  it("ignores reply when bot user id is not configured", () => {
    const input = buildInput({
      text: "що скажеш",
      replyTo: { messageId: 50, authorId: 999, authorName: "Кицюня" },
    });
    expect(matchLlmFallback(input, buildState())).toBeNull();
  });

  it("matches @botUsername mention", () => {
    const result = matchLlmFallback(
      buildInput({ text: "@kytsynia_bot як справи?" }),
      buildState({ botUsername: "kytsynia_bot" }),
    );
    expect(result?.[0]?.kind).toBe("invoke_llm_reply");
  });

  it("matches @botUsername case-insensitively", () => {
    const result = matchLlmFallback(
      buildInput({ text: "слухай @Kytsynia_Bot а що ти" }),
      buildState({ botUsername: "kytsynia_bot" }),
    );
    expect(result?.[0]?.kind).toBe("invoke_llm_reply");
  });

  it("does not match a different bot's username", () => {
    const result = matchLlmFallback(
      buildInput({ text: "@other_bot привіт" }),
      buildState({ botUsername: "kytsynia_bot" }),
    );
    expect(result).toBeNull();
  });

  it("does not match when @username is embedded in a word", () => {
    // Email-подібний рядок не має тригерити.
    const result = matchLlmFallback(
      buildInput({ text: "пиши на user@kytsynia_bot.example" }),
      buildState({ botUsername: "kytsynia_bot" }),
    );
    expect(result).toBeNull();
  });

  it("does not match suffix of @username", () => {
    // @kytsynia_bot_helper не повинен тригерити @kytsynia_bot.
    const result = matchLlmFallback(
      buildInput({ text: "@kytsynia_bot_helper тут" }),
      buildState({ botUsername: "kytsynia_bot" }),
    );
    expect(result).toBeNull();
  });

  it("ignores mention when botUsername is not configured", () => {
    const result = matchLlmFallback(buildInput({ text: "@kytsynia_bot привіт" }), buildState());
    expect(result).toBeNull();
  });
});

describe("matchLlmFallback: case and vocative forms", () => {
  it("treats a shouted name and «, Кицюне,» as a direct address", () => {
    for (const text of ["КИЦЮНЯ, ти тут?", "та ну, Кицюне, серйозно"]) {
      expect(matchLlmFallback(buildInput({ text }), buildState()), text).toEqual([
        { kind: "invoke_llm_reply", replyTo: 1 },
      ]);
    }
  });
});
