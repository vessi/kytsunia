import type { MessageInput } from "../../core/types.js";
import type { Db } from "./db.js";

export type MessageAppender = (input: MessageInput) => void;

// Повертає true, якщо повідомлення було в DB і текст оновлено.
export type MessageEditor = (chatId: number, messageId: number, text: string) => boolean;

/**
 * Створює функцію appendMessage з cached prepared statement.
 * INSERT OR IGNORE: при колізії (chat_id, msg_id) залишаємо першу версію.
 * Правки приходять окремою подією edited_message і йдуть через makeMessageEditor.
 */
export function makeMessageAppender(db: Db): MessageAppender {
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO messages (
      chat_id, msg_id, ts, sender_id, sender_name,
      reply_to_id, reply_to_author_id, reply_to_author_name,
      text, kind, forward_chat_id,
      photo_file_id, photo_unique_id, media_group_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  return (input) => {
    stmt.run(
      input.chatId,
      input.messageId,
      input.ts,
      input.senderId,
      input.senderName,
      input.replyTo?.messageId ?? null,
      input.replyTo?.authorId ?? null,
      input.replyTo?.authorName ?? null,
      input.text,
      input.kind,
      input.forwardOrigin?.chatId ?? null,
      input.photoFileId ?? null,
      input.photoUniqueId ?? null,
      input.mediaGroupId ?? null,
    );
  };
}

/**
 * Оновлює текст (або caption) уже збереженого повідомлення після edited_message.
 * Тільки текст: медіа в Telegram при редагуванні не міняється так, щоб це нас
 * цікавило, а reply_to і sender незмінні за визначенням. Повідомлення, якого
 * в DB немає (старіше за історію бота), мовчки пропускаємо.
 */
export function makeMessageEditor(db: Db): MessageEditor {
  const stmt = db.prepare("UPDATE messages SET text = ? WHERE chat_id = ? AND msg_id = ?");
  return (chatId, messageId, text) => stmt.run(text, chatId, messageId).changes > 0;
}

export type RecentMessageRow = {
  // msg_id лідера логічного повідомлення: на нього можна відповісти.
  msgId: number;
  ts: number;
  senderId: number;
  senderName: string;
  text: string;
  kind: string;
  // Для альбому — масив з кількома елементами в порядку msg_id (тобто ts ASC).
  // Для одиночного фото — один елемент. Для тексту без фото — порожній масив.
  photos: ReadonlyArray<{ fileId: string; uniqueId: string }>;
  mediaGroupId: string | null;
  // На що це відповідь. msg_id може вказувати й на фото-сіблінга альбому, тому
  // для пошуку цілі серед рядків є memberIds.
  replyToId: number | null;
  replyToAuthorName: string | null;
  // Усі msg_id логічного повідомлення: один, а в альбому — по одному на фото.
  memberIds: readonly number[];
};

interface RawRow {
  ts: number;
  msg_id: number;
  sender_id: number;
  sender_name: string;
  text: string;
  kind: string;
  photo_file_id: string | null;
  photo_unique_id: string | null;
  media_group_id: string | null;
  reply_to_id: number | null;
  reply_to_author_name: string | null;
}

/**
 * Повертає до limit «логічних» повідомлень. Фото без caption теж рахуються.
 *
 * Альбоми Telegram приходять як N окремих update-ів з одним media_group_id,
 * тільки на одному з них є caption. Тут вони сходяться в одне повідомлення з
 * масивом photos[]; sender/text/ts беруться з найранішого запису групи (caption
 * зазвичай на ньому). Інші учасники альбому не «займають слот» у LIMIT.
 */
export function getRecentMessages(
  db: Db,
  chatId: number,
  limit: number,
  excludeMsgId?: number,
  // Лише повідомлення з msg_id більшим за це (для якореного вікна).
  afterMsgId = 0,
  // Лише повідомлення з msg_id не більшим за це: вікно назад від довільного
  // повідомлення, разом із ним.
  untilMsgId = Number.MAX_SAFE_INTEGER,
): RecentMessageRow[] {
  // Беремо «лідерів» альбомів і одинаків. Лідер альбому — рядок з мінімальним
  // msg_id у групі: саме на ньому зазвичай caption.
  // Беремо з запасом і фільтруємо в JS, бо сам LIMIT по сирих рядках включав би
  // фото-сіблінгів і обрізав би текст.
  const rawStmt = db.prepare(`
    SELECT ts, msg_id, sender_id, sender_name, text, kind,
           photo_file_id, photo_unique_id, media_group_id,
           reply_to_id, reply_to_author_name
    FROM messages
    WHERE chat_id = ?
      AND msg_id != ?
      AND msg_id > ?
      AND msg_id <= ?
      AND (text != '' OR photo_file_id IS NOT NULL)
    ORDER BY ts DESC
    LIMIT ?
  `);

  // Запас в 5x грубо покриває альбоми до 5 фото; при більших — другий проход добере.
  const fetchLimit = Math.max(limit * 5, limit + 20);
  const raw = rawStmt.all(
    chatId,
    excludeMsgId ?? 0,
    afterMsgId,
    untilMsgId,
    fetchLimit,
  ) as RawRow[];

  // Згортаємо в логічні повідомлення: по media_group_id (для альбомів) або по
  // msg_id (для одинаків).
  const groups = new Map<string, RawRow[]>();
  for (const r of raw) {
    const key = r.media_group_id ? `g:${r.media_group_id}` : `m:${r.msg_id}`;
    const arr = groups.get(key);
    if (arr) arr.push(r);
    else groups.set(key, [r]);
  }

  // Сортуємо логічні повідомлення за ts найранішого члена і беремо top N
  // (DESC у часі, бо дальше реверс).
  const logicals = [...groups.values()].sort((a, b) => {
    const aMin = Math.min(...a.map((x) => x.ts));
    const bMin = Math.min(...b.map((x) => x.ts));
    return bMin - aMin;
  });
  const topN = logicals.slice(0, limit);

  // Якщо в LIMIT потрапив альбом, у якого не всі фото — добираємо сіблінгів
  // другим запитом (рідкісний edge case при дуже великих альбомах).
  const partialGroupIds = topN
    .filter((g) => g[0]?.media_group_id)
    .map((g) => g[0]?.media_group_id as string);

  if (partialGroupIds.length > 0) {
    const placeholders = partialGroupIds.map(() => "?").join(",");
    const siblingStmt = db.prepare(`
      SELECT ts, msg_id, sender_id, sender_name, text, kind,
             photo_file_id, photo_unique_id, media_group_id,
             reply_to_id, reply_to_author_name
      FROM messages
      WHERE chat_id = ? AND media_group_id IN (${placeholders})
      ORDER BY msg_id ASC
    `);
    const siblings = siblingStmt.all(chatId, ...partialGroupIds) as RawRow[];

    const fullGroups = new Map<string, RawRow[]>();
    for (const r of siblings) {
      const id = r.media_group_id as string;
      const arr = fullGroups.get(id);
      if (arr) arr.push(r);
      else fullGroups.set(id, [r]);
    }
    // Замінюємо часткові групи в topN на повні (зберігаючи порядок).
    for (let i = 0; i < topN.length; i++) {
      const cur = topN[i];
      if (!cur) continue;
      const head = cur[0];
      if (!head?.media_group_id) continue;
      const full = fullGroups.get(head.media_group_id);
      if (full) topN[i] = full;
    }
  }

  // Кожна група → один RecentMessageRow. Сортування фото по msg_id ASC.
  const rows = topN.map<RecentMessageRow>((group) => {
    const sorted = [...group].sort((a, b) => a.msg_id - b.msg_id);
    // Беремо метадані з рядка з caption, якщо є; інакше з найранішого.
    const withText = sorted.find((r) => r.text && r.text !== "") ?? sorted[0];
    const head = withText ?? sorted[0];
    if (!head) {
      throw new Error("empty message group");
    }
    const photos = sorted
      .filter((r) => r.photo_file_id && r.photo_unique_id)
      .map((r) => ({
        fileId: r.photo_file_id as string,
        uniqueId: r.photo_unique_id as string,
      }));

    return {
      ts: head.ts,
      msgId: head.msg_id,
      senderId: head.sender_id,
      senderName: head.sender_name,
      text: head.text ?? "",
      kind: head.kind,
      photos,
      mediaGroupId: head.media_group_id,
      replyToId: head.reply_to_id,
      replyToAuthorName: head.reply_to_author_name,
      memberIds: sorted.map((r) => r.msg_id),
    };
  });

  // Reverse: chronological order (oldest → newest), як було раніше.
  return rows.reverse();
}

/**
 * Якорене вікно історії для кешування. Звичайне «останні N» зсувається на
 * одне повідомлення щоразу, тож його префікс ніколи не збігається з кешем.
 * Тут початок вікна рухається кроками по step (за msg_id). Розмір — від step
 * до 2*step повідомлень.
 *
 * Стабільний лише префікс вікна: завершений відрізок (anchor, anchor+step],
 * який не змінюється, поки max msg_id не перейде наступну межу кроку. Новіші
 * повідомлення дописуються в хвіст з кожною реплікою в чаті, тож кешувати їх
 * разом із префіксом марно: блок змінювався б щоразу й платив би за запис
 * кешу на кожному виклику. stableCount — скільки перших рядків належать до
 * стабільного префікса; решту треба віддавати моделі без cache_control.
 *
 * Якщо в id є дірки і повідомлень у вікні менше за step — беремо звичайні
 * останні step, щоб не втрачати контекст заради кешу; тоді стабільного
 * префікса немає (stableCount 0).
 */
export type AnchoredWindow = {
  rows: RecentMessageRow[];
  stableCount: number;
};

export function getAnchoredRecentWindow(
  db: Db,
  chatId: number,
  step: number,
  excludeMsgId?: number,
): AnchoredWindow {
  const maxRow = db
    .prepare(
      `SELECT MAX(msg_id) as max_id FROM messages
       WHERE chat_id = ? AND msg_id != ? AND (text != '' OR photo_file_id IS NOT NULL)`,
    )
    .get(chatId, excludeMsgId ?? 0) as { max_id: number | null };
  if (maxRow.max_id === null) return { rows: [], stableCount: 0 };
  const anchor = Math.floor(maxRow.max_id / step) * step - step;
  const rows = getRecentMessages(db, chatId, step * 2, excludeMsgId, anchor);
  if (rows.length >= step) {
    const stableEnd = anchor + step;
    let stableCount = 0;
    while (stableCount < rows.length && (rows[stableCount]?.msgId ?? Infinity) <= stableEnd) {
      stableCount++;
    }
    return { rows, stableCount };
  }
  return { rows: getRecentMessages(db, chatId, step, excludeMsgId), stableCount: 0 };
}

export function getAnchoredRecentMessages(
  db: Db,
  chatId: number,
  step: number,
  excludeMsgId?: number,
): RecentMessageRow[] {
  return getAnchoredRecentWindow(db, chatId, step, excludeMsgId).rows;
}

export type OwnReplyRow = {
  msgId: number;
  ts: number;
  text: string;
  replyToAuthorName: string | null;
};

/** Останні limit власних реплік бота від sinceTs, від старішої до новішої. */
export function getOwnRecentReplies(
  db: Db,
  chatId: number,
  botUserId: number,
  limit: number,
  sinceTs: number,
): OwnReplyRow[] {
  const rows = db
    .prepare(
      `SELECT msg_id AS msgId, ts, text, reply_to_author_name AS replyToAuthorName
       FROM messages
       WHERE chat_id = ? AND sender_id = ? AND ts >= ? AND text != ''
       ORDER BY ts DESC, msg_id DESC
       LIMIT ?`,
    )
    .all(chatId, botUserId, sinceTs, limit) as OwnReplyRow[];
  return rows.reverse();
}

// Повнотекстовий пошук («Кицюня, пригадай …»).

export type MessageSearchParams = {
  // Довільні слова; у FTS-запит перетворює toFtsQuery.
  query: string;
  // Підрядок імені автора без урахування регістру. Фільтрується в JS, бо
  // LIKE і lower() у SQLite без ICU не знають кирилиці.
  sender?: string;
  // Межі часу в мс: [afterTs, beforeTs).
  afterTs?: number;
  beforeTs?: number;
  limit: number;
  // Кого не показувати (ігноровані, забанені): їхні рядки є в базі, але в
  // контекст моделі їх не даємо, як і їхні фото.
  exclude?: (senderId: number) => boolean;
};

export type MessageSearchHit = {
  msgId: number;
  ts: number;
  senderId: number;
  senderName: string;
  text: string;
  replyToAuthorName: string | null;
};

export type MessageSearchResult = {
  // Від найновіших до найстарших, не більше за limit.
  hits: MessageSearchHit[];
  // Скільки збіглося всього (до SEARCH_SCAN_CAP), щоб модель знала, чи звужувати.
  total: number;
};

// Скільки рядків читати з індексу до фільтрів у JS. Хіт у чаті — десятки,
// не тисячі; стеля береже від «а*» на всю історію.
const SEARCH_SCAN_CAP = 500;

/**
 * Довільні слова → безпечний FTS5-запит: кожне слово в лапках і з префіксним
 * «*», усі слова обовʼязкові (неявний AND). Лапки й оператори з вхідного
 * тексту не доходять до парсера FTS, бо ріжемо по всьому, що не літера й не
 * цифра: «памʼять» стає "пам"* "ять"*, і це краще за синтаксичну помилку.
 * Слова з однієї літери відкидаємо: "а"* збіглося б із половиною чату.
 * Повертає null, якщо шукати нема чого.
 */
export function toFtsQuery(raw: string): string | null {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const token of raw.split(/[^\p{L}\p{N}]+/u)) {
    const t = token.toLocaleLowerCase("uk-UA");
    if (t.length < 2 || seen.has(t)) continue;
    seen.add(t);
    terms.push(`"${t}"*`);
  }
  return terms.length > 0 ? terms.join(" ") : null;
}

interface SearchRow {
  msg_id: number;
  ts: number;
  sender_id: number;
  sender_name: string | null;
  text: string;
  reply_to_author_name: string | null;
}

export function searchMessages(
  db: Db,
  chatId: number,
  params: MessageSearchParams,
): MessageSearchResult {
  const fts = toFtsQuery(params.query);
  if (fts === null) return { hits: [], total: 0 };

  // Row-value IN замість join-у: у FTS5 MATCH пишеться через імʼя таблиці, а
  // з аліасом це не працює.
  const rows = db
    .prepare(
      `SELECT msg_id, ts, sender_id, sender_name, text, reply_to_author_name
       FROM messages
       WHERE chat_id = ?
         AND ts >= ? AND ts < ?
         AND (chat_id, msg_id) IN (
           SELECT chat_id, msg_id FROM messages_fts WHERE messages_fts MATCH ? AND chat_id = ?
         )
       ORDER BY ts DESC
       LIMIT ?`,
    )
    .all(
      chatId,
      params.afterTs ?? 0,
      params.beforeTs ?? Number.MAX_SAFE_INTEGER,
      fts,
      chatId,
      SEARCH_SCAN_CAP,
    ) as SearchRow[];

  const senderNeedle = params.sender?.trim().toLocaleLowerCase("uk-UA") ?? "";
  const filtered = rows.filter((r) => {
    if (params.exclude?.(r.sender_id)) return false;
    if (!senderNeedle) return true;
    return (r.sender_name ?? "").toLocaleLowerCase("uk-UA").includes(senderNeedle);
  });

  return {
    total: filtered.length,
    hits: filtered.slice(0, Math.max(params.limit, 0)).map((r) => ({
      msgId: r.msg_id,
      ts: r.ts,
      senderId: r.sender_id,
      senderName: r.sender_name ?? "",
      text: r.text,
      replyToAuthorName: r.reply_to_author_name,
    })),
  };
}
