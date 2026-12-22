import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import {
  extractReply,
  makeLlmClientFrom,
  webSearchTool,
} from "../../../src/shell/llm/anthropic.js";

// Блоки у формі, в якій їх повертає API; поля, які extractReply не читає, опущено.
function blocks(...items: Array<Record<string, unknown>>): Anthropic.ContentBlock[] {
  return items as unknown as Anthropic.ContentBlock[];
}

function text(value: string, citations: Array<Record<string, unknown>> | null = null) {
  return { type: "text", text: value, citations };
}

const toolUse = {
  type: "server_tool_use",
  id: "srv_1",
  name: "web_search",
  input: { query: "курс" },
};
const toolResult = { type: "web_search_tool_result", tool_use_id: "srv_1", content: [] };

describe("extractReply", () => {
  it("returns a single text block as is", () => {
    expect(extractReply(blocks(text("Я компʼютер!"))).text).toBe("Я компʼютер!");
  });

  it("ignores thinking before the answer", () => {
    const content = blocks({ type: "thinking", thinking: "", signature: "s" }, text("4."));
    expect(extractReply(content).text).toBe("4.");
  });

  it("glues answer fragments split by citations without a separator", () => {
    // Реальна форма відповіді з пошуку: одне речення приходить двома блоками.
    const content = blocks(
      toolUse,
      toolResult,
      text("Шмигаль очолює Міністерство оборони"),
      text(" — з липня 2025-го."),
    );
    expect(extractReply(content).text).toBe(
      "Шмигаль очолює Міністерство оборони — з липня 2025-го.",
    );
  });

  it("drops text written before the search", () => {
    const content = blocks(text("Зараз гляну."), toolUse, toolResult, text("Курс 44,55."));
    expect(extractReply(content).text).toBe("Курс 44,55.");
  });

  it("returns empty text when the turn stopped on a tool call", () => {
    expect(extractReply(blocks(text("Шукаю…"), toolUse)).text).toBe("");
  });

  it("collects unique web sources from the answer's citations", () => {
    const nbu = {
      type: "web_search_result_location",
      url: "https://bank.gov.ua/rate",
      title: "НБУ",
      cited_text: "…",
      encrypted_index: "x",
    };
    const doc = {
      type: "char_location",
      cited_text: "…",
      document_index: 0,
      document_title: null,
      start_char_index: 0,
      end_char_index: 1,
    };
    const content = blocks(
      toolUse,
      toolResult,
      text("Курс ", [nbu]),
      text("44,55", [nbu, doc]),
      text("."),
    );
    expect(extractReply(content).sources).toEqual([
      { url: "https://bank.gov.ua/rate", title: "НБУ" },
    ]);
  });
});

describe("webSearchTool", () => {
  it("uses the basic tool with the Kyiv timezone and no country", () => {
    const tool = webSearchTool(3);
    expect(tool).toMatchObject({ type: "web_search_20250305", name: "web_search", max_uses: 3 });
    expect(tool.user_location).toEqual({ type: "approximate", timezone: "Europe/Kyiv" });
  });
});

describe("makeLlmClientFrom: client tool loop", () => {
  type Params = Anthropic.MessageCreateParamsNonStreaming;

  function message(
    content: Array<Record<string, unknown>>,
    stopReason: string,
    usage: Partial<Anthropic.Usage> = {},
  ): Anthropic.Message {
    return {
      id: "msg",
      type: "message",
      role: "assistant",
      model: "m",
      content: blocks(...content),
      stop_reason: stopReason,
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 5, ...usage },
    } as unknown as Anthropic.Message;
  }

  const useSearch = (id: string, query: string) => ({
    type: "tool_use",
    id,
    name: "chat_search",
    input: { query },
  });

  function fakeCreate(responses: Anthropic.Message[]) {
    const calls: Params[] = [];
    const create = async (params: Params) => {
      calls.push(params);
      const next = responses.shift();
      if (!next) throw new Error("no more responses");
      return next;
    };
    return { create, calls };
  }

  it("reports how many cache-write tokens were hour-long", async () => {
    const { create } = fakeCreate([
      message([text("ok")], "end_turn", {
        cache_creation_input_tokens: 300,
        cache_creation: { ephemeral_1h_input_tokens: 200, ephemeral_5m_input_tokens: 100 },
      }),
    ]);
    const reply = await makeLlmClientFrom(create).reply("SYS", "привіт", "m");
    expect(reply).toMatchObject({ cacheWriteTokens: 300, cacheWrite1hTokens: 200 });
  });

  it("counts only pages that web_fetch actually read", async () => {
    const page = (content: Record<string, unknown>) => ({ type: "web_fetch_tool_result", content });
    const { create } = fakeCreate([
      message(
        [
          page({ type: "web_fetch_tool_result_error", error_code: "url_not_accessible" }),
          page({ type: "web_fetch_result", url: "https://platform.claude.com/x" }),
          text("Готово."),
        ],
        "end_turn",
      ),
    ]);
    const reply = await makeLlmClientFrom(create).reply("SYS", "ціна?", "m");
    expect(reply.pagesFetched).toBe(1);
    expect(reply.text).toBe("Готово.");
  });

  it("runs the handler, feeds the result back and returns the final text with summed usage", async () => {
    const { create, calls } = fakeCreate([
      message([text("Гляну."), useSearch("tu_1", "сінабон")], "tool_use", {
        input_tokens: 100,
        output_tokens: 20,
      }),
      message([text("Оля їла сінабон 12.03.")], "end_turn", {
        input_tokens: 150,
        output_tokens: 30,
        cache_read_input_tokens: 90,
      }),
    ]);
    const handler = vi.fn(async (input: unknown) => `знайдено: ${JSON.stringify(input)}`);
    const client = makeLlmClientFrom(create);

    const reply = await client.reply("SYS", "Кицюня, пригадай сінабон", "m", 700, {
      tools: [{ name: "chat_search", input_schema: { type: "object" } }],
      toolHandlers: { chat_search: handler },
    });

    expect(handler).toHaveBeenCalledWith({ query: "сінабон" });
    expect(reply.text).toBe("Оля їла сінабон 12.03.");
    expect(reply.toolCalls).toBe(1);
    expect(reply.inputTokens).toBe(250);
    expect(reply.outputTokens).toBe(50);
    expect(reply.cacheReadTokens).toBe(90);

    expect(calls).toHaveLength(2);
    const second = calls[1]?.messages ?? [];
    expect(second).toHaveLength(3);
    expect(second[1]?.role).toBe("assistant");
    expect(second[2]).toEqual({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "tu_1", content: 'знайдено: {"query":"сінабон"}' },
      ],
    });
    expect(calls[1]?.tool_choice).toBeUndefined();
  });

  it("returns a handler error to the model as is_error instead of failing the reply", async () => {
    const { create, calls } = fakeCreate([
      message([useSearch("tu_1", "x")], "tool_use"),
      message([text("Не вийшло пошукати.")], "end_turn"),
    ]);
    const client = makeLlmClientFrom(create);
    const reply = await client.reply("SYS", "q", "m", 700, {
      tools: [{ name: "chat_search", input_schema: { type: "object" } }],
      toolHandlers: {
        chat_search: () => {
          throw new Error("база впала");
        },
      },
    });
    expect(reply.text).toBe("Не вийшло пошукати.");
    expect(calls[1]?.messages[2]?.content).toEqual([
      { type: "tool_result", tool_use_id: "tu_1", content: "база впала", is_error: true },
    ]);
  });

  it("answers an unknown tool with an error result", async () => {
    const { create, calls } = fakeCreate([
      message([{ type: "tool_use", id: "tu_9", name: "nope", input: {} }], "tool_use"),
      message([text("ок")], "end_turn"),
    ]);
    await makeLlmClientFrom(create).reply("SYS", "q", "m", 700, {
      tools: [],
      toolHandlers: {},
    });
    expect(calls[1]?.messages[2]?.content).toEqual([
      {
        type: "tool_result",
        tool_use_id: "tu_9",
        content: "Інструмента nope немає.",
        is_error: true,
      },
    ]);
  });

  it("forces a text answer once the round cap is reached", async () => {
    const { create, calls } = fakeCreate([
      message([useSearch("tu_1", "a")], "tool_use"),
      message([useSearch("tu_2", "b")], "tool_use"),
      message([text("Нічого не знайшла.")], "end_turn"),
    ]);
    const handler = vi.fn(async () => "нічого");
    const reply = await makeLlmClientFrom(create).reply("SYS", "q", "m", 700, {
      tools: [{ name: "chat_search", input_schema: { type: "object" } }],
      toolHandlers: { chat_search: handler },
      maxToolRounds: 2,
    });
    expect(handler).toHaveBeenCalledTimes(2);
    expect(reply.toolCalls).toBe(2);
    expect(reply.text).toBe("Нічого не знайшла.");
    expect(calls[0]?.tool_choice).toBeUndefined();
    expect(calls[1]?.tool_choice).toBeUndefined();
    expect(calls[2]?.tool_choice).toEqual({ type: "none" });
  });

  it("does not loop when no client tools are involved", async () => {
    const { create, calls } = fakeCreate([message([text("Привіт.")], "end_turn")]);
    const reply = await makeLlmClientFrom(create).reply("SYS", "q", "m");
    expect(reply.text).toBe("Привіт.");
    expect(reply.toolCalls).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.tools).toBeUndefined();
    expect(calls[0]?.max_tokens).toBe(500);
  });
});
