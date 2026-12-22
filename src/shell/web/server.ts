import { serve } from "@hono/node-server";
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Logger } from "../logger.js";
import type { AbuseStore } from "../storage/abuse.js";
import type { AdaptationStore } from "../storage/chat-adaptations.js";
import type { ChatSettingsStore } from "../storage/chat-settings.js";
import type { IgnoredUsersStore } from "../storage/ignored.js";
import type { InstructionStore } from "../storage/instructions.js";
import type { LlmCallStore } from "../storage/llm-calls.js";
import type { OptOutsStore } from "../storage/opt-outs.js";
import type { RegularsStore } from "../storage/regulars.js";
import type { Access } from "./access.js";
import { APP_JS, STYLE_CSS } from "./assets.js";
import {
  checkCsrf,
  csrfToken,
  decodeSession,
  encodeSession,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  type Session,
  verifyInitData,
  verifyLoginWidget,
} from "./auth.js";
import type { SafeHtml } from "./html.js";
import { profileStatus } from "./profile-status.js";
import type { ChatRow, WebQueries } from "./queries.js";
import {
  adminChat,
  adminChats,
  adminHomeForChatAdmin,
  adminModeration,
  adminOverview,
  adminPeopleSearch,
  adminPerson,
  type ChatPerson,
  loginPage,
  type MyChat,
  mePage,
  messagePage,
  type PageCtx,
  type PersonChat,
} from "./views.js";

export type WebDeps = {
  botToken: string;
  sessionSecret: string;
  botUsername: string | null;
  botUserId: number;
  // Повна адреса /auth/widget для Login Widget; без WEB_PUBLIC_URL — відносна.
  publicUrl: string | null;
  access: Access;
  queries: WebQueries;
  regulars: RegularsStore;
  optOuts: OptOutsStore;
  ignored: IgnoredUsersStore;
  abuse: AbuseStore;
  chatSettings: ChatSettingsStore;
  instructions: InstructionStore;
  adaptations: AdaptationStore;
  llmCalls: Pick<LlmCallStore, "checkUserRate" | "checkGlobalRate">;
  settings: {
    profileThreshold: number;
    profileDays: number;
    defaultModel: string;
    defaultDigestModel: string;
    defaultDigestMaxCount: number;
    defaultDailyLimit: number;
    globalDailyCap: number;
  };
  log: Logger;
  now?: () => number;
};

type Env = { Variables: { session: Session } };

const CSP = [
  "default-src 'self'",
  "script-src 'self' https://telegram.org",
  "frame-src https://oauth.telegram.org",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  // Telegram Web (K/A) відкриває Mini App в iframe.
  "frame-ancestors 'self' https://web.telegram.org",
].join("; ");

export function createWebApp(deps: WebDeps): Hono<Env> {
  const now = deps.now ?? Date.now;
  const app = new Hono<Env>();
  const days = deps.settings.profileDays;

  app.use("*", async (c, next) => {
    await next();
    c.header("Content-Security-Policy", CSP);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Cache-Control", "no-store");
  });

  const page = (c: Context, body: SafeHtml, status: 200 | 403 | 404 = 200) =>
    c.html(body.value, status);

  const ctxFor = async (s: Session): Promise<PageCtx> => {
    const botAdmin = deps.access.isBotAdmin(s.userId);
    return {
      csrf: csrfToken(s, deps.sessionSecret),
      botAdmin,
      adminLink: botAdmin || (await adminChatsOf(s.userId)).length > 0,
    };
  };

  const startSession = (c: Context, userId: number) => {
    const session = { userId, expiresAt: now() + SESSION_TTL_MS };
    setCookie(c, SESSION_COOKIE, encodeSession(session, deps.sessionSecret), {
      httpOnly: true,
      secure: true,
      // None, а не Strict: Telegram Web відкриває Mini App у чужому iframe,
      // і Strict-cookie там не доходила б. Зміни захищені CSRF-токеном.
      sameSite: "None",
      path: "/",
      maxAge: Math.floor(SESSION_TTL_MS / 1000),
    });
    deps.log.info({ userId }, "web: login");
  };

  // Чати, де людина пише разом із ботом і досі є учасником.
  const myChats = async (userId: number): Promise<ChatRow[]> => {
    const out: ChatRow[] = [];
    for (const chat of deps.queries.activeGroupChats()) {
      const known =
        deps.queries.hasWritten(chat.chatId, userId) ||
        deps.regulars.get(userId, chat.chatId) !== null;
      if (known && (await deps.access.isMember(chat.chatId, userId))) out.push(chat);
    }
    return out;
  };

  // Чати, де людина адмін. Кандидати — ті, де вона писала: інакше довелося б
  // питати getChatAdministrators для кожного чату на кожен запит.
  const adminChatsOf = async (userId: number): Promise<ChatRow[]> => {
    const out: ChatRow[] = [];
    for (const chat of deps.queries.activeGroupChats()) {
      if (!deps.queries.hasWritten(chat.chatId, userId)) continue;
      if (await deps.access.isChatAdmin(chat.chatId, userId)) out.push(chat);
    }
    return out;
  };

  const statusFor = (chatId: number, userId: number, optedOut: boolean) =>
    profileStatus({
      optedOut,
      profile: deps.regulars.get(userId, chatId),
      recentTextCount: deps.queries.textCount(chatId, userId, now() - days * 86_400_000),
      threshold: deps.settings.profileThreshold,
      days,
    });

  // ---- Статика й вхід ----

  app.get("/static/style.css", (c) => {
    c.header("Content-Type", "text/css; charset=utf-8");
    return c.body(STYLE_CSS);
  });
  app.get("/static/app.js", (c) => {
    c.header("Content-Type", "text/javascript; charset=utf-8");
    return c.body(APP_JS);
  });
  app.get("/healthz", (c) => c.text("ok"));

  app.get("/", (c) => {
    const s = decodeSession(getCookie(c, SESSION_COOKIE), deps.sessionSecret, now());
    if (s) return c.redirect("/me");
    const widgetAuthUrl = deps.publicUrl
      ? `${deps.publicUrl.replace(/\/$/, "")}/auth/widget`
      : "/auth/widget";
    return page(c, loginPage({ botUsername: deps.botUsername, widgetAuthUrl }));
  });

  app.post("/auth/webapp", async (c) => {
    const body = await c.req.parseBody();
    const initData = typeof body.initData === "string" ? body.initData : "";
    const user = verifyInitData(initData, deps.botToken, now());
    if (!user) {
      deps.log.warn("web: bad initData");
      return c.text("unauthorized", 401);
    }
    startSession(c, user.userId);
    return c.body(null, 204);
  });

  app.get("/auth/widget", (c) => {
    const user = verifyLoginWidget(c.req.query(), deps.botToken, now());
    if (!user) {
      deps.log.warn("web: bad login widget data");
      return page(c, messagePage("Не вдалося увійти", "Спробуй ще раз з головної сторінки."), 403);
    }
    startSession(c, user.userId);
    return c.redirect("/me");
  });

  // ---- Далі все лише із сесією ----

  const requireSession = async (c: Context<Env>, next: () => Promise<void>) => {
    const s = decodeSession(getCookie(c, SESSION_COOKIE), deps.sessionSecret, now());
    if (!s) {
      if (c.req.method === "GET") return c.redirect("/");
      return c.text("unauthorized", 401);
    }
    if (c.req.method === "POST") {
      const body = await c.req.parseBody();
      const token = typeof body.csrf === "string" ? body.csrf : undefined;
      if (!checkCsrf(s, deps.sessionSecret, token)) return c.text("bad csrf", 403);
    }
    c.set("session", s);
    await next();
  };
  app.use("/me", requireSession);
  app.use("/me/*", requireSession);
  app.use("/admin", requireSession);
  app.use("/admin/*", requireSession);
  app.use("/logout", requireSession);

  app.post("/logout", (c) => {
    deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true, sameSite: "None" });
    return c.redirect("/");
  });

  // ---- «Моя Кицюня» ----

  app.get("/me", async (c) => {
    const s = c.get("session");
    const uid = s.userId;
    const optedOut = deps.optOuts.isOptedOut(uid);
    const chats: MyChat[] = (await myChats(uid)).map((chat) => ({
      chat,
      status: statusFor(chat.chatId, uid, optedOut),
      chatIgnored: deps.ignored.listInChat(chat.chatId).some((u) => u.userId === uid),
    }));
    const ban = deps.abuse.activeBan(uid, now());
    return page(
      c,
      mePage(
        {
          me: deps.queries.user(uid),
          userId: uid,
          optedOut,
          globallyIgnored: deps.ignored.isGloballyIgnored(uid),
          banUntil: ban ? ban.until : undefined,
          chats,
        },
        await ctxFor(s),
      ),
    );
  });

  // Той самий ефект, що «Кицюня, забудь мене» / «запамʼятай мене».
  app.post("/me/opt-out", (c) => {
    const uid = c.get("session").userId;
    if (!deps.optOuts.isOptedOut(uid)) {
      deps.optOuts.optOut(uid, "web");
      const removed = deps.regulars.removeAllForUser(uid);
      deps.log.info({ userId: uid, removed }, "web: opt-out");
    }
    return c.redirect("/me", 303);
  });

  app.post("/me/opt-in", (c) => {
    const uid = c.get("session").userId;
    if (deps.optOuts.optIn(uid)) deps.log.info({ userId: uid }, "web: opt-in");
    return c.redirect("/me", 303);
  });

  // ---- Адмінка ----

  const forbidden = async (c: Context<Env>) =>
    page(
      c,
      messagePage("Немає доступу", "Ця сторінка не для тебе.", await ctxFor(c.get("session"))),
      404,
    );

  app.get("/admin", async (c) => {
    const s = c.get("session");
    const ctx = await ctxFor(s);
    if (!ctx.botAdmin) {
      const chats = await adminChatsOf(s.userId);
      if (!chats.length) return forbidden(c);
      return page(c, adminHomeForChatAdmin(chats, ctx));
    }
    const window = 14;
    const since = now() - window * 86_400_000;
    return page(
      c,
      adminOverview(
        {
          days: window,
          globalCap: deps.settings.globalDailyCap,
          todayWeight: deps.llmCalls.checkGlobalRate(deps.settings.globalDailyCap).used,
          daily: deps.queries.dailyUsage(since, deps.botUserId),
          cache: deps.queries.cacheStats(since, deps.botUserId),
          errors: deps.queries.errors(since),
          rateLimited: deps.queries.rateLimited(since),
          activeChats: deps.queries.activeGroupChats().length,
        },
        ctx,
      ),
    );
  });

  app.get("/admin/chats", async (c) => {
    const s = c.get("session");
    const ctx = await ctxFor(s);
    const chats = ctx.botAdmin ? deps.queries.allChats() : await adminChatsOf(s.userId);
    if (!chats.length && !ctx.botAdmin) return forbidden(c);
    const since = now() - 30 * 86_400_000;
    const items = chats.map((chat) => {
      const a = deps.queries.chatActivity(chat.chatId, since);
      return {
        chat,
        messages30d: a.messages,
        lastTs: a.lastTs,
        model: deps.chatSettings.getModel(chat.chatId),
      };
    });
    return page(c, adminChats(items, ctx));
  });

  app.get("/admin/chats/:id", async (c) => {
    const s = c.get("session");
    const chatId = Number(c.req.param("id"));
    const chat = Number.isSafeInteger(chatId) ? deps.queries.chat(chatId) : null;
    if (!chat || !(await deps.access.canManageChat(chatId, s.userId))) return forbidden(c);
    const ctx = await ctxFor(s);
    const since = now() - days * 86_400_000;
    const optedOut = new Set(deps.optOuts.list());
    const banned = new Set(deps.abuse.bannedUserIds(now()));
    const chatIgnored = deps.ignored.listInChat(chatId);
    const chatIgnoredIds = new Set(chatIgnored.map((u) => u.userId));

    // Хто писав за період, плюс ті, в кого профіль лишився з давніших часів.
    const byId = new Map<number, { name: string | null; n: number; last: number | null }>();
    for (const p of deps.queries.peopleInChat(chatId, since)) {
      if (p.userId === deps.botUserId) continue;
      byId.set(p.userId, { name: p.name, n: p.textMessages, last: p.lastTs });
    }
    for (const r of deps.regulars.listByChat(chatId)) {
      if (!byId.has(r.userId))
        byId.set(r.userId, { name: r.displayName, n: 0, last: r.lastMessageTs });
    }
    const people: ChatPerson[] = [...byId.entries()]
      .map(([userId, p]) => {
        const u = deps.queries.user(userId);
        const marks: string[] = [];
        if (deps.ignored.isGloballyIgnored(userId)) marks.push("глобальний ігнор");
        if (chatIgnoredIds.has(userId)) marks.push("ігнор у чаті");
        if (banned.has(userId)) marks.push("бан");
        const name = u?.firstName ?? p.name ?? `id ${userId}`;
        return {
          userId,
          name: u?.username ? `${name} (@${u.username})` : name,
          textMessages: p.n,
          lastTs: p.last,
          status: profileStatus({
            optedOut: optedOut.has(userId),
            profile: deps.regulars.get(userId, chatId),
            recentTextCount: p.n,
            threshold: deps.settings.profileThreshold,
            days,
          }),
          marks,
        };
      })
      .sort((a, b) => b.textMessages - a.textMessages);

    return page(
      c,
      adminChat(
        {
          chat,
          settings: {
            model: deps.chatSettings.getModel(chatId),
            defaultModel: deps.settings.defaultModel,
            digestModel: deps.chatSettings.getDigestModel(chatId),
            defaultDigestModel: deps.settings.defaultDigestModel,
            digestMaxCount: deps.chatSettings.getDigestMaxCount(chatId),
            defaultDigestMaxCount: deps.settings.defaultDigestMaxCount,
            persona: deps.chatSettings.getPersona(chatId),
            chimeChance: deps.chatSettings.getChimeChance(chatId),
            mentionChance: deps.chatSettings.getMentionChance(chatId),
            evolveEvery: deps.chatSettings.getEvolveEvery(chatId),
          },
          ignored: chatIgnored,
          people,
          profileDays: days,
          ...(ctx.botAdmin
            ? {
                instructions: deps.instructions.list(chatId),
                adaptations: deps.adaptations.list(chatId).slice().reverse(),
              }
            : {}),
        },
        ctx,
      ),
    );
  });

  // Далі — лише адмін бота.
  const requireBotAdmin = async (c: Context<Env>, next: () => Promise<void>) => {
    if (!deps.access.isBotAdmin(c.get("session").userId)) return forbidden(c);
    await next();
  };
  app.use("/admin/people", requireBotAdmin);
  app.use("/admin/people/*", requireBotAdmin);
  app.use("/admin/moderation", requireBotAdmin);

  app.get("/admin/people", async (c) => {
    const q = c.req.query("q") ?? "";
    return page(
      c,
      adminPeopleSearch(q, deps.queries.searchUsers(q, 50), await ctxFor(c.get("session"))),
    );
  });

  app.get("/admin/people/:id", async (c) => {
    const userId = Number(c.req.param("id"));
    if (!Number.isSafeInteger(userId) || userId <= 0) return forbidden(c);
    const optedOut = deps.optOuts.isOptedOut(userId);
    const since = now() - days * 86_400_000;
    const chats: PersonChat[] = [];
    for (const chat of deps.queries.allChats()) {
      const profile = deps.regulars.get(userId, chat.chatId);
      if (!profile && !deps.queries.hasWritten(chat.chatId, userId)) continue;
      chats.push({
        chat,
        status: statusFor(chat.chatId, userId, optedOut),
        textMessages: deps.queries.textCount(chat.chatId, userId, since),
        chatIgnored: deps.ignored.listInChat(chat.chatId).some((u) => u.userId === userId),
      });
    }
    const rate = deps.llmCalls.checkUserRate(userId, deps.settings.defaultDailyLimit);
    return page(
      c,
      adminPerson(
        {
          userId,
          user: deps.queries.user(userId),
          optedOut,
          globallyIgnored: deps.ignored.isGloballyIgnored(userId),
          ban: deps.abuse.activeBan(userId, now()),
          strikes: deps.queries.strikes(userId),
          dailyLimit: deps.queries.userDailyLimit(userId),
          defaultDailyLimit: deps.settings.defaultDailyLimit,
          usedToday: rate.used,
          chats,
          profileDays: days,
        },
        await ctxFor(c.get("session")),
      ),
    );
  });

  app.get("/admin/moderation", async (c) => {
    const chatIgnored = deps.queries
      .allChats()
      .map((chat) => ({ chat, users: deps.ignored.listInChat(chat.chatId) }))
      .filter((x) => x.users.length > 0);
    return page(
      c,
      adminModeration(
        {
          globalIgnored: deps.ignored.listGlobal(),
          chatIgnored,
          abuse: deps.abuse.summary(),
          now: now(),
        },
        await ctxFor(c.get("session")),
      ),
    );
  });

  app.notFound(async (c) => c.html(messagePage("Не знайшла", "Такої сторінки немає.").value, 404));

  app.onError((err, c) => {
    deps.log.error({ err: err.message, path: c.req.path }, "web: handler failed");
    return c.text("internal error", 500);
  });

  return app;
}

export type WebServer = { close: () => void };

export function startWebServer(
  app: Hono<Env>,
  opts: { host: string; port: number; log: Logger },
): WebServer {
  const server = serve({ fetch: app.fetch, hostname: opts.host, port: opts.port }, (info) =>
    opts.log.info({ host: opts.host, port: info.port }, "web server listening"),
  );
  return { close: () => server.close() };
}
