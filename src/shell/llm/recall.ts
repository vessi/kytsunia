import type Anthropic from "@anthropic-ai/sdk";
import type { Db } from "../storage/db.js";
import { type MessageSearchHit, searchMessages } from "../storage/messages.js";
import { messageLink } from "../tg-links.js";
import { formatKyivDate, formatKyivTime } from "../time.js";
import type { ClientToolHandler } from "./anthropic.js";

export const CHAT_SEARCH_TOOL = "chat_search";

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 20;
// Довгі репліки обрізаємо: 20 збігів по кілометру кожен — це тисячі токенів
// заради одного «а що там казали».
const MAX_TEXT_CHARS = 400;

/**
 * Опис інструмента для моделі. Параметри вузькі й передбачувані: довільність
 * запиту користувача перекладає в них сама модель.
 */
export function chatSearchTool(): Anthropic.Tool {
  return {
    name: CHAT_SEARCH_TOOL,
    description:
      "Повнотекстовий пошук по збереженій історії цього чату. Повертає збіги від найновіших до найстаріших з датою й автором. Шукає за початком слова: «сінабон» знайде й «сінабона», й «сінабоном». Усі слова запиту мають бути в одному повідомленні, тому краще одне-два слова, а не фраза. Якщо нічого немає, спробуй синонім чи інший корінь. Якщо збігів забагато, звузь автором або датами.",
    input_schema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Одне-три ключові слова через пробіл, коренями без закінчень. Без лапок та операторів.",
        },
        sender: {
          type: "string",
          description: "Частина імені автора, якщо шукаєш репліки конкретної людини.",
        },
        after: {
          type: "string",
          description: "Дата YYYY-MM-DD: лише повідомлення від цього дня включно (за Києвом).",
        },
        before: {
          type: "string",
          description: "Дата YYYY-MM-DD: лише повідомлення до цього дня, не включно (за Києвом).",
        },
        limit: {
          type: "integer",
          description: `Скільки найновіших збігів повернути, 1–${MAX_LIMIT}. За замовчуванням ${DEFAULT_LIMIT}.`,
        },
      },
      required: ["query"],
    },
  };
}

export type ChatSearchDeps = {
  db: Db;
  chatId: number;
  // Чиї репліки не показувати (ігноровані, забанені).
  exclude: (senderId: number) => boolean;
};

/**
 * Початок календарного дня «YYYY-MM-DD» за Києвом у мс, або null для сміття.
 * Зсув Києва беремо на опівніч UTC того ж дня: на межі переведення годинника
 * це може помилитись на годину, що для фільтра по днях не важить.
 */
export function kyivDateToTs(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const utcMidnight = Date.UTC(y, mo - 1, d);
  if (Number.isNaN(utcMidnight)) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Kyiv",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMidnight));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  const asIfUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  const offset = asIfUtc - utcMidnight;
  return utcMidnight - offset;
}

function formatHit(chatId: number, hit: MessageSearchHit): string {
  const when = `${formatKyivDate(hit.ts)} ${formatKyivTime(hit.ts)}`;
  const text =
    hit.text.length > MAX_TEXT_CHARS ? `${hit.text.slice(0, MAX_TEXT_CHARS)}…` : hit.text;
  const reply = hit.replyToAuthorName ? ` (у відповідь ${hit.replyToAuthorName})` : "";
  const link = messageLink(chatId, hit.msgId);
  const ref = link ? ` ${link}` : "";
  return `[${when}] ${hit.senderName}${reply}:${ref}\n${text}`;
}

type ToolInput = {
  query?: unknown;
  sender?: unknown;
  after?: unknown;
  before?: unknown;
  limit?: unknown;
};

/**
 * Обробник chat_search. Повертає текст для tool_result; на кривий вхід кидає
 * помилку, яка дійде до моделі як is_error, і вона переформулює.
 */
export function makeChatSearchHandler(deps: ChatSearchDeps): ClientToolHandler {
  return (raw) => {
    const input = (raw ?? {}) as ToolInput;
    if (typeof input.query !== "string" || input.query.trim() === "") {
      throw new Error("Потрібен query: одне-три ключові слова.");
    }
    const afterTs = typeof input.after === "string" ? kyivDateToTs(input.after) : undefined;
    const beforeTs = typeof input.before === "string" ? kyivDateToTs(input.before) : undefined;
    if (afterTs === null || beforeTs === null) {
      throw new Error("Дата має бути у форматі YYYY-MM-DD.");
    }
    const limitRaw = typeof input.limit === "number" ? Math.trunc(input.limit) : DEFAULT_LIMIT;
    const limit = Math.min(Math.max(limitRaw, 1), MAX_LIMIT);

    const result = searchMessages(deps.db, deps.chatId, {
      query: input.query,
      ...(typeof input.sender === "string" && input.sender.trim() ? { sender: input.sender } : {}),
      ...(afterTs !== undefined ? { afterTs } : {}),
      ...(beforeTs !== undefined ? { beforeTs } : {}),
      limit,
      exclude: deps.exclude,
    });

    if (result.total === 0) return "Нічого не знайдено.";
    const header =
      result.total > result.hits.length
        ? `Збігів: ${result.total}, показую ${result.hits.length} найновіших. Звузь запит автором чи датами, щоб побачити решту.`
        : `Збігів: ${result.total}.`;
    return [header, ...result.hits.map((h) => formatHit(deps.chatId, h))].join("\n\n");
  };
}
