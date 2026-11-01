import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MessageInput } from "../../../src/core/types.js";
import {
  makeMessageAppender,
  makeMessageEditor,
  searchMessages,
  toFtsQuery,
} from "../../../src/shell/storage/messages.js";
import { openTestDb } from "../../helpers/db.js";

function msg(overrides: Partial<MessageInput> & Pick<MessageInput, "messageId">): MessageInput {
  const { messageId } = overrides;
  return {
    chatId: 1,
    ts: messageId * 1000,
    senderId: 100,
    senderName: "Оля",
    text: "",
    kind: "text",
    ...overrides,
  };
}

describe("toFtsQuery", () => {
  it("quotes every word and adds a prefix wildcard", () => {
    expect(toFtsQuery("Сінабон смачний")).toBe('"сінабон"* "смачний"*');
  });

  it("strips FTS syntax and punctuation instead of passing it to the parser", () => {
    expect(toFtsQuery('"сінабон" OR (борщ) NOT col:x -')).toBe(
      '"сінабон"* "or"* "борщ"* "not"* "col"*',
    );
  });

  it("drops one-letter words and duplicates", () => {
    expect(toFtsQuery("а я і ти, ти")).toBe('"ти"*');
  });

  it("returns null when nothing is left to search", () => {
    expect(toFtsQuery("а ! ?")).toBeNull();
    expect(toFtsQuery("")).toBeNull();
  });
});

describe("searchMessages", () => {
  let db: Database.Database;
  let append: ReturnType<typeof makeMessageAppender>;

  beforeEach(() => {
    db = openTestDb();
    append = makeMessageAppender(db);
    append(msg({ messageId: 1, text: "вчора їла сінабон, смакота" }));
    append(msg({ messageId: 2, text: "а я борщ варив", senderId: 200, senderName: "Андрій" }));
    append(
      msg({
        messageId: 3,
        text: "сінабона мені не дісталось",
        senderId: 200,
        senderName: "Андрій",
      }),
    );
    append(msg({ messageId: 4, text: "", kind: "photo", photoFileId: "f", photoUniqueId: "u" }));
    append(msg({ messageId: 5, chatId: 2, text: "сінабон у іншому чаті" }));
  });

  afterEach(() => {
    db.close();
  });

  it("finds messages by word prefix, newest first, within the chat only", () => {
    const result = searchMessages(db, 1, { query: "сінабон", limit: 10 });
    expect(result.total).toBe(2);
    expect(result.hits.map((h) => h.msgId)).toEqual([3, 1]);
    expect(result.hits[0]).toMatchObject({
      msgId: 3,
      senderId: 200,
      senderName: "Андрій",
      text: "сінабона мені не дісталось",
    });
  });

  it("matches regardless of letter case", () => {
    expect(searchMessages(db, 1, { query: "СІНАБОН", limit: 10 }).total).toBe(2);
    expect(searchMessages(db, 1, { query: "борщ", limit: 10 }).hits[0]?.msgId).toBe(2);
  });

  it("requires every word to be present", () => {
    expect(searchMessages(db, 1, { query: "сінабон смакота", limit: 10 }).total).toBe(1);
    expect(searchMessages(db, 1, { query: "сінабон борщ", limit: 10 }).total).toBe(0);
  });

  it("filters by sender substring, case-insensitively", () => {
    const result = searchMessages(db, 1, { query: "сінабон", sender: "андр", limit: 10 });
    expect(result.hits.map((h) => h.msgId)).toEqual([3]);
  });

  it("filters by time range", () => {
    const result = searchMessages(db, 1, { query: "сінабон", afterTs: 2000, limit: 10 });
    expect(result.hits.map((h) => h.msgId)).toEqual([3]);
    const before = searchMessages(db, 1, { query: "сінабон", beforeTs: 2000, limit: 10 });
    expect(before.hits.map((h) => h.msgId)).toEqual([1]);
  });

  it("caps hits at limit but reports the full total", () => {
    const result = searchMessages(db, 1, { query: "сінабон", limit: 1 });
    expect(result.total).toBe(2);
    expect(result.hits.map((h) => h.msgId)).toEqual([3]);
  });

  it("hides excluded senders", () => {
    const result = searchMessages(db, 1, {
      query: "сінабон",
      limit: 10,
      exclude: (id) => id === 200,
    });
    expect(result.hits.map((h) => h.msgId)).toEqual([1]);
    expect(result.total).toBe(1);
  });

  it("returns nothing for a query without searchable words", () => {
    expect(searchMessages(db, 1, { query: "а", limit: 10 })).toEqual({ hits: [], total: 0 });
  });

  it("follows edits: the old text stops matching and the new one starts", () => {
    const edit = makeMessageEditor(db);
    edit(1, 2, "а я плов варив");
    expect(searchMessages(db, 1, { query: "борщ", limit: 10 }).total).toBe(0);
    expect(searchMessages(db, 1, { query: "плов", limit: 10 }).hits[0]?.msgId).toBe(2);
  });

  it("indexes messages that existed before the migration", () => {
    // Міграція робить backfill: емулюємо, скинувши індекс і прогнавши INSERT із неї.
    db.exec("DELETE FROM messages_fts");
    expect(searchMessages(db, 1, { query: "сінабон", limit: 10 }).total).toBe(0);
    db.exec(
      "INSERT INTO messages_fts (chat_id, msg_id, text) SELECT chat_id, msg_id, text FROM messages WHERE text IS NOT NULL AND text != ''",
    );
    expect(searchMessages(db, 1, { query: "сінабон", limit: 10 }).total).toBe(2);
  });
});
