import { describe, expect, it } from "vitest";
import { profileStatus } from "../../../src/shell/web/profile-status.js";

const profile = {
  userId: 1,
  chatId: -1,
  displayName: "Оля",
  profile: "любить котів",
  messageCount: 40,
  lastMessageTs: 1,
  generatedAt: 2,
  manualNotes: null,
};

describe("profileStatus", () => {
  const base = { optedOut: false, profile: null, recentTextCount: 0, threshold: 30, days: 30 };

  it("opt-out важливіший за наявний профіль", () => {
    expect(profileStatus({ ...base, optedOut: true, profile }).kind).toBe("opted_out");
  });
  it("профіль є", () => {
    expect(profileStatus({ ...base, profile }).kind).toBe("profile");
  });
  it("замало повідомлень", () => {
    expect(profileStatus({ ...base, recentTextCount: 29 })).toEqual({
      kind: "below_threshold",
      count: 29,
      threshold: 30,
      days: 30,
    });
  });
  it("вистачає, але ще не згенерований", () => {
    expect(profileStatus({ ...base, recentTextCount: 30 }).kind).toBe("not_generated");
  });
});
