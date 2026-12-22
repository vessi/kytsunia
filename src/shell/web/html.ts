/**
 * Найпростіші шаблони без залежностей. Усе, що підставляється в `html`,
 * екранується, крім значень, загорнутих у `raw()` або вже зібраних через
 * `html`. Імена, хендли, профілі й персони пишуть люди або модель, тож
 * екранування за замовчуванням — головний захист від XSS.
 */

const SAFE = Symbol("safe-html");

export type SafeHtml = { readonly [SAFE]: true; readonly value: string };

export function raw(value: string): SafeHtml {
  return { [SAFE]: true, value };
}

function isSafe(v: unknown): v is SafeHtml {
  return typeof v === "object" && v !== null && SAFE in v;
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

type Value = SafeHtml | string | number | boolean | null | undefined | readonly Value[];

function render(v: Value): string {
  if (v === null || v === undefined || v === false) return "";
  if (Array.isArray(v)) return v.map(render).join("");
  if (isSafe(v)) return v.value;
  return escapeHtml(String(v));
}

export function html(strings: TemplateStringsArray, ...values: Value[]): SafeHtml {
  let out = strings[0] ?? "";
  for (let i = 0; i < values.length; i++) {
    out += render(values[i]) + (strings[i + 1] ?? "");
  }
  return raw(out);
}
