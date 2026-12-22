import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/**
 * Вхід у веб через Telegram: Mini App віддає сторінці `initData`, Login Widget
 * повертає поля в query. Обидва підписані токеном бота, тож своєї бази
 * користувачів і паролів не треба. Після перевірки — власна cookie-сесія,
 * підписана окремим секретом.
 */

export type TelegramUser = {
  userId: number;
  firstName: string | null;
  username: string | null;
};

// Telegram радить не вірити старим даним: перехоплений initData не має
// відкривати сесію через тиждень.
export const DEFAULT_AUTH_MAX_AGE_SEC = 3600;

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || !/^[0-9a-f]+$/i.test(a)) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

function dataCheckString(fields: Map<string, string>): string {
  return [...fields.entries()]
    .filter(([k]) => k !== "hash")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}

function freshEnough(authDate: string | undefined, nowSec: number, maxAgeSec: number): boolean {
  const ts = Number(authDate);
  if (!Number.isInteger(ts) || ts <= 0) return false;
  // Невеликий допуск на розбіжність годинників у майбутнє.
  return nowSec - ts <= maxAgeSec && ts - nowSec <= 60;
}

/** Перевірка `initData` з Telegram Mini App (WebApp). */
export function verifyInitData(
  initData: string,
  botToken: string,
  nowMs: number,
  maxAgeSec = DEFAULT_AUTH_MAX_AGE_SEC,
): TelegramUser | null {
  const params = new URLSearchParams(initData);
  const fields = new Map<string, string>();
  for (const [k, v] of params) fields.set(k, v);
  const hash = fields.get("hash");
  if (!hash) return null;
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const expected = createHmac("sha256", secret).update(dataCheckString(fields)).digest("hex");
  if (!safeEqualHex(hash, expected)) return null;
  if (!freshEnough(fields.get("auth_date"), Math.floor(nowMs / 1000), maxAgeSec)) return null;
  const rawUser = fields.get("user");
  if (!rawUser) return null;
  try {
    const u = JSON.parse(rawUser) as { id?: unknown; first_name?: unknown; username?: unknown };
    if (typeof u.id !== "number" || !Number.isSafeInteger(u.id) || u.id <= 0) return null;
    return {
      userId: u.id,
      firstName: typeof u.first_name === "string" ? u.first_name : null,
      username: typeof u.username === "string" ? u.username : null,
    };
  } catch {
    return null;
  }
}

/** Перевірка полів Telegram Login Widget (вхід зі звичайного браузера). */
export function verifyLoginWidget(
  query: Record<string, string | undefined>,
  botToken: string,
  nowMs: number,
  maxAgeSec = DEFAULT_AUTH_MAX_AGE_SEC,
): TelegramUser | null {
  const allowed = ["id", "first_name", "last_name", "username", "photo_url", "auth_date", "hash"];
  const fields = new Map<string, string>();
  for (const k of allowed) {
    const v = query[k];
    if (v !== undefined) fields.set(k, v);
  }
  const hash = fields.get("hash");
  if (!hash) return null;
  const secret = createHash("sha256").update(botToken).digest();
  const expected = createHmac("sha256", secret).update(dataCheckString(fields)).digest("hex");
  if (!safeEqualHex(hash, expected)) return null;
  if (!freshEnough(fields.get("auth_date"), Math.floor(nowMs / 1000), maxAgeSec)) return null;
  const id = Number(fields.get("id"));
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return {
    userId: id,
    firstName: fields.get("first_name") ?? null,
    username: fields.get("username") ?? null,
  };
}

// ---- Сесія ----

export const SESSION_COOKIE = "kyts_session";
export const SESSION_TTL_MS = 12 * 3600_000;

export type Session = { userId: number; expiresAt: number };

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString("base64url");
}

function sign(secret: string, data: string): string {
  return createHmac("sha256", secret).update(data).digest("base64url");
}

export function encodeSession(s: Session, secret: string): string {
  const payload = b64url(JSON.stringify({ u: s.userId, e: s.expiresAt }));
  return `${payload}.${sign(secret, `session:${payload}`)}`;
}

export function decodeSession(
  value: string | undefined,
  secret: string,
  nowMs: number,
): Session | null {
  if (!value) return null;
  const dot = value.indexOf(".");
  if (dot <= 0) return null;
  const payload = value.slice(0, dot);
  const mac = Buffer.from(value.slice(dot + 1));
  const expected = Buffer.from(sign(secret, `session:${payload}`));
  if (mac.length !== expected.length || !timingSafeEqual(mac, expected)) return null;
  try {
    const raw = JSON.parse(Buffer.from(payload, "base64url").toString("utf-8")) as {
      u?: unknown;
      e?: unknown;
    };
    if (typeof raw.u !== "number" || typeof raw.e !== "number") return null;
    if (raw.e <= nowMs) return null;
    return { userId: raw.u, expiresAt: raw.e };
  } catch {
    return null;
  }
}

/**
 * CSRF-токен привʼязаний до сесії: кожна зміна (POST) має нести його в полі
 * форми. Cookie — SameSite=None (Telegram Web відкриває Mini App в iframe),
 * тож без токена чужа сторінка могла б відправити форму від імені людини.
 */
export function csrfToken(s: Session, secret: string): string {
  return sign(secret, `csrf:${s.userId}:${s.expiresAt}`);
}

export function checkCsrf(s: Session, secret: string, token: string | undefined): boolean {
  if (!token) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(csrfToken(s, secret));
  return a.length === b.length && timingSafeEqual(a, b);
}
