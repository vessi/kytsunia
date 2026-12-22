import type { AbuseSummary } from "../storage/abuse.js";
import type { Adaptation } from "../storage/chat-adaptations.js";
import type { IgnoredUser } from "../storage/ignored.js";
import type { SpecialInstruction } from "../storage/instructions.js";
import { formatKyivDate, formatKyivTime } from "../time.js";
import { html, type SafeHtml } from "./html.js";
import { describeStatus, type ProfileStatus } from "./profile-status.js";
import type { CacheStats, ChatRow, DailyUsage, ErrorCount, FoundUser, Strike } from "./queries.js";

export type PageCtx = {
  csrf?: string;
  // Показувати посилання на адмінку в шапці.
  adminLink?: boolean;
  botAdmin?: boolean;
};

export function when(ts: number | null | undefined): string {
  if (!ts) return "—";
  return `${formatKyivDate(ts)} ${formatKyivTime(ts)}`;
}

function usd(n: number): string {
  return `$${n.toFixed(n < 1 ? 3 : 2)}`;
}

function pct(n: number): string {
  return `${Math.round(n * 1000) / 10}%`;
}

export function chatName(c: { chatId: number; title: string | null }): string {
  return c.title ?? `чат ${c.chatId}`;
}

export function userName(u: FoundUser | null, fallbackId: number): string {
  if (!u) return `id ${fallbackId}`;
  const name = u.firstName ?? `id ${u.userId}`;
  return u.username ? `${name} (@${u.username})` : name;
}

export function layout(title: string, body: SafeHtml, ctx: PageCtx = {}): SafeHtml {
  const nav = ctx.csrf
    ? html`<nav>
        <a href="/me">Моя Кицюня</a>
        ${ctx.adminLink ? html`<a href="/admin">Адмінка</a>` : ""}
        ${ctx.botAdmin ? html`<a href="/admin/chats">Чати</a><a href="/admin/people">Люди</a><a href="/admin/moderation">Модерація</a>` : ""}
        <form class="inline" method="post" action="/logout">
          <input type="hidden" name="csrf" value="${ctx.csrf}">
          <button class="link" type="submit">Вийти</button>
        </form>
      </nav>`
    : "";
  return html`<!doctype html>
<html lang="uk">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${title} · Кицюня</title>
<link rel="stylesheet" href="/static/style.css">
<script src="https://telegram.org/js/telegram-web-app.js"></script>
<script src="/static/app.js" defer></script>
</head>
<body data-auth="${ctx.csrf ? "session" : "none"}">
<main>
<header class="top"><strong>🐱 Кицюня</strong>${nav}</header>
${body}
</main>
</body>
</html>`;
}

export function loginPage(opts: { botUsername: string | null; widgetAuthUrl: string }): SafeHtml {
  const widget = opts.botUsername
    ? html`<script async src="https://telegram.org/js/telegram-widget.js?22"
        data-telegram-login="${opts.botUsername}" data-size="large"
        data-auth-url="${opts.widgetAuthUrl}"></script>`
    : html`<p class="muted">Вхід з браузера недоступний: невідомий username бота.</p>`;
  return layout(
    "Вхід",
    html`<div class="login">
      <h1>Моя Кицюня</h1>
      <p id="auth-status" class="muted">Відкрий цю сторінку з Telegram або увійди через Telegram нижче.</p>
      ${widget}
    </div>`,
  );
}

export function messagePage(title: string, text: string, ctx: PageCtx = {}): SafeHtml {
  return layout(title, html`<h1>${title}</h1><p>${text}</p>`, ctx);
}

// ---- «Моя Кицюня» ----

export type MyChat = { chat: ChatRow; status: ProfileStatus; chatIgnored: boolean };

function myStatusText(s: ProfileStatus): string {
  switch (s.kind) {
    case "profile":
      return `Профіль оновлено ${when(s.profile.generatedAt)}, за ${s.profile.messageCount} повідомленнями.`;
    case "opted_out":
      return "Ти просиш не профайлити, тому профілю немає.";
    case "below_threshold":
      return `Профілю немає: за ${s.days} днів у тебе ${s.count} повідомлень, а треба ${s.threshold}.`;
    case "not_generated":
      return `Повідомлень вистачає (${s.count} за ${s.days} днів), профіль зʼявиться після наступного «онови профілі».`;
  }
}

export function mePage(
  data: {
    me: FoundUser | null;
    userId: number;
    optedOut: boolean;
    globallyIgnored: boolean;
    banUntil: number | null | undefined;
    chats: MyChat[];
  },
  ctx: PageCtx,
): SafeHtml {
  const chats = data.chats.length
    ? data.chats.map(
        (c) => html`<div class="card">
          <div class="row"><strong>${chatName(c.chat)}</strong>
            ${c.chatIgnored ? html`<span class="tag warn">у цьому чаті я тебе не чую</span>` : ""}</div>
          <div class="muted small">${myStatusText(c.status)}</div>
          ${c.status.kind === "profile" ? html`<div class="profile">${c.status.profile.profile}</div>` : ""}
        </div>`,
      )
    : html`<p class="muted">Не бачу спільних чатів. Тут показуються групи, де є і ти, і я, і де від тебе є хоч одне повідомлення.</p>`;

  const privacy = data.optedOut
    ? html`<p>Зараз я тебе <strong>не профайлю</strong>: профілів немає і нових не буде.</p>
      <form method="post" action="/me/opt-in">
        <input type="hidden" name="csrf" value="${ctx.csrf ?? ""}">
        <button class="secondary" type="submit">Можна знову профайлити</button>
      </form>`
    : html`<p>Я складаю короткий профіль постійних учасників з їхніх повідомлень, щоб краще підтримувати розмову. Профіль бачать модель, ти і адміни чату.</p>
      <form method="post" action="/me/opt-out">
        <input type="hidden" name="csrf" value="${ctx.csrf ?? ""}">
        <button type="submit">Забудь мене і не профайль</button>
      </form>
      <p class="muted small">Це те саме, що «Кицюня, забудь мене»: профілі в усіх чатах стираються одразу. Повідомлення в контексті чату лишаються, бо без них я не зможу підтримати розмову.</p>`;

  const flags: SafeHtml[] = [];
  if (data.globallyIgnored) flags.push(html`<p class="tag warn">Я тебе не чую в жодному чаті.</p>`);
  if (data.banUntil !== undefined) {
    flags.push(
      html`<p class="tag warn">Я з тобою не розмовляю ${data.banUntil === null ? "назавжди" : `до ${when(data.banUntil)}`}.</p>`,
    );
  }

  return layout(
    "Моя Кицюня",
    html`<h1>Привіт, ${data.me?.firstName ?? "друже"}!</h1>
    ${flags}
    <h2>Мої чати</h2>
    ${chats}
    <h2>Приватність</h2>
    <div class="card">${privacy}</div>`,
    ctx,
  );
}

// ---- Адмінка ----

export function adminHomeForChatAdmin(chats: ChatRow[], ctx: PageCtx): SafeHtml {
  return layout(
    "Адмінка",
    html`<h1>Адмінка</h1>
    <p class="muted">Чати, де ти адмін і де є Кицюня.</p>
    ${chats.map((c) => html`<div class="card"><a href="/admin/chats/${c.chatId}">${chatName(c)}</a></div>`)}`,
    ctx,
  );
}

type DayTotal = { day: string; calls: number; weight: number; costUsd: number; failed: number };

export function dayTotals(rows: DailyUsage[]): DayTotal[] {
  const byDay = new Map<string, DayTotal>();
  for (const r of rows) {
    const t = byDay.get(r.day) ?? { day: r.day, calls: 0, weight: 0, costUsd: 0, failed: 0 };
    t.calls += r.calls;
    if (r.status === "ok") t.weight += r.weight;
    else t.failed += r.calls;
    t.costUsd += r.costUsd;
    byDay.set(r.day, t);
  }
  return [...byDay.values()].sort((a, b) => (a.day < b.day ? 1 : -1));
}

export function adminOverview(
  data: {
    days: number;
    globalCap: number;
    todayWeight: number;
    daily: DailyUsage[];
    cache: CacheStats[];
    errors: ErrorCount[];
    rateLimited: ErrorCount[];
    activeChats: number;
  },
  ctx: PageCtx,
): SafeHtml {
  const totals = dayTotals(data.daily);
  const sum = totals.reduce((a, t) => ({ cost: a.cost + t.costUsd, weight: a.weight + t.weight }), {
    cost: 0,
    weight: 0,
  });
  const peak = totals.reduce((m, t) => Math.max(m, t.weight), 0);
  return layout(
    "Огляд",
    html`<h1>Огляд за ${data.days} днів</h1>
    <div class="card">
      Сьогодні ${data.todayWeight} з ${data.globalCap} одиниць ваги ·
      пік ${peak}/добу · разом ${usd(sum.cost)} (${usd(sum.cost / Math.max(1, totals.length))}/добу) ·
      активних чатів: ${data.activeChats}
    </div>
    <h2>По днях</h2>
    <div class="scroll"><table>
      <tr><th>День</th><th class="num">Викликів</th><th class="num">Вага</th><th class="num">Невдалих</th><th class="num">Вартість</th></tr>
      ${totals.map((t) => html`<tr><td>${t.day}</td><td class="num">${t.calls}</td><td class="num">${t.weight}</td><td class="num">${t.failed}</td><td class="num">${usd(t.costUsd)}</td></tr>`)}
    </table></div>
    <details><summary>По днях і типах викликів</summary>
      <div class="scroll"><table>
        <tr><th>День</th><th>Тип</th><th>Статус</th><th class="num">Викликів</th><th class="num">Вага</th><th class="num">Вартість</th></tr>
        ${data.daily.map((r) => html`<tr><td>${r.day}</td><td>${r.kind}</td><td>${r.status}</td><td class="num">${r.calls}</td><td class="num">${r.weight}</td><td class="num">${usd(r.costUsd)}</td></tr>`)}
      </table></div>
    </details>
    <h2>Кеш звичайних відповідей</h2>
    <div class="scroll"><table>
      <tr><th>Модель</th><th class="num">Викликів</th><th class="num">Без кешу</th><th class="num">Читання кешу</th><th class="num">Запис кешу</th><th class="num">Частка з кешу</th><th class="num">Сер. вартість</th></tr>
      ${data.cache.map((c) => {
        const input = c.uncachedIn + c.cacheRead + c.cacheWrite;
        return html`<tr><td>${c.model}</td><td class="num">${c.calls}</td><td class="num">${c.uncachedIn}</td><td class="num">${c.cacheRead}</td><td class="num">${c.cacheWrite}</td><td class="num">${input ? pct(c.cacheRead / input) : "—"}</td><td class="num">${usd(c.costUsd / Math.max(1, c.calls))}</td></tr>`;
      })}
    </table></div>
    <h2>Помилки моделі</h2>
    ${data.errors.length ? html`<table>${data.errors.map((e) => html`<tr><td>${e.error}</td><td class="num">${e.calls}</td></tr>`)}</table>` : html`<p class="muted">Немає.</p>`}
    <h2>Відмови за лімітом</h2>
    ${data.rateLimited.length ? html`<table>${data.rateLimited.map((e) => html`<tr><td>${e.error}</td><td class="num">${e.calls}</td></tr>`)}</table>` : html`<p class="muted">Немає.</p>`}`,
    ctx,
  );
}

export type ChatListItem = {
  chat: ChatRow;
  messages30d: number;
  lastTs: number | null;
  model: string | null;
};

export function adminChats(items: ChatListItem[], ctx: PageCtx): SafeHtml {
  return layout(
    "Чати",
    html`<h1>Чати</h1>
    <div class="scroll"><table>
      <tr><th>Чат</th><th class="num">Повідомлень за 30 днів</th><th>Останнє</th><th>Модель</th><th></th></tr>
      ${items.map(
        (i) => html`<tr>
          <td><a href="/admin/chats/${i.chat.chatId}">${chatName(i.chat)}</a><div class="muted small">${i.chat.chatId}</div></td>
          <td class="num">${i.messages30d}</td>
          <td>${when(i.lastTs)}</td>
          <td>${i.model ?? html`<span class="muted">за замовчуванням</span>`}</td>
          <td>${i.chat.leftAt ? html`<span class="tag warn">вийшла ${when(i.chat.leftAt)}</span>` : ""}${i.chat.announce ? "" : html`<span class="tag">без оголошень</span>`}</td>
        </tr>`,
      )}
    </table></div>`,
    ctx,
  );
}

export type ChatPerson = {
  userId: number;
  name: string;
  textMessages: number;
  lastTs: number | null;
  status: ProfileStatus;
  marks: string[];
};

export type ChatDetail = {
  chat: ChatRow;
  settings: {
    model: string | null;
    defaultModel: string;
    digestModel: string | null;
    defaultDigestModel: string;
    digestMaxCount: number | null;
    defaultDigestMaxCount: number;
    persona: string | null;
    chimeChance: number;
    mentionChance: number | null;
    evolveEvery: number | null;
  };
  ignored: IgnoredUser[];
  people: ChatPerson[];
  profileDays: number;
  // Лише для адміна бота.
  instructions?: readonly SpecialInstruction[];
  adaptations?: Adaptation[];
};

function settingRow(label: string, value: SafeHtml | string): SafeHtml {
  return html`<tr><th>${label}</th><td>${value}</td></tr>`;
}

export function adminChat(d: ChatDetail, ctx: PageCtx): SafeHtml {
  const s = d.settings;
  const dflt = (v: string) => html`<span class="muted">${v} (за замовчуванням)</span>`;
  const people = d.people.map(
    (p) => html`<div class="card">
      <div class="row"><span><a href="${ctx.botAdmin ? `/admin/people/${p.userId}` : "#"}">${p.name}</a>
        ${p.marks.map((m) => html`<span class="tag warn">${m}</span>`)}</span>
        <span class="muted small">${p.textMessages} повідомл. за ${d.profileDays} днів · останнє ${when(p.lastTs)}</span></div>
      <div class="muted small">${describeStatus(p.status)}${p.status.kind === "profile" ? `, оновлено ${when(p.status.profile.generatedAt)}` : ""}</div>
      ${p.status.kind === "profile" ? html`<details><summary>Профіль</summary><div class="profile">${p.status.profile.profile}</div>${p.status.profile.manualNotes ? html`<p class="small"><strong>Нотатки адміна:</strong> ${p.status.profile.manualNotes}</p>` : ""}</details>` : ""}
    </div>`,
  );

  const adminOnly =
    d.instructions && d.adaptations
      ? html`<h2>Спеціальні інструкції</h2>
        ${d.instructions.length ? d.instructions.map((i) => html`<div class="card"><div class="muted small">#${i.id} · ${when(i.createdAt)}</div><pre class="text">${i.text}</pre></div>`) : html`<p class="muted">Немає.</p>`}
        <h2>Еволюція</h2>
        ${d.adaptations.length ? d.adaptations.map((a) => html`<div class="card"><div class="row"><strong>Версія ${a.version}</strong><span class="muted small">${when(a.ts)} · ${a.trigger === "auto" ? "авто" : "вручну"} · ${a.count} повідомл. · ${a.model}</span></div><div class="small">${a.note}</div><details><summary>Текст шару</summary><pre class="text">${a.text}</pre></details></div>`) : html`<p class="muted">Версій немає.</p>`}`
      : "";

  return layout(
    chatName(d.chat),
    html`<h1>${chatName(d.chat)}</h1>
    <p class="muted small">${d.chat.chatId} · з ${when(d.chat.joinedAt)}${d.chat.leftAt ? ` · вийшла ${when(d.chat.leftAt)}` : ""}</p>
    <h2>Налаштування</h2>
    <div class="card"><table>
      ${settingRow("Модель відповідей", s.model ?? dflt(s.defaultModel))}
      ${settingRow("Модель дайджесту", s.digestModel ?? dflt(s.defaultDigestModel))}
      ${settingRow("Стеля дайджесту", s.digestMaxCount !== null ? String(s.digestMaxCount) : dflt(String(s.defaultDigestMaxCount)))}
      ${settingRow("Влазити в розмову", s.chimeChance > 0 ? pct(s.chimeChance) : "вимкнено")}
      ${settingRow("Реакція на згадку", s.mentionChance !== null ? pct(s.mentionChance) : dflt("100%"))}
      ${settingRow("Самоеволюція", s.evolveEvery !== null ? `кожні ${s.evolveEvery} повідомлень` : "вимкнена")}
      ${settingRow("Оголошення", d.chat.announce ? "так" : "ні")}
      ${settingRow("Персона", s.persona ? html`<details><summary>своя</summary><pre class="text">${s.persona}</pre></details>` : dflt("з коду"))}
    </table></div>
    <h2>Ігнор у цьому чаті</h2>
    ${d.ignored.length ? d.ignored.map((u) => html`<div class="card row"><span>${u.userName ?? `id ${u.userId}`}</span><span class="muted small">з ${when(u.ignoredAt)}</span></div>`) : html`<p class="muted">Нікого.</p>`}
    <h2>Учасники й профілі</h2>
    <p class="muted small">Ті, хто писав за ${d.profileDays} днів, і ті, в кого є профіль.</p>
    ${people}
    ${adminOnly}`,
    ctx,
  );
}

export function adminPeopleSearch(q: string, results: FoundUser[], ctx: PageCtx): SafeHtml {
  return layout(
    "Люди",
    html`<h1>Люди</h1>
    <form method="get" action="/admin/people"><input type="search" name="q" value="${q}" placeholder="Імʼя, @хендл або id" autofocus></form>
    ${q && !results.length ? html`<p class="muted">Нікого не знайшла.</p>` : ""}
    ${results.map((u) => html`<div class="card"><a href="/admin/people/${u.userId}">${userName(u, u.userId)}</a> <span class="muted small">${u.userId}</span></div>`)}`,
    ctx,
  );
}

export type PersonChat = {
  chat: ChatRow;
  status: ProfileStatus;
  textMessages: number;
  chatIgnored: boolean;
};

export function adminPerson(
  d: {
    userId: number;
    user: FoundUser | null;
    optedOut: boolean;
    globallyIgnored: boolean;
    ban: AbuseSummary["ban"];
    strikes: Strike[];
    dailyLimit: number | null;
    defaultDailyLimit: number;
    usedToday: number;
    chats: PersonChat[];
    profileDays: number;
  },
  ctx: PageCtx,
): SafeHtml {
  return layout(
    userName(d.user, d.userId),
    html`<h1>${userName(d.user, d.userId)}</h1>
    <p class="muted small">id ${d.userId}</p>
    <div class="card"><table>
      ${settingRow("Профайлінг", d.optedOut ? "вимкнено людиною (opt-out)" : "дозволено")}
      ${settingRow("Глобальний ігнор", d.globallyIgnored ? "так" : "ні")}
      ${settingRow("Бан за абʼюз", d.ban ? (d.ban.until === null ? "назавжди" : `до ${when(d.ban.until)}`) : "немає")}
      ${settingRow("Добовий ліміт", `${d.usedToday} з ${d.dailyLimit ?? d.defaultDailyLimit}${d.dailyLimit === null ? " (за замовчуванням)" : ""}`)}
    </table></div>
    <h2>Чати й профілі</h2>
    ${
      d.chats.length
        ? d.chats.map(
            (c) => html`<div class="card">
      <div class="row"><a href="/admin/chats/${c.chat.chatId}">${chatName(c.chat)}</a>
        <span class="muted small">${c.textMessages} повідомл. за ${d.profileDays} днів${c.chatIgnored ? " · ігнор у чаті" : ""}</span></div>
      <div class="muted small">${describeStatus(c.status)}</div>
      ${c.status.kind === "profile" ? html`<div class="profile">${c.status.profile.profile}</div>` : ""}
    </div>`,
          )
        : html`<p class="muted">Ще ніде не писали.</p>`
    }
    <h2>Удари за абʼюз</h2>
    ${d.strikes.length ? html`<table>${d.strikes.map((s) => html`<tr><td>${when(s.ts)}</td><td>${s.chatId}</td><td>${s.reason ?? ""}</td></tr>`)}</table>` : html`<p class="muted">Немає.</p>`}`,
    ctx,
  );
}

export function adminModeration(
  d: {
    globalIgnored: IgnoredUser[];
    chatIgnored: Array<{ chat: ChatRow; users: IgnoredUser[] }>;
    abuse: AbuseSummary[];
    now: number;
  },
  ctx: PageCtx,
): SafeHtml {
  return layout(
    "Модерація",
    html`<h1>Модерація</h1>
    <h2>Глобальний ігнор</h2>
    ${d.globalIgnored.length ? d.globalIgnored.map((u) => html`<div class="card row"><a href="/admin/people/${u.userId}">${u.userName ?? `id ${u.userId}`}</a><span class="muted small">з ${when(u.ignoredAt)}</span></div>`) : html`<p class="muted">Нікого.</p>`}
    <h2>Ігнор у чатах</h2>
    ${d.chatIgnored.length ? d.chatIgnored.map((c) => html`<div class="card"><strong>${chatName(c.chat)}</strong>: ${c.users.map((u, i) => html`${i ? ", " : ""}<a href="/admin/people/${u.userId}">${u.userName ?? `id ${u.userId}`}</a>`)}</div>`) : html`<p class="muted">Нікого.</p>`}
    <h2>Абʼюз щодо бота</h2>
    ${
      d.abuse.length
        ? html`<div class="scroll"><table><tr><th>Хто</th><th class="num">Ударів</th><th>Останній</th><th>Бан</th></tr>
      ${d.abuse.map((a) => {
        const active = a.ban && (a.ban.until === null || a.ban.until > d.now);
        return html`<tr><td><a href="/admin/people/${a.userId}">${a.userName ?? `id ${a.userId}`}</a></td><td class="num">${a.strikes}</td><td>${when(a.lastTs)}</td><td>${active ? (a.ban?.until === null ? "назавжди" : `до ${when(a.ban?.until)}`) : "—"}</td></tr>`;
      })}</table></div>`
        : html`<p class="muted">Ударів немає.</p>`
    }`,
    ctx,
  );
}
