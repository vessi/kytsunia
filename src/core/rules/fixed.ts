import type { Action, DynamicRuleSpec, ForwardResponse, MessageInput, State } from "../types.js";

export type FixedRule = {
  name: string;
  pattern: RegExp;
  // Чи працює команда без коми («Кицюня пошукай …»), див. execRule. Не задано —
  // так. false — ні: без коми фраза двозначна («Кицюня модель гарна») або
  // помилка задорога. RegExp — лише якщо й він збігся з текстом.
  withoutComma?: false | RegExp;
  // null — правило «не для цього автора» (адмінська команда від не-адміна):
  // matcher іде далі, і фраза дістається моделі як звичайне звернення.
  // [] — правило спрацювало, але робити нічого (наприклад, кривий аргумент).
  produce: (input: MessageInput, match: RegExpExecArray, state: State) => Action[] | null;
};

// Імʼя на самому початку повідомлення, далі пробіл замість коми або кома без
// пробілу. Посеред фрази кома лишається обовʼязковою: «вчора кицюня забудь…».
const LOOSE_ADDRESS = /^(\s*кицюн[яюеі])(?:\s*,\s*|\s+)/i;

/**
 * Збіг правила з текстом: спершу як написано, потім — якщо правило дозволяє —
 * з комою, дописаною після імені. Шаблони правил лишаються простими.
 */
export function execRule(rule: FixedRule, text: string): RegExpExecArray | null {
  const strict = rule.pattern.exec(text);
  if (strict) return strict;
  if (rule.withoutComma === false || !LOOSE_ADDRESS.test(text)) return null;
  if (rule.withoutComma && !rule.withoutComma.test(text)) return null;
  return rule.pattern.exec(text.replace(LOOSE_ADDRESS, "$1, "));
}

/**
 * Команди, для яких shell має дістати з Telegram адмінів чату. Груба перевірка,
 * точну роблять правила. Команда, якої тут немає, адмінам чату не працюватиме.
 */
export const CHAT_ADMIN_COMMAND_RE =
  /(К|к)ицюн(я|ю|е|і)(?:\s*,\s*|\s+)(не ігноруй|ігноруй|кого ігноруєш|онови профілі|забудь .+\.(гіф|стікер)|додай реакцію на канал|прибери реакцію з каналу|реакції на канали|контекст)/i;

type ActorRole = "owner" | "moderator" | "chat_admin" | "none";

/**
 * Хто пише: адмін бота, модератор чату (адмін з правом обмежувати), простий
 * адмін чату чи ніхто з них. Адміни чату приходять із Telegram через shell і
 * є лише для команд, яким вони потрібні.
 */
function actorRole(input: MessageInput, state: State): ActorRole {
  if (state.policy.adminUserId === input.senderId) return "owner";
  if (state.policy.chatModeratorUserIds?.has(input.senderId)) return "moderator";
  if (state.policy.chatAdminUserIds?.has(input.senderId)) return "chat_admin";
  return "none";
}

// Назва гіфки чи стікера стає regex-шаблоном (див. dynamic.ts). Спецсимволи
// regex у назві або ламали б шаблон (і matcher на кожному повідомленні), або
// давали б катастрофічний backtracking. Крапку не забороняємо: з нею вже
// записані старі правила, і вона безпечна.
const UNSAFE_RULE_NAME = /[\\^$*+?()[\]{}|]/;

function isSafeRuleName(name: string): boolean {
  return !UNSAFE_RULE_NAME.test(name);
}

function unsafeNameReply(input: MessageInput): Action {
  return {
    kind: "reply_text",
    text: "Без спецсимволів у назві, будь ласка: лише літери, цифри, пробіли й розділові знаки.",
    replyTo: input.messageId,
  };
}

function channelLabel(channelId: number, title: string | undefined): string {
  return title ? `«${title}»` : String(channelId);
}

function notChannelForwardReply(input: MessageInput): Action {
  return {
    kind: "reply_text",
    text: "Відповідай цією командою на повідомлення, переслане з каналу.",
    replyTo: input.messageId,
  };
}

// Реакція на канал зберігає копію file_id, тож переживає «забудь»: кажемо про
// це. Називаємо лише канали, на які відповідаємо в цьому чаті.
function forgetReplyText(saved: DynamicRuleSpec, state: State): string {
  const labels = new Map<number, string>();
  const { global, chat } = state.forwardResponses;
  for (const r of [...global.values(), ...chat.values()]) {
    if (r.fileId === saved.fileId) labels.set(r.channelId, channelLabel(r.channelId, r.title));
  }
  if (labels.size === 0) return "Забула";
  const channels = `${labels.size === 1 ? "каналу" : "каналів"} ${[...labels.values()].join(", ")}`;
  const media = saved.type === "gif" ? "цією гіфкою" : "цим стікером";
  return `Забула, але на пости з ${channels} й далі відповідаю ${media}`;
}

/**
 * «4/20/0.2», «$4 / $20 / $0,2», «4 20 0.2» → ціни. Порядок перевіряємо: вихід
 * завжди дорожчий за вхід, а читання кешу дешевше, тож переплутані числа не
 * зіпсують звіт мовчки.
 */
function parseModelPrice(arg: string): { input: number; output: number; cacheRead: number } | null {
  const num = String.raw`\$?(\d+(?:[.,]\d+)?)`;
  const m = new RegExp(String.raw`^${num}(?:\s*/\s*|\s+)${num}(?:\s*/\s*|\s+)${num}$`).exec(arg);
  if (!m) return null;
  const [input, output, cacheRead] = m.slice(1).map((n) => Number(n.replace(",", "."))) as [
    number,
    number,
    number,
  ];
  if (cacheRead <= 0 || cacheRead >= input || input >= output) return null;
  return { input, output, cacheRead };
}

export const fixedRules: FixedRule[] = [
  {
    // Лише голе «Кицюня!» як усе повідомлення. «Дякую, Кицюня!» чи «Кицюня!
    // Як справи?» — звернення, їх веде LLM-fallback.
    name: "address_react",
    pattern: /^\s*(К|к)ицюн(я|ю|е|і)!+\s*$/i,
    produce: () => [{ kind: "react", emoji: "🤔" }],
  },
  {
    name: "human_or_computer",
    pattern: /(К|к)ицюн(я|ю|е|і), ти людина чи компʼютер\?/i,
    produce: (input) => [{ kind: "reply_text", text: "Я компʼютер!", replyTo: input.messageId }],
  },
  {
    name: "discipline",
    pattern: /(К|к)ицюн(я|ю|е|і), виховуй/i,
    produce: (input) => [
      {
        kind: "discipline_with_random_insult",
        replyTo: input.replyTo?.messageId ?? input.messageId,
      },
    ],
  },
  {
    name: "ack_save",
    pattern: /(К|к)ицюн(я|ю|е|і), запишись!/i,
    produce: (input) => [
      {
        kind: "reply_text",
        text: "Дядя, ти дурак? Автоматично зберігаюсь вже",
        replyTo: input.messageId,
      },
    ],
  },
  {
    name: "say_in_chat",
    pattern: /(К|к)ицюн(я|ю|е|і), скажи в (-\d*) (.*)/i,
    produce: (input, match, state) => {
      // Admin only. Тиха ігнорація для не-адмінів — не розкриваємо існування команди.
      if (state.policy.adminUserId !== input.senderId) return null;
      const chatIdStr = match[3];
      const text = match[4];
      if (!chatIdStr || !text) return [];
      const chatId = Number.parseInt(chatIdStr, 10);
      if (Number.isNaN(chatId)) return [];
      return [{ kind: "send_message_to_chat", chatId, text }];
    },
  },
  {
    name: "leave_chat_by_id",
    pattern: /(К|к)ицюн(я|ю|е|і), покинь (-\d+)[\s!?.]*$/i,
    produce: (input, match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      const chatId = Number.parseInt(match[3] ?? "", 10);
      if (Number.isNaN(chatId)) return [];
      return [{ kind: "leave_chat", chatId, replyTo: input.messageId, replyChatId: input.chatId }];
    },
  },
  {
    name: "leave_here",
    pattern: /(К|к)ицюн(я|ю|е|і), покинь (?:цей )?чат[\s!?.]*$/i,
    produce: (input, _match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      return [
        {
          kind: "leave_chat",
          chatId: input.chatId,
          replyTo: input.messageId,
          replyChatId: input.chatId,
        },
      ];
    },
  },
  {
    name: "list_all",
    pattern: /(К|к)ицюн(я|ю|е|і), список!/i,
    produce: (input, _match, state) => {
      const fixedPatterns = fixedRules.map((r) => r.pattern.source);
      const dynamicPatterns = state.dynamic.map((d) => d.pattern);
      const all = [...fixedPatterns, ...dynamicPatterns].join("\n");
      return [{ kind: "reply_text", text: all, replyTo: input.messageId }];
    },
  },
  {
    name: "register_gif",
    pattern: /(К|к)ицюн(я|ю|е|і), запиши як (.+)\.гіф/i,
    produce: (input, match) => {
      const name = match[3];
      const fileId = input.replyTo?.animationFileId;
      if (!name || !fileId) return [];
      if (!isSafeRuleName(name)) return [unsafeNameReply(input)];
      return [
        { kind: "register_dynamic_rule", spec: { pattern: `${name}.гіф`, type: "gif", fileId } },
        { kind: "reply_text", text: `Записала як ${name}`, replyTo: input.messageId },
      ];
    },
  },
  {
    name: "register_sticker",
    pattern: /(К|к)ицюн(я|ю|е|і), запиши як (.+)\.стікер/i,
    produce: (input, match) => {
      const name = match[3];
      const fileId = input.replyTo?.stickerFileId;
      if (!name || !fileId) return [];
      if (!isSafeRuleName(name)) return [unsafeNameReply(input)];
      return [
        {
          kind: "register_dynamic_rule",
          spec: { pattern: `${name}.стікер`, type: "sticker", fileId },
        },
        { kind: "reply_text", text: `Записала як ${name}`, replyTo: input.messageId },
      ];
    },
  },
  {
    name: "forget_gif",
    pattern: /(К|к)ицюн(я|ю|е|і), забудь (.+)\.гіф/i,
    produce: (input, match, state) => {
      // Правила спільні для всіх чатів: видаляє лише адмін бота чи модератор чату.
      const role = actorRole(input, state);
      if (role === "none" || role === "chat_admin") return null;
      const name = match[3];
      if (!name) return [];
      const pattern = `${name}.гіф`;
      const saved = state.dynamic.find((d) => d.pattern === pattern);
      if (!saved) {
        return [{ kind: "reply_text", text: "Такого правила немає", replyTo: input.messageId }];
      }
      return [
        { kind: "forget_dynamic_rule", pattern },
        {
          kind: "reply_text",
          text: forgetReplyText(saved, state),
          replyTo: input.messageId,
        },
      ];
    },
  },
  {
    name: "forget_sticker",
    pattern: /(К|к)ицюн(я|ю|е|і), забудь (.+)\.стікер/i,
    produce: (input, match, state) => {
      // Правила спільні для всіх чатів: видаляє лише адмін бота чи модератор чату.
      const role = actorRole(input, state);
      if (role === "none" || role === "chat_admin") return null;
      const name = match[3];
      if (!name) return [];
      const pattern = `${name}.стікер`;
      const saved = state.dynamic.find((d) => d.pattern === pattern);
      if (!saved) {
        return [{ kind: "reply_text", text: "Такого правила немає", replyTo: input.messageId }];
      }
      return [
        { kind: "forget_dynamic_rule", pattern },
        {
          kind: "reply_text",
          text: forgetReplyText(saved, state),
          replyTo: input.messageId,
        },
      ];
    },
  },
  {
    // Додає каналу реакцію з уже записаної гіфки чи стікера: команда має йти
    // у відповідь на пост, пересланий з каналу. Адмін бота ставить її для всіх
    // чатів, будь-який адмін чату — лише для свого.
    name: "add_forward_reaction",
    pattern: /(К|к)ицюн(я|ю|е|і), додай реакцію на канал (.+)\.(гіф|стікер)/i,
    produce: (input, match, state) => {
      const role = actorRole(input, state);
      if (role === "none") return null;
      const name = match[3];
      const ext = match[4]?.toLowerCase();
      if (!name || !ext) return [];
      const origin = input.replyTo?.forwardOrigin;
      if (!origin) return [notChannelForwardReply(input)];
      // Точна рівність рядка, як у forget_gif: назву не компілюємо в regex.
      const key = `${name}.${ext}`;
      const saved = state.dynamic.find((d) => d.pattern === key);
      if (!saved) {
        return [
          {
            kind: "reply_text",
            text: `Не знаю ${key}. Спершу запиши: «Кицюня, запиши як ${key}» у відповідь на гіфку чи стікер.`,
            replyTo: input.messageId,
          },
        ];
      }
      const scope = role === "owner" ? "global" : "chat";
      const verb = state.forwardResponses[scope].has(origin.chatId) ? "Замінила" : "Додала";
      const where = scope === "global" ? "в усіх чатах" : "у цьому чаті";
      // Реакція чату переважає спільну: інакше адмін бота не зрозуміє, чому тут стара.
      const shadowed = scope === "global" && state.forwardResponses.chat.has(origin.chatId);
      return [
        {
          kind: "set_forward_response",
          chatId: input.chatId,
          scope,
          response: {
            channelId: origin.chatId,
            type: saved.type,
            fileId: saved.fileId,
            ...(origin.title ? { title: origin.title } : {}),
          },
        },
        {
          kind: "reply_text",
          text: `${verb} реакцію на канал ${channelLabel(origin.chatId, origin.title)} ${where}${shadowed ? ". Але в цьому чаті діє своя, від його адміна" : ""}`,
          replyTo: input.messageId,
        },
      ];
    },
  },
  {
    // Прибирає реакцію каналу. Адмін чату знімає лише реакцію свого чату, адмін
    // бота — і спільну, і тутешню (як «не ігноруй»). Термінатор у класі — бо \b
    // у JS regex ASCII-only і не спрацьовує між кириличними літерами.
    name: "remove_forward_reaction",
    pattern: /(К|к)ицюн(я|ю|е|і), прибери реакцію з каналу(?:[!?.\s,]|$)/i,
    produce: (input, _match, state) => {
      const role = actorRole(input, state);
      if (role === "none") return null;
      const origin = input.replyTo?.forwardOrigin;
      if (!origin) return [notChannelForwardReply(input)];
      const channelId = origin.chatId;
      const { global, chat } = state.forwardResponses;
      const reply = (text: string): Action => ({
        kind: "reply_text",
        text,
        replyTo: input.messageId,
      });
      const label = channelLabel(channelId, origin.title);
      const base = { kind: "remove_forward_response" as const, chatId: input.chatId, channelId };
      const removeChat: Action[] = chat.has(channelId) ? [{ ...base, scope: "chat" }] : [];

      if (role === "owner") {
        const removeGlobal: Action[] = global.has(channelId) ? [{ ...base, scope: "global" }] : [];
        const removed = [...removeGlobal, ...removeChat];
        if (removed.length === 0) return [reply("Для цього каналу реакції немає")];
        const where = removeGlobal.length > 0 ? "в усіх чатах" : "у цьому чаті";
        return [...removed, reply(`Прибрала реакцію з каналу ${label} ${where}`)];
      }

      if (removeChat.length > 0) {
        const rest = global.has(channelId) ? ". Тепер тут діє спільна, від адміна бота" : "";
        return [...removeChat, reply(`Прибрала реакцію з каналу ${label} у цьому чаті${rest}`)];
      }
      return [
        reply(
          global.has(channelId)
            ? "Цю реакцію поставив адмін бота для всіх чатів, це не мені знімати. Можеш додати свою, вона тут переважить."
            : "Для цього каналу реакції немає",
        ),
      ];
    },
  },
  {
    // «Кицюня, реакції на канали» — що діє в цьому чаті: свої й спільні.
    name: "list_forward_reactions",
    pattern: /(К|к)ицюн(я|ю|е|і), реакції на канали[\s!?.]*$/i,
    produce: (input, _match, state) => {
      if (actorRole(input, state) === "none") return null;
      const { global, chat } = state.forwardResponses;
      const line = (r: ForwardResponse): string => {
        // Правило могли забути, а реакція живе далі: тоді назви вже немає.
        const name = state.dynamic.find((d) => d.fileId === r.fileId)?.pattern;
        const media = name ?? (r.type === "gif" ? "гіфка без назви" : "стікер без назви");
        return `${channelLabel(r.channelId, r.title)}: ${media}`;
      };
      const own = [...chat.values()].map(line);
      const shared = [...global.values()].filter((r) => !chat.has(r.channelId)).map(line);
      const lines = [
        ...(own.length > 0 ? ["Лише в цьому чаті:", ...own] : []),
        ...(shared.length > 0 ? ["В усіх чатах:", ...shared] : []),
      ];
      const text = lines.length > 0 ? lines.join("\n") : "На канали поки не реагую.";
      return [{ kind: "reply_text", text, replyTo: input.messageId }];
    },
  },
  {
    // Має йти після forget_gif / forget_sticker, щоб "забудь Х.гіф/.стікер"
    // забирали ті правила раніше. Термінатор у класі — бо \b у JS regex
    // ASCII-only і не спрацьовує між кириличними літерами.
    name: "opt_out_profile",
    pattern: /(К|к)ицюн(я|ю|е|і), забудь мене(?:[!?.\s,]|$)/i,
    produce: (input) => [
      { kind: "opt_out_profile", userId: input.senderId, replyTo: input.messageId },
    ],
  },
  {
    // Підтримуємо обидва апострофи: ʼ (правильний) і ' (типовий ASCII).
    name: "opt_in_profile",
    pattern: /(К|к)ицюн(я|ю|е|і), запам(ʼ|')ятай мене(?:[!?.\s,]|$)/i,
    produce: (input) => [
      { kind: "opt_in_profile", userId: input.senderId, replyTo: input.messageId },
    ],
  },
  {
    name: "opt_out_status",
    withoutComma: /знаєш[\s!?.]*$/i,
    pattern: /(К|к)ицюн(я|ю|е|і), ти мене знаєш\??/i,
    produce: (input) => [
      { kind: "report_opt_out_status", userId: input.senderId, replyTo: input.messageId },
    ],
  },
  {
    name: "list_gifs",
    pattern: /(К|к)ицюн(я|ю|е|і), які знаєш гіфки\?/i,
    produce: (input, _match, state) => {
      const names = state.dynamic
        .filter((d) => d.type === "gif")
        .map((d) => d.pattern.replace(".гіф", ""));
      const text = names.length > 0 ? names.join("\n") : "Список порожній";
      return [{ kind: "reply_text", text, replyTo: input.messageId }];
    },
  },
  {
    name: "list_stickers",
    pattern: /(К|к)ицюн(я|ю|е|і), які знаєш стікери\?/i,
    produce: (input, _match, state) => {
      const names = state.dynamic
        .filter((d) => d.type === "sticker")
        .map((d) => d.pattern.replace(".стікер", ""));
      const text = names.length > 0 ? names.join("\n") : "Список порожній";
      return [{ kind: "reply_text", text, replyTo: input.messageId }];
    },
  },
  {
    // «Кицюня, дайджест», «Кицюня, дай дайджест за 300», «Кицюня, дайджест 50».
    // Число опційне — без нього shell підставить дефолт із конфіга.
    name: "digest",
    withoutComma: /дай дайджест|дайджест(?:\s+(?:за\s+)?\d+)?[\s!?.]*$/i,
    pattern: /(К|к)ицюн(я|ю|е|і), (?:дай )?дайджест(?:\s+(?:за\s+)?(\d+))?/i,
    produce: (input, match) => {
      const raw = match[3];
      const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
      return [
        {
          kind: "invoke_digest",
          replyTo: input.messageId,
          ...(Number.isNaN(parsed) ? {} : { count: parsed }),
        },
      ];
    },
  },
  {
    // «Кицюня, пошукай курс долара», так само «поищи», «знайди», «загугли». Без тексту — шукаємо за повідомленням чи
    // фото, на яке відповіли. Роздільник після «пошукай» обовʼязковий, щоб не
    // ловити «пошукайте».
    name: "web_search",
    pattern: /(К|к)ицюн(я|ю|е|і), (?:пошукай|поищи|знайди|загугли)(?:[\s,:!?.]+([\s\S]*))?$/i,
    produce: (input, match) => {
      const typed = match[3]?.trim() ?? "";
      const query = typed || input.replyTo?.text?.trim() || "";
      if (!query && !input.replyTo) {
        return [{ kind: "reply_text", text: "Що шукати?", replyTo: input.messageId }];
      }
      return [{ kind: "invoke_web_search", replyTo: input.messageId, query }];
    },
  },
  {
    // «Кицюня, фактчек: Київ заснували 1500 років тому» або «Кицюня, фактчек»
    // у відповідь на повідомлення чи фото. Той самий конвейєр, що й пошук,
    // інший лише промпт — роль Касандри.
    name: "factcheck",
    withoutComma: /факт[\s-]?чек\s*(?:[:!?.]|$)/i,
    pattern: /(К|к)ицюн(я|ю|е|і), факт[\s-]?чек(?:[\s,:!?.]+([\s\S]*))?$/i,
    produce: (input, match) => {
      const typed = match[3]?.trim() ?? "";
      const claim = typed || input.replyTo?.text?.trim() || "";
      if (!claim && !input.replyTo) {
        return [{ kind: "reply_text", text: "Що перевіряти?", replyTo: input.messageId }];
      }
      return [{ kind: "invoke_factcheck", replyTo: input.messageId, claim }];
    },
  },
  {
    // «Кицюня, пригадай, що Оля казала про сінабон» або «Кицюня, згадай …».
    // Без тексту — пригадуємо за повідомленням, на яке відповіли. Роздільник
    // після слова обовʼязковий, щоб не ловити «пригадайте». «Нагадай» — лише з
    // питальним словом («нагадай, що казала Оля»): «нагадай мені завтра» — це
    // прохання про нагадування, його веде модель.
    name: "chat_recall",
    pattern:
      /(К|к)ицюн(я|ю|е|і), (?:(?:при|з)гадай(?:[\s,:!?.]+([\s\S]*))?|нагадай(?:[\s,]+(?:мені|нам))?[\s,:]+((?:що|хто|кого|кому|коли|як|як(?:ий|а|е|і|у|ого|ої)|де|куди|звідки|чому|скільки|чи|про що)(?![а-яіїєґʼ'])[\s\S]*))$/i,
    produce: (input, match) => {
      const typed = (match[3] ?? match[4])?.trim() ?? "";
      const query = typed || input.replyTo?.text?.trim() || "";
      if (!query) {
        return [{ kind: "reply_text", text: "Що пригадати?", replyTo: input.messageId }];
      }
      return [{ kind: "invoke_chat_recall", replyTo: input.messageId, query }];
    },
  },
  {
    // «Кицюня, контекст 300. Хто тут правий?» — відповідь із вікном у 300
    // повідомлень. У відповідь на повідомлення — вікно закінчується на ньому.
    // Без питання — коментар до того, на чому вікно закінчується. Голе
    // «контекст» — підказка; «контекст тут інший» — звичайна розмова, її веде
    // модель. Адмін бота або будь-який адмін чату.
    name: "context_reply",
    pattern:
      /(К|к)ицюн(я|ю|е|і), контекст(?:\s+(\d+)(?:\s+повідомлен(?:ь|ня))?(?:[\s,:;!?.]+[\s\S]*)?|[\s!?.]*)$/i,
    produce: (input, match, state) => {
      if (actorRole(input, state) === "none") return null;
      if (!match[3]) {
        return [
          {
            kind: "reply_text",
            text: "Скільки повідомлень узяти? Наприклад: «Кицюня, контекст 300. Хто тут правий?»",
            replyTo: input.messageId,
          },
        ];
      }
      return [
        {
          kind: "invoke_context_reply",
          replyTo: input.messageId,
          count: Number.parseInt(match[3], 10),
          ...(input.replyTo ? { untilMsgId: input.replyTo.messageId } : {}),
        },
      ];
    },
  },
  {
    // «Кицюня, звіт» — за 7 днів, «Кицюня, звіт 30» — за 30. Admin only, тиха
    // ігнорація для інших, як і в say_in_chat. Роздільник після «звіт»
    // обовʼязковий, щоб не ловити «звітність».
    name: "usage_report",
    withoutComma: false,
    pattern: /(К|к)ицюн(я|ю|е|і), звіт(?:\s+(\d+))?(?:[!?.\s,]|$)/i,
    produce: (input, match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      const raw = match[3];
      const parsed = raw ? Number.parseInt(raw, 10) : 7;
      const days = Math.min(Math.max(Number.isNaN(parsed) ? 7 : parsed, 1), 90);
      return [{ kind: "report_usage", replyTo: input.messageId, days }];
    },
  },
  {
    // «Кицюня, спеціальна інструкція <текст>» — усе після команди йде в промпт
    // моделі для цього чату як є, з переносами рядків. Без тексту — беремо
    // повідомлення, на яке відповіли. Admin only, тиха ігнорація для інших.
    name: "special_instruction_add",
    withoutComma: false,
    pattern: /(К|к)ицюн(я|ю|е|і), спеціальна інструкція(?:[\s,:!?.]+([\s\S]*))?$/i,
    produce: (input, match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      const typed = match[3]?.trim() ?? "";
      const text = typed || input.replyTo?.text?.trim() || "";
      if (!text) {
        return [{ kind: "reply_text", text: "Яка інструкція?", replyTo: input.messageId }];
      }
      return [
        { kind: "add_special_instruction", replyTo: input.messageId, chatId: input.chatId, text },
      ];
    },
  },
  {
    // «Кицюня, спеціальні інструкції» — список цього чату з id і датами.
    name: "special_instructions_list",
    withoutComma: false,
    pattern: /(К|к)ицюн(я|ю|е|і), спеціальні інструкції(?:[!?.\s,]|$)/i,
    produce: (input, _match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      return [
        { kind: "list_special_instructions", replyTo: input.messageId, chatId: input.chatId },
      ];
    },
  },
  {
    // «Кицюня, забудь інструкцію 3» (можна з #) — id зі списку.
    name: "special_instruction_remove",
    pattern: /(К|к)ицюн(я|ю|е|і), забудь інструкцію\s+#?(\d+)/i,
    produce: (input, match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      const id = Number.parseInt(match[3] ?? "", 10);
      if (Number.isNaN(id)) return [];
      return [
        { kind: "remove_special_instruction", replyTo: input.messageId, chatId: input.chatId, id },
      ];
    },
  },
  {
    // «Кицюня, модель дайджесту [haiku|скинь]». Стоїть перед chat_model, бо
    // той інакше зʼїв би «дайджесту haiku» як назву моделі.
    name: "digest_model",
    withoutComma: false,
    pattern: /(К|к)ицюн(я|ю|е|і), модель дайджесту(?:\s*[!?.]*$|[\s:]+(.+?)[\s!?.]*$)/i,
    produce: (input, match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      const arg = match[3]?.trim() ?? "";
      const base = { replyTo: input.messageId, chatId: input.chatId };
      if (!arg) return [{ kind: "show_digest_model", ...base }];
      if (/^(скинь|скинути|дефолт|за замовчуванням)$/i.test(arg)) {
        return [{ kind: "reset_digest_model", ...base }];
      }
      return [{ kind: "set_digest_model", ...base, model: arg }];
    },
  },
  {
    // «Кицюня, модель» — яка модель у цьому чаті; «Кицюня, модель opus» —
    // перемкнути; «Кицюня, модель скинь» — повернути дефолт. Admin only.
    // Після «модель» має бути кінець, розділовий знак або пробіл, щоб не
    // ловити «модельєр».
    name: "chat_model",
    withoutComma: false,
    pattern: /(К|к)ицюн(я|ю|е|і), модель(?:\s*[!?.]*$|[\s:]+(.+?)[\s!?.]*$)/i,
    produce: (input, match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      const arg = match[3]?.trim() ?? "";
      const base = { replyTo: input.messageId, chatId: input.chatId };
      if (!arg) return [{ kind: "show_chat_model", ...base }];
      if (/^(скинь|скинути|дефолт|за замовчуванням)$/i.test(arg)) {
        return [{ kind: "reset_chat_model", ...base }];
      }
      return [{ kind: "set_chat_model", ...base, model: arg }];
    },
  },
  {
    // «Кицюня, ціна моделі» — подивитись ціну моделі цього чату в Anthropic;
    // «Кицюня, ціна моделі 4/20/0.2» — записати в таблицю (вхід / вихід /
    // читання кешу, USD за мільйон токенів). Admin only.
    name: "model_price",
    withoutComma: false,
    pattern: /(К|к)ицюн(я|ю|е|і), ціна моделі(?:\s*[!?.]*$|[\s:]+(.+?)[\s!?.]*$)/i,
    produce: (input, match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      const arg = match[3]?.trim() ?? "";
      if (!arg) return [{ kind: "lookup_model_price", replyTo: input.messageId }];
      const price = parseModelPrice(arg);
      if (!price) {
        return [
          {
            kind: "reply_text",
            text: "Три числа через слеш: вхід/вихід/читання кешу, у доларах за мільйон токенів. Наприклад: «Кицюня, ціна моделі 4/20/0.2».",
            replyTo: input.messageId,
          },
        ];
      }
      return [
        { kind: "set_model_price", replyTo: input.messageId, chatId: input.chatId, ...price },
      ];
    },
  },
  {
    // «Кицюня, персона» — показати поточну; «Кицюня, персона <текст>» або
    // «Кицюня, персона» у відповідь на повідомлення з текстом — замінити;
    // «Кицюня, персона скинь» — повернути ту, що в коді. Admin only.
    name: "chat_persona",
    withoutComma: false,
    pattern: /(К|к)ицюн(я|ю|е|і), персона(?:\s*[!?.]*$|[\s:,]+([\s\S]+?)\s*$)/i,
    produce: (input, match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      const base = { replyTo: input.messageId, chatId: input.chatId };
      const typed = match[3]?.trim() ?? "";
      if (/^(скинь|скинути|дефолт|за замовчуванням)[!?.]*$/i.test(typed)) {
        return [{ kind: "reset_chat_persona", ...base }];
      }
      const text = typed || input.replyTo?.text?.trim() || "";
      if (!text) return [{ kind: "show_chat_persona", ...base }];
      return [{ kind: "set_chat_persona", ...base, text }];
    },
  },
  {
    // «Кицюня, еволюціонуй зараз» — один крок самоеволюції промпту негайно,
    // навіть якщо автоматична еволюція в чаті вимкнена. Admin only.
    name: "evolve_now",
    pattern: /(К|к)ицюн(я|ю|е|і), еволюціонуй зараз(?:[!?.\s,]|$)/i,
    produce: (input, _match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      return [{ kind: "evolve_now", replyTo: input.messageId, chatId: input.chatId }];
    },
  },
  {
    // «Кицюня, еволюціонуй» — увімкнути самоеволюцію в цьому чаті з кроком за
    // замовчуванням; «Кицюня, еволюціонуй 500» — свій крок. Admin only.
    name: "evolve_on",
    pattern: /(К|к)ицюн(я|ю|е|і), еволюціонуй(?:[\s,:]+(\d+))?[\s!?.]*$/i,
    produce: (input, match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      const base = { replyTo: input.messageId, chatId: input.chatId };
      const every = match[3] === undefined ? undefined : Number.parseInt(match[3], 10);
      return [{ kind: "set_evolve", ...base, ...(every !== undefined ? { every } : {}) }];
    },
  },
  {
    // «Кицюня, не еволюціонуй» — вимкнути; шар, що вже є, лишається. Admin only.
    name: "evolve_off",
    pattern: /(К|к)ицюн(я|ю|е|і), не еволюціонуй(?:[!?.\s,]|$)/i,
    produce: (input, _match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      return [{ kind: "stop_evolve", replyTo: input.messageId, chatId: input.chatId }];
    },
  },
  {
    // «Кицюня, еволюція» — статус і поточний шар; «… історія» — версії;
    // «… відкоти» — прибрати останню версію; «… скинь» — забути все й
    // вимкнути. Admin only. «еволюціонуй» сюди не підходить: після «еволюці»
    // має йти я/ю/ї.
    name: "evolution",
    withoutComma: false,
    pattern: /(К|к)ицюн(я|ю|е|і), еволюці[яюї](?:\s*[!?.]*$|[\s:,]+(.+?)[\s!?.]*$)/i,
    produce: (input, match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      const base = { replyTo: input.messageId, chatId: input.chatId };
      const arg = (match[3] ?? "").trim().toLowerCase();
      if (/^(скинь|скинути|забудь)$/.test(arg)) return [{ kind: "reset_evolution", ...base }];
      if (/^(відкоти|відкотись|відкотити|назад)$/.test(arg)) {
        return [{ kind: "rollback_evolution", ...base }];
      }
      if (/^(історія|версії|історію)$/.test(arg)) return [{ kind: "list_evolution", ...base }];
      return [{ kind: "show_evolution", ...base }];
    },
  },
  {
    // «Кицюня, ліміт дайджесту» — показати стелю повідомлень; «… 200» — задати;
    // «… скинь» — дефолт з конфіга. Нуль чи не число — показати. Admin only.
    name: "digest_max",
    withoutComma: false,
    pattern: /(К|к)ицюн(я|ю|е|і), ліміт дайджесту(?:\s*[!?.]*$|[\s:]+(.+?)[\s!?.]*$)/i,
    produce: (input, match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      const arg = match[3]?.trim() ?? "";
      const base = { replyTo: input.messageId, chatId: input.chatId };
      if (/^(скинь|скинути|дефолт|за замовчуванням)$/i.test(arg)) {
        return [{ kind: "reset_digest_max", ...base }];
      }
      const max = /^\d+$/.test(arg) ? Number.parseInt(arg, 10) : 0;
      if (max <= 0) return [{ kind: "show_digest_max", ...base }];
      return [{ kind: "set_digest_max", ...base, max }];
    },
  },
  {
    // «Кицюня, розкажи про учасників» — по абзацу на кожного постійного, з
    // профілів у базі. Для всіх: профілі й так без чутливого.
    name: "roster",
    pattern: /(К|к)ицюн(я|ю|е|і), розкажи про учасників(?:[!?.\s,]|$)/i,
    produce: (input) => [{ kind: "invoke_roster", replyTo: input.messageId }],
  },
  {
    // «Кицюня, не ігноруй» у відповідь на повідомлення. Адмін бота знімає
    // будь-який ігнор, модератор чату — лише ігнор свого чату.
    name: "unignore_user",
    withoutComma: /ігноруй[\s!?.]*$/i,
    pattern: /(К|к)ицюн(я|ю|е|і), не ігноруй(?:[!?.\s,]|$)/i,
    produce: (input, _match, state) => {
      const role = actorRole(input, state);
      if (role === "none" || role === "chat_admin") return null;
      const target = input.replyTo;
      if (!target) return [{ kind: "reply_text", text: "Кого?", replyTo: input.messageId }];
      return [
        {
          kind: "unignore_user",
          replyTo: input.messageId,
          chatId: input.chatId,
          userId: target.authorId,
          userName: target.authorName,
          scope: role === "owner" ? "global" : "chat",
        },
      ];
    },
  },
  {
    // «Кицюня, ігноруй» у відповідь на повідомлення людини: більше жодної
    // реакції на неї, крім «забудь мене». Адмін бота — глобально, модератор
    // чату — у своєму чаті. Себе, бота, адміна бота й адмінів чату не чіпаємо.
    name: "ignore_user",
    withoutComma: /ігноруй[\s!?.]*$/i,
    pattern: /(К|к)ицюн(я|ю|е|і), ігноруй(?:[!?.\s,]|$)/i,
    produce: (input, _match, state) => {
      const role = actorRole(input, state);
      if (role === "none" || role === "chat_admin") return null;
      const target = input.replyTo;
      if (!target) return [{ kind: "reply_text", text: "Кого?", replyTo: input.messageId }];
      const protectedTarget =
        target.authorId === state.policy.botUserId ||
        target.authorId === input.senderId ||
        (role === "moderator" &&
          (target.authorId === state.policy.adminUserId ||
            (state.policy.chatAdminUserIds?.has(target.authorId) ?? false)));
      if (protectedTarget) {
        return [{ kind: "reply_text", text: "Оце вже ні.", replyTo: input.messageId }];
      }
      return [
        {
          kind: "ignore_user",
          replyTo: input.messageId,
          chatId: input.chatId,
          userId: target.authorId,
          userName: target.authorName,
          scope: role === "owner" ? "global" : "chat",
        },
      ];
    },
  },
  {
    // «Кицюня, кого ігноруєш?» — адміну бота всіх, модератору чату — свій чат.
    name: "list_ignored",
    pattern: /(К|к)ицюн(я|ю|е|і), кого ігноруєш\??/i,
    produce: (input, _match, state) => {
      const role = actorRole(input, state);
      if (role === "none" || role === "chat_admin") return null;
      return [
        {
          kind: "list_ignored",
          replyTo: input.messageId,
          chatId: input.chatId,
          scope: role === "owner" ? "global" : "chat",
        },
      ];
    },
  },
  {
    // «Кицюня, онови профілі» — перегенерувати профілі постійних учасників
    // цього чату. Адмін бота або будь-який адмін чату.
    name: "refresh_profiles",
    pattern: /(К|к)ицюн(я|ю|е|і), онови профілі(?:[!?.\s,]|$)/i,
    produce: (input, _match, state) => {
      const role = actorRole(input, state);
      if (role === "none") return null;
      return [
        {
          kind: "refresh_profiles",
          replyTo: input.messageId,
          chatId: input.chatId,
          byOwner: role === "owner",
        },
      ];
    },
  },
  {
    // «Кицюня, оголоси: текст» — як є; «Кицюня, оголоси своїми словами: текст»
    // — переказ у персоні кожного чату. Багаторядковий текст; без тексту —
    // повідомлення, на яке відповіли. Admin only.
    name: "announce",
    withoutComma: false,
    pattern: /(К|к)ицюн(я|ю|е|і), оголоси( своїми словами)?(?:[\s,:!?.]+([\s\S]*))?$/i,
    produce: (input, match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      const typed = match[4]?.trim() ?? "";
      const text = typed || input.replyTo?.text?.trim() || "";
      if (!text) return [{ kind: "reply_text", text: "Що оголосити?", replyTo: input.messageId }];
      return [{ kind: "announce", replyTo: input.messageId, text, inPersona: Boolean(match[3]) }];
    },
  },
  {
    // «Кицюня, без оголошень» / «Кицюня, з оголошеннями» — на поточний чат. Admin only.
    name: "set_announce",
    withoutComma: false,
    pattern: /(К|к)ицюн(я|ю|е|і), (без оголошень|з оголошеннями)(?:[!?.\s,]|$)/i,
    produce: (input, match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      return [
        {
          kind: "set_announce",
          replyTo: input.messageId,
          chatId: input.chatId,
          on: match[3] === "з оголошеннями",
        },
      ];
    },
  },
  {
    // «Кицюня, хто абʼюзить?» — удари й бани. Тільки адмін бота: відповідальність
    // перед Anthropic на власнику акаунта, тож і право прощати — у нього.
    name: "list_abuse",
    pattern: /(К|к)ицюн(я|ю|е|і), хто аб(ʼ|')юзить\??/i,
    produce: (input, _match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      return [{ kind: "list_abuse", replyTo: input.messageId }];
    },
  },
  {
    // «Кицюня, пробач» у відповідь на повідомлення людини: стерти удари й бан.
    name: "forgive_abuse",
    withoutComma: false,
    pattern: /(К|к)ицюн(я|ю|е|і), пробач(?:[!?.\s,]|$)/i,
    produce: (input, _match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      const target = input.replyTo;
      if (!target) return [{ kind: "reply_text", text: "Кого?", replyTo: input.messageId }];
      return [
        {
          kind: "forgive_abuse",
          replyTo: input.messageId,
          userId: target.authorId,
          userName: target.authorName,
        },
      ];
    },
  },
  {
    // «Кицюня, реакція 30» / «реакція 30%» — шанс відповісти на згадку імені
    // посеред фрази; «Кицюня, реакція» — показати. Admin only, на поточний чат.
    name: "mention_chance",
    withoutComma: false,
    pattern: /(К|к)ицюн(я|ю|е|і), реакці[яю](?:[\s,:]+(\d+(?:[.,]\d+)?)\s*%?)?[\s!?.]*$/i,
    produce: (input, match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      const base = { replyTo: input.messageId, chatId: input.chatId };
      const raw = match[3]?.replace(",", ".");
      if (raw === undefined) return [{ kind: "show_mention_chance", ...base }];
      const percent = Number.parseFloat(raw);
      if (Number.isNaN(percent)) return [];
      return [{ kind: "set_mention_chance", ...base, chance: Math.min(percent, 100) / 100 }];
    },
  },
  {
    // «Кицюня, влазь» (дефолтний шанс), «Кицюня, влазь 5%», «Кицюня, не
    // влазь», «Кицюня, влазиш?». Admin only, на поточний чат. Без відсотка
    // chance = -1: shell підставить дефолт із конфіга.
    name: "chime_in",
    pattern:
      /(К|к)ицюн(я|ю|е|і), (не влазь|влазь|влазиш)(?:[\s,:]+(\d+(?:[.,]\d+)?)\s*%?)?(?:[!?.\s,]|$)/i,
    produce: (input, match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      const base = { replyTo: input.messageId, chatId: input.chatId };
      if (match[3] === "влазиш") return [{ kind: "show_chime_in", ...base }];
      if (match[3] === "не влазь") return [{ kind: "set_chime_in", ...base, chance: 0 }];
      const raw = match[4]?.replace(",", ".");
      const percent = raw === undefined ? undefined : Number.parseFloat(raw);
      const chance = percent === undefined || Number.isNaN(percent) ? -1 : percent / 100;
      return [{ kind: "set_chime_in", ...base, chance }];
    },
  },
  {
    // «Кицюня, опиши всі чати» / «опиши чати, в яких ти сидиш». Admin only:
    // відповідь містить назви чатів і імена людей, питати краще в особистих.
    name: "describe_chats",
    pattern: /(К|к)ицюн(я|ю|е|і), опиши (?:всі )?чати/i,
    produce: (input, _match, state) => {
      if (state.policy.adminUserId !== input.senderId) return null;
      return [{ kind: "describe_chats", replyTo: input.messageId }];
    },
  },
  {
    name: "rate_status",
    pattern: /(К|к)ицюн(я|ю|е|і), скільки в мене лишилось\??/i,
    produce: (input) => [
      {
        kind: "report_user_rate_status",
        userId: input.senderId,
        replyTo: input.messageId,
      },
    ],
  },
];
