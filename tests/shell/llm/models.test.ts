import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import type { LlmClient } from "../../../src/shell/llm/anthropic.js";
import { modelChoicesHelp, probeModel, resolveModel } from "../../../src/shell/llm/models.js";

describe("resolveModel", () => {
  it("maps short names to the current generation", () => {
    expect(resolveModel("opus")).toBe("claude-opus-5-5");
    expect(resolveModel("Sonnet")).toBe("claude-sonnet-5");
    expect(resolveModel(" haiku ")).toBe("claude-haiku-4-5");
    expect(resolveModel("fable")).toBe("claude-fable-5-1");
  });

  it("accepts any well-formed Claude id, known or not", () => {
    expect(resolveModel("claude-sonnet-4-6")).toBe("claude-sonnet-4-6");
    expect(resolveModel("Claude-Opus-5-6")).toBe("claude-opus-5-6");
  });

  it("rejects everything else", () => {
    for (const text of ["gpt-5", "claude", "claude-opus-", "claude opus 5", "дай щось"]) {
      expect(resolveModel(text)).toBeNull();
    }
  });

  it("lists the choices in the help text", () => {
    const help = modelChoicesHelp(["claude-sonnet-5"]);
    expect(help).toContain("opus");
    expect(help).toContain("claude-sonnet-5");
  });
});

describe("probeModel", () => {
  const client = (reply: LlmClient["reply"]): LlmClient => ({ reply });

  it("reports usage when the model answers", async () => {
    const reply = vi.fn(async () => ({
      text: "",
      inputTokens: 9,
      outputTokens: 16,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    }));
    expect(await probeModel(client(reply), "claude-opus-5-6", "1h")).toEqual({
      kind: "ok",
      usage: { inputTokens: 9, outputTokens: 16, cacheReadTokens: 0, cacheWriteTokens: 0 },
    });
  });

  it("tells a missing model from a rejected request", async () => {
    const missing = client(async () => {
      throw new Anthropic.NotFoundError(404, undefined, "no such model", new Headers());
    });
    expect(await probeModel(missing, "claude-opus-9", "1h")).toEqual({ kind: "not_found" });

    const rejected = client(async () => {
      throw new Error("400 bad param");
    });
    expect(await probeModel(rejected, "claude-opus-9", "1h")).toEqual({
      kind: "failed",
      message: "400 bad param",
    });
  });
});
