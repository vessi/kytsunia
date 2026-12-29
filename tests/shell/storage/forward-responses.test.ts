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

  it("seeds the three entries moved 1-в-1 from code", () => {
    const store = makeForwardResponseStore(db, log);
    const all = store.all();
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
    store.set({ channelId: -5, type: "gif", fileId: "A", title: "Канал" }, 300);
    const reopened = makeForwardResponseStore(db, log);
    expect(reopened.all().get(-5)).toStrictEqual({
      channelId: -5,
      type: "gif",
      fileId: "A",
      title: "Канал",
    });
  });

  it("replaces an existing channel without growing the map", () => {
    const store = makeForwardResponseStore(db, log);
    store.set({ channelId: -5, type: "gif", fileId: "A", title: "Канал" });
    store.set({ channelId: -5, type: "sticker", fileId: "B", title: "Інший" });
    expect(store.all().size).toBe(4);
    expect(store.all().get(-5)).toStrictEqual({
      channelId: -5,
      type: "sticker",
      fileId: "B",
      title: "Інший",
    });
  });

  it("removes an entry for good", () => {
    const store = makeForwardResponseStore(db, log);
    store.set({ channelId: -5, type: "gif", fileId: "A" });
    expect(store.remove(-5)).toBe(true);
    expect(store.remove(-5)).toBe(false);
    const reopened = makeForwardResponseStore(db, log);
    expect(reopened.all().has(-5)).toBe(false);
  });
});
