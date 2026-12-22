import type { Context } from "grammy";
import { replyInChunks } from "../chunks.js";
import type { ModelPriceStore } from "../storage/model-prices.js";
import { webFetchTool } from "./anthropic.js";
import type { InvokeLlmDeps } from "./invoke.js";
import { formatPrice } from "./pricing.js";
import { modelDisplayName, PRICE_PROMPT } from "./prompts.js";

export const PRICING_URL = "https://platform.claude.com/docs/en/about-claude/pricing";

export type PriceLookupDeps = Pick<
  InvokeLlmDeps,
  | "llmClient"
  | "llmCallStore"
  | "chatSettings"
  | "model"
  | "digestModel"
  | "persona"
  | "replyMaxTokens"
  | "startTyping"
  | "now"
  | "log"
> & { modelPrices: Pick<ModelPriceStore, "get"> };

/**
 * Кицюня сама відкриває офіційну сторінку цін і каже адміну, скільки коштує
 * модель цього чату. У базу нічого не пише: ціну записує лише команда адміна.
 * Команда адмінська, тож добових лімітів не зʼїдає (вага 0).
 */
export async function invokePriceLookup(
  ctx: Context,
  replyTo: number,
  deps: PriceLookupDeps,
): Promise<void> {
  const chatId = ctx.chat?.id ?? 0;
  const model = deps.chatSettings.getModel(chatId) ?? deps.model;
  const digestModel = deps.chatSettings.getDigestModel(chatId) ?? deps.digestModel;
  const saved = deps.modelPrices.get(model);
  const savedLine = saved
    ? `У таблиці для ${model}: ${formatPrice(saved)}.`
    : `У таблиці ціни для ${model} ще немає.`;
  const record = {
    ts: deps.now(),
    chatId,
    userId: ctx.from?.id ?? 0,
    userName: ctx.from?.first_name ?? "",
    triggerMsgId: replyTo,
    model,
    weight: 0,
  };

  const stopTyping = deps.startTyping(ctx);
  try {
    const persona = deps.persona(model, digestModel, deps.chatSettings.getPersona(chatId));
    const reply = await deps.llmClient.reply(
      `${persona}\n\n${PRICE_PROMPT}`,
      // web_fetch відкриває лише адреси, які вже є в розмові.
      `Скільки зараз коштує модель ${modelDisplayName(model)} (${model})? Сторінка цін: ${PRICING_URL}`,
      model,
      deps.replyMaxTokens,
      { tools: [webFetchTool("platform.claude.com")] },
    );
    const cost = deps.llmCallStore.costOf(model, reply);
    deps.llmCallStore.record({
      ...record,
      status: "ok",
      inputTokens: reply.inputTokens,
      outputTokens: reply.outputTokens,
      cacheReadTokens: reply.cacheReadTokens,
      cacheWriteTokens: reply.cacheWriteTokens,
      ...(cost !== null ? { costUsd: cost } : {}),
    });

    // Сторінка не відкрилась — тексту не віримо: цифри були б із памʼяті моделі.
    const text = reply.text.trim();
    const found =
      text && (reply.pagesFetched ?? 0) > 0
        ? text
        : "Не змогла прочитати ціну на сторінці Anthropic, тож цифр не вигадую.";
    await replyInChunks(ctx, `${found}\n\n${savedLine}\nДжерело: ${PRICING_URL}`, replyTo, {
      link_preview_options: { is_disabled: true },
    });
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    deps.llmCallStore.record({ ...record, status: "error", errorMessage });
    deps.log.error({ err: errorMessage, chatId, model }, "price lookup failed");
    await ctx.reply(`Подивитись ціну не вийшло. ${savedLine}\nСторінка цін: ${PRICING_URL}`, {
      reply_to_message_id: replyTo,
      link_preview_options: { is_disabled: true },
    });
  } finally {
    stopTyping();
  }
}
