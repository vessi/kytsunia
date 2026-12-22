import Anthropic from "@anthropic-ai/sdk";
import type { CacheTtl, LlmClient } from "./anthropic.js";

// Короткі назви для команди «Кицюня, модель …». Без версії — поточне покоління.
const ALIASES: Record<string, string> = {
  haiku: "claude-haiku-4-5",
  sonnet: "claude-sonnet-5",
  opus: "claude-opus-5-5",
  fable: "claude-fable-5-1",
};

const PROBE_MAX_TOKENS = 16;

/**
 * «opus» → "claude-opus-5-5", повний id — як є. null — на id моделі Anthropic
 * не схоже. Чи така модель справді існує, тут невідомо: див. probeModel.
 */
export function resolveModel(input: string): string | null {
  const key = input.trim().toLowerCase();
  const id = ALIASES[key] ?? key;
  return /^claude-[a-z0-9]+(-[a-z0-9]+)*$/.test(id) ? id : null;
}

export function modelChoicesHelp(pricedModels: readonly string[]): string {
  return `Можна: ${Object.keys(ALIASES).join(", ")} або повний id: ${pricedModels.join(", ")}.`;
}

export type ProbeResult =
  | {
      kind: "ok";
      usage: {
        inputTokens: number;
        outputTokens: number;
        cacheReadTokens: number;
        cacheWriteTokens: number;
      };
    }
  | { kind: "not_found" }
  | { kind: "failed"; message: string };

/**
 * Короткий пробний запит тим самим клієнтом, що й бойові: чи є така модель і чи
 * приймає вона параметри, які ми шлемо. Без нього помилка в id зламала б усі
 * відповіді чату.
 */
export async function probeModel(
  client: LlmClient,
  model: string,
  cacheTtl: CacheTtl,
): Promise<ProbeResult> {
  try {
    const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = await client.reply(
      [
        {
          type: "text",
          text: "Відповідай одним словом.",
          cache_control: { type: "ephemeral", ttl: cacheTtl },
        },
      ],
      "Привіт!",
      model,
      PROBE_MAX_TOKENS,
    );
    return {
      kind: "ok",
      usage: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens },
    };
  } catch (err) {
    if (err instanceof Anthropic.NotFoundError) return { kind: "not_found" };
    return { kind: "failed", message: err instanceof Error ? err.message : String(err) };
  }
}
