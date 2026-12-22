import type { Context } from "grammy";
import type { Message } from "grammy/types";
import { pino } from "pino";
import { describe, expect, it, vi } from "vitest";
import { collectThread } from "../../src/shell/llm/thread.js";
import { recordSentMedia, type SentMediaDeps } from "../../src/shell/sent-media.js";
import { makeMessageAppender, makeMessageEditor } from "../../src/shell/storage/messages.js";
import { openTestDb } from "../helpers/db.js";

const CHAT = -100;
const ctx = { from: { id: 7, first_name: "Оля" } } as unknown as Context;
const file = (id: string) => ({ file_id: id, file_unique_id: `u-${id}` });
const sticker = (extra: object = {}) =>
  ({ message_id: 5, date: 10, sticker: { ...file("st"), emoji: "😾", ...extra } }) as Message;

function setup(overrides: Partial<SentMediaDeps> = {}) {
  const db = openTestDb();
  const describePhoto = vi.fn(async () => ({ text: "кіт показує лапу", generated: true }));
  const deps: SentMediaDeps = {
    appendMessage: makeMessageAppender(db),
    editMessage: makeMessageEditor(db),
    botUserId: 9999,
    botName: "Кицюня",
    describePhoto,
    describeMaxPerReply: 3,
    visionEnabled: true,
    log: pino({ level: "silent" }),
    ...overrides,
  };
  const row = () => db.prepare("SELECT * FROM messages WHERE msg_id = 5").get();
  return { db, deps, describePhoto, row };
}

describe("recordSentMedia", () => {
  it("stores the sticker with its name and description", async () => {
    const { deps, describePhoto, row } = setup();
    await recordSentMedia(ctx, sticker(), { chatId: CHAT, name: "Лачен", replyTo: 3 }, deps);
    expect(row()).toMatchObject({
      chat_id: CHAT,
      ts: 10_000,
      sender_id: 9999,
      reply_to_id: 3,
      reply_to_author_name: "Оля",
      kind: "sticker",
      text: "[надіслала стікер «Лачен»: кіт показує лапу]",
    });
    expect(describePhoto).toHaveBeenCalledWith(
      { fileId: "st", uniqueId: "u-st" },
      { chatId: CHAT, userId: 7, userName: "Оля" },
      expect.objectContaining({ allowGenerate: true }),
    );
  });

  it("describes animated stickers and gifs by their thumbnail", async () => {
    const { deps, describePhoto, row } = setup();
    const animated = sticker({ is_video: true, thumbnail: file("th") });
    await recordSentMedia(ctx, animated, { chatId: CHAT }, deps);
    const gif = {
      message_id: 6,
      date: 10,
      animation: { ...file("gif"), thumbnail: file("gth") },
    } as Message;
    await recordSentMedia(ctx, gif, { chatId: CHAT, name: "танець" }, deps);
    expect(describePhoto.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      { fileId: "th", uniqueId: "u-th" },
      { fileId: "gth", uniqueId: "u-gth" },
    ]);
    expect(row()).toMatchObject({ text: "[надіслала стікер: кіт показує лапу]" });
  });

  it("keeps the row with the emoji when there is no description", async () => {
    const { deps, row } = setup({ describePhoto: vi.fn(async () => null) });
    await recordSentMedia(ctx, sticker(), { chatId: CHAT, name: "Лачен" }, deps);
    expect(row()).toMatchObject({ text: "[надіслала стікер «Лачен»: 😾]" });
  });

  it("never throws: the sticker is already in the chat", async () => {
    const appendMessage = vi.fn(() => {
      throw new Error("db");
    });
    const { deps } = setup({ appendMessage });
    await expect(recordSentMedia(ctx, sticker(), { chatId: CHAT }, deps)).resolves.toBeUndefined();
  });

  it("shows the stored note when someone replies to the sticker", async () => {
    const { db, deps } = setup();
    await recordSentMedia(ctx, sticker(), { chatId: CHAT, name: "Лачен" }, deps);
    const target = { messageId: 5, senderName: "Кицюня", text: "[стікер]" };
    expect(collectThread(db, CHAT, target, 5)).toEqual([
      { senderName: "Кицюня", text: "[надіслала стікер «Лачен»: кіт показує лапу]" },
    ]);
  });
});
