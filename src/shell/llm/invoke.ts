import type { Context } from "grammy";
import { splitForTelegram, TELEGRAM_MAX_CHARS } from "../chunks.js";
import type { Logger } from "../logger.js";
import type { AdaptationStore } from "../storage/chat-adaptations.js";
import type { ChatSettingsStore } from "../storage/chat-settings.js";
import type { Db } from "../storage/db.js";
import type { InstructionStore } from "../storage/instructions.js";
import type { LlmCallStore } from "../storage/llm-calls.js";
import {
  getAnchoredRecentWindow,
  getOwnRecentReplies,
  getRecentMessages,
  type MessageAppender,
  type RecentMessageRow,
} from "../storage/messages.js";
import type { RegularsStore } from "../storage/regulars.js";
import type { TypingStarter } from "../typing.js";
import type { AbuseGuard } from "./abuse-guard.js";
import { type CacheTtl, type LlmClient, type ReplySource, webSearchTool } from "./anthropic.js";
import { buildLlmRequest, type RecentMessage } from "./context.js";
import type { PhotoDescriber } from "./describe-photo.js";
import { clampContextCount, contextWeight, renderThreadedTranscript } from "./extended-context.js";
import { checkLimits } from "./limits.js";
import { displayWithHandle } from "./names.js";
import { collectChatProfiles } from "./profiles.js";
import { CHAT_SEARCH_TOOL, chatSearchTool, makeChatSearchHandler } from "./recall.js";
import type { FetchedPhoto, PhotoFetcher } from "./telegram-photos.js";
import { collectThread, replyTargetFromMessage } from "./thread.js";

export type InvokeLlmDeps = {
  llmClient: LlmClient;
  llmCallStore: LlmCallStore;
  db: Db;
  // Модель за замовчуванням; чат може перевизначити її через chatSettings.
  model: string;
  // Модель дайджесту за замовчуванням: персона чесно каже, хто пише дайджести.
  digestModel: string;
  chatSettings: ChatSettingsStore;
  // Персона залежить від моделей (вона чесно називає, на чому працює) і від
  // чату (адмін може замінити характер), тому будується на кожен виклик.
  persona: (model: string, digestModel: string, character: string | null) => string;
  defaultDailyLimit: number;
  globalDailyCap: number;
  recentContextSize: number;
  regularsStore: RegularsStore;
  // Спеціальні інструкції адміна для чату, дописуються до персони.
  instructionStore: InstructionStore;
  // Шар адаптації чату («Кицюня, еволюціонуй»), якщо є.
  adaptationStore?: Pick<AdaptationStore, "latest">;
  // Ігноровані: їхні фото в базу не пишуться, але ціль відповіді приходить
  // прямо з Telegram — її фото теж не показуємо моделі. Текст лишається.
  isIgnored: (userId: number, chatId: number) => boolean;
  // @username за user_id, щоб модель звʼязувала хендли з іменами.
  usernameOf: (userId: number) => string | null;
  // Класифікатор абʼюзу: на третьому ударі — тиждень мовчання, на пʼятому — назавжди.
  abuseGuard: AbuseGuard;
  rng: () => number;
  log: Logger;
  // Бюджет вихідних токенів відповіді, разом із роздумами моделі.
  replyMaxTokens: number;
  cacheTtl: CacheTtl;
  // Vision
  visionEnabled: boolean;
  photoFetcher: PhotoFetcher;
  maxPhotosTotal: number;
  maxPhotosPerAlbum: number;
  albumDebounceMs: number;
  threadDepth: number;
  // Описи фото з історії: замість живої картинки модель бачить текст.
  describePhoto: PhotoDescriber;
  // Скільки нових описів генерувати за одну відповідь (кешовані не рахуються).
  describeMaxPerReply: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  // Persistence: зберігаємо власні відповіді Кицюні в DB, щоб reply-chain
  // міг по них пройтися — інакше «user → bot → user» розриває chain.
  appendMessage: MessageAppender;
  botUserId: number;
  botName: string;
  // Поновлює «друкує…», поки йде виклик.
  startTyping: TypingStarter;
  // Явний пошук «Кицюня, пошукай».
  searchEnabled: boolean;
  searchMaxUses: number;
  searchWeight: number;
  searchPrompt: string;
  factcheckPrompt: string;
  // Пошук по історії чату «Кицюня, пригадай»: клієнтський інструмент chat_search.
  recallEnabled: boolean;
  // Стеля раундів пошуку за одну відповідь: кожен — ще один виклик моделі.
  recallMaxUses: number;
  recallWeight: number;
  recallPrompt: string;
  // «Кицюня, контекст 300. …»: стеля повідомлень, скільки їх на один слот
  // ліміту і пояснення формату історії для моделі.
  contextMaxCount: number;
  contextMessagesPerSlot: number;
  contextPrompt: string;
};

export type SearchMode = "search" | "factcheck";

export type InvokeLlmOptions = {
  // query порожній, коли шукати треба за повідомленням чи фото, на яке відповіли.
  // mode "factcheck" — той самий пошук, але з промптом Касандри.
  search?: { query: string; mode?: SearchMode };
  // Пригадати з історії чату. query порожній, коли пригадувати треба за
  // повідомленням, на яке відповіли.
  recall?: { query: string };
  // Розширене вікно історії замість звичайного. Закінчується на untilMsgId
  // (разом із ним), а без нього — перед самою командою.
  context?: { count: number; untilMsgId?: number };
};

const RATE_LIMIT_REPLIES = [
  "Дядя, ти вже мене сьогодні замучив. Завтра.",
  "Усе, на сьогодні досить.",
  "Іди читай книжку, я в режимі економії.",
];

// З пошуком у бюджет відповіді входять ще й запити до пошуку — додаємо зверху.
const SEARCH_EXTRA_TOKENS = 512;

// Над сотнями повідомлень модель думає довше, а роздуми йдуть у той самий бюджет.
const CONTEXT_EXTRA_TOKENS = 2000;

// Скільки останніх власних реплік і за який час модель бачить завжди, навіть
// коли вони випали з вікна історії.
const OWN_REPLIES_COUNT = 5;
const OWN_REPLIES_WINDOW_MS = 6 * 3600_000;

// Більше двох посилань у чаті — вже простирадло.
const MAX_SOURCES = 2;

/**
 * Джерела пошуку дописуємо самі, з citations відповіді, а не просимо модель
 * вставляти посилання в текст: так URL не вигадаються.
 */
export function withSources(text: string, sources: readonly ReplySource[]): string {
  if (sources.length === 0) return text;
  const label = sources.length === 1 ? "Джерело:" : "Джерела:";
  return `${text}\n\n${label}\n${sources.map((s) => s.url).join("\n")}`;
}

interface PhotoRefRow {
  msg_id: number;
  photo_file_id: string | null;
  photo_unique_id: string | null;
}

/**
 * Витягує всі photo_file_id+photo_unique_id з альбому в DB, відсортовані за msg_id.
 * Використовується для добору сіблінгів trigger/reply album-у.
 */
function getAlbumPhotoRefs(
  db: Db,
  chatId: number,
  mediaGroupId: string,
): Array<{ fileId: string; uniqueId: string }> {
  const stmt = db.prepare(`
    SELECT msg_id, photo_file_id, photo_unique_id
    FROM messages
    WHERE chat_id = ? AND media_group_id = ? AND photo_file_id IS NOT NULL
    ORDER BY msg_id ASC
  `);
  const rows = stmt.all(chatId, mediaGroupId) as PhotoRefRow[];
  return rows
    .filter((r): r is PhotoRefRow & { photo_file_id: string; photo_unique_id: string } =>
      Boolean(r.photo_file_id && r.photo_unique_id),
    )
    .map((r) => ({ fileId: r.photo_file_id, uniqueId: r.photo_unique_id }));
}

type PhotoRef = { fileId: string; uniqueId: string };

/**
 * Збирає список фото поточного повідомлення.
 *  - Якщо trigger має mediaGroupId → всі сіблінги з DB (після debounce).
 *  - Інакше якщо trigger має одне фото → одне фото з ctx.
 *  - Інакше — порожній масив.
 */
function collectTriggerPhotos(ctx: Context, db: Db): PhotoRef[] {
  const m = ctx.message;
  if (!m) return [];
  const chatId = m.chat.id;

  if (m.media_group_id) {
    return getAlbumPhotoRefs(db, chatId, m.media_group_id);
  }
  const largest = m.photo?.at(-1);
  if (largest) {
    return [{ fileId: largest.file_id, uniqueId: largest.file_unique_id }];
  }
  return [];
}

interface ChainRow {
  reply_to_id: number | null;
  photo_file_id: string | null;
  photo_unique_id: string | null;
  media_group_id: string | null;
}

/**
 * Шукає фото в reply-chain починаючи з повідомлення, на яке тегнули. Якщо в
 * самому reply-таргеті фото немає — йдемо за його reply_to_id, і так далі до
 * maxDepth. Кожне повідомлення Кицюні теж зберігається в DB з reply_to_id, тож
 * chain типу «user(текст) → bot → user(текст) → bot → user(фото)» розплутається.
 *
 * Це і є «памʼять про картинку в треді».
 */
function collectReplyTargetPhotos(ctx: Context, db: Db, maxDepth: number): PhotoRef[] {
  const reply = ctx.message?.reply_to_message;
  if (!reply) return [];
  const chatId = ctx.message?.chat.id ?? 0;

  // Direct check на reply-таргет: фото там може бути в ctx прямо.
  if (reply.media_group_id) {
    const refs = getAlbumPhotoRefs(db, chatId, reply.media_group_id);
    if (refs.length > 0) return refs;
  }
  const direct = reply.photo?.at(-1);
  if (direct) {
    return [{ fileId: direct.file_id, uniqueId: direct.file_unique_id }];
  }

  // Walk: починаємо з reply-таргета в DB, йдемо за reply_to_id поки не знайдемо
  // фото чи не вичерпаємо депт.
  const stmt = db.prepare(`
    SELECT reply_to_id, photo_file_id, photo_unique_id, media_group_id
    FROM messages
    WHERE chat_id = ? AND msg_id = ?
  `);

  let currentMsgId: number | null = reply.message_id;
  for (let depth = 0; depth < maxDepth && currentMsgId !== null; depth++) {
    const row = stmt.get(chatId, currentMsgId) as ChainRow | undefined;
    if (!row) return [];

    if (row.media_group_id) {
      const refs = getAlbumPhotoRefs(db, chatId, row.media_group_id);
      if (refs.length > 0) return refs;
    }
    if (row.photo_file_id && row.photo_unique_id) {
      return [{ fileId: row.photo_file_id, uniqueId: row.photo_unique_id }];
    }
    currentMsgId = row.reply_to_id;
  }
  return [];
}

/**
 * Завантажує фото з Telegram, толерантно до помилок: якщо одне впало (timeout,
 * deleted, etc.) — повертаємо null на його позиції, не валимо весь reply.
 */
async function fetchPhotosTolerant(
  refs: PhotoRef[],
  fetcher: PhotoFetcher,
  log: Logger,
): Promise<Array<FetchedPhoto | null>> {
  return Promise.all(
    refs.map(async (r) => {
      try {
        return await fetcher(r.fileId, r.uniqueId);
      } catch (err) {
        log.warn(
          { err: err instanceof Error ? err.message : err, uniqueId: r.uniqueId },
          "photo fetch failed; skipping",
        );
        return null;
      }
    }),
  );
}

export async function invokeLlmReply(
  ctx: Context,
  replyTo: number,
  deps: InvokeLlmDeps,
  options: InvokeLlmOptions = {},
): Promise<void> {
  const chatId = ctx.chat?.id ?? 0;
  const userId = ctx.from?.id ?? 0;
  const userName = ctx.from?.first_name ?? "";
  // Обидві моделі чат може перевизначити окремо; персона чесно називає обидві.
  const model = deps.chatSettings.getModel(chatId) ?? deps.model;
  const digestModel = deps.chatSettings.getDigestModel(chatId) ?? deps.digestModel;
  const search = options.search;
  const recall = options.recall;
  const factcheck = search?.mode === "factcheck";
  // При пошуку у відповідь на повідомлення сам тригер — просто «Кицюня, пошукай»,
  // а що шукати, лежить у query. Тому текст для моделі складаємо явно.
  const command = search ? (factcheck ? "фактчек" : "пошукай") : recall ? "пригадай" : null;
  const query = search?.query || recall?.query || "";
  const text =
    command && query
      ? `Кицюня, ${command}: ${query}`
      : (ctx.message?.text ?? ctx.message?.caption ?? "");
  // Відповідь з пошуком дорожча за звичайну, тож і в лімітах важить більше.
  const context = options.context;
  const contextCount = context ? clampContextCount(context.count, deps.contextMaxCount) : 0;
  const weight = search
    ? deps.searchWeight
    : recall
      ? deps.recallWeight
      : context
        ? contextWeight(contextCount, deps.contextMessagesPerSlot)
        : 1;

  if (search && !deps.searchEnabled) {
    await ctx.reply("Пошук зараз вимкнений.", { reply_to_message_id: replyTo });
    return;
  }
  if (recall && !deps.recallEnabled) {
    await ctx.reply("Пригадувати зараз не можу.", { reply_to_message_id: replyTo });
    return;
  }

  const baseRecord = {
    ts: deps.now(),
    chatId,
    userId,
    userName,
    triggerMsgId: replyTo,
    model,
    weight,
  };

  // 1–2. Ліміти: глобальна стеля і людина, з урахуванням ваги.
  const limits = checkLimits(deps.llmCallStore, {
    weight,
    globalDailyCap: deps.globalDailyCap,
    user: { userId, defaultDailyLimit: deps.defaultDailyLimit },
  });
  if (limits === "global_cap") {
    deps.llmCallStore.record({ ...baseRecord, status: "rate_limited", errorMessage: "global_cap" });
    deps.log.warn({ chatId, userId }, "global llm cap reached");
    await ctx.reply("На сьогодні досить, до завтра.", { reply_to_message_id: replyTo });
    return;
  }
  if (limits !== "ok") {
    deps.llmCallStore.record({ ...baseRecord, status: "rate_limited", errorMessage: "user_limit" });
    // Слоти ще є, але на пошук не вистачає — кажемо прямо: «замучив» після
    // пари повідомлень звучало б дивно.
    if (limits === "user_short") {
      await ctx.reply(
        `${context ? `Контекст на ${contextCount} повідомлень` : recall ? "Пригадування" : factcheck ? "Фактчек" : "Пошук"} коштує ${weight} звичайних відповідей, а в тебе стільки нема.`,
        { reply_to_message_id: replyTo },
      );
      return;
    }
    const idx = Math.floor(deps.rng() * RATE_LIMIT_REPLIES.length);
    const message = RATE_LIMIT_REPLIES[idx] ?? "На сьогодні все.";
    await ctx.reply(message, { reply_to_message_id: replyTo });
    return;
  }

  // 3. Абʼюз. Після лімітів (класифікатор теж платний, а відмову за лімітом
  //    людина вже отримала) і до моделі: бан — це відповідь сама по собі.
  //    Класифікатору даємо гілку й кілька останніх рядків: без них він не
  //    відрізняє «тебе» до Кицюні від «тебе» до співрозмовника в треді.
  const abuseReply = ctx.message?.reply_to_message;
  const verdict = await deps.abuseGuard.check(ctx, {
    chatId,
    userId,
    userName,
    msgId: replyTo,
    text: ctx.message?.text ?? ctx.message?.caption ?? "",
    ...(abuseReply
      ? {
          replyTo: {
            authorName: abuseReply.from?.first_name ?? "",
            authorIsBot: abuseReply.from?.id === deps.botUserId,
            text: abuseReply.text ?? abuseReply.caption ?? "",
          },
        }
      : {}),
    recent: getRecentMessages(deps.db, chatId, 5, replyTo).map((r) => `${r.senderName}: ${r.text}`),
  });
  if (verdict === "banned") return;

  // «Друкує…» вмикаємо, коли вже ясно, що кличемо модель (ліміти пройдено).
  const stopTyping = deps.startTyping(ctx);
  try {
    // 4. Vision: debounce, якщо є альбом, щоб сіблінги встигли в DB.
    const triggerMediaGroupId = ctx.message?.media_group_id;
    const replyMediaGroupId = ctx.message?.reply_to_message?.media_group_id;
    const hasAlbum = Boolean(triggerMediaGroupId || replyMediaGroupId);
    if (deps.visionEnabled && hasAlbum) {
      deps.log.debug(
        { triggerMediaGroupId, replyMediaGroupId, ms: deps.albumDebounceMs },
        "album debounce",
      );
      await deps.sleep(deps.albumDebounceMs);
    }

    // 5. Зібрати recent context (логічні повідомлення з альбомами вже згрупованими).
    // Якорене вікно: від recentContextSize до 2x повідомлень, стабільне між
    // кроками, щоб блок історії читався з кешу.
    const { rows: recentRows, stableCount: recentStableCount } = context
      ? {
          rows: getRecentMessages(deps.db, chatId, contextCount, replyTo, 0, context.untilMsgId),
          stableCount: 0,
        }
      : getAnchoredRecentWindow(deps.db, chatId, deps.recentContextSize, replyTo);
    const inWindow = new Set(recentRows.map((r) => r.msgId));
    // З розширеним вікном не додаємо: новіше за його кінець модель не бачить.
    const ownReplies = context
      ? []
      : getOwnRecentReplies(
          deps.db,
          chatId,
          deps.botUserId,
          OWN_REPLIES_COUNT,
          deps.now() - OWN_REPLIES_WINDOW_MS,
        ).filter((r) => !inWindow.has(r.msgId));
    // Усі профілі чату, не лише авторів останніх повідомлень: інакше «що
    // думаєш про Олю?» приходить без Олі, щойно вона хвилину помовчала.
    const profiles = collectChatProfiles(deps.regularsStore, chatId, deps.botUserId);
    // Гілка, на яку відповідають: без неї «а чому саме так?» у reply на давню
    // репліку приходить до моделі без самої репліки.
    const replyMessage = ctx.message?.reply_to_message;
    const replyFromIgnored =
      replyMessage?.from !== undefined && deps.isIgnored(replyMessage.from.id, chatId);
    const thread = replyMessage
      ? collectThread(
          deps.db,
          chatId,
          replyTargetFromMessage(replyMessage),
          deps.threadDepth,
          deps.usernameOf,
        )
      : [];

    // 6. Зібрати фото — ТІЛЬКИ ті, на які явно посилаємось:
    //    - trigger (поточне фото або альбом)
    //    - reply chain (reply_to_message → ... → знайдене фото)
    //    Фото з історії живими не йдуть ніколи: тільки текстовим описом у
    //    рядку автора. Жива картинка перетягувала увагу моделі на себе на всі
    //    відповіді, поки не вийде з вікна.
    const triggerRaw = deps.visionEnabled ? collectTriggerPhotos(ctx, deps.db) : [];
    const replyRaw =
      deps.visionEnabled && !replyFromIgnored
        ? collectReplyTargetPhotos(ctx, deps.db, deps.threadDepth)
        : [];

    // Per-album cap до кожного джерела окремо.
    const triggerPhotoRefs = triggerRaw.slice(0, deps.maxPhotosPerAlbum);
    if (triggerRaw.length > triggerPhotoRefs.length) {
      deps.log.debug(
        { had: triggerRaw.length, capped: deps.maxPhotosPerAlbum },
        "trigger album exceeds per-album cap",
      );
    }
    const triggerUniqueIds = new Set(triggerPhotoRefs.map((p) => p.uniqueId));
    const replyDeduped = replyRaw.filter((p) => !triggerUniqueIds.has(p.uniqueId));
    const replyPhotoRefs = replyDeduped.slice(0, deps.maxPhotosPerAlbum);

    // Total cap: trigger > reply chain.
    const allRefs = [...triggerPhotoRefs, ...replyPhotoRefs].slice(0, deps.maxPhotosTotal);

    // 7. Завантаження байтів (паралельно, толерантно).
    const fetched = await fetchPhotosTolerant(allRefs, deps.photoFetcher, deps.log);

    // 8. Всі фото йдуть як attachments поточного повідомлення. Для моделі це
    //    «фото, які стосуються цього питання» — і trigger, і reply-target
    //    логічно належать до того, на що користувач зараз дивиться.
    //    Recent історія не несе фото-блоків, тільки текст.
    const currentPhotos = fetched
      .filter((p): p is FetchedPhoto => p !== null)
      .map((f) => ({ mime: f.mime, base64: f.base64 }));

    // 9. Історія — текстом. Фото в ній замінюємо описами: кешовані безкоштовно,
    //    нових за одну відповідь не більше describeMaxPerReply, від найновіших.
    //    Фото, які вже йдуть живими (тригер, гілка), описувати не треба.
    const liveUniqueIds = new Set(allRefs.map((p) => p.uniqueId));
    const describeCtx = { chatId, userId, userName };
    let describeBudget = deps.visionEnabled ? deps.describeMaxPerReply : 0;
    const notesByRow = new Map<number, string[]>();
    const noteByPhoto = new Map<string, string>();
    for (let i = recentRows.length - 1; i >= 0; i--) {
      const row = recentRows[i];
      if (!row) continue;
      const notes: string[] = [];
      for (const photo of row.photos.slice(0, deps.maxPhotosPerAlbum)) {
        if (liveUniqueIds.has(photo.uniqueId)) continue;
        const described = await deps.describePhoto(photo, describeCtx, {
          allowGenerate: describeBudget > 0,
        });
        if (described?.generated) describeBudget -= 1;
        if (described) {
          notes.push(described.text);
          noteByPhoto.set(photo.uniqueId, described.text);
        }
      }
      notesByRow.set(i, notes);
    }
    const historyRows = context ? [] : recentRows;
    const recent: RecentMessage[] = historyRows.map((row, i) => ({
      senderName: displayWithHandle(row.senderName, deps.usernameOf(row.senderId)),
      text: row.text,
      photos: [],
      photoNotes: notesByRow.get(i) ?? [],
      photoCount: row.photos.length,
    }));
    const extendedContext = context
      ? `${deps.contextPrompt}\n\nІсторія чату, ${recentRows.length} повідомлень:\n${renderThreadedTranscript(
          recentRows,
          (id) => noteByPhoto.get(id) ?? null,
          deps.usernameOf,
        )}`
      : undefined;

    // Інструкції адміна йдуть у блок чату (разом із профілями), щоб персона
    // лишалась спільним кешем для всіх чатів. Промпт пошуку — у персону: у
    // пошукового запиту й так інший префікс через tools.
    const base = deps.persona(model, digestModel, deps.chatSettings.getPersona(chatId));
    const persona = search
      ? `${base}\n\n${factcheck ? deps.factcheckPrompt : deps.searchPrompt}`
      : recall
        ? `${base}\n\n${deps.recallPrompt}`
        : base;
    const instructions = deps.instructionStore.list(chatId).map((i) => i.text);
    const adaptation = deps.adaptationStore?.latest(chatId) ?? null;
    const { system, userMessage } = buildLlmRequest(
      {
        senderName: displayWithHandle(userName, ctx.from?.username),
        text,
        photos: currentPhotos,
      },
      recent,
      persona,
      profiles,
      thread,
      deps.now(),
      {
        instructions,
        ...(adaptation
          ? { adaptation: { text: adaptation.text, version: adaptation.version } }
          : {}),
        cacheTtl: deps.cacheTtl,
        recentStableCount,
        ownReplies,
        ...(extendedContext ? { extendedContext } : {}),
      },
    );

    try {
      const reply = search
        ? await deps.llmClient.reply(
            system,
            userMessage,
            model,
            deps.replyMaxTokens + SEARCH_EXTRA_TOKENS,
            { tools: [webSearchTool(deps.searchMaxUses)] },
          )
        : recall
          ? await deps.llmClient.reply(
              system,
              userMessage,
              model,
              deps.replyMaxTokens + SEARCH_EXTRA_TOKENS,
              {
                tools: [chatSearchTool()],
                toolHandlers: {
                  [CHAT_SEARCH_TOOL]: makeChatSearchHandler({
                    db: deps.db,
                    chatId,
                    exclude: (senderId) => deps.isIgnored(senderId, chatId),
                  }),
                },
                maxToolRounds: deps.recallMaxUses,
              },
            )
          : await deps.llmClient.reply(
              system,
              userMessage,
              model,
              deps.replyMaxTokens + (context ? CONTEXT_EXTRA_TOKENS : 0),
            );
      const cost = deps.llmCallStore.costOf(model, reply);

      deps.llmCallStore.record({
        ...baseRecord,
        status: "ok",
        inputTokens: reply.inputTokens,
        outputTokens: reply.outputTokens,
        cacheReadTokens: reply.cacheReadTokens,
        cacheWriteTokens: reply.cacheWriteTokens,
        ...(cost !== null ? { costUsd: cost } : {}),
      });

      deps.log.debug(
        {
          chatId,
          userId,
          inputTokens: reply.inputTokens,
          outputTokens: reply.outputTokens,
          cost,
          photosSent: currentPhotos.length,
          searches: reply.webSearchRequests ?? 0,
          toolCalls: reply.toolCalls ?? 0,
          ...(context ? { contextRequested: context.count, contextUsed: recentRows.length } : {}),
        },
        "llm reply ok",
      );

      if (reply.stopReason === "pause_turn" || reply.stopReason === "max_tokens") {
        deps.log.warn({ chatId, userId, stopReason: reply.stopReason }, "llm reply cut short");
      }

      // Порожній текст буває, коли модель вичерпала бюджет або сервер зупинив цикл
      // пошуку (pause_turn) до фінальної відповіді. На порожньому Telegram впаде.
      // Fable ще й відмовляє класифікатором (refusal): тоді це не «загубила».
      const replyText =
        reply.text.trim() ||
        (reply.stopReason === "refusal"
          ? "Про це не буду."
          : factcheck
            ? "Не змогла перевірити: нічого не знайшла."
            : search
              ? "Нічого путнього не знайшла."
              : recall
                ? "Нічого такого не пригадую."
                : "Загубила думку, спитай ще раз.");
      const sources = search ? (reply.sources ?? []).slice(0, MAX_SOURCES) : [];
      // Довга відповідь іде кількома повідомленнями, як дайджест. Джерела
      // дописуємо лише до останнього шматка й лише при надсиланні: в історію
      // вони не йдуть, щоб не засмічувати контекст.
      // Так само, лише при надсиланні, кажемо про врізане число.
      const capped = context !== undefined && context.count > contextCount;
      const cappedNote = capped ? `\n\n(Більше ${contextCount} повідомлень за раз не читаю.)` : "";
      const chunks = splitForTelegram(replyText, TELEGRAM_MAX_CHARS - cappedNote.length);
      const lastIdx = chunks.length - 1;
      const sentAll: Array<{ message_id: number; date: number }> = [];
      for (const [i, chunk] of chunks.entries()) {
        const isLast = i === lastIdx;
        const outgoing = isLast ? withSources(chunk, sources) + cappedNote : chunk;
        sentAll.push(
          await ctx.reply(outgoing, {
            ...(i === 0 ? { reply_to_message_id: replyTo } : {}),
            ...(isLast && sources.length > 0
              ? { link_preview_options: { is_disabled: true } }
              : {}),
          }),
        );
      }
      // Зберігаємо власну відповідь — без цього reply-chain «user → bot → user»
      // не зможе пройтися назад до фото. Кожен шматок — окремим рядком, бо
      // відповісти можуть на будь-який з них.
      try {
        for (const [i, sent] of sentAll.entries()) {
          deps.appendMessage({
            chatId,
            messageId: sent.message_id,
            ts: sent.date * 1000,
            senderId: deps.botUserId,
            senderName: deps.botName,
            text: chunks[i] ?? "",
            kind: "text",
            replyTo: { messageId: replyTo, authorId: userId, authorName: userName },
          });
        }
      } catch (persistErr) {
        // Не валимо UX через помилку запису — просто логуємо.
        deps.log.warn(
          { err: persistErr instanceof Error ? persistErr.message : persistErr },
          "failed to persist bot reply",
        );
      }
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      deps.llmCallStore.record({ ...baseRecord, status: "error", errorMessage });
      deps.log.error({ err: errorMessage, chatId, userId }, "llm reply failed");
      await ctx.reply("Щось не вийшло, спробуй пізніше.", { reply_to_message_id: replyTo });
    }
  } finally {
    stopTyping();
  }
}

// Re-export for tests
export type { RecentMessageRow };
