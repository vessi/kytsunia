import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  checkCsrf,
  csrfToken,
  decodeSession,
  encodeSession,
  verifyInitData,
  verifyLoginWidget,
} from "../../../src/shell/web/auth.js";

const TOKEN = "123456:TEST-token";
const NOW = 1_800_000_000_000;
const NOW_SEC = NOW / 1000;

function signInitData(fields: Record<string, string>, token = TOKEN): string {
  const dcs = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  const hash = createHmac("sha256", secret).update(dcs).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

function signWidget(fields: Record<string, string>, token = TOKEN): Record<string, string> {
  const dcs = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join("\n");
  const secret = createHash("sha256").update(token).digest();
  return { ...fields, hash: createHmac("sha256", secret).update(dcs).digest("hex") };
}

const user = JSON.stringify({ id: 42, first_name: "Оля", username: "olya_k" });

describe("verifyInitData", () => {
  it("приймає правильно підписаний свіжий initData", () => {
    const raw = signInitData({ user, auth_date: String(NOW_SEC - 10), query_id: "AAA" });
    expect(verifyInitData(raw, TOKEN, NOW)).toEqual({
      userId: 42,
      firstName: "Оля",
      username: "olya_k",
    });
  });

  it("відкидає підпис іншим токеном", () => {
    const raw = signInitData({ user, auth_date: String(NOW_SEC) }, "999:other");
    expect(verifyInitData(raw, TOKEN, NOW)).toBeNull();
  });

  it("відкидає підмінене поле", () => {
    const raw = signInitData({ user, auth_date: String(NOW_SEC) }).replace("42", "43");
    expect(verifyInitData(raw, TOKEN, NOW)).toBeNull();
  });

  it("відкидає старий initData", () => {
    const raw = signInitData({ user, auth_date: String(NOW_SEC - 3601) });
    expect(verifyInitData(raw, TOKEN, NOW)).toBeNull();
  });

  it("відкидає без user або без hash", () => {
    expect(verifyInitData(signInitData({ auth_date: String(NOW_SEC) }), TOKEN, NOW)).toBeNull();
    expect(verifyInitData(`user=${encodeURIComponent(user)}`, TOKEN, NOW)).toBeNull();
  });
});

describe("verifyLoginWidget", () => {
  it("приймає правильний підпис", () => {
    const q = signWidget({ id: "42", first_name: "Оля", auth_date: String(NOW_SEC) });
    expect(verifyLoginWidget(q, TOKEN, NOW)?.userId).toBe(42);
  });

  it("ігнорує сторонні параметри в query, але не пропускає підміну", () => {
    const q = signWidget({ id: "42", auth_date: String(NOW_SEC) });
    expect(verifyLoginWidget({ ...q, utm: "x" }, TOKEN, NOW)?.userId).toBe(42);
    expect(verifyLoginWidget({ ...q, id: "1" }, TOKEN, NOW)).toBeNull();
  });

  it("не плутає з алгоритмом Mini App", () => {
    const fields = { id: "42", auth_date: String(NOW_SEC) };
    const asWebApp = new URLSearchParams(signInitData(fields));
    expect(verifyLoginWidget(Object.fromEntries(asWebApp), TOKEN, NOW)).toBeNull();
  });
});

describe("сесія і CSRF", () => {
  const secret = "s".repeat(32);

  it("кодує і декодує, поки не прострочена", () => {
    const v = encodeSession({ userId: 7, expiresAt: NOW + 1000 }, secret);
    expect(decodeSession(v, secret, NOW)).toEqual({ userId: 7, expiresAt: NOW + 1000 });
    expect(decodeSession(v, secret, NOW + 1000)).toBeNull();
  });

  it("відкидає чужий секрет і підмінений payload", () => {
    const v = encodeSession({ userId: 7, expiresAt: NOW + 1000 }, secret);
    expect(decodeSession(v, "x".repeat(32), NOW)).toBeNull();
    const forged = `${Buffer.from(JSON.stringify({ u: 1, e: NOW + 1000 })).toString("base64url")}.${v.split(".")[1]}`;
    expect(decodeSession(forged, secret, NOW)).toBeNull();
    expect(decodeSession("garbage", secret, NOW)).toBeNull();
  });

  it("CSRF-токен привʼязаний до сесії", () => {
    const s = { userId: 7, expiresAt: NOW + 1000 };
    const t = csrfToken(s, secret);
    expect(checkCsrf(s, secret, t)).toBe(true);
    expect(checkCsrf({ ...s, userId: 8 }, secret, t)).toBe(false);
    expect(checkCsrf(s, secret, undefined)).toBe(false);
  });
});
