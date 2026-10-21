import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type AdaptationStore,
  makeAdaptationStore,
  type NewAdaptation,
} from "../../../src/shell/storage/chat-adaptations.js";
import { openTestDb } from "../../helpers/db.js";

function entry(overrides: Partial<NewAdaptation> = {}): NewAdaptation {
  return {
    chatId: -1,
    ts: 1_000,
    text: "Тут я коротка.",
    note: "Буду коротшою.",
    fromMsgId: 1,
    toMsgId: 50,
    toTs: 900,
    count: 50,
    trigger: "manual",
    model: "claude-sonnet-5",
    costUsd: 0.01,
    ...overrides,
  };
}

describe("adaptationStore", () => {
  let db: Database.Database;
  let store: AdaptationStore;

  beforeEach(() => {
    db = openTestDb();
    store = makeAdaptationStore(db);
  });

  afterEach(() => {
    db.close();
  });

  it("has no layer by default", () => {
    expect(store.latest(-1)).toBeNull();
    expect(store.list(-1)).toEqual([]);
  });

  it("numbers versions per chat and returns the latest", () => {
    expect(store.insert(entry())).toBe(1);
    expect(store.insert(entry({ text: "v2", toMsgId: 120, toTs: 1_900 }))).toBe(2);
    expect(store.insert(entry({ chatId: -2 }))).toBe(1);
    const latest = store.latest(-1);
    expect(latest).toMatchObject({ chatId: -1, version: 2, text: "v2", toMsgId: 120, toTs: 1_900 });
    expect(store.list(-1).map((a) => a.version)).toEqual([1, 2]);
    expect(store.latest(-2)?.version).toBe(1);
  });

  it("drops the latest version on rollback and reports what is left", () => {
    store.insert(entry());
    store.insert(entry({ text: "v2" }));
    expect(store.dropLatest(-1)).toEqual({ dropped: 2, current: 1 });
    expect(store.latest(-1)?.text).toBe("Тут я коротка.");
    expect(store.dropLatest(-1)).toEqual({ dropped: 1, current: null });
    expect(store.dropLatest(-1)).toBeNull();
  });

  it("reuses the version number after a rollback", () => {
    store.insert(entry());
    store.insert(entry());
    store.dropLatest(-1);
    expect(store.insert(entry())).toBe(2);
  });

  it("drops everything for one chat only", () => {
    store.insert(entry());
    store.insert(entry());
    store.insert(entry({ chatId: -2 }));
    expect(store.dropAll(-1)).toBe(2);
    expect(store.dropAll(-1)).toBe(0);
    expect(store.latest(-1)).toBeNull();
    expect(store.latest(-2)?.version).toBe(1);
  });
});
