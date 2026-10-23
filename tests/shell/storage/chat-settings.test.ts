import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeChatSettingsStore } from "../../../src/shell/storage/chat-settings.js";
import { openTestDb } from "../../helpers/db.js";

describe("chatSettingsStore", () => {
  let db: Database.Database;
  let store: ReturnType<typeof makeChatSettingsStore>;

  beforeEach(() => {
    db = openTestDb();
    store = makeChatSettingsStore(db);
  });

  afterEach(() => {
    db.close();
  });

  it("has no override by default", () => {
    expect(store.getModel(1)).toBeNull();
  });

  it("sets, overwrites and scopes the model per chat", () => {
    store.setModel(1, "claude-opus-5", 7);
    store.setModel(2, "claude-haiku-4-5");
    expect(store.getModel(1)).toBe("claude-opus-5");
    expect(store.getModel(2)).toBe("claude-haiku-4-5");

    store.setModel(1, "claude-sonnet-5");
    expect(store.getModel(1)).toBe("claude-sonnet-5");
    expect(store.getModel(2)).toBe("claude-haiku-4-5");
  });

  it("keeps persona and model independent", () => {
    store.setModel(1, "claude-opus-5");
    store.setPersona(1, "Ти сумна сова.", 7);
    expect(store.getPersona(1)).toBe("Ти сумна сова.");
    expect(store.getModel(1)).toBe("claude-opus-5");

    expect(store.clearModel(1)).toBe(true);
    expect(store.getPersona(1)).toBe("Ти сумна сова.");
    expect(store.clearPersona(1)).toBe(true);
    expect(store.clearPersona(1)).toBe(false);
    expect(store.getPersona(1)).toBeNull();
    expect(store.getPersona(2)).toBeNull();
  });

  it("stores the digest message ceiling independently of the rest", () => {
    store.setModel(1, "claude-opus-5");
    store.setDigestMaxCount(1, 200, 7);
    expect(store.getDigestMaxCount(1)).toBe(200);
    expect(store.getDigestMaxCount(2)).toBeNull();
    expect(store.getModel(1)).toBe("claude-opus-5");
    store.setDigestMaxCount(1, 50);
    expect(store.getDigestMaxCount(1)).toBe(50);
    expect(store.clearDigestMaxCount(1)).toBe(true);
    expect(store.clearDigestMaxCount(1)).toBe(false);
    expect(store.getDigestMaxCount(1)).toBeNull();
    expect(store.getModel(1)).toBe("claude-opus-5");
  });

  it("keeps the digest model separate from the reply model", () => {
    store.setModel(1, "claude-opus-5");
    expect(store.getDigestModel(1)).toBeNull();
    store.setDigestModel(1, "claude-haiku-4-5", 7);
    expect(store.getDigestModel(1)).toBe("claude-haiku-4-5");
    expect(store.getModel(1)).toBe("claude-opus-5");
    expect(store.clearModel(1)).toBe(true);
    expect(store.getDigestModel(1)).toBe("claude-haiku-4-5");
    expect(store.clearDigestModel(1)).toBe(true);
    expect(store.clearDigestModel(1)).toBe(false);
    expect(store.getDigestModel(2)).toBeNull();
  });

  it("stores the chime chance, zero by default", () => {
    expect(store.getChimeChance(1)).toBe(0);
    store.setChimeChance(1, 0.05, 7);
    expect(store.getChimeChance(1)).toBe(0.05);
    store.setChimeChance(1, 0);
    expect(store.getChimeChance(1)).toBe(0);
    expect(store.getModel(1)).toBeNull();
  });

  it("stores the mention chance, null by default", () => {
    expect(store.getMentionChance(1)).toBeNull();
    store.setMentionChance(1, 0.3, 7);
    expect(store.getMentionChance(1)).toBe(0.3);
    expect(store.getChimeChance(1)).toBe(0);
    expect(store.clearMentionChance(1)).toBe(true);
    expect(store.clearMentionChance(1)).toBe(false);
    expect(store.getMentionChance(1)).toBeNull();
  });

  it("stores the evolution step independently of the rest", () => {
    expect(store.getEvolveEvery(1)).toBeNull();
    store.setEvolveEvery(1, 200, 7);
    expect(store.getEvolveEvery(1)).toBe(200);
    expect(store.getModel(1)).toBeNull();
    store.setModel(1, "claude-opus-5");
    expect(store.getEvolveEvery(1)).toBe(200);
    expect(store.clearEvolveEvery(1)).toBe(true);
    expect(store.clearEvolveEvery(1)).toBe(false);
    expect(store.getEvolveEvery(1)).toBeNull();
    expect(store.getModel(1)).toBe("claude-opus-5");
  });

  it("clears and reports whether there was an override", () => {
    store.setModel(1, "claude-opus-5");
    expect(store.clearModel(1)).toBe(true);
    expect(store.clearModel(1)).toBe(false);
    expect(store.getModel(1)).toBeNull();
  });
});
