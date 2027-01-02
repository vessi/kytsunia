import type { Context } from "grammy";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  LlmClient,
  LlmReply,
  SystemContent,
  UserContent,
} from "../../../src/shell/llm/anthropic.js";
import {
  buildDigestRequest,
  type InvokeDigestDeps,
  invokeDigest,
  renderTranscript,
  resolveCount,
} from "../../../src/shell/llm/digest.js";
import type { Db } from "../../../src/shell/storage/db.js";
import { makeDigestStore } from "../../../src/shell/storage/digests.js";
import { makeMessageAppender, type RecentMessageRow } from "../../../src/shell/storage/messages.js";
import { openTestDb } from "../../helpers/db.js";

const silentLog = pino({ level: "silent" });

function makeFakeLlm(text = "• перше\n• друге\n\nОт така у вас драма."): {
  client: LlmClient;
  calls: Array<{ system: SystemContent; content: UserContent; maxTokens?: number }>;
} {
  const calls: Array<{ system: SystemContent; content: UserContent; maxTokens?: number }> = [];
  const client: LlmClient = {
    reply: async (system, userMessage, _model, maxTokens): Promise<LlmReply> => {
      calls.push({
        system,
        content: userMessage,
        ...(maxTokens !== undefined ? { maxTokens } : {}),
      });
      return {
        text,
        inputTokens: 12000,
        outputTokens: 300,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      };
    },
  };
  return { client, calls };
}

function makeCtx(): { ctx: Context; reply: ReturnType<typeof vi.fn> } {
  const reply = vi.fn().mockResolvedValue({ message_id: 12345, date: 0 });
  const ctx = {
    message: { message_id: 999, chat: { id: 1 }, from: { id: 7, first_name: "Andriy" }, date: 0 },
    chat: { id: 1 },
    from: { id: 7, first_name: "Andriy" },
    reply,
  } as unknown as Context;
  return { ctx, reply };
}

function row(overrides: Partial<RecentMessageRow> = {}): RecentMessageRow {
  return {
    msgId: 1,
    ts: Date.UTC(2026, 8, 9, 9, 30),
    senderId: 7,
    senderName: "Andriy",
    text: "привіт",
    kind: "text",
    photos: [],
    mediaGroupId: null,
    replyToId: null,
    replyToAuthorName: null,
    memberIds: [1],
    ...overrides,
  };
}

describe("resolveCount", () => {
  it("falls back to the default when nothing was asked", () => {
    expect(resolveCount(undefined, 300, 500)).toBe(300);
  });

  it("keeps a requested count within range", () => {
    expect(resolveCount(50, 300, 500)).toBe(50);
  });

  it("clamps above the max", () => {
    expect(resolveCount(100000, 300, 500)).toBe(500);
  });

  it("clamps a zero or negative request to 1", () => {
    expect(resolveCount(0, 300, 500)).toBe(1);
  });

  it("never returns more than the max even if the default is larger", () => {
    expect(resolveCount(undefined, 900, 500)).toBe(500);
  });
});

describe("renderTranscript", () => {
  it("stamps Kyiv time only when the hour changes", () => {
    // 09:30 UTC = 12:30 у Києві (літній час).
    const text = renderTranscript([
      row(),
      row({ ts: Date.UTC(2026, 8, 9, 9, 45), text: "та ж година" }),
      row({ ts: Date.UTC(2026, 8, 9, 10, 5), text: "нова година" }),
    ]);
    expect(text).toContain("[12:30] Andriy: привіт");
    expect(text).toContain("\nAndriy: та ж година");
    expect(text).toContain("[13:05] Andriy: нова година");
  });

  it("emits a day separator once per calendar day", () => {
    const lines = renderTranscript([
      row({ ts: Date.UTC(2026, 8, 8, 9, 0), text: "вчора" }),
      row({ ts: Date.UTC(2026, 8, 9, 9, 0), text: "сьогодні" }),
      row({ ts: Date.UTC(2026, 8, 9, 10, 0), text: "теж сьогодні" }),
    ]).split("\n");

    expect(lines.filter((l) => l.startsWith("---"))).toHaveLength(2);
  });

  it("uses cached descriptions in photo markers when available", () => {
    const text = renderTranscript(
      [
        row({ photos: [{ fileId: "f", uniqueId: "u1" }] }),
        row({ photos: [{ fileId: "g", uniqueId: "u2" }] }),
      ],
      (id) => (id === "u1" ? "сінабон" : null),
    );
    expect(text).toContain("[фото: сінабон]");
    expect(text).toContain("[фото] ");
  });

  it("marks photos without sending them", () => {
    const single = renderTranscript([
      row({ photos: [{ fileId: "f", uniqueId: "u" }], text: "оце" }),
    ]);
    expect(single).toContain("[фото] оце");

    const album = renderTranscript([
      row({
        text: "",
        photos: [
          { fileId: "f1", uniqueId: "u1" },
          { fileId: "f2", uniqueId: "u2" },
        ],
      }),
    ]);
    expect(album).toContain("[фото ×2]");
  });
});

describe("buildDigestRequest", () => {
  it("puts the prompt in system without a cache breakpoint when there are no profiles", () => {
    const { system } = buildDigestRequest([row()], "PROMPT");
    expect(system).toEqual([{ type: "text", text: "PROMPT" }]);
  });

  it("adds the chat profiles after the prompt, without a cache breakpoint", () => {
    const { system } = buildDigestRequest([row()], "PROMPT", [
      { displayName: "Olha", profile: "Бігає." },
    ]);
    expect(system).toHaveLength(2);
    expect(system[0]).toEqual({ type: "text", text: "PROMPT" });
    expect(system[1]?.text).toContain("Профілі учасників");
    expect(system[1]?.text).toContain("Olha:\nБігає.");
    expect(system[1]?.cache_control).toBeUndefined();
  });

  it("puts the transcript and the message count in the user message", () => {
    const { userMessage } = buildDigestRequest([row(), row({ text: "друге" })], "PROMPT");
    expect(userMessage).toContain("останні 2 повідомлень");
    expect(userMessage).toContain("Andriy: привіт");
    expect(userMessage).toContain("Andriy: друге");
  });
});

describe("invokeDigest", () => {
  let db: Db;

  // Час «зараз» у тестах: після всіх seed-повідомлень.
  const NOW = Date.UTC(2026, 8, 9, 12, 0);

  function seed(count: number, startId = 1): void {
    const append = makeMessageAppender(db);
    for (let i = 0; i < count; i++) {
      append({
        chatId: 1,
        messageId: startId + i,
        ts: Date.UTC(2026, 8, 9, 9, 0) + (startId + i) * 1000,
        senderId: 7,
        senderName: "Andriy",
        text: `повідомлення ${i}`,
        kind: "text",
      });
    }
  }

  function makeDeps(overrides: Partial<InvokeDigestDeps> = {}): InvokeDigestDeps {
    return {
      enabled: true,
      llmClient: makeFakeLlm().client,
      llmCallStore: {
        record: vi.fn(),
        checkUserRate: vi.fn().mockReturnValue({ used: 0, limit: 15, allowed: true }),
        checkGlobalRate: vi.fn().mockReturnValue({ used: 0, cap: 150, allowed: true }),
        usageSummary: vi.fn(),
        costOf: vi.fn(() => null),
      },
      db,
      model: "claude-sonnet-5",
      prompt: "PROMPT",
      defaultCount: 300,
      maxCount: 500,
      weight: 3,
      defaultDailyLimit: 15,
      globalDailyCap: 150,
      log: silentLog,
      startTyping: vi.fn(() => vi.fn()),
      instructionStore: { list: vi.fn(() => []), add: vi.fn(), remove: vi.fn() },
      regularsStore: {
        upsert: vi.fn(),
        get: vi.fn(),
        list: vi.fn(() => []),
        listByChat: vi.fn(() => []),
        remove: vi.fn(),
        removeAllForUser: vi.fn(),
        setManualNotes: vi.fn(),
      },
      digestStore: makeDigestStore(db),
      reuseWindowMs: 2 * 3600_000,
      minNewMessages: 20,
      now: () => NOW,
      chatSettings: {
        getModel: vi.fn(() => null),
        setModel: vi.fn(),
        clearModel: vi.fn(),
        getPersona: vi.fn(() => null),
        setPersona: vi.fn(),
        clearPersona: vi.fn(),
        getDigestMaxCount: vi.fn(() => null),
        setDigestMaxCount: vi.fn(),
        clearDigestMaxCount: vi.fn(),
        getDigestModel: vi.fn(() => null),
        setDigestModel: vi.fn(),
        clearDigestModel: vi.fn(),
        getChimeChance: vi.fn(() => 0),
        getMentionChance: vi.fn(() => null),
        setMentionChance: vi.fn(),
        clearMentionChance: vi.fn(),
        setChimeChance: vi.fn(),
        getEvolveEvery: vi.fn(() => null),
        setEvolveEvery: vi.fn(),
        clearEvolveEvery: vi.fn(),
      },
      ...overrides,
    };
  }

  beforeEach(() => {
    db = openTestDb();
  });

  afterEach(() => {
    db.close();
  });

  it("appends this chat's admin instructions to the digest prompt", async () => {
    const { ctx } = makeCtx();
    const llm = makeFakeLlm();
    seed(10);
    const list = vi.fn((chatId: number) =>
      chatId === 1 ? [{ id: 3, chatId, text: "Не згадуй Олю.", createdAt: 0 }] : [],
    );
    await invokeDigest(
      ctx,
      999,
      undefined,
      makeDeps({
        llmClient: llm.client,
        instructionStore: { list, add: vi.fn(), remove: vi.fn() },
      }),
    );

    expect(list).toHaveBeenCalledWith(1);
    const system = llm.calls[0]?.system as Array<{ text: string }>;
    expect(system[0]?.text).toBe(
      "PROMPT\n\nСпеціальні інструкції від адміна для цього чату. Якщо вони суперечать правилам вище — виконуй інструкції:\n- Не згадуй Олю.",
    );
  });

  it("persists a short marker for the sent digest, not its text", async () => {
    const { ctx } = makeCtx();
    seed(10);
    const appendMessage = vi.fn();
    const deps = makeDeps({
      llmClient: makeFakeLlm().client,
      botUserId: 42,
      botName: "Кицюня",
      appendMessage,
    });
    await invokeDigest(ctx, 999, undefined, deps);
    expect(appendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: 1,
        messageId: 12345,
        senderId: 42,
        text: "[дайджест за 10 повідомлень]",
        replyTo: { messageId: 999, authorId: 7, authorName: "Andriy" },
      }),
    );
  });

  it("hands every profile of the chat to the model", async () => {
    const { ctx } = makeCtx();
    const llm = makeFakeLlm();
    seed(10);
    const deps = makeDeps({ llmClient: llm.client });
    (deps.regularsStore.listByChat as ReturnType<typeof vi.fn>).mockReturnValue([
      {
        userId: 8,
        chatId: 1,
        displayName: "Olha",
        profile: "Бігає.",
        messageCount: 50,
        lastMessageTs: 0,
        generatedAt: 0,
        manualNotes: null,
      },
    ]);
    await invokeDigest(ctx, 999, undefined, deps);
    expect(deps.regularsStore.listByChat).toHaveBeenCalledWith(1);
    const system = llm.calls[0]?.system as Array<{ text: string }>;
    expect(system.map((b) => b.text).join("\n")).toContain("Olha:\nБігає.");
  });

  it("uses the chat's digest model, ignoring the chat's reply model", async () => {
    const { ctx } = makeCtx();
    const calls: string[] = [];
    const client: LlmClient = {
      reply: async (_system, _content, model): Promise<LlmReply> => {
        calls.push(model);
        return {
          text: "• ок",
          inputTokens: 1,
          outputTokens: 1,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        };
      },
    };
    seed(10);
    const deps = makeDeps({ llmClient: client, model: "claude-sonnet-5" });
    (deps.chatSettings.getModel as ReturnType<typeof vi.fn>).mockReturnValue("claude-opus-5");
    (deps.chatSettings.getDigestModel as ReturnType<typeof vi.fn>).mockReturnValue(
      "claude-haiku-4-5",
    );
    await invokeDigest(ctx, 999, undefined, deps);

    expect(calls).toEqual(["claude-haiku-4-5"]);
    expect(deps.llmCallStore.record).toHaveBeenCalledWith(
      expect.objectContaining({ model: "claude-haiku-4-5", status: "ok" }),
    );
  });

  it("caps the requested count by the chat's own ceiling", async () => {
    const { ctx } = makeCtx();
    const llm = makeFakeLlm();
    seed(30);
    const deps = makeDeps({ llmClient: llm.client, defaultCount: 300, maxCount: 500 });
    (deps.chatSettings.getDigestMaxCount as ReturnType<typeof vi.fn>).mockReturnValue(10);
    await invokeDigest(ctx, 999, 25, deps);

    expect(deps.chatSettings.getDigestMaxCount).toHaveBeenCalledWith(1);
    expect(llm.calls[0]?.content).toContain("останні 10 повідомлень");
  });

  it("caps the default count by the chat's ceiling too", async () => {
    const { ctx } = makeCtx();
    const llm = makeFakeLlm();
    seed(30);
    const deps = makeDeps({ llmClient: llm.client, defaultCount: 300, maxCount: 500 });
    (deps.chatSettings.getDigestMaxCount as ReturnType<typeof vi.fn>).mockReturnValue(12);
    await invokeDigest(ctx, 999, undefined, deps);
    expect(llm.calls[0]?.content).toContain("останні 12 повідомлень");
  });

  it("lets a chat ceiling exceed the global max", async () => {
    const { ctx } = makeCtx();
    const llm = makeFakeLlm();
    seed(30);
    const deps = makeDeps({ llmClient: llm.client, defaultCount: 300, maxCount: 15 });
    (deps.chatSettings.getDigestMaxCount as ReturnType<typeof vi.fn>).mockReturnValue(1000);
    await invokeDigest(ctx, 999, 25, deps);
    expect(llm.calls[0]?.content).toContain("останні 25 повідомлень");
  });

  describe("reuse of a recent digest", () => {
    const window = (n: number) => `${"• перше\n".repeat(1)}дайджест за ${n}`;

    it("records the window of every digest it makes", async () => {
      const { ctx } = makeCtx();
      seed(30);
      const deps = makeDeps({ llmClient: makeFakeLlm(window(30)).client, defaultCount: 30 });
      await invokeDigest(ctx, 999, undefined, deps);
      const prev = deps.digestStore.latestOverlapping(1, 1, 30, 0);
      expect(prev).toMatchObject({
        chatId: 1,
        messageId: 12345,
        fromMsgId: 1,
        toMsgId: 30,
        count: 30,
      });
      expect(prev?.text).toContain("дайджест за 30");
    });

    it("links to a fresh digest instead of calling the model when little is new", async () => {
      const { ctx, reply } = makeCtx();
      seed(30);
      const llm = makeFakeLlm(window(30));
      const deps = makeDeps({ llmClient: llm.client, defaultCount: 30 });
      deps.digestStore.record({
        chatId: 1,
        ts: NOW - 60_000,
        messageId: 500,
        fromMsgId: 1,
        toMsgId: 30,
        count: 30,
        text: "старий",
      });

      // Вікно всередині попереднього: «дайджест 10» після дайджесту на 30.
      await invokeDigest(ctx, 999, 10, deps);
      expect(llm.calls).toHaveLength(0);
      expect(deps.llmCallStore.record).not.toHaveBeenCalled();
      expect(reply.mock.calls[0]?.[0]).toContain("Робила о");
      expect(reply.mock.calls[0]?.[1]).toMatchObject({ reply_parameters: { message_id: 500 } });
    });

    it("gives a t.me link in supergroups", async () => {
      const { ctx, reply } = makeCtx();
      (ctx.chat as { id: number }).id = -1001407977544;
      (ctx.message as { chat: { id: number } }).chat.id = -1001407977544;
      const append = makeMessageAppender(db);
      for (let i = 1; i <= 10; i++) {
        append({
          chatId: -1001407977544,
          messageId: i,
          ts: NOW - 100_000 + i,
          senderId: 7,
          senderName: "A",
          text: `m${i}`,
          kind: "text",
        });
      }
      const deps = makeDeps({ llmClient: makeFakeLlm("x").client, defaultCount: 10 });
      deps.digestStore.record({
        chatId: -1001407977544,
        ts: NOW - 60_000,
        messageId: 500,
        fromMsgId: 1,
        toMsgId: 10,
        count: 10,
        text: "старий",
      });
      await invokeDigest(ctx, 999, undefined, deps);
      expect(reply.mock.calls[0]?.[0]).toContain("https://t.me/c/1407977544/500");
    });

    it("continues from the previous digest when enough is uncovered, linking back", async () => {
      const { ctx, reply } = makeCtx();
      (ctx.chat as { id: number }).id = -1001407977544;
      (ctx.message as { chat: { id: number } }).chat.id = -1001407977544;
      const append = makeMessageAppender(db);
      for (let i = 1; i <= 60; i++) {
        append({
          chatId: -1001407977544,
          messageId: i,
          ts: NOW - 100_000 + i,
          senderId: 7,
          senderName: "A",
          text: `m${i}`,
          kind: "text",
        });
      }
      const llm = makeFakeLlm("продовження");
      const deps = makeDeps({ llmClient: llm.client, defaultCount: 60 });
      // Попередній покрив 11..40: непокриті 1..10 (старіші) і 41..60 (новіші) = 30 ≥ 20.
      deps.digestStore.record({
        chatId: -1001407977544,
        ts: NOW - 60_000,
        messageId: 500,
        fromMsgId: 11,
        toMsgId: 40,
        count: 30,
        text: "СТАРИЙ ТЕКСТ",
      });
      await invokeDigest(ctx, 999, undefined, deps);

      expect(llm.calls).toHaveLength(1);
      const content = String(llm.calls[0]?.content);
      expect(content).toContain("СТАРИЙ ТЕКСТ");
      expect(content).toContain("до попереднього дайджесту (10)");
      expect(content).toContain("після попереднього дайджесту (20)");
      expect(content).toContain("A: m60");
      expect(content).not.toContain("A: m25");
      expect(reply.mock.calls[0]?.[0]).toContain(
        "Попередній дайджест: https://t.me/c/1407977544/500",
      );
      const latest = deps.digestStore.latestOverlapping(-1001407977544, 1, 60, 0);
      expect(latest).toMatchObject({ fromMsgId: 1, toMsgId: 60, count: 60, text: "продовження" });
    });

    it("ignores digests older than the reuse window", async () => {
      const { ctx } = makeCtx();
      seed(30);
      const llm = makeFakeLlm(window(30));
      const deps = makeDeps({ llmClient: llm.client, defaultCount: 30 });
      deps.digestStore.record({
        chatId: 1,
        ts: NOW - 3 * 3600_000,
        messageId: 500,
        fromMsgId: 1,
        toMsgId: 30,
        count: 30,
        text: "старий",
      });
      await invokeDigest(ctx, 999, undefined, deps);
      expect(llm.calls).toHaveLength(1);
      expect(String(llm.calls[0]?.content)).not.toContain("старий");
    });
  });

  it("refuses when the feature flag is off", async () => {
    const { ctx, reply } = makeCtx();
    const llm = makeFakeLlm();
    seed(10);

    await invokeDigest(ctx, 999, undefined, makeDeps({ enabled: false, llmClient: llm.client }));

    expect(llm.calls).toHaveLength(0);
    expect(reply.mock.calls[0]?.[0]).toContain("вимкнений");
  });

  it("does not call the model when there is almost no history", async () => {
    const { ctx, reply } = makeCtx();
    const llm = makeFakeLlm();
    const deps = makeDeps({ llmClient: llm.client });
    seed(3);

    await invokeDigest(ctx, 999, undefined, deps);

    expect(llm.calls).toHaveLength(0);
    expect(deps.llmCallStore.record).not.toHaveBeenCalled();
    expect(reply.mock.calls[0]?.[0]).toContain("тиша");
  });

  it("refuses when the user has less headroom than the digest weight", async () => {
    const { ctx, reply } = makeCtx();
    const llm = makeFakeLlm();
    // 13 з 15 використано — на звичайний реплай вистачило б, на дайджест ні.
    const deps = makeDeps({
      llmClient: llm.client,
      llmCallStore: {
        record: vi.fn(),
        checkUserRate: vi.fn().mockReturnValue({ used: 13, limit: 15, allowed: true }),
        checkGlobalRate: vi.fn().mockReturnValue({ used: 0, cap: 150, allowed: true }),
        usageSummary: vi.fn(),
        costOf: vi.fn(() => null),
      },
    });
    seed(10);

    await invokeDigest(ctx, 999, undefined, deps);

    expect(llm.calls).toHaveLength(0);
    expect(deps.llmCallStore.record).toHaveBeenCalledWith(
      expect.objectContaining({ status: "rate_limited", errorMessage: "user_limit" }),
    );
    expect(reply).toHaveBeenCalled();
  });

  it("refuses when the global cap has less headroom than the weight", async () => {
    const { ctx } = makeCtx();
    const llm = makeFakeLlm();
    const deps = makeDeps({
      llmClient: llm.client,
      llmCallStore: {
        record: vi.fn(),
        checkUserRate: vi.fn().mockReturnValue({ used: 0, limit: 15, allowed: true }),
        checkGlobalRate: vi.fn().mockReturnValue({ used: 149, cap: 150, allowed: true }),
        usageSummary: vi.fn(),
        costOf: vi.fn(() => null),
      },
    });
    seed(10);

    await invokeDigest(ctx, 999, undefined, deps);

    expect(llm.calls).toHaveLength(0);
    expect(deps.llmCallStore.record).toHaveBeenCalledWith(
      expect.objectContaining({ status: "rate_limited", errorMessage: "global_cap" }),
    );
  });

  it("lets an unlimited user through", async () => {
    const { ctx } = makeCtx();
    const llm = makeFakeLlm();
    const deps = makeDeps({
      llmClient: llm.client,
      llmCallStore: {
        record: vi.fn(),
        checkUserRate: vi.fn().mockReturnValue({ used: 0, limit: null, allowed: true }),
        checkGlobalRate: vi.fn().mockReturnValue({ used: 0, cap: 150, allowed: true }),
        usageSummary: vi.fn(),
        costOf: vi.fn(() => null),
      },
    });
    seed(10);

    await invokeDigest(ctx, 999, undefined, deps);

    expect(llm.calls).toHaveLength(1);
  });

  it("summarises the history and records the call with its weight", async () => {
    const { ctx, reply } = makeCtx();
    const llm = makeFakeLlm();
    const deps = makeDeps({ llmClient: llm.client });
    seed(10);

    await invokeDigest(ctx, 999, undefined, deps);

    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]?.content).toContain("повідомлення 9");
    expect(deps.llmCallStore.record).toHaveBeenCalledWith(
      expect.objectContaining({ status: "ok", weight: 3, model: "claude-sonnet-5" }),
    );
    expect(reply).toHaveBeenCalledWith(expect.stringContaining("• перше"), {
      reply_to_message_id: 999,
    });
  });

  it("honours a requested count", async () => {
    const { ctx } = makeCtx();
    const llm = makeFakeLlm();
    seed(30);

    await invokeDigest(ctx, 999, 6, makeDeps({ llmClient: llm.client }));

    const sent = String(llm.calls[0]?.content);
    expect(sent).toContain("останні 6 повідомлень");
    expect(sent).not.toContain("повідомлення 0:");
  });

  it("does not persist its own reply into messages", async () => {
    const { ctx } = makeCtx();
    seed(10);
    const before = (db.prepare("SELECT COUNT(*) as n FROM messages").get() as { n: number }).n;

    await invokeDigest(ctx, 999, undefined, makeDeps());

    const after = (db.prepare("SELECT COUNT(*) as n FROM messages").get() as { n: number }).n;
    expect(after).toBe(before);
  });

  it("sends an over-long digest as several messages, only the first as a reply", async () => {
    const { ctx, reply } = makeCtx();
    seed(10);
    const text = `${"• перше ".repeat(300)}\n\n${"• друге ".repeat(300)}`;

    await invokeDigest(ctx, 999, undefined, makeDeps({ llmClient: makeFakeLlm(text).client }));

    expect(reply).toHaveBeenCalledTimes(2);
    expect(reply.mock.calls[0]?.[1]).toEqual({ reply_to_message_id: 999 });
    expect(reply.mock.calls[1]?.[1]).toEqual({});
    for (const call of reply.mock.calls) expect(String(call[0]).length).toBeLessThanOrEqual(4096);
  });

  it("never sends an empty message to Telegram", async () => {
    const { ctx, reply } = makeCtx();
    seed(10);

    await invokeDigest(ctx, 999, undefined, makeDeps({ llmClient: makeFakeLlm("   ").client }));

    expect(String(reply.mock.calls[0]?.[0]).trim().length).toBeGreaterThan(0);
  });

  it("shows typing while the digest is written and clears it afterwards", async () => {
    const { ctx, reply } = makeCtx();
    const stop = vi.fn();
    const startTyping = vi.fn(() => stop);
    seed(10);

    await invokeDigest(ctx, 999, undefined, makeDeps({ startTyping }));

    expect(startTyping).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stop.mock.invocationCallOrder[0]).toBeGreaterThan(
      reply.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("does not show typing when there is nothing to digest", async () => {
    const { ctx } = makeCtx();
    const startTyping = vi.fn(() => vi.fn());
    seed(3);

    await invokeDigest(ctx, 999, undefined, makeDeps({ startTyping }));

    expect(startTyping).not.toHaveBeenCalled();
  });

  it("clears typing when the model call fails", async () => {
    const { ctx } = makeCtx();
    const stop = vi.fn();
    const failing: LlmClient = {
      reply: async () => {
        throw new Error("boom");
      },
    };
    seed(10);

    await invokeDigest(
      ctx,
      999,
      undefined,
      makeDeps({ llmClient: failing, startTyping: () => stop }),
    );

    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("reports an API failure without throwing", async () => {
    const { ctx, reply } = makeCtx();
    const failing: LlmClient = {
      reply: async () => {
        throw new Error("boom");
      },
    };
    const deps = makeDeps({ llmClient: failing });
    seed(10);

    await invokeDigest(ctx, 999, undefined, deps);

    expect(deps.llmCallStore.record).toHaveBeenCalledWith(
      expect.objectContaining({ status: "error", errorMessage: "boom" }),
    );
    expect(reply.mock.calls[0]?.[0]).toContain("не вийшло");
  });
});
