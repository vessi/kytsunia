import { createHmac } from "node:crypto";
import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeAbuseStore } from "../../../src/shell/storage/abuse.js";
import { makeAdaptationStore } from "../../../src/shell/storage/chat-adaptations.js";
import { makeChatSettingsStore } from "../../../src/shell/storage/chat-settings.js";
import { makeIgnoredUsersStore } from "../../../src/shell/storage/ignored.js";
import { makeInstructionStore } from "../../../src/shell/storage/instructions.js";
import { makeLlmCallStore } from "../../../src/shell/storage/llm-calls.js";
import { makeOptOutsStore } from "../../../src/shell/storage/opt-outs.js";
import { makeRegularsStore } from "../../../src/shell/storage/regulars.js";
import type { Access } from "../../../src/shell/web/access.js";
import { csrfToken, encodeSession, SESSION_COOKIE } from "../../../src/shell/web/auth.js";
import { makeWebQueries } from "../../../src/shell/web/queries.js";
import { createWebApp } from "../../../src/shell/web/server.js";
import { openTestDb } from "../../helpers/db.js";

const TOKEN = "123456:TEST-token";
const SECRET = "s".repeat(32);
const NOW = Date.now();
const BOT = 123456;
const ADMIN = 1;
const OLYA = 42; // учасниця чату A
const PETRO = 43; // адмін чату A
const STRANGER = 44; // писав у A, але вже вийшов
const CHAT_A = -100;
const CHAT_B = -200;

const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never;

function seed(db: Database.Database) {
  const chat = db.prepare("INSERT INTO chats (chat_id, title, joined_at) VALUES (?, ?, ?)");
  chat.run(CHAT_A, "Котячий <чат>", NOW - 86_400_000);
  chat.run(CHAT_B, "Інший чат", NOW - 86_400_000);
  const msg = db.prepare(
    "INSERT INTO messages (chat_id, msg_id, ts, sender_id, sender_name, text, kind) VALUES (?, ?, ?, ?, ?, ?, 'text')",
  );
  let id = 1;
  for (let i = 0; i < 35; i++) msg.run(CHAT_A, id++, NOW - 1000 * i, OLYA, "Оля", `привіт ${i}`);
  for (let i = 0; i < 5; i++) msg.run(CHAT_A, id++, NOW - 1000 * i, PETRO, "Петро", "ок");
  msg.run(CHAT_A, id++, NOW, STRANGER, "Чужий", "бувай");
  msg.run(CHAT_B, id++, NOW, PETRO, "Петро", "тут теж");
  const user = db.prepare(
    "INSERT INTO users (user_id, username, first_name, updated_at) VALUES (?, ?, ?, ?)",
  );
  user.run(OLYA, "olya_k", "Оля", NOW);
  user.run(PETRO, null, "Петро", NOW);
  db.prepare(
    "INSERT INTO regulars (user_id, chat_id, display_name, profile, message_count, last_message_ts, generated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(OLYA, CHAT_A, "Оля", "Любить котів <b>і</b> каву", 35, NOW, NOW - 3600_000);
  db.prepare(
    "INSERT INTO llm_calls (ts, chat_id, user_id, model, status, cost_usd, weight, input_tokens, cache_read_tokens, cache_write_tokens) VALUES (?, ?, ?, 'claude-sonnet-5', 'ok', 0.01, 1, 100, 900, 0)",
  ).run(NOW, CHAT_A, OLYA);
}

function makeApp(db: Database.Database) {
  const members = new Set([`${CHAT_A}:${OLYA}`, `${CHAT_A}:${PETRO}`, `${CHAT_B}:${PETRO}`]);
  const chatAdmins = new Set([`${CHAT_A}:${PETRO}`]);
  const access: Access = {
    isBotAdmin: (u) => u === ADMIN,
    isMember: async (c, u) => members.has(`${c}:${u}`),
    isChatAdmin: async (c, u) => chatAdmins.has(`${c}:${u}`),
    canManageChat: async (c, u) => u === ADMIN || chatAdmins.has(`${c}:${u}`),
  };
  return createWebApp({
    botToken: TOKEN,
    sessionSecret: SECRET,
    botUsername: "kytsunia_bot",
    botUserId: BOT,
    publicUrl: "https://k.example.com",
    access,
    queries: makeWebQueries(db),
    regulars: makeRegularsStore(db),
    optOuts: makeOptOutsStore(db),
    ignored: makeIgnoredUsersStore(db),
    abuse: makeAbuseStore(db),
    chatSettings: makeChatSettingsStore(db),
    instructions: makeInstructionStore(db),
    adaptations: makeAdaptationStore(db),
    llmCalls: makeLlmCallStore(db),
    settings: {
      profileThreshold: 30,
      profileDays: 30,
      defaultModel: "claude-sonnet-5",
      defaultDigestModel: "claude-sonnet-5",
      defaultDigestMaxCount: 500,
      defaultDailyLimit: 15,
      globalDailyCap: 150,
    },
    log,
    now: () => NOW,
  });
}

function sessionFor(userId: number) {
  const s = { userId, expiresAt: NOW + 3600_000 };
  return { cookie: `${SESSION_COOKIE}=${encodeSession(s, SECRET)}`, csrf: csrfToken(s, SECRET) };
}

function signInitData(fields: Record<string, string>): string {
  const dcs = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(TOKEN).digest();
  const hash = createHmac("sha256", secret).update(dcs).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

describe("веб: вхід", () => {
  let db: Database.Database;
  let app: ReturnType<typeof makeApp>;
  beforeEach(() => {
    db = openTestDb();
    seed(db);
    app = makeApp(db);
  });

  it("без сесії головна показує вхід, а /me веде на головну", async () => {
    const home = await app.request("/");
    expect(home.status).toBe(200);
    const body = await home.text();
    expect(body).toContain('data-telegram-login="kytsunia_bot"');
    expect(body).toContain("https://k.example.com/auth/widget");
    expect(home.headers.get("content-security-policy")).toContain("frame-ancestors");
    const me = await app.request("/me");
    expect(me.status).toBe(302);
    expect(me.headers.get("location")).toBe("/");
  });

  it("Mini App: правильний initData дає cookie-сесію", async () => {
    const initData = signInitData({
      user: JSON.stringify({ id: OLYA, first_name: "Оля" }),
      auth_date: String(Math.floor(NOW / 1000)),
    });
    const res = await app.request("/auth/webapp", {
      method: "POST",
      body: new URLSearchParams({ initData }),
    });
    expect(res.status).toBe(204);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=None/i);
  });

  it("Mini App: підроблений initData — 401", async () => {
    const res = await app.request("/auth/webapp", {
      method: "POST",
      body: new URLSearchParams({ initData: "user=%7B%22id%22%3A1%7D&hash=00" }),
    });
    expect(res.status).toBe(401);
  });
});

describe("веб: Моя Кицюня", () => {
  let db: Database.Database;
  let app: ReturnType<typeof makeApp>;
  beforeEach(() => {
    db = openTestDb();
    seed(db);
    app = makeApp(db);
  });

  it("показує лише свої чати і свій профіль, з екрануванням", async () => {
    const { cookie } = sessionFor(OLYA);
    const body = await (await app.request("/me", { headers: { cookie } })).text();
    expect(body).toContain("Котячий &lt;чат&gt;");
    expect(body).not.toContain("Інший чат");
    expect(body).toContain("Любить котів &lt;b&gt;і&lt;/b&gt; каву");
    expect(body).not.toContain("Адмінка");
  });

  it("причина відсутності профілю: замало повідомлень", async () => {
    const { cookie } = sessionFor(PETRO);
    const body = await (await app.request("/me", { headers: { cookie } })).text();
    expect(body).toContain("у тебе 5 повідомлень, а треба 30");
    expect(body).toContain("Адмінка");
  });

  it("хто вийшов із чату, не бачить його", async () => {
    const { cookie } = sessionFor(STRANGER);
    const body = await (await app.request("/me", { headers: { cookie } })).text();
    expect(body).not.toContain("Котячий");
    expect(body).toContain("Не бачу спільних чатів");
  });

  it("opt-out стирає профілі і вимагає CSRF", async () => {
    const { cookie, csrf } = sessionFor(OLYA);
    const bad = await app.request("/me/opt-out", {
      method: "POST",
      headers: { cookie },
      body: new URLSearchParams({ csrf: "nope" }),
    });
    expect(bad.status).toBe(403);
    expect(makeRegularsStore(db).get(OLYA, CHAT_A)).not.toBeNull();

    const ok = await app.request("/me/opt-out", {
      method: "POST",
      headers: { cookie },
      body: new URLSearchParams({ csrf }),
    });
    expect(ok.status).toBe(303);
    expect(makeOptOutsStore(db).isOptedOut(OLYA)).toBe(true);
    expect(makeRegularsStore(db).get(OLYA, CHAT_A)).toBeNull();

    const back = await app.request("/me/opt-in", {
      method: "POST",
      headers: { cookie },
      body: new URLSearchParams({ csrf }),
    });
    expect(back.status).toBe(303);
    expect(makeOptOutsStore(db).isOptedOut(OLYA)).toBe(false);
  });
});

describe("веб: адмінка", () => {
  let db: Database.Database;
  let app: ReturnType<typeof makeApp>;
  beforeEach(() => {
    db = openTestDb();
    seed(db);
    app = makeApp(db);
  });

  const get = (path: string, userId: number) =>
    app.request(path, { headers: { cookie: sessionFor(userId).cookie } });

  it("звичайний учасник не бачить адмінки", async () => {
    expect((await get("/admin", OLYA)).status).toBe(404);
    expect((await get(`/admin/chats/${CHAT_A}`, OLYA)).status).toBe(404);
    expect((await get("/admin/people", OLYA)).status).toBe(404);
  });

  it("адмін чату бачить свій чат з профілями, але не чужий і не людей", async () => {
    const home = await (await get("/admin", PETRO)).text();
    expect(home).toContain(`/admin/chats/${CHAT_A}`);
    expect(home).not.toContain(`/admin/chats/${CHAT_B}`);
    const chat = await (await get(`/admin/chats/${CHAT_A}`, PETRO)).text();
    expect(chat).toContain("Любить котів");
    expect(chat).toContain("Замало повідомлень: 5 з 30");
    expect(chat).not.toContain("Спеціальні інструкції");
    expect((await get(`/admin/chats/${CHAT_B}`, PETRO)).status).toBe(404);
    expect((await get(`/admin/people/${OLYA}`, PETRO)).status).toBe(404);
    expect((await get("/admin/moderation", PETRO)).status).toBe(404);
  });

  it("адмін бота бачить огляд, чати, людей і модерацію", async () => {
    const overview = await (await get("/admin", ADMIN)).text();
    expect(overview).toContain("Огляд за 14 днів");
    expect(overview).toContain("claude-sonnet-5");
    const chats = await (await get("/admin/chats", ADMIN)).text();
    expect(chats).toContain("Інший чат");
    const chat = await (await get(`/admin/chats/${CHAT_A}`, ADMIN)).text();
    expect(chat).toContain("Спеціальні інструкції");
    const search = await (await get("/admin/people?q=olya", ADMIN)).text();
    expect(search).toContain(`/admin/people/${OLYA}`);
    const person = await (await get(`/admin/people/${OLYA}`, ADMIN)).text();
    expect(person).toContain("Любить котів");
    expect(person).toContain("1 з 15");
    expect((await get("/admin/moderation", ADMIN)).status).toBe(200);
  });

  it("невідомий чат — 404", async () => {
    expect((await get("/admin/chats/-999", ADMIN)).status).toBe(404);
    expect((await get("/admin/chats/abc", ADMIN)).status).toBe(404);
  });
});
