import Anthropic from "@anthropic-ai/sdk";

export type ReplySource = {
  url: string;
  title: string | null;
};

export type LlmReply = {
  text: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  // Частина cacheWriteTokens із TTL 1h: вона дорожча за пʼятихвилинну.
  cacheWrite1hTokens?: number;
  // Optional: справжній клієнт заповнює завжди, фейкові клієнти в тестах можуть пропускати.
  webSearchRequests?: number;
  sources?: ReplySource[];
  stopReason?: string | null;
  // Скільки сторінок web_fetch справді прочитав; невдалі спроби не рахуються.
  pagesFetched?: number;
  // Скільки разів модель викликала клієнтські інструменти (chat_search тощо).
  toolCalls?: number;
};

export type ImageContent = {
  type: "image";
  source: {
    type: "base64";
    media_type: "image/jpeg" | "image/png" | "image/webp" | "image/gif";
    data: string;
  };
};

export type TextContent = {
  type: "text";
  text: string;
};

export type UserContent = string | Array<TextContent | ImageContent>;

// Життя кешу. 5m — запис 1.25x від ціни входу, 1h — 2x; читання однакові.
// Для чату з паузами між зверненнями година окупається з другого ж виклику.
export type CacheTtl = "5m" | "1h";

// Anthropic system-блок. cache_control: ephemeral робить префікс кандидатом на
// prompt cache. Ставити лише на стабільну частину префікса.
export type SystemBlock = {
  type: "text";
  text: string;
  cache_control?: { type: "ephemeral"; ttl?: CacheTtl };
};

export type SystemContent = string | SystemBlock[];

// Клієнтський інструмент: бере input з tool_use, повертає текст tool_result.
// Кинута помилка йде моделі як is_error, а не валить відповідь.
export type ClientToolHandler = (input: unknown) => Promise<string> | string;

export type ReplyOptions = {
  tools?: Anthropic.ToolUnion[];
  // Обробники клієнтських інструментів за name. Серверні (web_search) крутить
  // сам API, їм обробник не потрібен.
  toolHandlers?: Record<string, ClientToolHandler>;
  // Стеля раундів «tool_use → tool_result». Після останнього модель мусить
  // відповісти текстом (tool_choice none).
  maxToolRounds?: number;
};

export type LlmClient = {
  reply: (
    system: SystemContent,
    userMessage: UserContent,
    model: string,
    maxTokens?: number,
    options?: ReplyOptions,
  ) => Promise<LlmReply>;
};

const DEFAULT_MAX_TOKENS = 500;

/**
 * Базова версія web search, а не новіша web_search_20260209 з динамічною
 * фільтрацією: на коротких чат-запитах новіша відповідала ~30 с проти ~5 с,
 * коштувала дорожче й додавала ~6k токенів опису інструмента в кожен запит.
 * Країну не передаємо: country "UA" API відхиляє, часовий пояс приймає.
 */
export function webSearchTool(maxUses: number): Anthropic.WebSearchTool20250305 {
  return {
    type: "web_search_20250305",
    name: "web_search",
    max_uses: maxUses,
    user_location: { type: "approximate", timezone: "Europe/Kyiv" },
  };
}

/** Читання сторінки за адресою, яка вже є в розмові, лише з одного домену. */
export function webFetchTool(domain: string): Anthropic.WebFetchTool20250910 {
  return {
    type: "web_fetch_20250910",
    name: "web_fetch",
    max_uses: 2,
    allowed_domains: [domain],
    max_content_tokens: 20_000,
  };
}

/**
 * Витягує фінальну відповідь із content.
 *
 * З пошуком content виглядає як [text?, server_tool_use, web_search_tool_result, text, text…]:
 * текст до пошуку — це «зараз гляну», а фінальна відповідь розбита на кілька
 * text-блоків по межах цитат. Тому беремо лише хвіст text-блоків після останнього
 * не-текстового блоку і клеїмо без роздільника: це шматки одного тексту.
 */
export function extractReply(content: readonly Anthropic.ContentBlock[]): {
  text: string;
  sources: ReplySource[];
} {
  let start = content.length;
  while (start > 0 && content[start - 1]?.type === "text") start--;
  const tail = content
    .slice(start)
    .filter((block): block is Anthropic.TextBlock => block.type === "text");

  const seen = new Set<string>();
  const sources: ReplySource[] = [];
  for (const block of tail) {
    for (const citation of block.citations ?? []) {
      if (citation.type !== "web_search_result_location" || seen.has(citation.url)) continue;
      seen.add(citation.url);
      sources.push({ url: citation.url, title: citation.title });
    }
  }

  return {
    text: tail
      .map((block) => block.text)
      .join("")
      .trim(),
    sources,
  };
}

type CreateMessage = (
  params: Anthropic.MessageCreateParamsNonStreaming,
) => Promise<Anthropic.Message>;

const DEFAULT_MAX_TOOL_ROUNDS = 3;

export function makeLlmClient(apiKey: string): LlmClient {
  const client = new Anthropic({ apiKey });
  return makeLlmClientFrom((params) => client.messages.create(params));
}

/**
 * Клієнт поверх функції create: у проді це SDK, у тестах фейк. Один виклик
 * reply — це цикл: поки модель зупиняється на tool_use клієнтського
 * інструмента, виконуємо його й повертаємо результат наступним ходом. Токени
 * всіх раундів сумуються, бо для обліку це одна відповідь.
 */
export function makeLlmClientFrom(create: CreateMessage): LlmClient {
  return {
    reply: async (system, userMessage, model, maxTokens, options) => {
      const messages: Anthropic.MessageParam[] = [{ role: "user", content: userMessage }];
      const handlers = options?.toolHandlers ?? {};
      const maxRounds = options?.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS;
      const usage = {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        cacheWrite1h: 0,
        webSearch: 0,
      };
      let pagesFetched = 0;
      let toolCalls = 0;

      for (let round = 0; ; round++) {
        // Після стелі раундів інструменти лишаються в запиті (API вимагає їх,
        // поки в messages є tool_use), але викликати їх більше не можна.
        const exhausted = round >= maxRounds;
        const response = await create({
          model,
          max_tokens: maxTokens ?? DEFAULT_MAX_TOKENS,
          system,
          messages,
          ...(options?.tools ? { tools: options.tools } : {}),
          ...(exhausted && options?.tools ? { tool_choice: { type: "none" } } : {}),
        });

        usage.input += response.usage.input_tokens;
        usage.output += response.usage.output_tokens;
        usage.cacheRead += response.usage.cache_read_input_tokens ?? 0;
        usage.cacheWrite += response.usage.cache_creation_input_tokens ?? 0;
        usage.cacheWrite1h += response.usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
        usage.webSearch += response.usage.server_tool_use?.web_search_requests ?? 0;

        pagesFetched += response.content.filter(
          (block) =>
            block.type === "web_fetch_tool_result" && block.content.type === "web_fetch_result",
        ).length;

        const toolUses = response.content.filter(
          (block): block is Anthropic.ToolUseBlock => block.type === "tool_use",
        );
        if (response.stop_reason !== "tool_use" || toolUses.length === 0 || exhausted) {
          const { text, sources } = extractReply(response.content);
          return {
            text,
            inputTokens: usage.input,
            outputTokens: usage.output,
            cacheReadTokens: usage.cacheRead,
            cacheWriteTokens: usage.cacheWrite,
            cacheWrite1hTokens: usage.cacheWrite1h,
            webSearchRequests: usage.webSearch,
            sources,
            stopReason: response.stop_reason,
            pagesFetched,
            toolCalls,
          };
        }

        toolCalls += toolUses.length;
        const results = await Promise.all(
          toolUses.map((use): Promise<Anthropic.ToolResultBlockParam> => runTool(use, handlers)),
        );
        messages.push({ role: "assistant", content: response.content });
        messages.push({ role: "user", content: results });
      }
    },
  };
}

async function runTool(
  use: Anthropic.ToolUseBlock,
  handlers: Record<string, ClientToolHandler>,
): Promise<Anthropic.ToolResultBlockParam> {
  const handler = handlers[use.name];
  if (!handler) {
    return {
      type: "tool_result",
      tool_use_id: use.id,
      content: `Інструмента ${use.name} немає.`,
      is_error: true,
    };
  }
  try {
    return { type: "tool_result", tool_use_id: use.id, content: await handler(use.input) };
  } catch (err) {
    return {
      type: "tool_result",
      tool_use_id: use.id,
      content: err instanceof Error ? err.message : String(err),
      is_error: true,
    };
  }
}
