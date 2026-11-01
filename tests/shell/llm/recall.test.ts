import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  chatSearchTool,
  kyivDateToTs,
  makeChatSearchHandler,
} from "../../../src/shell/llm/recall.js";
import { makeMessageAppender } from "../../../src/shell/storage/messages.js";
import { openTestDb } from "../../helpers/db.js";

describe("kyivDateToTs", () => {
  it("returns Kyiv midnight for a date (summer: UTC+3)", () => {
    expect(kyivDateToTs("2026-07-01")).toBe(Date.UTC(2026, 5, 30, 21));
  });

  it("returns Kyiv midnight for a date (winter: UTC+2)", () => {
    expect(kyivDateToTs("2026-01-15")).toBe(Date.UTC(2026, 0, 14, 22));
  });

  it("rejects anything that is not YYYY-MM-DD", () => {
    expect(kyivDateToTs("15.01.2026")).toBeNull();
    expect(kyivDateToTs("вчора")).toBeNull();
    expect(kyivDateToTs("")).toBeNull();
  });
});

describe("chatSearchTool", () => {
  it("requires only the query", () => {
    const tool = chatSearchTool();
    expect(tool.name).toBe("chat_search");
    expect(tool.input_schema.required).toEqual(["query"]);
  });
});

describe("makeChatSearchHandler", () => {
  let db: Database.Database;
  const CHAT = -1001234;
  // 2026-07-01 10:00 Kyiv.
  const JULY_1 = Date.UTC(2026, 6, 1, 7);
  const DAY = 24 * 3600 * 1000;

  beforeEach(() => {
    db = openTestDb();
    const append = makeMessageAppender(db);
    append({
      chatId: CHAT,
      messageId: 1,
      ts: JULY_1 - 2 * DAY,
      senderId: 5,
      senderName: "Оля",
      text: "їла сінабон, смакота",
      kind: "text",
    });
    append({
      chatId: CHAT,
      messageId: 2,
      ts: JULY_1,
      senderId: 6,
      senderName: "Андрій",
      text: "сінабона мені не лишили",
      kind: "text",
      replyTo: { messageId: 1, authorId: 5, authorName: "Оля" },
    });
    append({
      chatId: CHAT,
      messageId: 3,
      ts: JULY_1 + DAY,
      senderId: 7,
      senderName: "Троль",
      text: "сінабон фу",
      kind: "text",
    });
    append({
      chatId: CHAT,
      messageId: 4,
      ts: JULY_1 + DAY,
      senderId: 5,
      senderName: "Оля",
      text: "x".repeat(600),
      kind: "text",
    });
  });

  afterEach(() => {
    db.close();
  });

  function handler(exclude: (id: number) => boolean = () => false) {
    return makeChatSearchHandler({ db, chatId: CHAT, exclude });
  }

  it("formats hits newest first with date, author, reply target and link", async () => {
    const out = await handler()({ query: "сінабон" });
    expect(out.startsWith("Збігів: 3.")).toBe(true);
    const lines = out.split("\n\n").slice(1);
    expect(lines[0]).toContain("Троль");
    expect(lines[1]).toMatch(
      /^\[01\.07\.2026 10:00\] Андрій \(у відповідь Оля\): https:\/\/t\.me\/c\/1234\/2\n/,
    );
    expect(lines[1]).toContain("сінабона мені не лишили");
    expect(lines[2]).toContain("Оля");
  });

  it("hides excluded senders", async () => {
    const out = await handler((id) => id === 7)({ query: "сінабон" });
    expect(out.startsWith("Збігів: 2.")).toBe(true);
    expect(out).not.toContain("Троль");
  });

  it("filters by sender and dates", async () => {
    expect(await handler()({ query: "сінабон", sender: "оля" })).toContain("Збігів: 1.");
    const after = await handler()({ query: "сінабон", after: "2026-07-01" });
    expect(after).toContain("Збігів: 2.");
    expect(after).not.toContain("смакота");
    const before = await handler()({ query: "сінабон", before: "2026-07-01" });
    expect(before).toContain("Збігів: 1.");
    expect(before).toContain("смакота");
  });

  it("clamps limit and says how many more there are", async () => {
    const out = await handler()({ query: "сінабон", limit: 1 });
    expect(out).toContain("Збігів: 3, показую 1 найновіших.");
    expect(out.split("\n\n")).toHaveLength(2);
  });

  it("truncates long messages", async () => {
    const out = await handler()({ query: "xxxx" });
    expect(out).toContain(`${"x".repeat(400)}…`);
    expect(out).not.toContain("x".repeat(401));
  });

  it("reports an empty result in words", async () => {
    expect(await handler()({ query: "борщ" })).toBe("Нічого не знайдено.");
  });

  it("throws on a missing query or a malformed date", () => {
    expect(() => handler()({})).toThrow(/query/);
    expect(() => handler()({ query: "сінабон", after: "вчора" })).toThrow(/YYYY-MM-DD/);
  });
});
