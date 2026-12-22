/**
 * Статика вбудована в код, щоб не було build-кроку й окремої папки на сервері.
 * Inline-скриптів немає: CSP дозволяє JS лише з власного /static і telegram.org.
 */

export const STYLE_CSS = `
:root {
  --bg: var(--tg-theme-bg-color, #ffffff);
  --fg: var(--tg-theme-text-color, #1c1c1e);
  --muted: var(--tg-theme-hint-color, #6b6b70);
  --link: var(--tg-theme-link-color, #2a6fdb);
  --card: var(--tg-theme-secondary-bg-color, #f3f3f5);
  --accent: var(--tg-theme-button-color, #2a6fdb);
  --accent-fg: var(--tg-theme-button-text-color, #ffffff);
  --danger: var(--tg-theme-destructive-text-color, #c62828);
}
@media (prefers-color-scheme: dark) {
  :root:not(.tg) {
    --bg: #17181a; --fg: #ececef; --muted: #9a9aa2; --link: #7aa7ff;
    --card: #222327; --accent: #4c86f0; --accent-fg: #fff; --danger: #ff6b6b;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg);
  font: 15px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { max-width: 960px; margin: 0 auto; padding: 16px; }
a { color: var(--link); text-decoration: none; }
a:hover { text-decoration: underline; }
header.top { display: flex; gap: 12px; align-items: center; justify-content: space-between;
  flex-wrap: wrap; margin-bottom: 12px; }
header.top nav { display: flex; gap: 12px; flex-wrap: wrap; }
h1 { font-size: 22px; margin: 4px 0 12px; }
h2 { font-size: 17px; margin: 20px 0 8px; }
.card { background: var(--card); border-radius: 12px; padding: 12px 14px; margin: 8px 0; }
.muted { color: var(--muted); }
.small { font-size: 13px; }
.row { display: flex; gap: 8px; align-items: baseline; justify-content: space-between; flex-wrap: wrap; }
.tag { display: inline-block; font-size: 12px; padding: 1px 8px; border-radius: 999px;
  background: var(--bg); color: var(--muted); margin-left: 4px; }
.tag.warn { color: var(--danger); }
.profile { white-space: pre-wrap; margin: 8px 0 0; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid color-mix(in srgb, var(--muted) 25%, transparent); vertical-align: top; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
.scroll { overflow-x: auto; }
button, .button { font: inherit; border: 0; border-radius: 10px; padding: 8px 14px; cursor: pointer;
  background: var(--accent); color: var(--accent-fg); }
button.secondary { background: var(--card); color: var(--fg); border: 1px solid color-mix(in srgb, var(--muted) 40%, transparent); }
button.link { background: none; color: var(--link); padding: 0; }
form.inline { display: inline; }
input[type=search] { font: inherit; padding: 8px 10px; border-radius: 10px; width: 100%; max-width: 420px;
  border: 1px solid color-mix(in srgb, var(--muted) 40%, transparent); background: var(--bg); color: var(--fg); }
details summary { cursor: pointer; color: var(--link); }
pre.text { white-space: pre-wrap; font: inherit; margin: 6px 0 0; }
.login { text-align: center; padding-top: 48px; }
`;

export const APP_JS = `
(function () {
  var tg = window.Telegram && window.Telegram.WebApp;
  if (tg && tg.initData) {
    document.documentElement.classList.add("tg");
    try { tg.ready(); tg.expand(); } catch (e) {}
  }
  var root = document.body;
  if (root && root.getAttribute("data-auth") === "none" && tg && tg.initData) {
    var status = document.getElementById("auth-status");
    if (status) status.textContent = "Входжу через Telegram…";
    fetch("/auth/webapp", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "initData=" + encodeURIComponent(tg.initData),
      credentials: "same-origin"
    }).then(function (r) {
      if (r.ok) { location.replace("/me"); }
      else if (status) { status.textContent = "Не вдалося увійти. Закрий і відкрий застосунок ще раз."; }
    });
  }
})();
`;
