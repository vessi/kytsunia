import Anthropic from "@anthropic-ai/sdk";
import type { Context } from "grammy";
import { pino } from "pino";
import { describe, expect, it, vi } from "vitest";
import type { Action } from "../../src/core/types.js";
import type { LlmReply } from "../../src/shell/llm/anthropic.js";
import { makeChatSettingsStore } from "../../src/shell/storage/chat-settings.js";
import { makeLlmCallStore } from "../../src/shell/storage/llm-calls.js";
import { makeModelPriceStore } from "../../src/shell/storage/model-prices.js";
import { type ExecuteDeps, executeActions } from "../../src/shell/telegram.js";
import { openTestDb } from "../helpers/db.js";

const CHAT = 1;
const NEW_MODEL = "claude-opus-5-6";

function setup(llm: (model: string, hasTools: boolean) => Partial<LlmReply>) {
  const db = openTestDb();
  const chatSettings = makeChatSettingsStore(db);
  const llmCallStore = makeLlmCallStore(db);
  const modelPrices = makeModelPriceStore(db);
  const llmReply = vi.fn(async (_s, _u, model: string, _m, options) => ({
    text: "ok",
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    ...llm(model, Boolean(options?.tools)),
  }));
  const startTyping = () => () => {};
  const deps = {
    chatSettings,
    llmCallStore,
    modelPrices,
    defaultModel: "claude-sonnet-5",
    defaultDigestModel: "claude-sonnet-5",
    startTyping,
    invokeLlmDeps: {
      llmClient: { reply: llmReply },
      llmCallStore,
      chatSettings,
      model: "claude-sonnet-5",
      digestModel: "claude-sonnet-5",
      persona: () => "P",
      replyMaxTokens: 2000,
      cacheTtl: "1h",
      startTyping,
      now: () => Date.now(),
      log: pino({ level: "silent" }),
    },
  } as unknown as ExecuteDeps;
  const reply = vi.fn().mockResolvedValue({ message_id: 2, date: 0 });
  const ctx = {
    chat: { id: CHAT },
    from: { id: 7, first_name: "Admin" },
    reply,
  } as unknown as Context;
  const run = (action: Action) => executeActions([action], ctx, deps);
  const texts = () => reply.mock.calls.map((c) => String(c[0]));
  return { run, texts, llmReply, chatSettings, llmCallStore, modelPrices };
}

const setModel = (model: string): Action => ({
  kind: "set_chat_model",
  replyTo: 1,
  chatId: CHAT,
  model,
});

describe("switching the chat model", () => {
  it("switches to a priced model without calling the API", async () => {
    const t = setup(() => ({}));
    await t.run(setModel("opus"));
    expect(t.chatSettings.getModel(CHAT)).toBe("claude-opus-5-5");
    expect(t.llmReply).not.toHaveBeenCalled();
  });

  it("probes an unknown model, switches and looks its price up", async () => {
    const t = setup((_m, tools) => (tools ? { text: "Чотири і двадцять.", pagesFetched: 1 } : {}));
    await t.run(setModel(NEW_MODEL));
    expect(t.chatSettings.getModel(CHAT)).toBe(NEW_MODEL);
    expect(t.llmReply.mock.calls.map((c) => c[2])).toEqual([NEW_MODEL, NEW_MODEL]);
    expect(t.texts()[1]).toContain("Чотири і двадцять.");
    // Сама вона ціну не записує.
    expect(t.modelPrices.get(NEW_MODEL)).toBeNull();
    expect(t.llmCallStore.usageSummary(0).byModel).toEqual([
      { model: NEW_MODEL, calls: 2, costUsd: 0, unpriced: 2 },
    ]);
  });

  it("keeps the old model when the new one does not exist or rejects the request", async () => {
    for (const [err, text] of [
      [new Anthropic.NotFoundError(404, undefined, "nope", new Headers()), "немає"],
      [new Error("400 thinking"), "400 thinking"],
    ] as const) {
      const t = setup(() => {
        throw err;
      });
      await t.run(setModel("claude-opus-9"));
      expect(t.chatSettings.getModel(CHAT)).toBeNull();
      expect(t.texts()).toHaveLength(1);
      expect(t.texts()[0]).toContain(text);
    }
  });

  it("lets the digest use only priced models", async () => {
    const t = setup(() => ({}));
    const action: Action = { kind: "set_digest_model", replyTo: 1, chatId: CHAT, model: NEW_MODEL };
    await t.run(action);
    expect(t.chatSettings.getDigestModel(CHAT)).toBeNull();
    t.modelPrices.set(NEW_MODEL, { input: 4, output: 20, cacheRead: 0.2 });
    await t.run(action);
    expect(t.chatSettings.getDigestModel(CHAT)).toBe(NEW_MODEL);
  });
});

describe("model price", () => {
  const price = { input: 4, output: 20, cacheRead: 0.2 };

  it("saves the price of the chat's current model, then updates it", async () => {
    const t = setup(() => ({}));
    t.chatSettings.setModel(CHAT, NEW_MODEL);
    await t.run({ kind: "set_model_price", replyTo: 1, chatId: CHAT, ...price });
    expect(t.modelPrices.get(NEW_MODEL)).toEqual(price);
    await t.run({ kind: "set_model_price", replyTo: 1, chatId: CHAT, ...price, input: 3 });
    expect(t.modelPrices.get(NEW_MODEL)?.input).toBe(3);
    expect(t.texts()[0]).toContain(`Записала ціну ${NEW_MODEL}`);
    expect(t.texts()[1]).toContain(`Оновила ціну ${NEW_MODEL}`);
  });

  it("shows the looked-up price next to the saved one, with the source", async () => {
    const t = setup(() => ({ text: "Два і десять.", pagesFetched: 1 }));
    await t.run({ kind: "lookup_model_price", replyTo: 1 });
    expect(t.texts()[0]).toContain("Два і десять.");
    expect(t.texts()[0]).toContain("У таблиці для claude-sonnet-5: вхід $2, вихід $10");
    expect(t.texts()[0]).toContain("https://platform.claude.com/docs/en/about-claude/pricing");
  });

  it("drops the answer when the page was not actually read", async () => {
    const t = setup(() => ({ text: "Памʼятаю, що сто доларів.", pagesFetched: 0 }));
    await t.run({ kind: "lookup_model_price", replyTo: 1 });
    expect(t.texts()[0]).not.toContain("сто доларів");
    expect(t.texts()[0]).toContain("Не змогла прочитати");
  });
});
