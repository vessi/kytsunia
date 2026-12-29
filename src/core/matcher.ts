import { matchDynamic } from "./rules/dynamic.js";
import { execRule, fixedRules } from "./rules/fixed.js";
import { matchForward } from "./rules/forwards.js";
import { matchLlmFallback } from "./rules/llm-fallback.js";
import type { Action, MessageInput, State } from "./types.js";

// Єдине, що лишається ігнорованому: стерти свій профіль.
const OPT_OUT_RULE = fixedRules.find((r) => r.name === "opt_out_profile");

export function match(input: MessageInput, state: State): Action[] | null {
  if (state.ignoredUserIds.has(input.senderId)) {
    const m = OPT_OUT_RULE ? execRule(OPT_OUT_RULE, input.text) : null;
    return m && OPT_OUT_RULE ? OPT_OUT_RULE.produce(input, m, state) : null;
  }

  const fwd = matchForward(input, state);
  if (fwd) return fwd;

  for (const rule of fixedRules) {
    const m = execRule(rule, input.text);
    if (!m) continue;
    // null — команда не для цього автора: шукаємо далі, аж до моделі.
    const actions = rule.produce(input, m, state);
    if (actions) return actions;
  }

  const dyn = matchDynamic(input, state);
  if (dyn) return dyn;

  const llm = matchLlmFallback(input, state);
  if (llm) return llm;

  return null;
}
