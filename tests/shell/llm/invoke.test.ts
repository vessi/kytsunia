import type { Context } from "grammy";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  LlmClient,
  LlmReply,
  ReplyOptions,
  SystemContent,
  UserContent,
} from "../../../src/shell/llm/anthropic.js";
import { type InvokeLlmDeps, invokeLlmReply, withSources } from "../../../src/shell/llm/invoke.js";
import type { PhotoFetcher } from "../../../src/shell/llm/telegram-photos.js";
import { makeLlmCallStore } from "../../../src/shell/storage/llm-calls.js";
import { makeMessageAppender } from "../../../src/shell/storage/messages.js";
import { openTestDb } from "../../helpers/db.js";

const silentLog = pino({ level: "silent" });

type CapturedReply = { system: SystemContent; content: UserContent };

function makeFakeLlm(): { client: LlmClient; calls: CapturedReply[] } {
  const calls: CapturedReply[] = [];
  const client: LlmClient = {
    reply: async (system, userMessage): Promise<LlmReply> => {
      calls.push({ system, content: userMessage });
      return {
        text: "ok",
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      };
    },
  };
  return { client, calls };
}

function makeCtx(overrides: {
  chatId?: number;
  userId?: number;
  userName?: string;
  text?: string;
  caption?: string;
  photo?: Array<{ file_id: string; file_unique_id: string }>;
  mediaGroupId?: string;
  replyToMediaGroupId?: string;
}): { ctx: Context; reply: ReturnType<typeof vi.fn> } {
  // ctx.reply повертає Message-подібний обʼєкт з msg_id і date — в проді ми
  // використовуємо це для appendMessage(bot reply).
  const reply = vi.fn().mockResolvedValue({ message_id: 12345, date: 0 });
  const message: Record<string, unknown> = {
    message_id: 999,
    chat: { id: overrides.chatId ?? 1 },
    from: { id: overrides.userId ?? 7, first_name: overrides.userName ?? "Andriy" },
    date: 0,
  };
  if (overrides.text) message.text = overrides.text;
  if (overrides.caption) message.caption = overrides.caption;
  if (overrides.photo) message.photo = overrides.photo;
  if (overrides.mediaGroupId) message.media_group_id = overrides.mediaGroupId;
  if (overrides.replyToMediaGroupId) {
    message.reply_to_message = { media_group_id: overrides.replyToMediaGroupId };
  }
  const ctx = {
    message,
    chat: message.chat,
    from: message.from,
    reply,
  } as unknown as Context;
  return { ctx, reply };
}

function makeBaseDeps(overrides: Partial<InvokeLlmDeps> = {}): InvokeLlmDeps {
  const db = openTestDb();
  const llmCallStore = {
    record: vi.fn(),
    checkUserRate: vi.fn().mockReturnValue({ used: 0, limit: 100, allowed: true }),
    checkGlobalRate: vi.fn().mockReturnValue({ used: 0, cap: 1000, allowed: true }),
    usageSummary: vi.fn(),
    costOf: makeLlmCallStore(db).costOf,
    countChatDigestsToday: vi.fn(() => 0),
  };
  const regularsStore = {
    upsert: vi.fn(),
    get: vi.fn().mockReturnValue(null),
    list: vi.fn().mockReturnValue([]),
    listByChat: vi.fn().mockReturnValue([]),
    remove: vi.fn(),
    removeAllForUser: vi.fn(),
    setManualNotes: vi.fn(),
  };
  const fetcher: PhotoFetcher = vi.fn().mockResolvedValue({ mime: "image/jpeg", base64: "B64" });
  return {
    llmClient: makeFakeLlm().client,
    llmCallStore,
    db,
    model: "test",
    digestModel: "digest-test",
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
    persona: () => "P",
    defaultDailyLimit: 100,
    globalDailyCap: 1000,
    recentContextSize: 10,
    regularsStore,
    instructionStore: { list: vi.fn(() => []), add: vi.fn(), remove: vi.fn() },
    isIgnored: () => false,
    usernameOf: () => null,
    abuseGuard: { check: vi.fn(async () => "ok" as const) },
    rng: () => 0,
    log: silentLog,
    visionEnabled: true,
    photoFetcher: fetcher,
    maxPhotosTotal: 8,
    maxPhotosPerAlbum: 5,
    albumDebounceMs: 1500,
    threadDepth: 5,
    replyMaxTokens: 500,
    cacheTtl: "1h",
    describePhoto: vi.fn(async () => null),
    describeMaxPerReply: 3,
    sleep: vi.fn().mockResolvedValue(undefined),
    now: () => 1_000_000,
    appendMessage: vi.fn(),
    botUserId: 9999,
    botName: "Кицюня",
    startTyping: vi.fn(() => vi.fn()),
    searchEnabled: true,
    searchMaxUses: 3,
    searchWeight: 3,
    searchPrompt: "SEARCH",
    recallEnabled: true,
    recallMaxUses: 4,
    recallWeight: 2,
    recallPrompt: "RECALL",
    contextMaxCount: 1000,
    contextMessagesPerSlot: 250,
    contextPrompt: "CONTEXT",
    factcheckPrompt: "FACTCHECK",
    ...overrides,
  };
}

describe("invokeLlmReply: vision", () => {
  let dbsToClose: Array<{ close: () => void }> = [];

  beforeEach(() => {
    dbsToClose = [];
  });

  afterEach(() => {
    for (const d of dbsToClose) d.close();
  });

  it("debounces when trigger has media_group_id", async () => {
    const { client, calls } = makeFakeLlm();
    const sleep = vi.fn().mockResolvedValue(undefined);
    const deps = makeBaseDeps({ llmClient: client, sleep });
    dbsToClose.push(deps.db);

    const append = makeMessageAppender(deps.db);
    append({
      chatId: 1,
      messageId: 999,
      ts: 100,
      senderId: 7,
      senderName: "Andriy",
      text: "глянь",
      kind: "photo",
      photoFileId: "f1",
      photoUniqueId: "u1",
      mediaGroupId: "alb",
    });

    const { ctx } = makeCtx({
      caption: "глянь",
      photo: [{ file_id: "f1", file_unique_id: "u1" }],
      mediaGroupId: "alb",
    });
    await invokeLlmReply(ctx, 999, deps);
    expect(sleep).toHaveBeenCalledWith(1500);
    expect(calls).toHaveLength(1);
  });

  it("does not debounce when no album anywhere", async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const deps = makeBaseDeps({ sleep });
    dbsToClose.push(deps.db);
    const { ctx } = makeCtx({ text: "hi" });
    await invokeLlmReply(ctx, 999, deps);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("debounces when reply target has media_group_id", async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const deps = makeBaseDeps({ sleep });
    dbsToClose.push(deps.db);
    const { ctx } = makeCtx({ text: "що це", replyToMediaGroupId: "g" });
    await invokeLlmReply(ctx, 999, deps);
    expect(sleep).toHaveBeenCalledWith(1500);
  });

  it("sends single photo when trigger has one and no album", async () => {
    const { client, calls } = makeFakeLlm();
    const fetcher = vi
      .fn()
      .mockResolvedValue({ mime: "image/jpeg", base64: "B64" }) as unknown as PhotoFetcher;
    const deps = makeBaseDeps({ llmClient: client, photoFetcher: fetcher });
    dbsToClose.push(deps.db);

    const { ctx } = makeCtx({
      caption: "?",
      photo: [{ file_id: "fff", file_unique_id: "uuu" }],
    });
    await invokeLlmReply(ctx, 999, deps);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith("fff", "uuu");
    const content = calls[0]?.content;
    expect(Array.isArray(content)).toBe(true);
    const blocks = content as Array<{ type: string }>;
    expect(blocks.filter((b) => b.type === "image")).toHaveLength(1);
  });

  it("expands trigger album from DB", async () => {
    const { client, calls } = makeFakeLlm();
    const fetcher = vi
      .fn()
      .mockResolvedValue({ mime: "image/jpeg", base64: "B" }) as unknown as PhotoFetcher;
    const deps = makeBaseDeps({ llmClient: client, photoFetcher: fetcher });
    dbsToClose.push(deps.db);

    // DB має 3 фото з одним media_group_id; все вже є до debounce.
    const append = makeMessageAppender(deps.db);
    for (let i = 0; i < 3; i++) {
      append({
        chatId: 1,
        messageId: 999 + i,
        ts: 100 + i,
        senderId: 7,
        senderName: "A",
        text: i === 0 ? "альбом" : "",
        kind: "photo",
        photoFileId: `f${i}`,
        photoUniqueId: `u${i}`,
        mediaGroupId: "alb",
      });
    }

    const { ctx } = makeCtx({
      caption: "альбом",
      photo: [{ file_id: "f0", file_unique_id: "u0" }],
      mediaGroupId: "alb",
    });
    await invokeLlmReply(ctx, 999, deps);

    // 3 фото з альбому
    expect(fetcher).toHaveBeenCalledTimes(3);
    const blocks = calls[0]?.content as Array<{ type: string }>;
    expect(blocks.filter((b) => b.type === "image")).toHaveLength(3);
  });

  it("caps trigger album to maxPhotosPerAlbum", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue({ mime: "image/jpeg", base64: "B" }) as unknown as PhotoFetcher;
    const deps = makeBaseDeps({ photoFetcher: fetcher, maxPhotosPerAlbum: 3 });
    dbsToClose.push(deps.db);

    const append = makeMessageAppender(deps.db);
    for (let i = 0; i < 7; i++) {
      append({
        chatId: 1,
        messageId: 999 + i,
        ts: 100 + i,
        senderId: 7,
        senderName: "A",
        text: i === 0 ? "x" : "",
        kind: "photo",
        photoFileId: `f${i}`,
        photoUniqueId: `u${i}`,
        mediaGroupId: "big",
      });
    }
    const { ctx } = makeCtx({
      caption: "x",
      photo: [{ file_id: "f0", file_unique_id: "u0" }],
      mediaGroupId: "big",
    });
    await invokeLlmReply(ctx, 999, deps);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("text-only message does NOT pull photos from history", async () => {
    // Регресія: раніше historical photos підтягувались на кожен reply і модель
    // фіксувалась на них (recency-photo-bias).
    const { client, calls } = makeFakeLlm();
    const fetcher = vi
      .fn()
      .mockResolvedValue({ mime: "image/jpeg", base64: "B" }) as unknown as PhotoFetcher;
    const deps = makeBaseDeps({ llmClient: client, photoFetcher: fetcher });
    dbsToClose.push(deps.db);

    // В історії є фото
    const append = makeMessageAppender(deps.db);
    for (let i = 0; i < 3; i++) {
      append({
        chatId: 1,
        messageId: 100 + i,
        ts: 100 + i,
        senderId: 7,
        senderName: "A",
        text: "",
        kind: "photo",
        photoFileId: `hist${i}`,
        photoUniqueId: `huid${i}`,
      });
    }
    // Тригер — звичайний текст без фото і без reply
    const { ctx } = makeCtx({ text: "ну і що там з погодою" });
    await invokeLlmReply(ctx, 999, deps);

    expect(fetcher).not.toHaveBeenCalled();
    expect(typeof calls[0]?.content).toBe("string");
  });

  it("includes reply target photo even when current message is text-only", async () => {
    const { client, calls } = makeFakeLlm();
    const fetcher = vi
      .fn()
      .mockResolvedValue({ mime: "image/jpeg", base64: "B" }) as unknown as PhotoFetcher;
    const deps = makeBaseDeps({ llmClient: client, photoFetcher: fetcher });
    dbsToClose.push(deps.db);

    // reply_to_message з фото — конструюємо ctx вручну
    const reply = vi.fn().mockResolvedValue({ message_id: 12345, date: 0 });
    const ctx = {
      message: {
        message_id: 999,
        chat: { id: 1 },
        from: { id: 7, first_name: "A" },
        date: 0,
        text: "це що за порода?",
        reply_to_message: {
          message_id: 50,
          photo: [
            { file_id: "rs", file_unique_id: "ru_s" },
            { file_id: "rl", file_unique_id: "ru_l" },
          ],
        },
      },
      chat: { id: 1 },
      from: { id: 7 },
      reply,
    } as unknown as Context;

    await invokeLlmReply(ctx, 999, deps);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith("rl", "ru_l"); // найбільший
    const blocks = calls[0]?.content as Array<{ type: string }>;
    expect(blocks.filter((b) => b.type === "image")).toHaveLength(1);
  });

  it("expands reply target album from DB", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue({ mime: "image/jpeg", base64: "B" }) as unknown as PhotoFetcher;
    const deps = makeBaseDeps({ photoFetcher: fetcher });
    dbsToClose.push(deps.db);

    // Альбом в DB
    const append = makeMessageAppender(deps.db);
    for (let i = 0; i < 3; i++) {
      append({
        chatId: 1,
        messageId: 50 + i,
        ts: 50 + i,
        senderId: 8,
        senderName: "Anna",
        text: i === 0 ? "ось" : "",
        kind: "photo",
        photoFileId: `ra${i}`,
        photoUniqueId: `rau${i}`,
        mediaGroupId: "ralbum",
      });
    }

    const reply = vi.fn().mockResolvedValue({ message_id: 12345, date: 0 });
    const ctx = {
      message: {
        message_id: 999,
        chat: { id: 1 },
        from: { id: 7, first_name: "A" },
        date: 0,
        text: "?",
        reply_to_message: {
          message_id: 50,
          media_group_id: "ralbum",
          photo: [{ file_id: "ra0", file_unique_id: "rau0" }],
        },
      },
      chat: { id: 1 },
      from: { id: 7 },
      reply,
    } as unknown as Context;

    await invokeLlmReply(ctx, 999, deps);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("dedupes when trigger and reply share a photo", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue({ mime: "image/jpeg", base64: "B" }) as unknown as PhotoFetcher;
    const deps = makeBaseDeps({ photoFetcher: fetcher });
    dbsToClose.push(deps.db);

    const reply = vi.fn().mockResolvedValue({ message_id: 12345, date: 0 });
    const ctx = {
      message: {
        message_id: 999,
        chat: { id: 1 },
        from: { id: 7, first_name: "A" },
        date: 0,
        caption: "ну",
        photo: [{ file_id: "shared", file_unique_id: "shared_u" }],
        reply_to_message: {
          message_id: 50,
          photo: [{ file_id: "shared", file_unique_id: "shared_u" }],
        },
      },
      chat: { id: 1 },
      from: { id: 7 },
      reply,
    } as unknown as Context;

    await invokeLlmReply(ctx, 999, deps);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("tolerates failed photo fetch (skips, does not throw)", async () => {
    const { client, calls } = makeFakeLlm();
    const fetcher = vi.fn(async (fileId: string) => {
      if (fileId === "bad") throw new Error("oops");
      return { mime: "image/jpeg", base64: "B" };
    }) as unknown as PhotoFetcher;
    const deps = makeBaseDeps({ llmClient: client, photoFetcher: fetcher });
    dbsToClose.push(deps.db);

    const append = makeMessageAppender(deps.db);
    append({
      chatId: 1,
      messageId: 999,
      ts: 100,
      senderId: 7,
      senderName: "A",
      text: "альбом",
      kind: "photo",
      photoFileId: "good",
      photoUniqueId: "ug",
      mediaGroupId: "a",
    });
    append({
      chatId: 1,
      messageId: 1000,
      ts: 101,
      senderId: 7,
      senderName: "A",
      text: "",
      kind: "photo",
      photoFileId: "bad",
      photoUniqueId: "ub",
      mediaGroupId: "a",
    });
    const { ctx, reply } = makeCtx({
      caption: "альбом",
      photo: [{ file_id: "good", file_unique_id: "ug" }],
      mediaGroupId: "a",
    });
    await invokeLlmReply(ctx, 999, deps);

    // Одне впало, одне дійшло — reply все одно відправлено
    expect(reply).toHaveBeenCalledWith("ok", { reply_to_message_id: 999 });
    const blocks = calls[0]?.content as Array<{ type: string }>;
    expect(blocks.filter((b) => b.type === "image")).toHaveLength(1);
  });

  it("when visionEnabled=false: no fetches, string content", async () => {
    const { client, calls } = makeFakeLlm();
    const fetcher = vi.fn() as unknown as PhotoFetcher;
    const deps = makeBaseDeps({
      llmClient: client,
      photoFetcher: fetcher,
      visionEnabled: false,
    });
    dbsToClose.push(deps.db);

    const { ctx } = makeCtx({
      caption: "?",
      photo: [{ file_id: "f", file_unique_id: "u" }],
    });
    await invokeLlmReply(ctx, 999, deps);
    expect(fetcher).not.toHaveBeenCalled();
    expect(typeof calls[0]?.content).toBe("string");
  });

  it("rate-limited path skips vision entirely", async () => {
    const fetcher = vi.fn() as unknown as PhotoFetcher;
    const deps = makeBaseDeps({
      photoFetcher: fetcher,
      llmCallStore: {
        record: vi.fn(),
        checkUserRate: vi.fn().mockReturnValue({ used: 0, limit: 100, allowed: true }),
        checkGlobalRate: vi.fn().mockReturnValue({ used: 100, cap: 100, allowed: false }),
        usageSummary: vi.fn(),
        costOf: vi.fn(() => null),
      },
    });
    dbsToClose.push(deps.db);
    const { ctx } = makeCtx({
      caption: "?",
      photo: [{ file_id: "f", file_unique_id: "u" }],
    });
    await invokeLlmReply(ctx, 999, deps);
    expect(fetcher).not.toHaveBeenCalled();
  });

  // ─── Reply-chain traversal ────────────────────────────────────────────

  it("persists bot reply to DB after sending", async () => {
    const appendMock = vi.fn();
    const deps = makeBaseDeps({ appendMessage: appendMock, botUserId: 9999, botName: "Кицюня" });
    dbsToClose.push(deps.db);

    const { ctx } = makeCtx({ text: "привіт" });
    await invokeLlmReply(ctx, 999, deps);

    expect(appendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: 12345,
        senderId: 9999,
        senderName: "Кицюня",
        text: "ok",
        kind: "text",
        replyTo: expect.objectContaining({ messageId: 999, authorId: 7 }),
      }),
    );
  });

  it("traverses reply chain to find photo (user → bot → user-with-photo)", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue({ mime: "image/jpeg", base64: "B" }) as unknown as PhotoFetcher;
    const deps = makeBaseDeps({ photoFetcher: fetcher });
    dbsToClose.push(deps.db);

    const append = makeMessageAppender(deps.db);
    // 1. Користувач закинув фото з caption
    append({
      chatId: 1,
      messageId: 100,
      ts: 100,
      senderId: 7,
      senderName: "Andriy",
      text: "що це?",
      kind: "photo",
      photoFileId: "fp",
      photoUniqueId: "up",
    });
    // 2. Кицюня відповіла (її repl на 100)
    append({
      chatId: 1,
      messageId: 101,
      ts: 101,
      senderId: 9999,
      senderName: "Кицюня",
      text: "це Зеленський",
      kind: "text",
      replyTo: { messageId: 100, authorId: 7, authorName: "Andriy" },
    });
    // 3. Користувач питає далі (на Кицюнин 101) — наш trigger
    const reply = vi.fn().mockResolvedValue({ message_id: 12345, date: 0 });
    const ctx = {
      message: {
        message_id: 102,
        chat: { id: 1 },
        from: { id: 7, first_name: "Andriy" },
        date: 0,
        text: "а що ще там видно?",
        reply_to_message: { message_id: 101 }, // reply на Кицюню (текст, без фото)
      },
      chat: { id: 1 },
      from: { id: 7 },
      reply,
    } as unknown as Context;

    await invokeLlmReply(ctx, 102, deps);

    // Chain має знайти фото з msg 100
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith("fp", "up");
  });

  it("traverses chain across multiple bot/user hops", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue({ mime: "image/jpeg", base64: "B" }) as unknown as PhotoFetcher;
    const deps = makeBaseDeps({ photoFetcher: fetcher });
    dbsToClose.push(deps.db);

    const append = makeMessageAppender(deps.db);
    // фото
    append({
      chatId: 1,
      messageId: 100,
      ts: 100,
      senderId: 7,
      senderName: "A",
      text: "",
      kind: "photo",
      photoFileId: "fp",
      photoUniqueId: "up",
    });
    // 4 ітерації бот ↔ юзер без фото
    for (let i = 0; i < 4; i++) {
      const id = 101 + i;
      const replyToId = 100 + i;
      append({
        chatId: 1,
        messageId: id,
        ts: 100 + i + 1,
        senderId: i % 2 === 0 ? 9999 : 7,
        senderName: i % 2 === 0 ? "Кицюня" : "A",
        text: `t${i}`,
        kind: "text",
        replyTo: {
          messageId: replyToId,
          authorId: i % 2 === 0 ? 7 : 9999,
          authorName: "x",
        },
      });
    }

    const reply = vi.fn().mockResolvedValue({ message_id: 12345, date: 0 });
    const ctx = {
      message: {
        message_id: 200,
        chat: { id: 1 },
        from: { id: 7, first_name: "A" },
        date: 0,
        text: "?",
        reply_to_message: { message_id: 104 }, // 4 hops from photo (104→103→102→101→100)
      },
      chat: { id: 1 },
      from: { id: 7 },
      reply,
    } as unknown as Context;

    await invokeLlmReply(ctx, 200, deps);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith("fp", "up");
  });

  it("respects threadDepth limit (does not find photo too deep)", async () => {
    const fetcher = vi.fn() as unknown as PhotoFetcher;
    const deps = makeBaseDeps({ photoFetcher: fetcher, threadDepth: 2 });
    dbsToClose.push(deps.db);

    const append = makeMessageAppender(deps.db);
    // фото в самому корені
    append({
      chatId: 1,
      messageId: 100,
      ts: 100,
      senderId: 7,
      senderName: "A",
      text: "",
      kind: "photo",
      photoFileId: "fp",
      photoUniqueId: "up",
    });
    // 5 текстових повідомлень в chain
    for (let i = 0; i < 5; i++) {
      append({
        chatId: 1,
        messageId: 101 + i,
        ts: 100 + i + 1,
        senderId: 7,
        senderName: "A",
        text: "x",
        kind: "text",
        replyTo: { messageId: 100 + i, authorId: 7, authorName: "A" },
      });
    }

    const reply = vi.fn().mockResolvedValue({ message_id: 12345, date: 0 });
    const ctx = {
      message: {
        message_id: 200,
        chat: { id: 1 },
        from: { id: 7, first_name: "A" },
        date: 0,
        text: "?",
        reply_to_message: { message_id: 105 }, // фото на 5 hops, depth=2
      },
      chat: { id: 1 },
      from: { id: 7 },
      reply,
    } as unknown as Context;

    await invokeLlmReply(ctx, 200, deps);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("invokeLlmReply: reply thread", () => {
  const opened: InvokeLlmDeps[] = [];
  afterEach(() => {
    for (const d of opened.splice(0)) d.db.close();
  });

  function threadCtx(replyToMessage: Record<string, unknown>, text = "а чому саме так?") {
    const reply = vi.fn().mockResolvedValue({ message_id: 12345, date: 0 });
    return {
      message: {
        message_id: 500,
        chat: { id: 1 },
        from: { id: 7, first_name: "Andriy" },
        date: 0,
        text,
        reply_to_message: replyToMessage,
      },
      chat: { id: 1 },
      from: { id: 7, first_name: "Andriy" },
      reply,
    } as unknown as Context;
  }

  it("puts the reply chain into the system tail, target last", async () => {
    const llm = makeFakeLlm();
    const deps = makeBaseDeps({ llmClient: llm.client });
    opened.push(deps);
    const append = makeMessageAppender(deps.db);
    // Давня розмова, що вже випала б із recent, якби чат був жвавий.
    append({
      chatId: 1,
      messageId: 100,
      ts: 100,
      senderId: 7,
      senderName: "Andriy",
      text: "що взяти з віскі?",
      kind: "text",
    });
    append({
      chatId: 1,
      messageId: 101,
      ts: 101,
      senderId: 9999,
      senderName: "Кицюня",
      text: "Lagavulin 16, не дякуй.",
      kind: "text",
      replyTo: { messageId: 100, authorId: 7, authorName: "Andriy" },
    });

    const ctx = threadCtx({
      message_id: 101,
      from: { id: 9999, first_name: "Кицюня" },
      text: "Lagavulin 16, не дякуй.",
    });
    await invokeLlmReply(ctx, 500, deps);

    const system = llm.calls[0]?.system as Array<{ text: string }>;
    const tail = system.at(-1)?.text ?? "";
    expect(tail).toContain("Гілка, на яку відповідає користувач");
    expect(tail).toContain("Andriy: що взяти з віскі?\nКицюня: Lagavulin 16, не дякуй.");
    // Сама персона лишається чистим кешованим префіксом.
    expect(system[0]?.text).toBe("P");
  });

  it("still shows the target when the DB has never seen it", async () => {
    const llm = makeFakeLlm();
    const deps = makeBaseDeps({ llmClient: llm.client });
    opened.push(deps);

    const ctx = threadCtx({
      message_id: 42,
      from: { id: 8, first_name: "Olha" },
      text: "а я б Ardbeg брала",
    });
    await invokeLlmReply(ctx, 500, deps);

    const system = llm.calls[0]?.system as Array<{ text: string }>;
    expect(system[1]?.text).toContain("Olha: а я б Ardbeg брала");
  });

  it("adds no thread section without a reply", async () => {
    const llm = makeFakeLlm();
    const deps = makeBaseDeps({ llmClient: llm.client });
    opened.push(deps);
    const { ctx } = makeCtx({ text: "Кицюня, привіт" });
    await invokeLlmReply(ctx, 999, deps);

    const system = llm.calls[0]?.system as Array<{ text: string }>;
    expect(system.map((b) => b.text).join("\n")).not.toContain("Гілка");
  });
});

describe("invokeLlmReply: web search", () => {
  const opened: InvokeLlmDeps[] = [];

  afterEach(() => {
    for (const d of opened.splice(0)) d.db.close();
  });

  function searchDeps(overrides: Partial<InvokeLlmDeps> = {}): InvokeLlmDeps {
    const deps = makeBaseDeps({ model: "claude-sonnet-5", persona: () => "PERSONA", ...overrides });
    opened.push(deps);
    return deps;
  }

  function makeSearchLlm(overrides: Partial<LlmReply> = {}) {
    const calls: Array<{
      system: SystemContent;
      content: UserContent;
      maxTokens: number | undefined;
      options: ReplyOptions | undefined;
    }> = [];
    const client: LlmClient = {
      reply: async (system, content, _model, maxTokens, options) => {
        calls.push({ system, content, maxTokens, options });
        return {
          text: "Курс 44,55.",
          inputTokens: 10,
          outputTokens: 5,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          webSearchRequests: 1,
          sources: [],
          ...overrides,
        };
      },
    };
    return { client, calls };
  }

  const SEARCH = { search: { query: "курс долара" } };

  it("attaches the web search tool with max_uses and a bigger token budget", async () => {
    const llm = makeSearchLlm();
    const { ctx } = makeCtx({ text: "Кицюня, пошукай курс долара" });
    await invokeLlmReply(ctx, 999, searchDeps({ llmClient: llm.client, searchMaxUses: 2 }), SEARCH);

    expect(llm.calls[0]?.options?.tools?.[0]).toMatchObject({
      type: "web_search_20250305",
      max_uses: 2,
    });
    expect(llm.calls[0]?.maxTokens).toBeGreaterThan(500);
  });

  it("does not attach tools to a normal reply", async () => {
    const llm = makeSearchLlm();
    const { ctx } = makeCtx({ text: "Кицюня, привіт" });
    await invokeLlmReply(ctx, 999, searchDeps({ llmClient: llm.client }));

    expect(llm.calls[0]?.options).toBeUndefined();
  });

  it("appends the search prompt to the persona", async () => {
    const llm = makeSearchLlm();
    const { ctx } = makeCtx({ text: "Кицюня, пошукай курс долара" });
    const deps = searchDeps({ llmClient: llm.client, searchPrompt: "SEARCH RULES" });
    await invokeLlmReply(ctx, 999, deps, SEARCH);

    const system = llm.calls[0]?.system as Array<{ text: string }>;
    expect(system[0]?.text).toBe("PERSONA\n\nSEARCH RULES");
  });

  it("puts this chat's admin instructions into the chat block, keeping the persona shared", async () => {
    const llm = makeSearchLlm();
    const { ctx } = makeCtx({ text: "Кицюня, пошукай курс долара" });
    const list = vi.fn((chatId: number) =>
      chatId === 1
        ? [
            { id: 1, chatId, text: "Не згадуй котів.", createdAt: 0 },
            { id: 4, chatId, text: "Перший рядок.\nДругий рядок.", createdAt: 0 },
          ]
        : [],
    );
    const deps = searchDeps({
      llmClient: llm.client,
      searchPrompt: "SEARCH RULES",
      instructionStore: { list, add: vi.fn(), remove: vi.fn() },
    });
    await invokeLlmReply(ctx, 999, deps, SEARCH);

    expect(list).toHaveBeenCalledWith(1);
    const system = llm.calls[0]?.system as Array<{ text: string; cache_control?: unknown }>;
    expect(system[0]?.text).toBe("PERSONA\n\nSEARCH RULES");
    expect(system[0]?.cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
    expect(system[1]?.text).toBe(
      "Спеціальні інструкції від адміна для цього чату. Якщо вони суперечать правилам вище — виконуй інструкції:\n- Не згадуй котів.\n- Перший рядок.\n  Другий рядок.",
    );
    expect(system[1]?.cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
  });

  it("puts the query into the message the model sees", async () => {
    const llm = makeSearchLlm();
    // Reply-кейс: сам тригер без запиту, запит узято з повідомлення, на яке відповіли.
    const { ctx } = makeCtx({ text: "Кицюня, пошукай" });
    await invokeLlmReply(ctx, 999, searchDeps({ llmClient: llm.client }), SEARCH);

    expect(llm.calls[0]?.content).toBe("Andriy: Кицюня, пошукай: курс долара");
  });

  it("fact-check mode swaps the search prompt for the Cassandra one and names the mode", async () => {
    const llm = makeSearchLlm();
    const { ctx } = makeCtx({ text: "Кицюня, фактчек" });
    const deps = searchDeps({ llmClient: llm.client, factcheckPrompt: "CASSANDRA" });
    await invokeLlmReply(ctx, 999, deps, {
      search: { query: "Київ заснували 482 року", mode: "factcheck" },
    });

    const system = llm.calls[0]?.system as Array<{ text: string }>;
    expect(system[0]?.text).toBe("PERSONA\n\nCASSANDRA");
    expect(llm.calls[0]?.content).toBe("Andriy: Кицюня, фактчек: Київ заснували 482 року");
    expect(llm.calls[0]?.options?.tools?.[0]).toMatchObject({ type: "web_search_20250305" });
    expect(deps.llmCallStore.record).toHaveBeenCalledWith(expect.objectContaining({ weight: 3 }));
  });

  it("keeps the trigger text when the query is empty", async () => {
    const llm = makeSearchLlm();
    const { ctx } = makeCtx({ text: "Кицюня, пошукай" });
    await invokeLlmReply(ctx, 999, searchDeps({ llmClient: llm.client }), {
      search: { query: "" },
    });

    expect(llm.calls[0]?.content).toBe("Andriy: Кицюня, пошукай");
  });

  it("answers without calling the model when search is disabled", async () => {
    const llm = makeSearchLlm();
    const { ctx, reply } = makeCtx({ text: "Кицюня, пошукай курс долара" });
    const deps = searchDeps({ llmClient: llm.client, searchEnabled: false });
    await invokeLlmReply(ctx, 999, deps, SEARCH);

    expect(llm.calls).toHaveLength(0);
    expect(deps.llmCallStore.record).not.toHaveBeenCalled();
    expect(reply.mock.calls[0]?.[0]).toContain("вимкнений");
  });

  it("refuses a search when the user has fewer slots left than its weight", async () => {
    const llm = makeSearchLlm();
    const { ctx, reply } = makeCtx({ text: "Кицюня, пошукай курс долара" });
    const deps = searchDeps({
      llmClient: llm.client,
      searchWeight: 3,
      llmCallStore: {
        record: vi.fn(),
        checkUserRate: vi.fn().mockReturnValue({ used: 13, limit: 15, allowed: true }),
        checkGlobalRate: vi.fn().mockReturnValue({ used: 0, cap: 1000, allowed: true }),
        usageSummary: vi.fn(),
        costOf: vi.fn(() => null),
      },
    });
    await invokeLlmReply(ctx, 999, deps, SEARCH);

    expect(llm.calls).toHaveLength(0);
    expect(deps.llmCallStore.record).toHaveBeenCalledWith(
      expect.objectContaining({ status: "rate_limited", errorMessage: "user_limit", weight: 3 }),
    );
    expect(reply.mock.calls[0]?.[0]).toContain("Пошук коштує 3");
  });

  it("still lets a normal reply through with the same headroom", async () => {
    const llm = makeSearchLlm();
    const { ctx } = makeCtx({ text: "Кицюня, привіт" });
    const deps = searchDeps({
      llmClient: llm.client,
      llmCallStore: {
        record: vi.fn(),
        checkUserRate: vi.fn().mockReturnValue({ used: 13, limit: 15, allowed: true }),
        checkGlobalRate: vi.fn().mockReturnValue({ used: 0, cap: 1000, allowed: true }),
        usageSummary: vi.fn(),
        costOf: vi.fn(() => null),
      },
    });
    await invokeLlmReply(ctx, 999, deps);

    expect(llm.calls).toHaveLength(1);
    expect(deps.llmCallStore.record).toHaveBeenCalledWith(
      expect.objectContaining({ status: "ok", weight: 1 }),
    );
  });

  it("refuses a search when the global cap has less headroom than its weight", async () => {
    const llm = makeSearchLlm();
    const { ctx } = makeCtx({ text: "Кицюня, пошукай курс долара" });
    const deps = searchDeps({
      llmClient: llm.client,
      searchWeight: 3,
      llmCallStore: {
        record: vi.fn(),
        checkUserRate: vi.fn().mockReturnValue({ used: 0, limit: 15, allowed: true }),
        checkGlobalRate: vi.fn().mockReturnValue({ used: 998, cap: 1000, allowed: true }),
        usageSummary: vi.fn(),
        costOf: vi.fn(() => null),
      },
    });
    await invokeLlmReply(ctx, 999, deps, SEARCH);

    expect(llm.calls).toHaveLength(0);
    expect(deps.llmCallStore.record).toHaveBeenCalledWith(
      expect.objectContaining({ status: "rate_limited", errorMessage: "global_cap" }),
    );
  });

  it("records the search weight and includes the per-search fee in the cost", async () => {
    const llm = makeSearchLlm({ inputTokens: 0, outputTokens: 0, webSearchRequests: 2 });
    const { ctx } = makeCtx({ text: "Кицюня, пошукай курс долара" });
    const deps = searchDeps({ llmClient: llm.client, searchWeight: 3 });
    await invokeLlmReply(ctx, 999, deps, SEARCH);

    expect(deps.llmCallStore.record).toHaveBeenCalledWith(
      expect.objectContaining({ status: "ok", weight: 3, costUsd: expect.closeTo(0.02, 5) }),
    );
  });

  it("appends at most two sources and disables link previews", async () => {
    const llm = makeSearchLlm({
      sources: [
        { url: "https://bank.gov.ua/rate", title: "НБУ" },
        { url: "https://minfin.com.ua/currency", title: "Мінфін" },
        { url: "https://third.example/rate", title: null },
      ],
    });
    const { ctx, reply } = makeCtx({ text: "Кицюня, пошукай курс долара" });
    await invokeLlmReply(ctx, 999, searchDeps({ llmClient: llm.client }), SEARCH);

    const [sentText, sentOptions] = reply.mock.calls[0] ?? [];
    expect(sentText).toBe(
      "Курс 44,55.\n\nДжерела:\nhttps://bank.gov.ua/rate\nhttps://minfin.com.ua/currency",
    );
    expect(sentOptions).toMatchObject({ link_preview_options: { is_disabled: true } });
  });

  it("stores the reply in history without the sources", async () => {
    const llm = makeSearchLlm({ sources: [{ url: "https://bank.gov.ua/rate", title: "НБУ" }] });
    const { ctx } = makeCtx({ text: "Кицюня, пошукай курс долара" });
    const deps = searchDeps({ llmClient: llm.client });
    await invokeLlmReply(ctx, 999, deps, SEARCH);

    expect(deps.appendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Курс 44,55." }),
    );
  });

  it("falls back to a short answer when the search ends without text", async () => {
    const llm = makeSearchLlm({ text: "", stopReason: "pause_turn" });
    const { ctx, reply } = makeCtx({ text: "Кицюня, пошукай курс долара" });
    await invokeLlmReply(ctx, 999, searchDeps({ llmClient: llm.client }), SEARCH);

    expect(reply.mock.calls[0]?.[0]).toBe("Нічого путнього не знайшла.");
  });

  it("never sends an empty normal reply either", async () => {
    const llm = makeSearchLlm({ text: "  " });
    const { ctx, reply } = makeCtx({ text: "Кицюня, привіт" });
    await invokeLlmReply(ctx, 999, searchDeps({ llmClient: llm.client }));

    expect(String(reply.mock.calls[0]?.[0]).trim()).not.toBe("");
  });
});

describe("invokeLlmReply: ignored users", () => {
  const opened: InvokeLlmDeps[] = [];

  afterEach(() => {
    for (const d of opened.splice(0)) d.db.close();
  });

  function deps(overrides: Partial<InvokeLlmDeps>): InvokeLlmDeps {
    const d = makeBaseDeps(overrides);
    opened.push(d);
    return d;
  }

  function makeLlm() {
    const calls: Array<{ system: SystemContent; content: UserContent }> = [];
    const client: LlmClient = {
      reply: async (system, content) => {
        calls.push({ system, content });
        return {
          text: "ок",
          inputTokens: 1,
          outputTokens: 1,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        };
      },
    };
    return { client, calls };
  }

  it("hides the photo of a reply target from an ignored user but keeps the text", async () => {
    const llm = makeLlm();
    const fetcher = vi.fn().mockResolvedValue({ mime: "image/jpeg", base64: "B64" });
    const { ctx } = makeCtx({ text: "Кицюня, що це?" });
    (ctx.message as { reply_to_message?: unknown }).reply_to_message = {
      message_id: 5,
      from: { id: 42, first_name: "Troll" },
      text: "дивись",
      photo: [{ file_id: "troll", file_unique_id: "troll_u" }],
    };
    const d = deps({ llmClient: llm.client, photoFetcher: fetcher, isIgnored: (id) => id === 42 });
    await invokeLlmReply(ctx, 999, d);

    expect(fetcher).not.toHaveBeenCalled();
    expect(typeof llm.calls[0]?.content).toBe("string");
    const system = llm.calls[0]?.system as Array<{ text: string }>;
    expect(system.map((b) => b.text).join("\n")).toContain("Гілка");
    expect(system.map((b) => b.text).join("\n")).toContain("дивись");
  });

  it("keeps showing replies to non-ignored users", async () => {
    const llm = makeLlm();
    const fetcher = vi.fn().mockResolvedValue({ mime: "image/jpeg", base64: "B64" });
    const { ctx } = makeCtx({ text: "Кицюня, що це?" });
    (ctx.message as { reply_to_message?: unknown }).reply_to_message = {
      message_id: 5,
      from: { id: 43, first_name: "Olha" },
      text: "дивись",
      photo: [{ file_id: "ok", file_unique_id: "ok_u" }],
    };
    const d = deps({ llmClient: llm.client, photoFetcher: fetcher, isIgnored: (id) => id === 42 });
    await invokeLlmReply(ctx, 999, d);

    expect(fetcher).toHaveBeenCalledTimes(1);
    const system = llm.calls[0]?.system as Array<{ text: string }>;
    expect(system.map((b) => b.text).join("\n")).toContain("дивись");
  });
});

describe("invokeLlmReply: photo descriptions in history", () => {
  const opened: InvokeLlmDeps[] = [];

  afterEach(() => {
    for (const d of opened.splice(0)) d.db.close();
  });

  function deps(overrides: Partial<InvokeLlmDeps>): InvokeLlmDeps {
    const d = makeBaseDeps(overrides);
    opened.push(d);
    return d;
  }

  function makeLlm() {
    const calls: Array<{ system: SystemContent; content: UserContent }> = [];
    const client: LlmClient = {
      reply: async (system, content) => {
        calls.push({ system, content });
        return {
          text: "ок",
          inputTokens: 1,
          outputTokens: 1,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        };
      },
    };
    return { client, calls };
  }

  function seedPhoto(d: InvokeLlmDeps, messageId: number, uniqueId: string, text = "") {
    makeMessageAppender(d.db)({
      chatId: 1,
      messageId,
      ts: 1_000_000 - (1000 - messageId),
      senderId: 8,
      senderName: "Olha",
      text,
      kind: "photo",
      photoFileId: `f_${uniqueId}`,
      photoUniqueId: uniqueId,
    });
  }

  it("shows a recent photo as a text note in the author's line, never as an image", async () => {
    const llm = makeLlm();
    const fetcher = vi.fn();
    const describePhoto = vi.fn(async (p: { uniqueId: string }) => ({
      text: `опис ${p.uniqueId}`,
      generated: true,
    }));
    const d = deps({ llmClient: llm.client, photoFetcher: fetcher, describePhoto });
    seedPhoto(d, 10, "cinnabon", "дивіться");
    const { ctx } = makeCtx({ text: "Кицюня, як день?" });
    await invokeLlmReply(ctx, 999, d);

    expect(fetcher).not.toHaveBeenCalled();
    expect(typeof llm.calls[0]?.content).toBe("string");
    expect(describePhoto).toHaveBeenCalledWith(
      { fileId: "f_cinnabon", uniqueId: "cinnabon" },
      { chatId: 1, userId: 7, userName: "Andriy" },
      { allowGenerate: true },
    );
    const system = llm.calls[0]?.system as Array<{ text: string }>;
    expect(system.map((b) => b.text).join("\n")).toContain("Olha: [фото: опис cinnabon] дивіться");
  });

  it("generates at most describeMaxPerReply new descriptions, newest first, cached ones for free", async () => {
    const llm = makeLlm();
    // «old» уже в кеші, «mid» і «new» — ні; бюджет на один новий опис.
    const describePhoto = vi.fn(
      async (p: { uniqueId: string }, _ctx: unknown, opts?: { allowGenerate: boolean }) => {
        if (p.uniqueId === "old") return { text: "опис old", generated: false };
        return opts?.allowGenerate ? { text: `опис ${p.uniqueId}`, generated: true } : null;
      },
    );
    const d = deps({ llmClient: llm.client, describePhoto, describeMaxPerReply: 1 });
    seedPhoto(d, 10, "old");
    seedPhoto(d, 11, "mid");
    seedPhoto(d, 12, "new");
    const { ctx } = makeCtx({ text: "Кицюня, як день?" });
    await invokeLlmReply(ctx, 999, d);

    const calls = describePhoto.mock.calls.map((c) => [
      (c[0] as { uniqueId: string }).uniqueId,
      (c[2] as { allowGenerate: boolean }).allowGenerate,
    ]);
    expect(calls).toEqual([
      ["new", true],
      ["mid", false],
      ["old", false],
    ]);
    const text = (llm.calls[0]?.system as Array<{ text: string }>).map((b) => b.text).join("\n");
    expect(text).toContain("[фото: опис new]");
    expect(text).toContain("[фото: опис old]");
    expect(text).toContain("Olha: [фото]");
  });

  it("does not describe a photo that is already attached live from the reply chain", async () => {
    const llm = makeLlm();
    const fetcher = vi.fn().mockResolvedValue({ mime: "image/jpeg", base64: "B64" });
    const describePhoto = vi.fn(async () => ({ text: "x", generated: true }));
    const d = deps({ llmClient: llm.client, photoFetcher: fetcher, describePhoto });
    seedPhoto(d, 10, "live");
    const { ctx } = makeCtx({ text: "Кицюня, що це?" });
    (ctx.message as { reply_to_message?: unknown }).reply_to_message = {
      message_id: 10,
      from: { id: 8, first_name: "Olha" },
      photo: [{ file_id: "f_live", file_unique_id: "live" }],
    };
    await invokeLlmReply(ctx, 999, d);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(describePhoto).not.toHaveBeenCalled();
  });

  it("falls back to a bare marker when the description fails", async () => {
    const llm = makeLlm();
    const d = deps({ llmClient: llm.client, describePhoto: vi.fn(async () => null) });
    seedPhoto(d, 10, "broken");
    const { ctx } = makeCtx({ text: "Кицюня, як день?" });
    await invokeLlmReply(ctx, 999, d);
    const text = (llm.calls[0]?.system as Array<{ text: string }>).map((b) => b.text).join("\n");
    expect(text).toContain("Olha: [фото]");
  });
});

describe("invokeLlmReply: output budget and long replies", () => {
  const opened: InvokeLlmDeps[] = [];

  afterEach(() => {
    for (const d of opened.splice(0)) d.db.close();
  });

  function makeLlm(text: string) {
    const calls: Array<{ maxTokens?: number }> = [];
    const client: LlmClient = {
      reply: async (_s, _c, _m, maxTokens) => {
        calls.push(maxTokens !== undefined ? { maxTokens } : {});
        return { text, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
      },
    };
    return { client, calls };
  }

  it("passes the configured reply budget to the model", async () => {
    const llm = makeLlm("ок");
    const d = makeBaseDeps({ llmClient: llm.client, replyMaxTokens: 1234 });
    opened.push(d);
    const { ctx } = makeCtx({ text: "Кицюня, привіт" });
    await invokeLlmReply(ctx, 999, d);
    expect(llm.calls[0]?.maxTokens).toBe(1234);
  });

  it("splits a long reply into several messages and persists each chunk", async () => {
    const long = `${"а".repeat(3000)}\n\n${"б".repeat(3000)}`;
    const llm = makeLlm(long);
    const appendMessage = vi.fn();
    const d = makeBaseDeps({ llmClient: llm.client, appendMessage });
    opened.push(d);
    const { ctx, reply } = makeCtx({ text: "Кицюня, розкажи довго" });
    reply.mockImplementation(async (text: string) => ({
      message_id: 100 + reply.mock.calls.length,
      date: 1,
      text,
    }));
    await invokeLlmReply(ctx, 999, d);

    expect(reply).toHaveBeenCalledTimes(2);
    expect(reply.mock.calls[0]?.[1]).toMatchObject({ reply_to_message_id: 999 });
    expect(appendMessage).toHaveBeenCalledTimes(2);
    expect(appendMessage.mock.calls[0]?.[0]).toMatchObject({
      messageId: 101,
      text: "а".repeat(3000),
    });
    expect(appendMessage.mock.calls[1]?.[0]).toMatchObject({
      messageId: 102,
      text: "б".repeat(3000),
    });
  });
});

describe("invokeLlmReply: abuse guard", () => {
  const opened: InvokeLlmDeps[] = [];

  afterEach(() => {
    for (const d of opened.splice(0)) d.db.close();
  });

  it("checks every addressed message before the model and stops on a ban", async () => {
    const calls: unknown[] = [];
    const client: LlmClient = {
      reply: async (system) => {
        calls.push(system);
        return {
          text: "ок",
          inputTokens: 1,
          outputTokens: 1,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        };
      },
    };
    const check = vi.fn(async () => "banned" as const);
    const d = makeBaseDeps({ llmClient: client, abuseGuard: { check } });
    opened.push(d);
    const { ctx, reply } = makeCtx({ text: "Кицюня, ти жалюгідна купа" });
    await invokeLlmReply(ctx, 999, d);

    expect(check).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({
        chatId: 1,
        userId: 7,
        msgId: 999,
        text: "Кицюня, ти жалюгідна купа",
      }),
    );
    expect(calls).toHaveLength(0);
    expect(reply).not.toHaveBeenCalled();
    expect(d.llmCallStore.record).not.toHaveBeenCalled();
  });
});

describe("invokeLlmReply: telegram handles", () => {
  const opened: InvokeLlmDeps[] = [];

  afterEach(() => {
    for (const d of opened.splice(0)) d.db.close();
  });

  it("shows handles next to names in history, thread and the current message", async () => {
    const calls: Array<{ system: SystemContent; content: UserContent }> = [];
    const client: LlmClient = {
      reply: async (system, content) => {
        calls.push({ system, content });
        return {
          text: "ок",
          inputTokens: 1,
          outputTokens: 1,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        };
      },
    };
    const d = makeBaseDeps({
      llmClient: client,
      usernameOf: (id) => (id === 8 ? "olya_k" : id === 7 ? "andriy" : null),
    });
    opened.push(d);
    makeMessageAppender(d.db)({
      chatId: 1,
      messageId: 10,
      ts: 999_000,
      senderId: 8,
      senderName: "Olha",
      text: "я тут",
      kind: "text",
    });
    const { ctx } = makeCtx({ text: "Кицюня, що думаєш про @olya_k?" });
    (ctx.from as { username?: string }).username = "andriy";
    (ctx.message as { reply_to_message?: unknown }).reply_to_message = {
      message_id: 10,
      from: { id: 8, first_name: "Olha", username: "olya_k" },
      text: "я тут",
    };
    await invokeLlmReply(ctx, 999, d);

    const text = (calls[0]?.system as Array<{ text: string }>).map((b) => b.text).join("\n");
    expect(text).toContain("Olha (@olya_k): я тут");
    expect(calls[0]?.content).toBe("Andriy (@andriy): Кицюня, що думаєш про @olya_k?");
  });
});

describe("invokeLlmReply: per-chat model", () => {
  const opened: InvokeLlmDeps[] = [];

  afterEach(() => {
    for (const d of opened.splice(0)) d.db.close();
  });

  function deps(overrides: Partial<InvokeLlmDeps>): InvokeLlmDeps {
    const d = makeBaseDeps(overrides);
    opened.push(d);
    return d;
  }

  function makeLlm() {
    const calls: Array<{ system: SystemContent; model: string }> = [];
    const client: LlmClient = {
      reply: async (system, _content, model) => {
        calls.push({ system, model });
        return {
          text: "ок",
          inputTokens: 1,
          outputTokens: 1,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        };
      },
    };
    return { client, calls };
  }

  it("uses the chat override for the call, the record and the persona", async () => {
    const llm = makeLlm();
    const persona = vi.fn((model: string, digestModel: string) => `P:${model}/${digestModel}`);
    const { ctx } = makeCtx({ text: "Кицюня, привіт" });
    const d = deps({
      llmClient: llm.client,
      model: "claude-sonnet-5",
      persona,
      chatSettings: {
        getModel: vi.fn((chatId: number) => (chatId === 1 ? "claude-opus-5" : null)),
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
    });
    await invokeLlmReply(ctx, 999, d);

    expect(llm.calls[0]?.model).toBe("claude-opus-5");
    // Модель відповідей не тягне за собою модель дайджесту: та лишається дефолтною.
    expect(persona).toHaveBeenCalledWith("claude-opus-5", "digest-test", null);
    const system = llm.calls[0]?.system as Array<{ text: string }>;
    expect(system[0]?.text).toBe("P:claude-opus-5/digest-test");
    expect(d.llmCallStore.record).toHaveBeenCalledWith(
      expect.objectContaining({ model: "claude-opus-5", status: "ok" }),
    );
  });

  it("hands the chat's persona override to the persona builder", async () => {
    const llm = makeLlm();
    const persona = vi.fn(
      (model: string, digestModel: string, character: string | null) =>
        `${model}|${digestModel}|${character}`,
    );
    const { ctx } = makeCtx({ text: "Кицюня, привіт" });
    const d = deps({
      llmClient: llm.client,
      model: "claude-sonnet-5",
      persona,
      chatSettings: {
        getModel: vi.fn(() => null),
        setModel: vi.fn(),
        clearModel: vi.fn(),
        getPersona: vi.fn((chatId: number) => (chatId === 1 ? "Ти сумна сова." : null)),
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
    });
    await invokeLlmReply(ctx, 999, d);

    expect(persona).toHaveBeenCalledWith("claude-sonnet-5", "digest-test", "Ти сумна сова.");
    const system = llm.calls[0]?.system as Array<{ text: string }>;
    expect(system[0]?.text).toBe("claude-sonnet-5|digest-test|Ти сумна сова.");
  });

  it("tells the persona about the chat's own digest model", async () => {
    const llm = makeLlm();
    const persona = vi.fn((model: string, digestModel: string) => `P:${model}/${digestModel}`);
    const { ctx } = makeCtx({ text: "Кицюня, привіт" });
    const d = deps({ llmClient: llm.client, model: "claude-sonnet-5", persona });
    (d.chatSettings.getDigestModel as ReturnType<typeof vi.fn>).mockReturnValue("claude-haiku-4-5");
    await invokeLlmReply(ctx, 999, d);
    expect(persona).toHaveBeenCalledWith("claude-sonnet-5", "claude-haiku-4-5", null);
  });

  it("falls back to the default model without an override", async () => {
    const llm = makeLlm();
    const { ctx } = makeCtx({ text: "Кицюня, привіт" });
    await invokeLlmReply(ctx, 999, deps({ llmClient: llm.client, model: "claude-sonnet-5" }));
    expect(llm.calls[0]?.model).toBe("claude-sonnet-5");
  });
});

describe("invokeLlmReply: typing indicator", () => {
  const opened: InvokeLlmDeps[] = [];

  afterEach(() => {
    for (const d of opened.splice(0)) d.db.close();
  });

  function deps(overrides: Partial<InvokeLlmDeps>): InvokeLlmDeps {
    const d = makeBaseDeps(overrides);
    opened.push(d);
    return d;
  }

  it("shows typing while the model works and clears it after replying", async () => {
    const stop = vi.fn();
    const startTyping = vi.fn(() => stop);
    const { ctx, reply } = makeCtx({ text: "Кицюня, привіт" });
    await invokeLlmReply(ctx, 999, deps({ startTyping }));

    expect(startTyping).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stop.mock.invocationCallOrder[0]).toBeGreaterThan(
      reply.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("clears typing when the model call fails", async () => {
    const stop = vi.fn();
    const failing: LlmClient = {
      reply: async () => {
        throw new Error("boom");
      },
    };
    const { ctx } = makeCtx({ text: "Кицюня, привіт" });
    await invokeLlmReply(ctx, 999, deps({ llmClient: failing, startTyping: () => stop }));

    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("does not show typing for a rate-limited request", async () => {
    const startTyping = vi.fn(() => vi.fn());
    const { ctx } = makeCtx({ text: "Кицюня, привіт" });
    await invokeLlmReply(
      ctx,
      999,
      deps({
        startTyping,
        llmCallStore: {
          record: vi.fn(),
          checkUserRate: vi.fn().mockReturnValue({ used: 100, limit: 100, allowed: false }),
          checkGlobalRate: vi.fn().mockReturnValue({ used: 0, cap: 1000, allowed: true }),
          usageSummary: vi.fn(),
          costOf: vi.fn(() => null),
        },
      }),
    );

    expect(startTyping).not.toHaveBeenCalled();
  });

  it("does not run the abuse classifier for a rate-limited request", async () => {
    const check = vi.fn(async () => "ok" as const);
    const { ctx } = makeCtx({ text: "Кицюня, привіт" });
    await invokeLlmReply(
      ctx,
      999,
      deps({
        abuseGuard: { check },
        llmCallStore: {
          record: vi.fn(),
          checkUserRate: vi.fn().mockReturnValue({ used: 100, limit: 100, allowed: false }),
          checkGlobalRate: vi.fn().mockReturnValue({ used: 0, cap: 1000, allowed: true }),
          usageSummary: vi.fn(),
          costOf: vi.fn(() => null),
        },
      }),
    );
    expect(check).not.toHaveBeenCalled();
  });
});

describe("invokeLlmReply: chat recall", () => {
  const opened: InvokeLlmDeps[] = [];

  afterEach(() => {
    for (const d of opened.splice(0)) d.db.close();
  });

  function recallDeps(overrides: Partial<InvokeLlmDeps> = {}): InvokeLlmDeps {
    const deps = makeBaseDeps({ model: "claude-sonnet-5", persona: () => "PERSONA", ...overrides });
    opened.push(deps);
    return deps;
  }

  function makeRecallLlm() {
    const calls: Array<{
      system: SystemContent;
      content: UserContent;
      maxTokens: number | undefined;
      options: ReplyOptions | undefined;
    }> = [];
    const client: LlmClient = {
      reply: async (system, content, _model, maxTokens, options) => {
        calls.push({ system, content, maxTokens, options });
        return {
          text: "Оля казала 12.03.",
          inputTokens: 10,
          outputTokens: 5,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          toolCalls: 1,
        };
      },
    };
    return { client, calls };
  }

  const RECALL = { recall: { query: "сінабон" } };

  it("attaches the chat_search tool with a handler, the round cap and a bigger budget", async () => {
    const llm = makeRecallLlm();
    const { ctx } = makeCtx({ text: "Кицюня, пригадай сінабон" });
    await invokeLlmReply(ctx, 999, recallDeps({ llmClient: llm.client, recallMaxUses: 5 }), RECALL);

    const options = llm.calls[0]?.options;
    expect(options?.tools?.[0]).toMatchObject({ name: "chat_search" });
    expect(options?.toolHandlers?.chat_search).toBeTypeOf("function");
    expect(options?.maxToolRounds).toBe(5);
    expect(llm.calls[0]?.maxTokens).toBeGreaterThan(500);
  });

  it("appends the recall prompt to the persona and names the command in the text", async () => {
    const llm = makeRecallLlm();
    const { ctx } = makeCtx({ text: "Кицюня, пригадай" });
    const deps = recallDeps({ llmClient: llm.client, recallPrompt: "RECALL RULES" });
    await invokeLlmReply(ctx, 999, deps, RECALL);

    const system = llm.calls[0]?.system;
    const personaBlock = Array.isArray(system) ? system[0]?.text : system;
    expect(personaBlock).toContain("PERSONA");
    expect(personaBlock).toContain("RECALL RULES");
    expect(personaBlock).not.toContain("SEARCH");
    expect(llm.calls[0]?.content).toBe("Andriy: Кицюня, пригадай: сінабон");
  });

  it("the handler searches this chat and hides ignored senders", async () => {
    const llm = makeRecallLlm();
    const { ctx } = makeCtx({ text: "Кицюня, пригадай сінабон", chatId: -1001234 });
    const deps = recallDeps({ llmClient: llm.client, isIgnored: (userId) => userId === 66 });
    const append = makeMessageAppender(deps.db);
    append({
      chatId: -1001234,
      messageId: 1,
      ts: 1_700_000_000_000,
      senderId: 5,
      senderName: "Оля",
      text: "їла сінабон",
      kind: "text",
    });
    append({
      chatId: -1001234,
      messageId: 2,
      ts: 1_700_000_001_000,
      senderId: 66,
      senderName: "Троль",
      text: "сінабон фу",
      kind: "text",
    });
    append({
      chatId: 42,
      messageId: 3,
      ts: 1_700_000_002_000,
      senderId: 5,
      senderName: "Оля",
      text: "сінабон в іншому чаті",
      kind: "text",
    });
    await invokeLlmReply(ctx, 999, deps, RECALL);

    const handler = llm.calls[0]?.options?.toolHandlers?.chat_search;
    if (!handler) throw new Error("no handler");
    const out = await handler({ query: "сінабон" });
    expect(out).toContain("Збігів: 1.");
    expect(out).toContain("Оля");
    expect(out).toContain("їла сінабон");
    expect(out).toContain("https://t.me/c/1234/1");
    expect(out).not.toContain("Троль");
    expect(out).not.toContain("іншому чаті");
  });

  it("charges the recall weight", async () => {
    const llm = makeRecallLlm();
    const { ctx } = makeCtx({ text: "Кицюня, пригадай сінабон" });
    const deps = recallDeps({ llmClient: llm.client, recallWeight: 2 });
    await invokeLlmReply(ctx, 999, deps, RECALL);
    expect(deps.llmCallStore.record).toHaveBeenCalledWith(
      expect.objectContaining({ status: "ok", weight: 2 }),
    );
  });

  it("answers without calling the model when recall is disabled", async () => {
    const llm = makeRecallLlm();
    const { ctx, reply } = makeCtx({ text: "Кицюня, пригадай сінабон" });
    const deps = recallDeps({ llmClient: llm.client, recallEnabled: false });
    await invokeLlmReply(ctx, 999, deps, RECALL);

    expect(llm.calls).toHaveLength(0);
    expect(reply.mock.calls[0]?.[0]).toContain("не можу");
  });

  it("falls back to a recall-flavoured line when the model returns nothing", async () => {
    const client: LlmClient = {
      reply: async () => ({
        text: "",
        inputTokens: 1,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        stopReason: "max_tokens",
      }),
    };
    const { ctx, reply } = makeCtx({ text: "Кицюня, пригадай сінабон" });
    await invokeLlmReply(ctx, 999, recallDeps({ llmClient: client }), RECALL);
    expect(reply.mock.calls[0]?.[0]).toBe("Нічого такого не пригадую.");
  });
});

describe("withSources", () => {
  it("returns the text unchanged when there are no sources", () => {
    expect(withSources("Курс 44,55.", [])).toBe("Курс 44,55.");
  });

  it("uses the singular label for a single source", () => {
    expect(withSources("Курс 44,55.", [{ url: "https://bank.gov.ua/rate", title: "НБУ" }])).toBe(
      "Курс 44,55.\n\nДжерело:\nhttps://bank.gov.ua/rate",
    );
  });
});

describe("invokeLlmReply: own replies outside the window", () => {
  const HOUR = 3600_000;
  const NOW = 100 * HOUR;

  async function run(ownTs: number[]) {
    const { client, calls } = makeFakeLlm();
    const deps = makeBaseDeps({ llmClient: client, now: () => NOW });
    const append = makeMessageAppender(deps.db);
    ownTs.forEach((ts, i) => {
      append({
        chatId: 1,
        messageId: i + 1,
        ts,
        senderId: 9999,
        senderName: "Кицюня",
        text: `власна${i}`,
        kind: "text",
        replyTo: { messageId: 500, authorId: 5, authorName: "Оля" },
      });
    });
    for (let i = 0; i < 40; i++) {
      append({
        chatId: 1,
        messageId: 101 + i,
        ts: NOW - 60_000 + i,
        senderId: 5,
        senderName: "Оля",
        text: `балачка${i}`,
        kind: "text",
      });
    }
    // Свіжа власна репліка, що є у вікні: дублювати її не треба.
    append({
      chatId: 1,
      messageId: 150,
      ts: NOW - 1000,
      senderId: 9999,
      senderName: "Кицюня",
      text: "свіжа",
      kind: "text",
    });
    const { ctx } = makeCtx({ text: "Кицюня, ти ж казала?" });
    await invokeLlmReply(ctx, 999, deps);
    const system = calls[0]?.system as Array<{ text: string; cache_control?: unknown }>;
    return {
      cached: system.filter((b) => b.cache_control).map((b) => b.text),
      tail: system
        .filter((b) => !b.cache_control)
        .map((b) => b.text)
        .join("\n"),
      all: system.map((b) => b.text).join("\n"),
    };
  }

  it("puts the last own replies into the uncached tail", async () => {
    const r = await run([1, 2, 3, 4, 5, 6].map((i) => NOW - 2 * HOUR + i));
    // Пʼять останніх разом зі свіжою з вікна: чотири поза вікном.
    expect(r.tail).toContain("(до: Оля) власна5");
    expect(r.tail).toContain("власна2");
    expect(r.all).not.toContain("власна1");
    expect(r.cached.join("\n")).not.toContain("власна");
    expect(r.all.split("свіжа")).toHaveLength(2);
  });

  it("does not bring back replies older than a few hours", async () => {
    const r = await run([NOW - 7 * HOUR]);
    expect(r.all).not.toContain("власна0");
    expect(r.all).not.toContain("Твої власні репліки");
  });
});

describe("invokeLlmReply: extended context", () => {
  const opened: InvokeLlmDeps[] = [];

  afterEach(() => {
    for (const d of opened.splice(0)) d.db.close();
  });

  // 30 повідомлень: «m1»…«m30», парні пише Кицюня.
  function contextDeps(overrides: Partial<InvokeLlmDeps> = {}): InvokeLlmDeps {
    const deps = makeBaseDeps({ model: "claude-sonnet-5", ...overrides });
    opened.push(deps);
    const append = makeMessageAppender(deps.db);
    for (let i = 1; i <= 30; i++) {
      append({
        chatId: 1,
        messageId: i,
        ts: 900_000 + i,
        senderId: i % 2 ? 5 : 9999,
        senderName: i % 2 ? "Оля" : "Кицюня",
        text: `m${i}.`,
        kind: "text",
      });
    }
    return deps;
  }

  function blocks(system: SystemContent | undefined) {
    if (!Array.isArray(system)) throw new Error("system must be blocks");
    return system;
  }

  it("reads back from the replied message, inclusive, and shows nothing newer", async () => {
    const { client, calls } = makeFakeLlm();
    const { ctx } = makeCtx({ text: "Кицюня, контекст 15. Хто правий?" });
    await invokeLlmReply(ctx, 999, contextDeps({ llmClient: client }), {
      context: { count: 15, untilMsgId: 20 },
    });

    const system = blocks(calls[0]?.system);
    const all = system.map((b) => b.text).join("\n");
    expect(all.match(/m\d+\./g)).toEqual(Array.from({ length: 15 }, (_, i) => `m${i + 6}.`));
    expect(calls[0]?.content).toBe("Andriy: Кицюня, контекст 15. Хто правий?");
    // Персона та сама, що й у звичайній відповіді, а історія — без кешу.
    expect(system[0]).toMatchObject({ text: "P", cache_control: { type: "ephemeral" } });
    expect(system.at(-1)?.text).toContain("CONTEXT");
    expect(system.at(-1)?.cache_control).toBeUndefined();
  });

  it("reads back from the command when it is not a reply", async () => {
    const { client, calls } = makeFakeLlm();
    const { ctx } = makeCtx({ text: "Кицюня, контекст 3" });
    await invokeLlmReply(ctx, 999, contextDeps({ llmClient: client }), { context: { count: 3 } });
    const all = blocks(calls[0]?.system)
      .map((b) => b.text)
      .join("\n");
    expect(all.match(/m\d+\./g)).toEqual(["m28.", "m29.", "m30."]);
  });

  it("caps the count, says so, and keeps the note out of history", async () => {
    const { ctx, reply } = makeCtx({ text: "Кицюня, контекст 5000" });
    const deps = contextDeps();
    await invokeLlmReply(ctx, 999, deps, { context: { count: 5000 } });
    expect(reply.mock.calls[0]?.[0]).toBe("ok\n\n(Більше 1000 повідомлень за раз не читаю.)");
    expect(deps.appendMessage).toHaveBeenCalledWith(expect.objectContaining({ text: "ok" }));
    expect(deps.llmCallStore.record).toHaveBeenCalledWith(
      expect.objectContaining({ status: "ok", weight: 5 }),
    );
  });

  it("refuses plainly when the remaining limit is smaller than the weight", async () => {
    const { client, calls } = makeFakeLlm();
    const { ctx, reply } = makeCtx({ text: "Кицюня, контекст 1000" });
    const deps = contextDeps({ llmClient: client });
    vi.mocked(deps.llmCallStore.checkUserRate).mockReturnValue({
      used: 12,
      limit: 15,
      allowed: true,
    });
    await invokeLlmReply(ctx, 999, deps, { context: { count: 1000 } });
    expect(calls).toHaveLength(0);
    expect(reply.mock.calls[0]?.[0]).toContain("Контекст на 1000 повідомлень коштує 5 звичайних");
  });
});
