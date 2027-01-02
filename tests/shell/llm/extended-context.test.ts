import { describe, expect, it } from "vitest";
import {
  clampContextCount,
  contextWeight,
  renderThreadedTranscript,
} from "../../../src/shell/llm/extended-context.js";
import { getRecentMessages, makeMessageAppender } from "../../../src/shell/storage/messages.js";
import { openTestDb } from "../../helpers/db.js";

describe("extended context", () => {
  it("clamps the count and grows the weight with it", () => {
    expect([0, 300, 5000].map((n) => clampContextCount(n, 1000))).toEqual([1, 300, 1000]);
    expect([50, 250, 300, 1000].map((n) => contextWeight(n, 250))).toEqual([2, 2, 3, 5]);
  });

  it("marks replies by line number, through albums, and by name outside the window", () => {
    const db = openTestDb();
    const append = makeMessageAppender(db);
    const ts = Date.UTC(2027, 0, 2, 10, 0);
    const base = { chatId: 1, kind: "text" as const };
    const olia = { senderId: 5, senderName: "Оля" };
    const petro = { senderId: 6, senderName: "Петро" };
    const album = { ...base, ...olia, kind: "photo" as const, mediaGroupId: "g" };
    append({ ...album, messageId: 10, ts, text: "море", photoFileId: "a", photoUniqueId: "ua" });
    append({ ...album, messageId: 11, ts, text: "", photoFileId: "b", photoUniqueId: "ub" });
    append({
      ...base,
      ...petro,
      messageId: 12,
      ts: ts + 1000,
      text: "краса",
      // Відповідь на друге фото альбому, а не на лідера.
      replyTo: { messageId: 11, authorId: 5, authorName: "Оля" },
    });
    append({
      ...base,
      ...petro,
      messageId: 13,
      ts: ts + 2000,
      text: "згоден",
      replyTo: { messageId: 3, authorId: 7, authorName: "Іван" },
    });

    const out = renderThreadedTranscript(
      getRecentMessages(db, 1, 100),
      (id) => (id === "ua" ? "пляж" : null),
      (id) => (id === 5 ? "olya_k" : null),
    );
    expect(out.split("\n").slice(1)).toEqual([
      "[12:00] 1 Оля (@olya_k): [фото: пляж] море",
      "2 ↪ 1 Петро: краса",
      "3 ↪ Іван Петро: згоден",
    ]);
    db.close();
  });
});
