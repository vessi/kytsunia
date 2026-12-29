import type { Context } from "grammy";
import { pino } from "pino";
import { describe, expect, it } from "vitest";
import type { Action } from "../../src/core/types.js";
import { makeForwardResponseStore } from "../../src/shell/storage/forward-responses.js";
import { type ExecuteDeps, executeActions } from "../../src/shell/telegram.js";
import { openTestDb } from "../helpers/db.js";

const CHAT = -100;
const ctx = { chat: { id: CHAT }, from: { id: 7 } } as unknown as Context;
const response = { channelId: -5, type: "gif" as const, fileId: "G" };

function setup() {
  const db = openTestDb();
  const forwardResponseStore = makeForwardResponseStore(db, pino({ level: "silent" }));
  const deps = { forwardResponseStore } as unknown as ExecuteDeps;
  const run = (action: Action) => executeActions([action], ctx, deps);
  return { db, store: forwardResponseStore, run };
}

describe("executing channel reaction actions", () => {
  it("writes a chat admin's reaction to that chat only, with the author", async () => {
    const { db, store, run } = setup();
    await run({ kind: "set_forward_response", chatId: CHAT, scope: "chat", response });
    expect(store.forChat(CHAT).chat.get(-5)).toEqual(response);
    expect(store.forChat(CHAT).global.has(-5)).toBe(false);
    expect(store.forChat(-200).chat.has(-5)).toBe(false);
    expect(
      db
        .prepare("SELECT chat_id, created_by_user_id FROM forward_responses WHERE channel_id = -5")
        .get(),
    ).toEqual({ chat_id: CHAT, created_by_user_id: 7 });
  });

  it("removes only the scope it was asked to", async () => {
    const { store, run } = setup();
    await run({ kind: "set_forward_response", chatId: CHAT, scope: "global", response });
    await run({ kind: "set_forward_response", chatId: CHAT, scope: "chat", response });
    await run({ kind: "remove_forward_response", chatId: CHAT, scope: "chat", channelId: -5 });
    expect(store.forChat(CHAT).chat.has(-5)).toBe(false);
    expect(store.forChat(-200).global.has(-5)).toBe(true);
    await run({ kind: "remove_forward_response", chatId: CHAT, scope: "global", channelId: -5 });
    expect(store.forChat(-200).global.has(-5)).toBe(false);
  });
});
