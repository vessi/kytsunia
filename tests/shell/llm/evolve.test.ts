import type Database from "better-sqlite3";
import type { Api } from "grammy";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LlmClient, LlmReply, SystemContent } from "../../../src/shell/llm/anthropic.js";
import {
  buildEvolveRequest,
  countMessagesSince,
  EVOLVE_RETRY_MS,
  type EvolveDeps,
  evolutionDue,
  evolutionProgress,
  invokeEvolution,
  makeEvolveState,
  parseEvolution,
} from "../../../src/shell/llm/evolve.js";
import { EVOLVE_PROMPT } from "../../../src/shell/llm/prompts.js";
import { makeAdaptationStore } from "../../../src/shell/storage/chat-adaptations.js";
import { makeChatSettingsStore } from "../../../src/shell/storage/chat-settings.js";
import { makeInstructionStore } from "../../../src/shell/storage/instructions.js";
import { makeLlmCallStore } from "../../../src/shell/storage/llm-calls.js";
import { makeMessageAppender } from "../../../src/shell/storage/messages.js";
import { makeRegularsStore } from "../../../src/shell/storage/regulars.js";
import { openTestDb } from "../../helpers/db.js";

const silentLog = pino({ level: "silent" });
const NOW = Date.UTC(2026, 9, 20, 12, 0);
const BOT = 9999;

const GOOD = `ШАР:
Тут я коротка і не пояснюю жартів.

РЕПЛІКА:
Помітила, що мої пояснення тут нікому не треба. Буду коротшою.`;

describe("parseEvolution", () => {
  it("splits the layer and the note, tolerating bold markers", () => {
    expect(parseEvolution(GOOD)).toEqual({
      text: "Тут я коротка і не пояснюю жартів.",
      note: "Помітила, що мої пояснення тут нікому не треба. Буду коротшою.",
    });
    expect(parseEvolution("**ШАР:** а\n**РЕПЛІКА:** б")).toEqual({ text: "а", note: "б" });
    expect(parseEvolution("шар:\nа\nрепліка:\nб")).toEqual({ text: "а", note: "б" });
    expect(parseEvolution("## ШАР\nа\n\n## РЕПЛІКА\nб")).toEqual({ text: "а", note: "б" });
    expect(parseEvolution("Ось.\nШАР —\nа\nРЕПЛІКА:\nб")).toEqual({ text: "а", note: "б" });
  });

  it("rejects a missing marker or an empty part", () => {
    expect(parseEvolution("Тут я коротка.")).toBeNull();
    expect(parseEvolution("ШАР:\nа")).toBeNull();
    expect(parseEvolution("ШАР:\n\nРЕПЛІКА:\nб")).toBeNull();
  });
});

describe("buildEvolveRequest", () => {
  it("names the bot, shows the previous layer and ends with the transcript", () => {
    const text = buildEvolveRequest({
      botName: "Кицюня",
      previous: { text: "СТАРИЙ", version: 2 },
      profilesBlock: "ПРОФІЛІ",
      instructionsBlock: "ІНСТРУКЦІЇ",
      transcript: "Andriy: привіт",
      count: 1,
    });
    expect(text).toContain("підписані «Кицюня»");
    expect(text).toContain("(версія 2):\nСТАРИЙ");
    expect(text.indexOf("ПРОФІЛІ")).toBeLessThan(text.indexOf("ІНСТРУКЦІЇ"));
    expect(text.indexOf("ІНСТРУКЦІЇ")).toBeLessThan(text.indexOf("СТАРИЙ"));
    expect(text.endsWith("Транскрипт останніх 1 повідомлень:\nAndriy: привіт")).toBe(true);
  });

  it("says so when there is no previous layer", () => {
    const text = buildEvolveRequest({
      botName: "К",
      previous: null,
      profilesBlock: "",
      instructionsBlock: "",
      transcript: "x",
      count: 1,
    });
    expect(text).toContain("Попереднього шару ще немає");
    expect(text).not.toContain("Профілі");
  });
});

describe("evolution", () => {
  let db: Database.Database;
  let append: ReturnType<typeof makeMessageAppender>;

  // Повідомлення по хвилині, останнє — за хвилину до baseTs.
  function seed(chatId: number, count: number, startId = 1, baseTs = NOW) {
    for (let i = 0; i < count; i++) {
      const id = startId + i;
      append({
        chatId,
        messageId: id,
        ts: baseTs - (count - i) * 60_000,
        senderId: id % 3 === 0 ? BOT : id % 2 ? 7 : 8,
        senderName: id % 3 === 0 ? "Кицюня" : id % 2 ? "Andriy" : "Olha",
        text: `репліка ${id}`,
        kind: "text",
      });
    }
  }

  beforeEach(() => {
    db = openTestDb();
    append = makeMessageAppender(db);
  });

  afterEach(() => {
    db.close();
  });

  function make(
    replies: string[] | ((message: string) => string),
    overrides: Partial<EvolveDeps> = {},
  ) {
    const calls: Array<{ system: SystemContent; message: unknown; model: string }> = [];
    let i = 0;
    const client: LlmClient = {
      reply: async (system, message, model): Promise<LlmReply> => {
        calls.push({ system, message, model });
        const text =
          typeof replies === "function"
            ? replies(message as string)
            : (replies[Math.min(i++, replies.length - 1)] ?? "");
        return { text, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
      },
    };
    const sendMessage = vi.fn(async () => ({ message_id: 777, date: Math.floor(NOW / 1000) }));
    const api = { sendMessage } as unknown as Api;
    const appendMessage = vi.fn();
    let now = NOW;
    const deps: EvolveDeps = {
      enabled: true,
      db,
      llmClient: client,
      llmCallStore: makeLlmCallStore(db),
      chatSettings: makeChatSettingsStore(db),
      adaptationStore: makeAdaptationStore(db),
      regularsStore: makeRegularsStore(db),
      instructionStore: makeInstructionStore(db),
      model: "claude-sonnet-5",
      replyModel: "claude-sonnet-5",
      digestModel: "claude-sonnet-5",
      persona: (m, d, c) => `P:${m}/${d}/${c}`,
      cacheTtl: "1h",
      defaultEvery: 200,
      maxWindow: 400,
      maxChars: 2000,
      maxTokens: 4000,
      globalDailyCap: 150,
      botUserId: BOT,
      botName: "Кицюня",
      appendMessage,
      state: makeEvolveState(),
      now: () => now,
      log: silentLog,
      ...overrides,
    };
    return { deps, api, calls, sendMessage, appendMessage, tick: (ms: number) => (now += ms) };
  }

  it("counts only human messages after the anchor", () => {
    seed(-1, 9);
    // 9 повідомлень, кожне третє від бота → 6 людських.
    expect(countMessagesSince(db, -1, 0, BOT)).toBe(6);
    // Після пʼятого лишаються 6–9, з них 6 і 9 — бот.
    const ts5 = NOW - 5 * 60_000;
    expect(countMessagesSince(db, -1, ts5, BOT)).toBe(2);
    expect(countMessagesSince(db, -2, 0, BOT)).toBe(0);
  });

  it("writes the first version, announces it and stores the note in history", async () => {
    seed(-1, 12);
    const { deps, api, calls, sendMessage, appendMessage } = make([GOOD]);
    const r = await invokeEvolution(api, -1, deps, {
      trigger: "manual",
      requestedByUserId: 300,
      requestedByName: "Admin",
    });
    expect(r).toMatchObject({ kind: "done", version: 1, count: 12 });
    const latest = deps.adaptationStore.latest(-1);
    expect(latest).toMatchObject({
      version: 1,
      text: "Тут я коротка і не пояснюю жартів.",
      fromMsgId: 1,
      toMsgId: 12,
      count: 12,
      trigger: "manual",
    });
    expect(sendMessage).toHaveBeenCalledWith(
      -1,
      "Помітила, що мої пояснення тут нікому не треба. Буду коротшою.",
    );
    expect(appendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: -1, messageId: 777, senderId: BOT }),
    );
    // Персона в кеші, промпт еволюції окремо, транскрипт у user-повідомленні.
    const system = calls[0]?.system as Array<{ text: string; cache_control?: unknown }>;
    expect(system[0]?.text).toBe("P:claude-sonnet-5/claude-sonnet-5/null");
    expect(system[0]?.cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
    expect(system[1]?.text).toBe(EVOLVE_PROMPT);
    expect(calls[0]?.message).toContain("Кицюня: репліка 3");
    expect(calls[0]?.message).toContain("Попереднього шару ще немає");
    const row = db.prepare("SELECT status, weight, user_id FROM llm_calls").get();
    expect(row).toEqual({ status: "ok", weight: 0, user_id: 300 });
  });

  it("feeds the previous layer and only the messages after it on an auto step", async () => {
    seed(-1, 10);
    const { deps, api, calls } = make([GOOD, GOOD]);
    await invokeEvolution(api, -1, deps, { trigger: "manual" });
    seed(-1, 7, 11, NOW + 8 * 60_000);
    const r = await invokeEvolution(api, -1, deps, { trigger: "auto" });
    expect(r).toMatchObject({ kind: "done", version: 2, count: 7 });
    expect(calls[1]?.message).toContain("(версія 1):\nТут я коротка і не пояснюю жартів.");
    expect(calls[1]?.message).toContain("репліка 11");
    expect(calls[1]?.message).not.toContain("репліка 10");
    expect(deps.adaptationStore.latest(-1)).toMatchObject({ fromMsgId: 11, toMsgId: 17 });
  });

  it("skips chats with too few messages and backs off", async () => {
    seed(-1, 4);
    const { deps, api, calls } = make([GOOD]);
    expect(await invokeEvolution(api, -1, deps, { trigger: "manual" })).toEqual({
      kind: "skipped",
      reason: "too_few",
    });
    expect(calls).toHaveLength(0);
    expect(deps.state.retryAfter.get(-1)).toBe(NOW + EVOLVE_RETRY_MS);
  });

  it("keeps the old layer when the model breaks the format", async () => {
    seed(-1, 10);
    const { deps, api } = make([GOOD, "просто текст"]);
    await invokeEvolution(api, -1, deps, { trigger: "manual" });
    const r = await invokeEvolution(api, -1, deps, { trigger: "manual" });
    expect(r).toEqual({ kind: "failed", reason: "format" });
    expect(deps.adaptationStore.latest(-1)?.version).toBe(1);
  });

  it("reports a truncated reply separately and logs the raw text", async () => {
    seed(-1, 10);
    const warn = vi.fn();
    const log = { ...silentLog, warn, child: () => silentLog } as unknown as typeof silentLog;
    const client: LlmClient = {
      reply: async () => ({
        text: "ШАР:\nДовгий шар без кінця",
        inputTokens: 1,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        stopReason: "max_tokens",
      }),
    };
    const { deps, api } = make([], { llmClient: client, log });
    expect(await invokeEvolution(api, -1, deps, { trigger: "manual" })).toEqual({
      kind: "failed",
      reason: "truncated",
    });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ stopReason: "max_tokens", raw: "ШАР:\nДовгий шар без кінця" }),
      expect.stringContaining("truncated"),
    );
  });

  it("retries once on an OPSEC hit and drops the step if it persists", async () => {
    seed(-1, 10);
    const bad = "ШАР:\nТут Андрій служить у бригаді.\n\nРЕПЛІКА:\nОк.";
    const { deps, api, calls } = make([bad, GOOD]);
    const r = await invokeEvolution(api, -1, deps, { trigger: "manual" });
    expect(r).toMatchObject({ kind: "done", version: 1 });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.message).toContain("Перепиши без жодної згадки");

    const again = make([bad, bad]);
    const r2 = await invokeEvolution(again.api, -1, again.deps, { trigger: "manual" });
    expect(r2).toEqual({ kind: "failed", reason: "opsec" });
    expect(again.calls).toHaveLength(2);
  });

  it("rejects a layer over the length cap", async () => {
    seed(-1, 10);
    const long = `ШАР:\n${"а".repeat(300)}\n\nРЕПЛІКА:\nОк.`;
    const { deps, api } = make([long], { maxChars: 100 });
    expect(await invokeEvolution(api, -1, deps, { trigger: "manual" })).toEqual({
      kind: "failed",
      reason: "too_long",
    });
    expect(deps.adaptationStore.latest(-1)).toBeNull();
  });

  it("records an error and backs off when the model call fails", async () => {
    seed(-1, 10);
    const { deps, api } = make([GOOD], {
      llmClient: { reply: async () => Promise.reject(new Error("boom")) },
    });
    const r = await invokeEvolution(api, -1, deps, { trigger: "manual" });
    expect(r).toEqual({ kind: "failed", reason: "error", message: "boom" });
    const row = db.prepare("SELECT status, weight FROM llm_calls").get();
    expect(row).toEqual({ status: "error", weight: 0 });
    expect(deps.state.retryAfter.get(-1)).toBe(NOW + EVOLVE_RETRY_MS);
  });

  it("respects the global switch and the global cap for auto steps only", async () => {
    seed(-1, 10);
    const off = make([GOOD], { enabled: false });
    expect(await invokeEvolution(off.api, -1, off.deps, { trigger: "manual" })).toEqual({
      kind: "skipped",
      reason: "disabled",
    });
    const capped = make([GOOD], { globalDailyCap: 0 });
    expect(await invokeEvolution(capped.api, -1, capped.deps, { trigger: "auto" })).toEqual({
      kind: "skipped",
      reason: "global_cap",
    });
    expect(await invokeEvolution(capped.api, -1, capped.deps, { trigger: "manual" })).toMatchObject(
      {
        kind: "done",
      },
    );
  });

  it("runs one step per chat at a time", async () => {
    seed(-1, 10);
    const { deps, api } = make([GOOD]);
    deps.state.inProgress.add(-1);
    expect(await invokeEvolution(api, -1, deps, { trigger: "manual" })).toEqual({
      kind: "skipped",
      reason: "in_progress",
    });
    deps.state.inProgress.delete(-1);
    await invokeEvolution(api, -1, deps, { trigger: "manual" });
    expect(deps.state.inProgress.has(-1)).toBe(false);
  });

  it("is due after the step's worth of human messages since the last version", async () => {
    seed(-1, 10);
    const { deps, api, tick } = make([GOOD]);
    expect(evolutionDue(deps, -1)).toBe(false); // еволюція вимкнена
    deps.chatSettings.setEvolveEvery(-1, 20);
    // Шару ще немає: достатньо мінімуму повідомлень.
    expect(evolutionProgress(deps, -1)).toEqual({ since: 7, version: null });
    expect(evolutionDue(deps, -1)).toBe(true);
    await invokeEvolution(api, -1, deps, { trigger: "manual" });
    expect(evolutionDue(deps, -1)).toBe(false);
    seed(-1, 30, 11, NOW + 31 * 60_000); // 20 людських
    expect(evolutionProgress(deps, -1)).toEqual({ since: 20, version: 1 });
    expect(evolutionDue(deps, -1)).toBe(true);
    deps.state.retryAfter.set(-1, NOW + EVOLVE_RETRY_MS);
    expect(evolutionDue(deps, -1)).toBe(false);
    tick(EVOLVE_RETRY_MS);
    expect(evolutionDue(deps, -1)).toBe(true);
    deps.state.inProgress.add(-1);
    expect(evolutionDue(deps, -1)).toBe(false);
  });
});
