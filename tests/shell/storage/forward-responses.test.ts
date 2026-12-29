import type Database from "better-sqlite3";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeForwardResponseStore } from "../../../src/shell/storage/forward-responses.js";
import { openTestDb } from "../../helpers/db.js";

const log = pino({ level: "silent" });

describe("forwardResponseStore", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = openTestDb();
  });

  afterEach(() => {
    db.close();
  });

  it("seeds the three entries moved 1-в-1 from code as shared", () => {
    const store = makeForwardResponseStore(db, log);
    const { global: all, chat } = store.forChat(-100);
    expect(chat.size).toBe(0);
    expect(all.size).toBe(3);
    // toStrictEqual: у перенесених рядків title немає, ключа не буде.
    expect(all.get(-1001049320233)).toStrictEqual({
      channelId: -1001049320233,
      type: "gif",
      fileId: "CgACAgIAAxkBAAMyZhvcglG35KbZrvNN8k70TELlRfoAAuQtAAJQ3LlJOsR-fNtFEyU0BA",
    });
    expect(all.get(-1001360737249)).toStrictEqual({
      channelId: -1001360737249,
      type: "sticker",
      fileId: "CAACAgIAAxkBAANPZhwqWMsNeI3blUQrTDxXWxGj-TEAAtVAAAJlqAhLXy-cMxg3dys0BA",
    });
    expect(all.get(-1001536630827)).toStrictEqual({
      channelId: -1001536630827,
      type: "sticker",
      fileId: "CAACAgIAAxkBAANUZhwsDlXK63Vp3pbvT7PZfNh1QVIAApBGAAKP5ghI6Q_53Kwo-Ug0BA",
    });
  });

  it("persists a new entry for the next store on the same db", () => {
    const store = makeForwardResponseStore(db, log);
    store.set(null, { channelId: -5, type: "gif", fileId: "A", title: "Канал" }, 300);
    const reopened = makeForwardResponseStore(db, log);
    expect(reopened.forChat(-100).global.get(-5)).toStrictEqual({
      channelId: -5,
      type: "gif",
      fileId: "A",
      title: "Канал",
    });
  });

  it("replaces an existing channel without growing the map", () => {
    const store = makeForwardResponseStore(db, log);
    store.set(null, { channelId: -5, type: "gif", fileId: "A", title: "Канал" });
    store.set(null, { channelId: -5, type: "sticker", fileId: "B", title: "Інший" });
    expect(store.forChat(-100).global.size).toBe(4);
    expect(store.forChat(-100).global.get(-5)).toStrictEqual({
      channelId: -5,
      type: "sticker",
      fileId: "B",
      title: "Інший",
    });
  });

  it("removes an entry for good", () => {
    const store = makeForwardResponseStore(db, log);
    store.set(null, { channelId: -5, type: "gif", fileId: "A" });
    expect(store.remove(null, -5)).toBe(true);
    expect(store.remove(null, -5)).toBe(false);
    const reopened = makeForwardResponseStore(db, log);
    expect(reopened.forChat(-100).global.has(-5)).toBe(false);
  });

  it("keeps a chat's reactions apart from other chats and the shared ones", () => {
    const store = makeForwardResponseStore(db, log);
    const own = { channelId: -5, type: "gif" as const, fileId: "OWN" };
    const shared = { channelId: -5, type: "gif" as const, fileId: "SHARED" };
    store.set(null, shared, 1);
    store.set(-100, own, 2);
    for (const s of [store, makeForwardResponseStore(db, log)]) {
      expect(s.forChat(-100).chat.get(-5)).toStrictEqual(own);
      expect(s.forChat(-100).global.get(-5)).toStrictEqual(shared);
      expect(s.forChat(-200).chat.size).toBe(0);
    }
    expect(store.remove(-200, -5)).toBe(false);
    expect(store.remove(-100, -5)).toBe(true);
    const reopened = makeForwardResponseStore(db, log);
    expect(reopened.forChat(-100).chat.size).toBe(0);
    expect(reopened.forChat(-100).global.get(-5)).toStrictEqual(shared);
  });
});
