import type { Context } from "grammy";
import type { MessageOrigin } from "grammy/types";
import type { Action, ForwardOrigin, MessageInput, MessageKind } from "../core/types.js";
import { replyInChunks } from "./chunks.js";
import { type AnnounceDeps, announce } from "./llm/announce.js";
import { type ChatsOverviewDeps, describeChats, renderOverview } from "./llm/chats-overview.js";
import type { InvokeDigestDeps } from "./llm/digest.js";
import { invokeDigest } from "./llm/digest.js";
import {
  EVOLVE_MIN_MESSAGES,
  type EvolveDeps,
  type EvolveResult,
  evolutionProgress,
  invokeEvolution,
} from "./llm/evolve.js";
import type { InvokeLlmDeps } from "./llm/invoke.js";
import { invokeLlmReply } from "./llm/invoke.js";
import { modelChoicesHelp, probeModel, resolveModel } from "./llm/models.js";
import { invokePriceLookup } from "./llm/price-lookup.js";
import { formatPrice } from "./llm/pricing.js";
import type { ProfileRefreshDeps, RefreshOptions } from "./llm/profile-refresh.js";
import { refreshProfiles } from "./llm/profile-refresh.js";
import { PERSONA_PROMPT } from "./llm/prompts.js";
import type { InvokeRosterDeps } from "./llm/roster.js";
import { invokeRoster } from "./llm/roster.js";
import { syncUsernames } from "./llm/sync-usernames.js";
import { recordSentMedia } from "./sent-media.js";
import type { AbuseStore } from "./storage/abuse.js";
import type { ChatSettingsStore } from "./storage/chat-settings.js";
import type { ForwardResponseStore } from "./storage/forward-responses.js";
import type { IgnoredUsersStore } from "./storage/ignored.js";
import type { InstructionStore } from "./storage/instructions.js";
import type { LlmCallStore } from "./storage/llm-calls.js";
import type { MessageEditor } from "./storage/messages.js";
import type { ModelPriceStore } from "./storage/model-prices.js";
import type { OptOutsStore } from "./storage/opt-outs.js";
import type { RegularsStore } from "./storage/regulars.js";
import type { DynamicRuleStore } from "./storage/rules.js";
import type { UsersStore } from "./storage/users.js";
import { formatKyivDate, formatKyivTime, startOfKyivDay } from "./time.js";
import { startTyping, type TypingStarter } from "./typing.js";
import { formatUsageReport } from "./usage-report.js";

const CHAT_ADMIN_REFRESH_INTERVAL_MS = 24 * 3600_000;
// Нижня межа кроку еволюції: частіше — це вже не спостереження, а шум.
const EVOLVE_MIN_EVERY = 20;

// 0.05 → «5%», 0.015 → «1.5%».
function pct(chance: number): string {
  return `${Number((chance * 100).toFixed(2))}%`;
}

export type ExecuteDeps = {
  insults: string[];
  rng: () => number;
  dynamicRuleStore: DynamicRuleStore;
  forwardResponseStore: ForwardResponseStore;
  // Дописує опис до вже збереженого рядка про надісланий стікер чи гіфку.
  editMessage: MessageEditor;
  llmCallStore: LlmCallStore;
  defaultDailyLimit: number;
  invokeLlmDeps: InvokeLlmDeps;
  invokeDigestDeps: InvokeDigestDeps;
  invokeRosterDeps: InvokeRosterDeps;
  optOutsStore: OptOutsStore;
  regularsStore: RegularsStore;
  ignoredUsersStore: IgnoredUsersStore;
  instructionStore: InstructionStore;
  chatSettings: ChatSettingsStore;
  // Ціни моделей для обліку витрат; нову модель адмін додає командою.
  modelPrices: ModelPriceStore;
  defaultModel: string;
  defaultDigestModel: string;
  // Глобальна стеля повідомлень у дайджесті; чат може замінити її будь-якою.
  digestMaxCount: number;
  profileRefresh: ProfileRefreshDeps;
  chatsOverview: Omit<ChatsOverviewDeps, "api">;
  // Щоб два «опиши чати» поспіль не ганяли модель двічі.
  chatsOverviewInProgress: { running: boolean };
  chimeDefaultChance: number;
  chimeMaxChance: number;
  abuseStore: AbuseStore;
  announce: Omit<AnnounceDeps, "api">;
  usersStore: UsersStore;
  profileRefreshOptions: Pick<
    RefreshOptions,
    "threshold" | "days" | "limitMessages" | "model" | "minNewMessages"
  >;
  // Чати, де оновлення профілів уже йде: другий запит поспіль не запускаємо.
  profileRefreshInProgress: Set<number>;
  // Коли адмін чату востаннє оновлював профілі: раз на добу. У памʼяті — після
  // рестарту можна ще раз, це прийнятно.
  profileRefreshByChatAdminAt: Map<number, number>;
  // Самоеволюція промпту під чат.
  evolve: EvolveDeps;
  evolveMaxEvery: number;
  // «Друкує…» на час довгих фонових задач; у тестах — заглушка.
  startTyping?: TypingStarter;
};

/** Вмикає «друкує…» для довгої задачі; повертає функцію, що його гасить. */
function typingFor(ctx: Context, deps: ExecuteDeps): () => void {
  return (deps.startTyping ?? startTyping)(ctx);
}

/** Технічний підсумок кроку еволюції для адміна (репліка в чат іде окремо). */
export function describeEvolveResult(r: EvolveResult): string {
  switch (r.kind) {
    case "done":
      return `Версія ${r.version} за ${r.count} повідомлень, $${r.costUsd.toFixed(3)}.`;
    case "skipped":
      switch (r.reason) {
        case "too_few":
          return `Замало повідомлень, щоб щось зрозуміти: треба хоча б ${EVOLVE_MIN_MESSAGES}.`;
        case "in_progress":
          return "Уже думаю над цим чатом, зачекай.";
        case "disabled":
          return "Еволюцію вимкнено глобально (KYTSUNIA_EVOLVE_ENABLED).";
        case "global_cap":
          return "Добова стеля викликів вичерпана, спробую пізніше.";
      }
      break;
    case "failed":
      switch (r.reason) {
        case "format":
          return "Модель не дотримала формату, шар не змінила. Сира відповідь у логах.";
        case "truncated":
          return "Відповідь не влізла в бюджет токенів (KYTSUNIA_EVOLVE_MAX_TOKENS), шар не змінила.";
        case "opsec":
          return "Модель написала щось із забороненого, шар не змінила.";
        case "too_long":
          return "Вийшло задовго, шар не змінила.";
        case "error":
          return "Крок не вдався, глянь логи.";
      }
  }
  return "Щось пішло не так.";
}

/** Пробний запит до моделі, якої ще немає в таблиці цін. false — не підійшла, адміну вже сказано. */
async function probeNewModel(
  ctx: Context,
  action: { chatId: number; replyTo: number },
  model: string,
  deps: ExecuteDeps,
): Promise<boolean> {
  const { llmClient, cacheTtl } = deps.invokeLlmDeps;
  const stopTyping = typingFor(ctx, deps);
  const probe = await probeModel(llmClient, model, cacheTtl).finally(stopTyping);
  if (probe.kind === "ok") {
    deps.llmCallStore.record({
      ts: Date.now(),
      chatId: action.chatId,
      userId: ctx.from?.id ?? 0,
      userName: ctx.from?.first_name ?? "",
      triggerMsgId: action.replyTo,
      model,
      weight: 0,
      status: "ok",
      ...probe.usage,
    });
    return true;
  }
  const text =
    probe.kind === "not_found"
      ? `Моделі ${model} в Anthropic немає або ключ її не бачить. ${modelChoicesHelp(deps.modelPrices.models())}`
      : `Модель ${model} не пройшла пробний запит, лишаю стару. ${probe.message.slice(0, 500)}`;
  await ctx.reply(text, { reply_to_message_id: action.replyTo });
  return false;
}

function runEvolutionStep(ctx: Context, chatId: number, replyTo: number, deps: ExecuteDeps): void {
  const api = ctx.api;
  const stopTyping = typingFor(ctx, deps);
  void invokeEvolution(api, chatId, deps.evolve, {
    trigger: "manual",
    requestedByUserId: ctx.from?.id ?? 0,
    requestedByName: ctx.from?.first_name ?? "",
  })
    .then((r) =>
      api.sendMessage(chatId, describeEvolveResult(r), {
        reply_parameters: { message_id: replyTo },
      }),
    )
    .catch((err) => {
      deps.evolve.log.error(
        { err: err instanceof Error ? err.message : err, chatId },
        "evolution step failed",
      );
      return api.sendMessage(chatId, "Еволюція зламалась, глянь логи.");
    })
    .finally(stopTyping);
}

// Походження пересланого поста: лишаємо лише канал (реакції привʼязані до
// каналів).
function channelOrigin(origin: MessageOrigin | undefined): ForwardOrigin | undefined {
  if (origin?.type !== "channel") return undefined;
  const title = "title" in origin.chat ? origin.chat.title : undefined;
  return { kind: "channel", chatId: origin.chat.id, ...(title ? { title } : {}) };
}

export function toMessageInput(ctx: Context): MessageInput | null {
  const m = ctx.message;
  if (!m) return null;

  const text = m.text ?? m.caption ?? "";
  const senderName = m.from?.first_name ?? "";
  const kind = detectKind(m);

  // Telegram віддає фото в кількох розмірах; беремо найбільший — для зору модель
  // отримає максимум деталей, ціна токенів та сама.
  const largestPhoto = m.photo?.at(-1);
  const replyLargestPhoto = m.reply_to_message?.photo?.at(-1);

  const reply = m.reply_to_message;
  const replyForwardOrigin = channelOrigin(reply?.forward_origin);
  const replyTo = reply
    ? {
        messageId: reply.message_id,
        authorId: reply.from?.id ?? 0,
        authorName: reply.from?.first_name ?? "",
        ...(reply.from?.username ? { authorUsername: reply.from.username } : {}),
        ...(reply.text ? { text: reply.text } : {}),
        ...(reply.animation ? { animationFileId: reply.animation.file_id } : {}),
        ...(reply.sticker ? { stickerFileId: reply.sticker.file_id } : {}),
        ...(replyLargestPhoto
          ? {
              photoFileId: replyLargestPhoto.file_id,
              photoUniqueId: replyLargestPhoto.file_unique_id,
            }
          : {}),
        ...(reply.media_group_id ? { mediaGroupId: reply.media_group_id } : {}),
        ...(replyForwardOrigin ? { forwardOrigin: replyForwardOrigin } : {}),
      }
    : undefined;

  const forwardOrigin = channelOrigin(m.forward_origin);

  return {
    text,
    messageId: m.message_id,
    chatId: m.chat.id,
    senderId: m.from?.id ?? 0,
    senderName,
    ...(m.from?.username ? { senderUsername: m.from.username } : {}),
    ts: m.date * 1000,
    kind,
    ...(replyTo ? { replyTo } : {}),
    ...(forwardOrigin ? { forwardOrigin } : {}),
    ...(largestPhoto
      ? { photoFileId: largestPhoto.file_id, photoUniqueId: largestPhoto.file_unique_id }
      : {}),
    ...(m.media_group_id ? { mediaGroupId: m.media_group_id } : {}),
  };
}

/**
 * Повідомлення ігнорованого зберігаємо, але без посилань на фото: текст
 * потрібен контексту й дайджесту (вийняти людину з розмови — дайджест
 * попливе), а картинки моделі бачити не треба. Без photo_file_id рядок не
 * підхоплять ні TTL-fallback, ні альбом, ні прохід по ланцюжку відповідей.
 */
export function withoutPhotos(input: MessageInput): MessageInput {
  const { photoFileId: _f, photoUniqueId: _u, mediaGroupId: _g, ...rest } = input;
  return rest;
}

function detectKind(m: NonNullable<Context["message"]>): MessageKind {
  if (m.forward_origin) return "forward";
  if (m.animation) return "animation";
  if (m.sticker) return "sticker";
  if (m.photo) return "photo";
  if (m.text) return "text";
  return "other";
}

export async function executeActions(
  actions: Action[],
  ctx: Context,
  deps: ExecuteDeps,
): Promise<void> {
  for (const a of actions) {
    await executeOne(a, ctx, deps);
  }
}

async function executeOne(action: Action, ctx: Context, deps: ExecuteDeps): Promise<void> {
  switch (action.kind) {
    case "react":
      await ctx.react(action.emoji as Parameters<typeof ctx.react>[0]);
      return;

    case "reply_text":
      await ctx.reply(action.text, {
        ...(action.replyTo !== undefined ? { reply_to_message_id: action.replyTo } : {}),
      });
      return;

    case "send_animation":
      void recordSentMedia(
        ctx,
        await ctx.api.sendAnimation(action.chatId, action.fileId, {
          ...(action.replyTo !== undefined ? { reply_to_message_id: action.replyTo } : {}),
        }),
        action,
        { ...deps.invokeLlmDeps, editMessage: deps.editMessage },
      );
      return;

    case "send_sticker":
      void recordSentMedia(
        ctx,
        await ctx.api.sendSticker(action.chatId, action.fileId, {
          ...(action.replyTo !== undefined ? { reply_to_message_id: action.replyTo } : {}),
        }),
        action,
        { ...deps.invokeLlmDeps, editMessage: deps.editMessage },
      );
      return;

    case "send_message_to_chat":
      await ctx.api.sendMessage(action.chatId, action.text);
      return;

    case "leave_chat": {
      if (action.chatId > 0) {
        await ctx.reply("З особистих не виходять.", { reply_to_message_id: action.replyTo });
        return;
      }
      const here = action.chatId === action.replyChatId;
      try {
        if (here) await ctx.api.sendMessage(action.chatId, "Добре, пішла.");
        await ctx.api.leaveChat(action.chatId);
        deps.announce.chats.left(action.chatId);
        if (!here) {
          await ctx.reply(`Вийшла з ${action.chatId}.`, { reply_to_message_id: action.replyTo });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        deps.announce.log.warn({ chatId: action.chatId, err: message }, "leave chat failed");
        await ctx.reply(`Не вийшло покинути ${action.chatId}: ${message}`, {
          reply_to_message_id: action.replyTo,
        });
      }
      return;
    }

    case "discipline_with_random_insult": {
      if (deps.insults.length === 0) return;
      const idx = Math.floor(deps.rng() * deps.insults.length);
      const insult = deps.insults[idx];
      if (!insult) return;
      await ctx.reply(insult, { reply_to_message_id: action.replyTo });
      return;
    }
    case "register_dynamic_rule":
      deps.dynamicRuleStore.add(action.spec);
      return;
    case "forget_dynamic_rule":
      deps.dynamicRuleStore.remove(action.pattern);
      return;
    case "set_forward_response":
      deps.forwardResponseStore.set(
        action.scope === "global" ? null : action.chatId,
        action.response,
        ctx.from?.id ?? null,
      );
      return;
    case "remove_forward_response":
      deps.forwardResponseStore.remove(
        action.scope === "global" ? null : action.chatId,
        action.channelId,
      );
      return;
    case "report_user_rate_status": {
      const status = deps.llmCallStore.checkUserRate(action.userId, deps.defaultDailyLimit);
      let text: string;
      if (status.limit === null) {
        text = "У тебе безліміт.";
      } else if (status.allowed) {
        const left = status.limit - status.used;
        text = `Ще ${left} з ${status.limit} на сьогодні.`;
      } else {
        text = "Усе, на сьогодні нуль. Завтра.";
      }
      await ctx.reply(text, { reply_to_message_id: action.replyTo });
      return;
    }
    case "report_usage": {
      const DAY_MS = 86_400_000;
      const todayStart = startOfKyivDay();
      // days=1 означає «лише сьогодні»: період починається з початку дня.
      const sinceTs = todayStart - (action.days - 1) * DAY_MS;
      const text = formatUsageReport({
        days: action.days,
        sinceTs,
        period: deps.llmCallStore.usageSummary(sinceTs),
        today: deps.llmCallStore.usageSummary(todayStart),
        currentChatId: ctx.chat?.id ?? 0,
      });
      await ctx.reply(text, { reply_to_message_id: action.replyTo });
      return;
    }
    case "add_special_instruction": {
      const saved = deps.instructionStore.add(action.chatId, action.text, ctx.from?.id ?? null);
      await ctx.reply(`Записала інструкцію #${saved.id}.`, {
        reply_to_message_id: action.replyTo,
      });
      return;
    }
    case "list_special_instructions": {
      const all = deps.instructionStore.list(action.chatId);
      const text =
        all.length === 0
          ? "У цьому чаті спеціальних інструкцій немає."
          : all.map((i) => `#${i.id} · ${formatKyivDate(i.createdAt)}\n${i.text}`).join("\n\n");
      await replyInChunks(ctx, text, action.replyTo);
      return;
    }
    case "remove_special_instruction": {
      const removed = deps.instructionStore.remove(action.chatId, action.id);
      const text = removed ? `Забула інструкцію #${action.id}.` : "Такої інструкції немає.";
      await ctx.reply(text, { reply_to_message_id: action.replyTo });
      return;
    }
    case "show_chat_model": {
      const override = deps.chatSettings.getModel(action.chatId);
      const text = override
        ? `Модель у цьому чаті: ${override}. За замовчуванням була б ${deps.defaultModel}.`
        : `Модель у цьому чаті: ${deps.defaultModel} (за замовчуванням).`;
      await ctx.reply(text, { reply_to_message_id: action.replyTo });
      return;
    }
    case "set_chat_model": {
      const model = resolveModel(action.model);
      if (!model) {
        await ctx.reply(`Не знаю такої моделі. ${modelChoicesHelp(deps.modelPrices.models())}`, {
          reply_to_message_id: action.replyTo,
        });
        return;
      }
      // Модель без ціни бачимо вперше: спершу перевіряємо, що вона відповідає.
      const isNew = deps.modelPrices.get(model) === null;
      if (isNew && !(await probeNewModel(ctx, action, model, deps))) return;
      deps.chatSettings.setModel(action.chatId, model, ctx.from?.id ?? null);
      await ctx.reply(
        `Тепер у цьому чаті відповідаю через ${model}.${isNew ? " Ціни цієї моделі ще не знаю, зараз гляну." : ""}`,
        { reply_to_message_id: action.replyTo },
      );
      if (isNew) {
        await invokePriceLookup(ctx, action.replyTo, {
          ...deps.invokeLlmDeps,
          modelPrices: deps.modelPrices,
        });
      }
      return;
    }
    case "lookup_model_price":
      await invokePriceLookup(ctx, action.replyTo, {
        ...deps.invokeLlmDeps,
        modelPrices: deps.modelPrices,
      });
      return;
    case "set_model_price": {
      const model = deps.chatSettings.getModel(action.chatId) ?? deps.defaultModel;
      const price = { input: action.input, output: action.output, cacheRead: action.cacheRead };
      const updated = deps.modelPrices.set(model, price, ctx.from?.id ?? null);
      await ctx.reply(
        `${updated ? "Оновила" : "Записала"} ціну ${model}: ${formatPrice(price)}. Діє для нових викликів.`,
        { reply_to_message_id: action.replyTo },
      );
      return;
    }
    case "reset_chat_model": {
      const had = deps.chatSettings.clearModel(action.chatId);
      const text = had
        ? `Повернула модель за замовчуванням: ${deps.defaultModel}.`
        : `Тут і так модель за замовчуванням: ${deps.defaultModel}.`;
      await ctx.reply(text, { reply_to_message_id: action.replyTo });
      return;
    }
    case "show_chat_persona": {
      const override = deps.chatSettings.getPersona(action.chatId);
      const text = override
        ? `Персона цього чату (задана адміном):\n\n${override}`
        : `Персона за замовчуванням (з коду):\n\n${PERSONA_PROMPT}`;
      await replyInChunks(ctx, text, action.replyTo);
      return;
    }
    case "set_chat_persona": {
      deps.chatSettings.setPersona(action.chatId, action.text, ctx.from?.id ?? null);
      await ctx.reply("Записала. Тепер у цьому чаті я така.", {
        reply_to_message_id: action.replyTo,
      });
      return;
    }
    case "reset_chat_persona": {
      const had = deps.chatSettings.clearPersona(action.chatId);
      const text = had ? "Повернула персону з коду." : "Тут і так персона з коду.";
      await ctx.reply(text, { reply_to_message_id: action.replyTo });
      return;
    }
    case "show_digest_model": {
      const override = deps.chatSettings.getDigestModel(action.chatId);
      const text = override
        ? `Дайджест у цьому чаті пише ${override}. За замовчуванням була б ${deps.defaultDigestModel}.`
        : `Дайджест у цьому чаті пише ${deps.defaultDigestModel} (за замовчуванням).`;
      await ctx.reply(text, { reply_to_message_id: action.replyTo });
      return;
    }
    case "set_digest_model": {
      const model = resolveModel(action.model);
      if (!model || deps.modelPrices.get(model) === null) {
        await ctx.reply(
          `Для дайджесту беру лише моделі, ціну яких знаю. ${modelChoicesHelp(deps.modelPrices.models())}`,
          {
            reply_to_message_id: action.replyTo,
          },
        );
        return;
      }
      deps.chatSettings.setDigestModel(action.chatId, model, ctx.from?.id ?? null);
      await ctx.reply(`Тепер дайджест у цьому чаті пише ${model}.`, {
        reply_to_message_id: action.replyTo,
      });
      return;
    }
    case "reset_digest_model": {
      const had = deps.chatSettings.clearDigestModel(action.chatId);
      const text = had
        ? `Повернула модель дайджесту за замовчуванням: ${deps.defaultDigestModel}.`
        : `Тут і так модель дайджесту за замовчуванням: ${deps.defaultDigestModel}.`;
      await ctx.reply(text, { reply_to_message_id: action.replyTo });
      return;
    }
    case "show_digest_max": {
      const override = deps.chatSettings.getDigestMaxCount(action.chatId);
      const max = override ?? deps.digestMaxCount;
      const origin = override === null ? "за замовчуванням" : "задано для чату";
      await ctx.reply(`Дайджест у цьому чаті бере до ${max} повідомлень (${origin}).`, {
        reply_to_message_id: action.replyTo,
      });
      return;
    }
    case "set_digest_max": {
      deps.chatSettings.setDigestMaxCount(action.chatId, action.max, ctx.from?.id ?? null);
      await ctx.reply(`Тепер дайджест у цьому чаті бере до ${action.max} повідомлень.`, {
        reply_to_message_id: action.replyTo,
      });
      return;
    }
    case "reset_digest_max": {
      const had = deps.chatSettings.clearDigestMaxCount(action.chatId);
      const text = had
        ? `Повернула стелю за замовчуванням: ${deps.digestMaxCount} повідомлень.`
        : `Тут і так стеля за замовчуванням: ${deps.digestMaxCount} повідомлень.`;
      await ctx.reply(text, { reply_to_message_id: action.replyTo });
      return;
    }
    case "ignore_user": {
      const by = ctx.from?.id ?? null;
      const added =
        action.scope === "global"
          ? deps.ignoredUsersStore.addGlobal(action.userId, action.userName, by)
          : deps.ignoredUsersStore.addInChat(action.chatId, action.userId, action.userName, by);
      const name = action.userName || String(action.userId);
      const where = action.scope === "chat" ? " у цьому чаті" : "";
      const text = added
        ? `Добре, ${name} для мене більше не існує${where}.`
        : `${name} і так у списку${where}.`;
      await ctx.reply(text, { reply_to_message_id: action.replyTo });
      return;
    }
    case "unignore_user": {
      const name = action.userName || String(action.userId);
      let text: string;
      if (action.scope === "global") {
        const removedGlobal = deps.ignoredUsersStore.removeGlobal(action.userId);
        const removedChat = deps.ignoredUsersStore.removeInChat(action.chatId, action.userId);
        text =
          removedGlobal || removedChat
            ? `Гаразд, ${name} знову чую.`
            : `${name} я і так не ігнорувала.`;
      } else if (deps.ignoredUsersStore.isGloballyIgnored(action.userId)) {
        text = `${name} ігнорує адмін бота, це не мені знімати.`;
      } else {
        const removed = deps.ignoredUsersStore.removeInChat(action.chatId, action.userId);
        text = removed ? `Гаразд, ${name} знову чую.` : `${name} я тут і так не ігнорувала.`;
      }
      await ctx.reply(text, { reply_to_message_id: action.replyTo });
      return;
    }
    case "list_ignored": {
      const fmt = (u: { userName: string | null; userId: number }) =>
        `${u.userName || "?"} (${u.userId})`;
      const inChat = deps.ignoredUsersStore.listInChat(action.chatId).map(fmt);
      const lines: string[] = [];
      if (action.scope === "global") {
        const global = deps.ignoredUsersStore.listGlobal().map(fmt);
        if (global.length > 0) lines.push("Скрізь:", ...global);
      }
      if (inChat.length > 0) lines.push("У цьому чаті:", ...inChat);
      if (action.scope === "global") {
        const now = Date.now();
        const banned = deps.abuseStore
          .summary()
          .filter((r) => r.ban && (r.ban.until === null || r.ban.until > now))
          .map((r) => `${r.userName || "?"} (${r.userId})`);
        if (banned.length > 0) lines.push("За абʼюз:", ...banned);
      }
      const text = lines.length === 0 ? "Нікого не ігнорую." : lines.join("\n");
      await ctx.reply(text, { reply_to_message_id: action.replyTo });
      return;
    }
    case "announce": {
      const chats = deps.announce.chats.listActive().filter((c) => c.announce).length;
      if (chats === 0) {
        await ctx.reply("Нема куди: жодного чату з оголошеннями.", {
          reply_to_message_id: action.replyTo,
        });
        return;
      }
      await ctx.reply(
        action.inPersona
          ? `Переказую в ${chats} чатах, це трохи часу.`
          : `Надсилаю в ${chats} чатах.`,
        { reply_to_message_id: action.replyTo },
      );
      // Переказ своїми словами — виклик моделі на кожен чат, тож показуємо, що працюємо.
      const stopTyping = action.inPersona ? typingFor(ctx, deps) : () => undefined;
      let r: Awaited<ReturnType<typeof announce>>;
      try {
        r = await announce({ ...deps.announce, api: ctx.api }, action.text, action.inPersona);
      } finally {
        stopTyping();
      }
      const parts = [`Оголосила в ${r.sent}.`];
      if (r.failed > 0) parts.push(`Не вийшло: ${r.failed}.`);
      if (r.skipped > 0) parts.push(`Без оголошень: ${r.skipped}.`);
      if (action.inPersona && r.sent > 0) parts.push(`Коштувало $${r.costUsd.toFixed(3)}.`);
      await ctx.reply(parts.join(" "), { reply_to_message_id: action.replyTo });
      return;
    }
    case "set_announce": {
      deps.announce.chats.setAnnounce(action.chatId, action.on);
      await ctx.reply(action.on ? "Добре, тут оголошую." : "Гаразд, тут без оголошень.", {
        reply_to_message_id: action.replyTo,
      });
      return;
    }
    case "list_abuse": {
      const now = Date.now();
      const rows = deps.abuseStore.summary();
      const text =
        rows.length === 0
          ? "Поки ніхто не нарвався."
          : rows
              .map((r) => {
                const name = r.userName || String(r.userId);
                const ban =
                  r.ban && (r.ban.until === null || r.ban.until > now)
                    ? r.ban.until === null
                      ? ", бан назавжди"
                      : `, бан до ${formatKyivDate(r.ban.until)}`
                    : "";
                return `${name} (${r.userId}): ${r.strikes}, останній ${formatKyivDate(r.lastTs)}${ban}`;
              })
              .join("\n");
      await replyInChunks(ctx, text, action.replyTo);
      return;
    }
    case "forgive_abuse": {
      const had = deps.abuseStore.forgive(action.userId);
      const name = action.userName || String(action.userId);
      await ctx.reply(had ? `Гаразд, ${name}, чистий аркуш.` : `${name} і так нічого не винен.`, {
        reply_to_message_id: action.replyTo,
      });
      return;
    }
    case "set_chime_in": {
      const wanted = action.chance < 0 ? deps.chimeDefaultChance : action.chance;
      const chance = Math.min(wanted, deps.chimeMaxChance);
      deps.chatSettings.setChimeChance(action.chatId, chance, ctx.from?.id ?? null);
      let text: string;
      if (chance <= 0) {
        text = "Гаразд, без звернення мовчу.";
      } else {
        const capped =
          wanted > chance ? ` Більше за ${pct(deps.chimeMaxChance)} не дозволено.` : "";
        text = `Добре, влажу з шансом ${pct(chance)} на повідомлення. Не частіше, ніж людина з відчуттям міри.${capped}`;
      }
      await ctx.reply(text, { reply_to_message_id: action.replyTo });
      return;
    }
    case "set_mention_chance": {
      deps.chatSettings.setMentionChance(action.chatId, action.chance, ctx.from?.id ?? null);
      const text =
        action.chance <= 0
          ? "Гаразд, на згадки посеред фрази не відповідаю. На пряме звернення — як завжди."
          : action.chance >= 1
            ? "Відповідаю на кожну згадку імені, як за замовчуванням."
            : `Добре, на згадку імені посеред фрази відповідаю з шансом ${pct(action.chance)}. На пряме звернення — завжди.`;
      await ctx.reply(text, { reply_to_message_id: action.replyTo });
      return;
    }
    case "show_mention_chance": {
      const chance = deps.chatSettings.getMentionChance(action.chatId);
      const text =
        chance === null || chance >= 1
          ? "На згадку імені відповідаю завжди."
          : chance <= 0
            ? "На згадки посеред фрази не відповідаю, лише на звернення."
            : `На згадку імені посеред фрази відповідаю з шансом ${pct(chance)}.`;
      await ctx.reply(text, { reply_to_message_id: action.replyTo });
      return;
    }
    case "show_chime_in": {
      const chance = deps.chatSettings.getChimeChance(action.chatId);
      await ctx.reply(
        chance > 0 ? `Тут влажу з шансом ${pct(chance)}.` : "Тут мовчу, поки не покличуть.",
        { reply_to_message_id: action.replyTo },
      );
      return;
    }
    case "describe_chats": {
      if (deps.chatsOverviewInProgress.running) {
        await ctx.reply("Уже описую, зачекай.", { reply_to_message_id: action.replyTo });
        return;
      }
      deps.chatsOverviewInProgress.running = true;
      await ctx.reply("Дивлюся по чатах, це хвилина-дві.", { reply_to_message_id: action.replyTo });
      const chatId = ctx.chat?.id ?? 0;
      const stopTyping = typingFor(ctx, deps);
      void describeChats(
        { ...deps.chatsOverview, api: ctx.api },
        { chatId, userId: ctx.from?.id ?? 0, userName: ctx.from?.first_name ?? "" },
      )
        .then((items) => replyInChunks(ctx, renderOverview(items), action.replyTo))
        .catch((err) => {
          deps.chatsOverview.log.error(
            { err: err instanceof Error ? err.message : err },
            "chats overview failed",
          );
          return ctx.api.sendMessage(chatId, "Опис чатів зламався, глянь логи.");
        })
        .finally(() => {
          stopTyping();
          deps.chatsOverviewInProgress.running = false;
        });
      return;
    }
    case "refresh_profiles": {
      if (deps.profileRefreshInProgress.has(action.chatId)) {
        await ctx.reply("Уже оновлюю, зачекай.", { reply_to_message_id: action.replyTo });
        return;
      }
      // Адмін чату — раз на добу: це виклики моделі за рахунок адміна бота.
      if (!action.byOwner) {
        const last = deps.profileRefreshByChatAdminAt.get(action.chatId) ?? 0;
        if (Date.now() - last < CHAT_ADMIN_REFRESH_INTERVAL_MS) {
          await ctx.reply("Профілі цього чату сьогодні вже оновлювали, наступного разу завтра.", {
            reply_to_message_id: action.replyTo,
          });
          return;
        }
        deps.profileRefreshByChatAdminAt.set(action.chatId, Date.now());
      }
      // Десяток викликів моделі — це хвилина. Не тримаємо чергу апдейтів:
      // відповідаємо одразу, а результат досилаємо, коли закінчимо.
      deps.profileRefreshInProgress.add(action.chatId);
      await ctx.reply("Оновлюю профілі цього чату, напишу, як закінчу.", {
        reply_to_message_id: action.replyTo,
      });
      const api = ctx.api;
      const stopTyping = typingFor(ctx, deps);
      void refreshProfiles(deps.profileRefresh, {
        ...deps.profileRefreshOptions,
        chatId: action.chatId,
        requestedByUserId: ctx.from?.id ?? 0,
        requestedByName: ctx.from?.first_name ?? "",
      })
        .then(async (r) => {
          // Хендли постійних: Telegram не віддає історію, тож питаємо по одному.
          const ids = deps.regularsStore.listByChat(action.chatId).map((p) => p.userId);
          const handles = await syncUsernames(
            { api, usersStore: deps.usersStore, log: deps.profileRefresh.log },
            action.chatId,
            ids,
          );
          const parts = [
            r.processed === 0
              ? r.unchanged > 0
                ? "Оновлювати нема що: з минулого разу майже нічого нового."
                : "Оновлювати нема кого: постійних учасників не набралось."
              : `Оновила профілі: ${r.processed}.`,
          ];
          if (r.failed > 0) parts.push(`Не вийшло: ${r.failed}.`);
          if (r.skipped > 0) parts.push(`Пропустила (просили не профайлити): ${r.skipped}.`);
          if (r.filtered > 0) parts.push(`Відкинула через OPSEC: ${r.filtered}.`);
          if (r.unchanged > 0) parts.push(`Без змін: ${r.unchanged}.`);
          if (ids.length > 0) parts.push(`Хендлів знаю: ${handles.withHandle} з ${ids.length}.`);
          // Рахунок — лише адміну бота, це його гроші.
          if (r.processed > 0 && action.byOwner) {
            parts.push(`Коштувало $${r.totalCostUsd.toFixed(3)}.`);
          }
          return api.sendMessage(action.chatId, parts.join(" "), {
            reply_parameters: { message_id: action.replyTo },
          });
        })
        .catch((err) => {
          deps.profileRefresh.log.error(
            { err: err instanceof Error ? err.message : err, chatId: action.chatId },
            "profile refresh failed",
          );
          return api.sendMessage(action.chatId, "Оновлення профілів зламалось, глянь логи.");
        })
        .finally(() => {
          stopTyping();
          deps.profileRefreshInProgress.delete(action.chatId);
        });
      return;
    }
    case "opt_out_profile": {
      if (deps.optOutsStore.isOptedOut(action.userId)) {
        await ctx.reply("Я і так тебе не профайлю.", { reply_to_message_id: action.replyTo });
        return;
      }
      deps.optOutsStore.optOut(action.userId);
      const removed = deps.regularsStore.removeAllForUser(action.userId);
      const note = removed > 0 ? " І стерла, що знала." : "";
      await ctx.reply(`Окей, забула.${note} Більше не буду тебе вивчати.`, {
        reply_to_message_id: action.replyTo,
      });
      return;
    }
    case "opt_in_profile": {
      const wasOptedOut = deps.optOutsStore.optIn(action.userId);
      const text = wasOptedOut
        ? "Добре, можу знову. Профайл збереться, коли назбирається повідомлень."
        : "Я і так тебе можу профайлити.";
      await ctx.reply(text, { reply_to_message_id: action.replyTo });
      return;
    }
    case "report_opt_out_status": {
      const optedOut = deps.optOutsStore.isOptedOut(action.userId);
      const text = optedOut
        ? "Ні, ти просив забути. Скажи «запамʼятай мене», щоб увімкнути назад."
        : "Так, профайлю. Скажи «забудь мене», якщо не хочеш.";
      await ctx.reply(text, { reply_to_message_id: action.replyTo });
      return;
    }
    case "invoke_llm_reply": {
      if (action.mention) {
        const chatId = ctx.chat?.id ?? 0;
        const chance = deps.chatSettings.getMentionChance(chatId) ?? 1;
        if (chance < 1 && deps.rng() >= chance) {
          deps.announce.log.debug({ chatId, chance }, "mention skipped by chance");
          return;
        }
      }
      await invokeLlmReply(ctx, action.replyTo, deps.invokeLlmDeps);
      return;
    }

    case "invoke_web_search":
      await invokeLlmReply(ctx, action.replyTo, deps.invokeLlmDeps, {
        search: { query: action.query },
      });
      return;

    case "invoke_factcheck":
      await invokeLlmReply(ctx, action.replyTo, deps.invokeLlmDeps, {
        search: { query: action.claim, mode: "factcheck" },
      });
      return;

    case "invoke_chat_recall":
      await invokeLlmReply(ctx, action.replyTo, deps.invokeLlmDeps, {
        recall: { query: action.query },
      });
      return;

    case "invoke_context_reply": {
      // У темах форуму Telegram ставить «відповіддю» на створення теми кожне
      // повідомлення без реплаю: це не точка відліку.
      const isTopicRoot = ctx.message?.reply_to_message?.forum_topic_created !== undefined;
      await invokeLlmReply(ctx, action.replyTo, deps.invokeLlmDeps, {
        context: {
          count: action.count,
          ...(action.untilMsgId !== undefined && !isTopicRoot
            ? { untilMsgId: action.untilMsgId }
            : {}),
        },
      });
      return;
    }

    case "invoke_digest":
      await invokeDigest(ctx, action.replyTo, action.count, deps.invokeDigestDeps);
      return;

    case "invoke_roster":
      await invokeRoster(ctx, action.replyTo, deps.invokeRosterDeps);
      return;

    case "set_evolve": {
      if (!deps.evolve.enabled) {
        await ctx.reply("Еволюцію вимкнено глобально (KYTSUNIA_EVOLVE_ENABLED).", {
          reply_to_message_id: action.replyTo,
        });
        return;
      }
      const every = Math.min(
        deps.evolveMaxEvery,
        Math.max(EVOLVE_MIN_EVERY, action.every ?? deps.evolve.defaultEvery),
      );
      deps.chatSettings.setEvolveEvery(action.chatId, every, ctx.from?.id ?? null);
      const latest = deps.evolve.adaptationStore.latest(action.chatId);
      if (latest) {
        await ctx.reply(
          `Еволюціоную тут кожні ${every} повідомлень. Зараз у мене версія ${latest.version}.`,
          { reply_to_message_id: action.replyTo },
        );
        return;
      }
      if (deps.evolve.state.inProgress.has(action.chatId)) {
        await ctx.reply(`Еволюціоную тут кожні ${every} повідомлень. Перший крок уже роблю.`, {
          reply_to_message_id: action.replyTo,
        });
        return;
      }
      await ctx.reply(
        `Добре, еволюціоную тут кожні ${every} повідомлень. Спершу роздивлюсь, що тут було.`,
        { reply_to_message_id: action.replyTo },
      );
      runEvolutionStep(ctx, action.chatId, action.replyTo, deps);
      return;
    }
    case "stop_evolve": {
      const had = deps.chatSettings.clearEvolveEvery(action.chatId);
      const text = had
        ? "Більше тут не еволюціоную. Що вже надумала, лишається; «еволюція скинь» прибере."
        : "Я тут і так не еволюціоную.";
      await ctx.reply(text, { reply_to_message_id: action.replyTo });
      return;
    }
    case "evolve_now": {
      if (!deps.evolve.enabled) {
        await ctx.reply("Еволюцію вимкнено глобально (KYTSUNIA_EVOLVE_ENABLED).", {
          reply_to_message_id: action.replyTo,
        });
        return;
      }
      if (deps.evolve.state.inProgress.has(action.chatId)) {
        await ctx.reply("Уже думаю над цим чатом, зачекай.", {
          reply_to_message_id: action.replyTo,
        });
        return;
      }
      await ctx.reply("Роздивляюсь, напишу, як закінчу.", {
        reply_to_message_id: action.replyTo,
      });
      runEvolutionStep(ctx, action.chatId, action.replyTo, deps);
      return;
    }
    case "show_evolution": {
      const every = deps.chatSettings.getEvolveEvery(action.chatId);
      const latest = deps.evolve.adaptationStore.latest(action.chatId);
      const { since } = evolutionProgress(deps.evolve, action.chatId);
      const lines: string[] = [];
      if (!deps.evolve.enabled)
        lines.push("Еволюцію вимкнено глобально (KYTSUNIA_EVOLVE_ENABLED).");
      lines.push(
        every === null ? "Еволюція тут вимкнена." : `Еволюціоную кожні ${every} повідомлень.`,
      );
      if (latest) {
        const when = `${formatKyivDate(latest.ts)} ${formatKyivTime(latest.ts)}`;
        const how = latest.trigger === "manual" ? "вручну" : "сама";
        lines.push(
          `Версія ${latest.version} від ${when} (${how}, за ${latest.count} повідомлень).`,
        );
      } else {
        lines.push("Шару ще немає.");
      }
      if (every !== null && deps.evolve.enabled) {
        const target = latest ? every : EVOLVE_MIN_MESSAGES;
        lines.push(`До наступного кроку: ${Math.max(0, target - since)} повідомлень.`);
      }
      if (latest) lines.push("", latest.text);
      await replyInChunks(ctx, lines.join("\n"), action.replyTo);
      return;
    }
    case "list_evolution": {
      const versions = deps.evolve.adaptationStore.list(action.chatId);
      if (versions.length === 0) {
        await ctx.reply("Версій ще немає.", { reply_to_message_id: action.replyTo });
        return;
      }
      const lines = versions.map((v) => {
        const when = `${formatKyivDate(v.ts)} ${formatKyivTime(v.ts)}`;
        const how = v.trigger === "manual" ? "вручну" : "сама";
        return `v${v.version} · ${when} · ${how} · ${v.count} повідомлень · ${v.note}`;
      });
      await replyInChunks(ctx, lines.join("\n"), action.replyTo);
      return;
    }
    case "rollback_evolution": {
      const r = deps.evolve.adaptationStore.dropLatest(action.chatId);
      const text = !r
        ? "Відкочувати нема куди."
        : r.current === null
          ? `Відкотила версію ${r.dropped}; шару більше немає.`
          : `Відкотила версію ${r.dropped}, тепер діє версія ${r.current}.`;
      await ctx.reply(text, { reply_to_message_id: action.replyTo });
      return;
    }
    case "reset_evolution": {
      const dropped = deps.evolve.adaptationStore.dropAll(action.chatId);
      const had = deps.chatSettings.clearEvolveEvery(action.chatId);
      const text =
        dropped > 0 || had
          ? "Забула все, що надумала про цей чат, і більше тут не еволюціоную."
          : "Тут і так нічого не надумано.";
      await ctx.reply(text, { reply_to_message_id: action.replyTo });
      return;
    }
  }
}
