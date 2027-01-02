import { readFileSync } from "node:fs";
import { Bot } from "grammy";
import { loadConfig } from "./config.js";
import { match } from "./core/matcher.js";
import { CHAT_ADMIN_COMMAND_RE } from "./core/rules/fixed.js";
import type { State } from "./core/types.js";
import { changelogFor, readChangelog } from "./shell/changelog.js";
import { makeChatAdminsCache } from "./shell/chat-admins.js";
import { loadInsults } from "./shell/insults.js";
import { makeAbuseGuard } from "./shell/llm/abuse-guard.js";
import { announce } from "./shell/llm/announce.js";
import { makeLlmClient } from "./shell/llm/anthropic.js";
import { invokeChime, makeChimeScheduler } from "./shell/llm/chime.js";
import { makePhotoDescriber } from "./shell/llm/describe-photo.js";
import type { InvokeDigestDeps } from "./shell/llm/digest.js";
import {
  type EvolveDeps,
  evolutionDue,
  invokeEvolution,
  makeEvolveState,
} from "./shell/llm/evolve.js";
import type { InvokeLlmDeps } from "./shell/llm/invoke.js";
import {
  buildPersonaPrompt,
  DIGEST_PROMPT,
  EXTENDED_CONTEXT_PROMPT,
  FACTCHECK_PROMPT,
  RECALL_PROMPT,
  SEARCH_PROMPT,
} from "./shell/llm/prompts.js";
import type { InvokeRosterDeps } from "./shell/llm/roster.js";
import { makePhotoFetcher } from "./shell/llm/telegram-photos.js";
import { createLogger } from "./shell/logger.js";
import { makeAbuseStore } from "./shell/storage/abuse.js";
import { makeAdaptationStore } from "./shell/storage/chat-adaptations.js";
import { makeChatSettingsStore } from "./shell/storage/chat-settings.js";
import { makeChatsStore, makeMetaStore } from "./shell/storage/chats.js";
import { openDb } from "./shell/storage/db.js";
import { makeDigestStore } from "./shell/storage/digests.js";
import { makeForwardResponseStore } from "./shell/storage/forward-responses.js";
import { makeIgnoredUsersStore } from "./shell/storage/ignored.js";
import { makeInstructionStore } from "./shell/storage/instructions.js";
import { makeLlmCallStore } from "./shell/storage/llm-calls.js";
import { makeMessageAppender, makeMessageEditor } from "./shell/storage/messages.js";
import { makeModelPriceStore } from "./shell/storage/model-prices.js";
import { makeOptOutsStore } from "./shell/storage/opt-outs.js";
import { makePhotoCacheStore } from "./shell/storage/photo-cache.js";
import { makePhotoDescriptionStore } from "./shell/storage/photo-descriptions.js";
import { makeRegularsStore } from "./shell/storage/regulars.js";
import { makeDynamicRuleStore } from "./shell/storage/rules.js";
import { makeUsersStore } from "./shell/storage/users.js";
import { executeActions, toMessageInput, withoutPhotos } from "./shell/telegram.js";
import { startTyping } from "./shell/typing.js";
import { makeAccess } from "./shell/web/access.js";
import { makeWebQueries } from "./shell/web/queries.js";
import { createWebApp, startWebServer, type WebServer } from "./shell/web/server.js";

const APP_VERSION = (JSON.parse(readFileSync("package.json", "utf-8")) as { version: string })
  .version;
const config = loadConfig();
const log = createLogger(config);

log.info({ env: config.NODE_ENV }, "kytsunia starting");

const db = openDb(config.DB_PATH, log);
const llmCallStore = makeLlmCallStore(db);
const usersStore = makeUsersStore(db);
const regularsStore = makeRegularsStore(db);
const optOutsStore = makeOptOutsStore(db);
const instructionStore = makeInstructionStore(db);
const ignoredUsersStore = makeIgnoredUsersStore(db);
const chatSettings = makeChatSettingsStore(db);
const modelPrices = makeModelPriceStore(db);
const digestStore = makeDigestStore(db);
const adaptationStore = makeAdaptationStore(db);
const evolveState = makeEvolveState();
const abuseStore = makeAbuseStore(db);
const chatsStore = makeChatsStore(db);
const metaStore = makeMetaStore(db);
const profileRefreshInProgress = new Set<number>();
const profileRefreshByChatAdminAt = new Map<number, number>();
const chatsOverviewInProgress = { running: false };
const chimeScheduler = makeChimeScheduler({
  dailyCap: config.KYTSUNIA_CHIME_DAILY_CAP,
  minGapMs: config.KYTSUNIA_CHIME_MIN_GAP_MIN * 60_000,
  quietFromHour: config.KYTSUNIA_CHIME_QUIET_FROM,
  quietToHour: config.KYTSUNIA_CHIME_QUIET_TO,
});
log.info({ dbPath: config.DB_PATH }, "database opened");
log.info({ count: regularsStore.list().length }, "regulars loaded");
log.info({ count: optOutsStore.list().length }, "profile opt-outs loaded");
log.info({ count: ignoredUsersStore.listGlobal().length }, "ignored users loaded");

const insults = loadInsults("./data/insults.json", log);
log.info({ count: insults.length }, "insults loaded");

const dynamicRuleStore = makeDynamicRuleStore(db, log);
const forwardResponseStore = makeForwardResponseStore(db, log);
const appendMessage = makeMessageAppender(db);
const editMessage = makeMessageEditor(db);
const photoCacheStore = makePhotoCacheStore(db);
const photoDescriptionStore = makePhotoDescriptionStore(db);

const llmClient = makeLlmClient(config.ANTHROPIC_API_KEY);

const bot = new Bot(config.BOT_TOKEN);
const photoFetcher = makePhotoFetcher({
  api: bot.api,
  botToken: config.BOT_TOKEN,
  cache: photoCacheStore,
});

const abuseGuard = makeAbuseGuard({
  enabled: config.KYTSUNIA_ABUSE_ENABLED,
  llmClient,
  llmCallStore,
  store: abuseStore,
  model: config.KYTSUNIA_ABUSE_MODEL,
  weekAt: config.KYTSUNIA_ABUSE_WEEK_AT,
  foreverAt: config.KYTSUNIA_ABUSE_FOREVER_AT,
  banMs: config.KYTSUNIA_ABUSE_BAN_DAYS * 86_400_000,
  now: () => Date.now(),
  log,
});

const describePhoto = makePhotoDescriber({
  llmClient,
  llmCallStore,
  store: photoDescriptionStore,
  photoFetcher,
  model: config.KYTSUNIA_PHOTO_DESCRIBE_MODEL,
  log,
});

log.info({ model: config.LLM_MODEL }, "llm client ready");

try {
  await bot.init();
} catch (err) {
  if (err instanceof Error && err.message.includes("getMe")) {
    log.error({ msg: err.message }, "bot failed to authenticate, check BOT_TOKEN");
  } else {
    log.error({ err }, "bot init failed");
  }
  db.close();
  process.exit(1);
}

const botUserId = bot.botInfo.id;
const botName = bot.botInfo.first_name ?? "Кицюня";
log.info({ username: bot.botInfo.username, id: botUserId }, "bot info loaded");

// Персона під модель і характер чату: чат може перемкнути модель або замінити
// характер командою, а технічна частина промпту від цього не залежить.
// Кешуємо за парою, бо текст стабільний, а будується на кожен виклик.
const personaCache = new Map<string, string>();
const personaFor = (model: string, digestModel: string, character: string | null): string => {
  const key = `${model}\u0000${digestModel}\u0000${character ?? ""}`;
  let persona = personaCache.get(key);
  if (persona === undefined) {
    persona = buildPersonaPrompt({
      model,
      ...(character !== null ? { character } : {}),
      digestModel,
      visionEnabled: config.KYTSUNIA_VISION_ENABLED,
      digestEnabled: config.KYTSUNIA_DIGEST_ENABLED,
      searchEnabled: config.KYTSUNIA_SEARCH_ENABLED,
      recallEnabled: config.KYTSUNIA_RECALL_ENABLED,
    });
    personaCache.set(key, persona);
  }
  return persona;
};

const invokeLlmDeps: InvokeLlmDeps = {
  llmClient,
  llmCallStore,
  db,
  model: config.LLM_MODEL,
  digestModel: config.KYTSUNIA_DIGEST_MODEL,
  chatSettings,
  persona: personaFor,
  replyMaxTokens: config.KYTSUNIA_REPLY_MAX_TOKENS,
  cacheTtl: config.KYTSUNIA_CACHE_TTL,
  defaultDailyLimit: config.DEFAULT_DAILY_LLM_LIMIT,
  globalDailyCap: config.GLOBAL_DAILY_LLM_CAP,
  recentContextSize: 10,
  regularsStore,
  instructionStore,
  adaptationStore,
  isIgnored: (userId, chatId) =>
    ignoredUsersStore.isIgnored(userId, chatId) ||
    abuseStore.activeBan(userId, Date.now()) !== null,
  usernameOf: (userId) => usersStore.usernameOf(userId),
  abuseGuard,
  rng: Math.random,
  log,
  visionEnabled: config.KYTSUNIA_VISION_ENABLED,
  photoFetcher,
  maxPhotosTotal: config.KYTSUNIA_MAX_PHOTOS_TOTAL,
  maxPhotosPerAlbum: config.KYTSUNIA_MAX_PHOTOS_PER_ALBUM,
  albumDebounceMs: config.KYTSUNIA_VISION_ALBUM_DEBOUNCE_MS,
  threadDepth: config.KYTSUNIA_VISION_THREAD_DEPTH,
  describePhoto,
  describeMaxPerReply: config.KYTSUNIA_PHOTO_DESCRIBE_MAX_PER_REPLY,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
  appendMessage,
  botUserId,
  botName,
  startTyping,
  searchEnabled: config.KYTSUNIA_SEARCH_ENABLED,
  searchMaxUses: config.KYTSUNIA_SEARCH_MAX_USES,
  searchWeight: config.KYTSUNIA_SEARCH_WEIGHT,
  searchPrompt: SEARCH_PROMPT,
  factcheckPrompt: FACTCHECK_PROMPT,
  recallEnabled: config.KYTSUNIA_RECALL_ENABLED,
  recallMaxUses: config.KYTSUNIA_RECALL_MAX_USES,
  recallWeight: config.KYTSUNIA_RECALL_WEIGHT,
  recallPrompt: RECALL_PROMPT,
  contextMaxCount: config.KYTSUNIA_CONTEXT_MAX_COUNT,
  contextMessagesPerSlot: config.KYTSUNIA_CONTEXT_MESSAGES_PER_SLOT,
  contextPrompt: EXTENDED_CONTEXT_PROMPT,
};

const invokeDigestDeps: InvokeDigestDeps = {
  enabled: config.KYTSUNIA_DIGEST_ENABLED,
  llmClient,
  llmCallStore,
  db,
  model: config.KYTSUNIA_DIGEST_MODEL,
  prompt: DIGEST_PROMPT,
  defaultCount: config.KYTSUNIA_DIGEST_DEFAULT_COUNT,
  maxCount: config.KYTSUNIA_DIGEST_MAX_COUNT,
  weight: config.KYTSUNIA_DIGEST_WEIGHT,
  defaultDailyLimit: config.DEFAULT_DAILY_LLM_LIMIT,
  globalDailyCap: config.GLOBAL_DAILY_LLM_CAP,
  log,
  startTyping,
  instructionStore,
  chatSettings,
  regularsStore,
  botUserId,
  botName,
  appendMessage,
  photoDescriptions: photoDescriptionStore,
  digestStore,
  reuseWindowMs: config.KYTSUNIA_DIGEST_REUSE_HOURS * 3600_000,
  minNewMessages: config.KYTSUNIA_DIGEST_MIN_NEW,
  now: () => Date.now(),
};

const invokeRosterDeps: InvokeRosterDeps = {
  llmClient,
  llmCallStore,
  regularsStore,
  optedOutUserIds: () => new Set(optOutsStore.list()),
  botUserId,
  instructionStore,
  chatSettings,
  model: config.LLM_MODEL,
  digestModel: config.KYTSUNIA_DIGEST_MODEL,
  persona: personaFor,
  defaultDailyLimit: config.DEFAULT_DAILY_LLM_LIMIT,
  globalDailyCap: config.GLOBAL_DAILY_LLM_CAP,
  log,
  startTyping,
  cacheTtl: config.KYTSUNIA_CACHE_TTL,
};

const evolveDeps: EvolveDeps = {
  enabled: config.KYTSUNIA_EVOLVE_ENABLED,
  db,
  llmClient,
  llmCallStore,
  chatSettings,
  adaptationStore,
  regularsStore,
  instructionStore,
  photoDescriptions: photoDescriptionStore,
  model: config.KYTSUNIA_EVOLVE_MODEL,
  replyModel: config.LLM_MODEL,
  digestModel: config.KYTSUNIA_DIGEST_MODEL,
  persona: personaFor,
  cacheTtl: config.KYTSUNIA_CACHE_TTL,
  defaultEvery: config.KYTSUNIA_EVOLVE_EVERY,
  maxWindow: config.KYTSUNIA_EVOLVE_MAX_WINDOW,
  maxChars: config.KYTSUNIA_EVOLVE_MAX_CHARS,
  maxTokens: config.KYTSUNIA_EVOLVE_MAX_TOKENS,
  globalDailyCap: config.GLOBAL_DAILY_LLM_CAP,
  botUserId,
  botName,
  appendMessage,
  state: evolveState,
  now: () => Date.now(),
  log,
};

const announceDeps = {
  llmClient,
  llmCallStore,
  chats: chatsStore,
  chatSettings,
  model: config.LLM_MODEL,
  digestModel: config.KYTSUNIA_DIGEST_MODEL,
  persona: personaFor,
  cacheTtl: config.KYTSUNIA_CACHE_TTL,
  botUserId,
  botName,
  log,
};

log.info(
  {
    enabled: config.KYTSUNIA_DIGEST_ENABLED,
    model: config.KYTSUNIA_DIGEST_MODEL,
    defaultCount: config.KYTSUNIA_DIGEST_DEFAULT_COUNT,
  },
  "digest configured",
);

log.info(
  { enabled: config.KYTSUNIA_EVOLVE_ENABLED, model: config.KYTSUNIA_EVOLVE_MODEL },
  "evolution configured",
);

log.info(
  {
    enabled: config.KYTSUNIA_SEARCH_ENABLED,
    maxUses: config.KYTSUNIA_SEARCH_MAX_USES,
    weight: config.KYTSUNIA_SEARCH_WEIGHT,
  },
  "web search configured",
);

const chatAdminsCache = makeChatAdminsCache(bot.api, log);

// Веб-інтерфейс у тому самому процесі й на тій самій базі: стори читають
// SQLite щоразу, тож зміна з вебу одразу видна боту і навпаки.
let webServer: WebServer | null = null;
if (config.WEB_ENABLED && config.WEB_SESSION_SECRET) {
  const webApp = createWebApp({
    botToken: config.BOT_TOKEN,
    sessionSecret: config.WEB_SESSION_SECRET,
    botUsername: bot.botInfo.username ?? null,
    botUserId,
    publicUrl: config.WEB_PUBLIC_URL ?? null,
    access: makeAccess({
      adminUserId: config.ADMIN_USER_ID,
      chatAdmins: chatAdminsCache,
      api: bot.api,
      log,
    }),
    queries: makeWebQueries(db),
    regulars: regularsStore,
    optOuts: optOutsStore,
    ignored: ignoredUsersStore,
    abuse: abuseStore,
    chatSettings,
    instructions: instructionStore,
    adaptations: adaptationStore,
    llmCalls: llmCallStore,
    settings: {
      profileThreshold: config.KYTSUNIA_PROFILE_THRESHOLD,
      profileDays: config.KYTSUNIA_PROFILE_DAYS,
      defaultModel: config.LLM_MODEL,
      defaultDigestModel: config.KYTSUNIA_DIGEST_MODEL,
      defaultDigestMaxCount: config.KYTSUNIA_DIGEST_MAX_COUNT,
      defaultDailyLimit: config.DEFAULT_DAILY_LLM_LIMIT,
      globalDailyCap: config.GLOBAL_DAILY_LLM_CAP,
    },
    log,
  });
  webServer = startWebServer(webApp, { host: config.WEB_HOST, port: config.WEB_PORT, log });
}

bot.on("message", async (ctx) => {
  const input = toMessageInput(ctx);
  if (!input) return;

  // Реєстр чатів: де бот зараз є, з назвою — для оголошень і «опиши чати».
  if (input.chatId < 0) {
    const chat = ctx.chat;
    chatsStore.seen(input.chatId, chat && "title" in chat ? (chat.title ?? null) : null);
  }

  // Хендли: з автора і з того, кому відповіли — щоб знати й тих, хто давно мовчить.
  if (input.senderId) {
    usersStore.upsert({
      userId: input.senderId,
      username: input.senderUsername ?? null,
      firstName: input.senderName || null,
    });
  }
  if (input.replyTo?.authorId) {
    usersStore.upsert({
      userId: input.replyTo.authorId,
      username: input.replyTo.authorUsername ?? null,
      firstName: input.replyTo.authorName || null,
    });
  }

  // Текст ігнорованого лишається в базі, щоб розмова не втрачала людину, а
  // от його фото моделі бачити не треба — посилання на них не зберігаємо.
  const silenced =
    ignoredUsersStore.isIgnored(input.senderId, input.chatId) ||
    abuseStore.activeBan(input.senderId, Date.now()) !== null;
  appendMessage(silenced ? withoutPhotos(input) : input);

  // Самоеволюція промпту: у чатах, де її увімкнули, після кожних N повідомлень
  // людей Кицюня у фоні переглядає свій досвід. Рахується до match, щоб
  // команди теж ішли в рахунок.
  if (input.senderId !== botUserId && evolutionDue(evolveDeps, input.chatId)) {
    void invokeEvolution(ctx.api, input.chatId, evolveDeps, { trigger: "auto" }).catch((err) =>
      log.error({ err: err instanceof Error ? err.message : err }, "evolution failed"),
    );
  }

  log.debug(
    {
      /* ... */
    },
    "message received",
  );

  // Адміни чату потрібні лише командам модерації, і лише в групах: один
  // виклик Telegram на чат на десять хвилин у найгіршому разі.
  const chatAdmins =
    input.chatId < 0 && CHAT_ADMIN_COMMAND_RE.test(input.text)
      ? await chatAdminsCache.get(input.chatId)
      : undefined;

  const state: State = {
    dynamic: dynamicRuleStore.list(),
    policy: {
      ...(config.ADMIN_USER_ID !== undefined ? { adminUserId: config.ADMIN_USER_ID } : {}),
      botUserId,
      ...(bot.botInfo.username ? { botUsername: bot.botInfo.username } : {}),
      ...(chatAdmins
        ? { chatAdminUserIds: chatAdmins.admins, chatModeratorUserIds: chatAdmins.moderators }
        : {}),
    },
    optedOutUserIds: new Set(optOutsStore.list()),
    // Забанені за абʼюз — той самий режим, що ігноровані: лише «забудь мене».
    ignoredUserIds: new Set([
      ...ignoredUsersStore.listGlobal().map((u) => u.userId),
      ...ignoredUsersStore.listInChat(input.chatId).map((u) => u.userId),
      ...abuseStore.bannedUserIds(Date.now()),
    ]),
    forwardResponses: forwardResponseStore.forChat(input.chatId),
  };

  let actions: ReturnType<typeof match>;
  try {
    actions = match(input, state);
  } catch (err) {
    log.error(
      { err: err instanceof Error ? err.message : err, chatId: input.chatId },
      "match failed",
    );
    return;
  }
  if (actions && actions.length > 0) {
    log.debug({ actions: actions.map((a) => a.kind) }, "actions produced");
    try {
      await executeActions(actions, ctx, {
        insults,
        rng: Math.random,
        dynamicRuleStore,
        forwardResponseStore,
        editMessage,
        llmCallStore,
        defaultDailyLimit: config.DEFAULT_DAILY_LLM_LIMIT,
        invokeLlmDeps,
        invokeDigestDeps,
        invokeRosterDeps,
        optOutsStore,
        regularsStore,
        ignoredUsersStore,
        instructionStore,
        chatSettings,
        modelPrices,
        defaultModel: config.LLM_MODEL,
        defaultDigestModel: config.KYTSUNIA_DIGEST_MODEL,
        profileRefresh: {
          db,
          llmClient,
          regularsStore,
          llmCallStore,
          optedOutUserIds: () => new Set(optOutsStore.list()),
          botUserId,
          log,
        },
        profileRefreshOptions: {
          threshold: config.KYTSUNIA_PROFILE_THRESHOLD,
          days: config.KYTSUNIA_PROFILE_DAYS,
          limitMessages: config.KYTSUNIA_PROFILE_LIMIT_MESSAGES,
          model: config.KYTSUNIA_PROFILE_MODEL,
          minNewMessages: config.KYTSUNIA_PROFILE_MIN_NEW,
        },
        profileRefreshInProgress,
        profileRefreshByChatAdminAt,
        usersStore,
        chatsOverview: {
          db,
          llmClient,
          llmCallStore,
          model: config.KYTSUNIA_DIGEST_MODEL,
          botUserId,
          log,
        },
        chatsOverviewInProgress,
        abuseStore,
        announce: announceDeps,
        chimeDefaultChance: config.KYTSUNIA_CHIME_DEFAULT_CHANCE,
        chimeMaxChance: config.KYTSUNIA_CHIME_MAX_CHANCE,
        digestMaxCount: config.KYTSUNIA_DIGEST_MAX_COUNT,
        evolve: evolveDeps,
        evolveMaxEvery: config.KYTSUNIA_EVOLVE_MAX_EVERY,
      });
    } catch (err) {
      log.error({ err: err instanceof Error ? err.message : err }, "action execution failed");
    }
    return;
  }

  // Повідомлення не до Кицюні. У чатах, де їй дозволено влазити, рахуємо його
  // й час від часу даємо моделі шанс сказати слово. Ігнорованих і самого бота
  // не рахуємо, у приватах нема куди влазити.
  if (
    input.chatId < 0 &&
    input.senderId !== botUserId &&
    !state.ignoredUserIds.has(input.senderId) &&
    chimeScheduler.noteMessage(input.chatId, chatSettings.getChimeChance(input.chatId))
  ) {
    const spoke = await invokeChime(ctx, input.chatId, {
      db,
      llmClient,
      llmCallStore,
      chatSettings,
      regularsStore,
      instructionStore,
      adaptationStore,
      model: config.LLM_MODEL,
      digestModel: config.KYTSUNIA_DIGEST_MODEL,
      persona: personaFor,
      cacheTtl: config.KYTSUNIA_CACHE_TTL,
      botUserId,
      botName,
      replyMaxTokens: config.KYTSUNIA_REPLY_MAX_TOKENS,
      globalDailyCap: config.GLOBAL_DAILY_LLM_CAP,
      contextSize: config.KYTSUNIA_CHIME_CONTEXT,
      appendMessage,
      photoDescriptions: photoDescriptionStore,
      now: () => Date.now(),
      log,
    });
    if (spoke) chimeScheduler.noteSpoke(input.chatId);
  }
});

// Бота додали або видалили з чату: оновлюємо реєстр, щоб оголошення не летіли
// в чати, звідки його викинули.
bot.on("my_chat_member", (ctx) => {
  const upd = ctx.myChatMember;
  const status = upd.new_chat_member.status;
  const title = "title" in upd.chat ? (upd.chat.title ?? null) : null;
  if (status === "left" || status === "kicked") {
    chatsStore.left(upd.chat.id);
    log.info({ chatId: upd.chat.id, title }, "left chat");
  } else if (upd.chat.id < 0) {
    chatsStore.seen(upd.chat.id, title);
    log.info({ chatId: upd.chat.id, title, status }, "joined chat");
  }
});

// Правка тексту чи підпису. Правила заново не проганяємо: відредаговане
// «Кицюня, ...» не має викликати її вдруге. Оновлюємо лише збережений текст,
// щоб контекст і дайджест бачили актуальну версію.
bot.on("edited_message", (ctx) => {
  const m = ctx.editedMessage;
  const text = m.text ?? m.caption;
  if (text === undefined) return;
  const updated = editMessage(m.chat.id, m.message_id, text);
  log.debug({ chatId: m.chat.id, msgId: m.message_id, updated }, "message edited");
});

bot.catch((err) => {
  log.error({ err: err.error, ctx: err.ctx?.update?.update_id }, "bot error");
});

const shutdown = (signal: string) => {
  log.info({ signal }, "shutting down");
  webServer?.close();
  bot.stop();
  db.close();
  process.exit(0);
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

// Нова версія після деплою: один раз розповісти чатам, що змінилось, своїми
// словами. Лише якщо версія інша за записану і в CHANGELOG.md є її секція.
// Версію записуємо в будь-якому разі, щоб рестарт без змін нічого не казав.
{
  const lastAnnounced = metaStore.get("announced_version");
  if (lastAnnounced !== APP_VERSION) {
    const notes = changelogFor(readChangelog(), APP_VERSION);
    // Версію записуємо завжди: увімкнений пізніше прапорець не має оголошувати старе.
    metaStore.set("announced_version", APP_VERSION);
    if (!config.KYTSUNIA_ANNOUNCE_ON_DEPLOY) {
      log.info({ version: APP_VERSION }, "release announce disabled");
    } else if (notes) {
      log.info({ version: APP_VERSION }, "announcing release");
      void announce({ ...announceDeps, api: bot.api }, notes, true).catch((err) =>
        log.error({ err: err instanceof Error ? err.message : err }, "release announce failed"),
      );
    } else {
      log.info({ version: APP_VERSION }, "release has no changelog entry, not announced");
    }
  }
}

try {
  await bot.start({
    onStart: (info) => log.info({ username: info.username, id: info.id }, "bot polling started"),
  });
} catch (err) {
  log.error({ err }, "bot polling failed");
  db.close();
  process.exit(1);
}
