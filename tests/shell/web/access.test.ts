import { describe, expect, it, vi } from "vitest";
import { makeAccess } from "../../../src/shell/web/access.js";

const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never;

function setup(status: string, extra: Record<string, unknown> = {}) {
  const getChatMember = vi.fn(async () => ({ status, ...extra }));
  const chatAdmins = {
    get: vi.fn(async () => ({ admins: new Set([5]), moderators: new Set<number>() })),
  };
  let t = 0;
  const access = makeAccess({
    adminUserId: 1,
    chatAdmins,
    api: { getChatMember } as never,
    log,
    now: () => t,
  });
  return { access, getChatMember, advance: (ms: number) => (t += ms) };
}

describe("makeAccess", () => {
  it("адмін бота — лише ADMIN_USER_ID", () => {
    const { access } = setup("member");
    expect(access.isBotAdmin(1)).toBe(true);
    expect(access.isBotAdmin(2)).toBe(false);
  });

  it("членство: member так, left ні, restricted залежить від is_member", async () => {
    expect(await setup("member").access.isMember(-1, 2)).toBe(true);
    expect(await setup("left").access.isMember(-1, 2)).toBe(false);
    expect(await setup("kicked").access.isMember(-1, 2)).toBe(false);
    expect(await setup("restricted", { is_member: true }).access.isMember(-1, 2)).toBe(true);
    expect(await setup("restricted", { is_member: false }).access.isMember(-1, 2)).toBe(false);
  });

  it("кешує членство на 10 хвилин", async () => {
    const { access, getChatMember, advance } = setup("member");
    await access.isMember(-1, 2);
    await access.isMember(-1, 2);
    expect(getChatMember).toHaveBeenCalledTimes(1);
    advance(10 * 60_000);
    await access.isMember(-1, 2);
    expect(getChatMember).toHaveBeenCalledTimes(2);
  });

  it("помилка Telegram — не учасник", async () => {
    const access = makeAccess({
      adminUserId: 1,
      chatAdmins: { get: async () => ({ admins: new Set(), moderators: new Set() }) },
      api: {
        getChatMember: async () => {
          throw new Error("chat not found");
        },
      } as never,
      log,
    });
    expect(await access.isMember(-1, 2)).toBe(false);
  });

  it("керувати чатом може адмін бота або адмін цього чату", async () => {
    const { access } = setup("member");
    expect(await access.canManageChat(-1, 1)).toBe(true);
    expect(await access.canManageChat(-1, 5)).toBe(true);
    expect(await access.canManageChat(-1, 2)).toBe(false);
  });
});
