import { describe, expect, it } from "vitest";
import { match } from "../../src/core/matcher.js";
import type { MessageInput, State } from "../../src/core/types.js";

function input(overrides: Partial<MessageInput>): MessageInput {
  return {
    text: "",
    messageId: 1,
    chatId: -100,
    senderId: 42,
    senderName: "Troll",
    ts: 0,
    kind: "text",
    ...overrides,
  };
}

function state(overrides: Partial<State> = {}): State {
  return {
    dynamic: [{ pattern: "кіт.гіф", type: "gif", fileId: "f" }],
    policy: { botUserId: 9999, botUsername: "kytsynia_bot" },
    optedOutUserIds: new Set(),
    ignoredUserIds: new Set(),
    forwardResponses: { global: new Map(), chat: new Map() },
    ...overrides,
  };
}

describe("match: ignored users", () => {
  const ignored = state({ ignoredUserIds: new Set([42]) });

  it("produces nothing for an ignored user, whatever they say", () => {
    for (const text of [
      "Кицюня!",
      "Кицюня, ти людина чи компʼютер?",
      "кіт.гіф",
      "Кицюня, дайджест",
      "@kytsynia_bot привіт",
      "Кицюня, які знаєш гіфки?",
    ]) {
      expect(match(input({ text }), ignored)).toBeNull();
    }
  });

  it("ignores replies to the bot and private messages from an ignored user too", () => {
    expect(
      match(
        input({ text: "а?", replyTo: { messageId: 2, authorId: 9999, authorName: "Кицюня" } }),
        ignored,
      ),
    ).toBeNull();
    expect(match(input({ text: "привіт", chatId: 42 }), ignored)).toBeNull();
  });

  it("still lets an ignored user opt out of profiling", () => {
    expect(match(input({ text: "Кицюня, забудь мене" }), ignored)).toEqual([
      { kind: "opt_out_profile", userId: 42, replyTo: 1 },
    ]);
  });

  it("does not affect other users", () => {
    expect(match(input({ text: "Кицюня!", senderId: 43 }), ignored)).toEqual([
      { kind: "react", emoji: "🤔" },
    ]);
  });
});

describe("match: commands vs the model", () => {
  it("sends a thank-you with an exclamation mark to the model, not a reaction", () => {
    expect(match(input({ text: "дякую, Кицюня!" }), state())).toEqual([
      { kind: "invoke_llm_reply", replyTo: 1 },
    ]);
    expect(match(input({ text: "Кицюня!" }), state())).toEqual([{ kind: "react", emoji: "🤔" }]);
  });

  it("lets a non-admin admin-command phrase reach the model", () => {
    const s = state({ policy: { botUserId: 9999, adminUserId: 1 } });
    expect(match(input({ text: "Кицюня, пробач" }), s)).toEqual([
      { kind: "invoke_llm_reply", replyTo: 1 },
    ]);
    expect(match(input({ text: "Кицюня, модель у тебе дивна" }), s)).toEqual([
      { kind: "invoke_llm_reply", replyTo: 1 },
    ]);
  });

  it("survives a broken dynamic rule", () => {
    const s = state({ dynamic: [{ pattern: "(кіт.гіф", type: "gif", fileId: "f" }] });
    expect(match(input({ text: "Кицюня, привіт" }), s)).toEqual([
      { kind: "invoke_llm_reply", replyTo: 1 },
    ]);
  });
});

describe("match: removed commands", () => {
  it("sends «де тривога?» to the model like any other address", () => {
    expect(match(input({ text: "Кицюня, де тривога?" }), state())).toEqual([
      { kind: "invoke_llm_reply", replyTo: 1 },
    ]);
  });
});

describe("match: commands without a comma", () => {
  const ADMIN = 1;
  const asAdmin = state({ policy: { botUserId: 9999, adminUserId: ADMIN } });
  const kinds = (text: string, s = state(), senderId = 42) =>
    match(input({ text, senderId }), s)?.map((a) => a.kind);

  it.each([
    ["Кицюня пошукай курс долара", "invoke_web_search"],
    ["кицюня  пошукай курс долара", "invoke_web_search"],
    ["Кицюня,пошукай курс долара", "invoke_web_search"],
    ["Кицюня поищи курс долара", "invoke_web_search"],
    ["Кицюня, знайди курс долара", "invoke_web_search"],
    ["Кицюня загугли курс долара", "invoke_web_search"],
    ["Кицюня фактчек: Київ заснували 482 року", "invoke_factcheck"],
    ["Кицюня, факт чек: Київ заснували 482 року", "invoke_factcheck"],
    ["Кицюня пригадай, що казала Оля", "invoke_chat_recall"],
    ["Кицюня дайджест", "invoke_digest"],
    ["Кицюня дайджест за 300", "invoke_digest"],
    ["Кицюня дай дайджест за 300", "invoke_digest"],
    ["Кицюня забудь мене", "opt_out_profile"],
    ["Кицюня ти мене знаєш?", "report_opt_out_status"],
  ])("%s → %s", (text, kind) => {
    expect(kinds(text)).toEqual([kind]);
  });

  it.each([
    "Кицюня модель гарна",
    "Кицюня модель дайджесту дивна",
    "Кицюня персона дуже цікава",
    "Кицюня звіт написала гарний",
    "Кицюня звіт",
    "Кицюня еволюція це довго",
    "Кицюня реакція 30",
    "Кицюня ліміт дайджесту замалий",
    "Кицюня ціна моделі висока",
    "Кицюня спеціальна інструкція була смішна",
    "Кицюня оголоси перемогу",
    "Кицюня пробач, я погарячкував",
    "Кицюня ігноруй його жарти",
    "Кицюня дайджест робить погано",
    "Кицюня фактчек робить погано",
    "Кицюня ти мене знаєш краще за всіх",
  ])("even for the admin «%s» is talk, not a command", (text) => {
    expect(kinds(text, asAdmin, ADMIN)).toEqual(["invoke_llm_reply"]);
  });

  it("still requires the comma when the name is not at the start", () => {
    expect(kinds("учора кицюня пошукай казала")).toEqual(["invoke_llm_reply"]);
    expect(kinds("ну Кицюня, пошукай курс")).toEqual(["invoke_web_search"]);
  });

  it("lets an ignored user opt out without a comma", () => {
    const ignored = state({ ignoredUserIds: new Set([42]) });
    expect(kinds("Кицюня забудь мене", ignored)).toEqual(["opt_out_profile"]);
    expect(kinds("Кицюня пошукай курс", ignored)).toBeUndefined();
  });
});

describe("match: «нагадай»", () => {
  const recall = (text: string) => match(input({ text }), state());

  it.each([
    ["Кицюня, нагадай, що казала Оля", "що казала Оля"],
    ["Кицюня нагадай коли ми зустрічаємось", "коли ми зустрічаємось"],
    ["Кицюня, нагадай мені, хто приніс торт", "хто приніс торт"],
    ["Кицюня, нагадай яка була назва", "яка була назва"],
  ])("%s → recall", (text, query) => {
    expect(recall(text)).toEqual([{ kind: "invoke_chat_recall", replyTo: 1, query }]);
  });

  it.each([
    "Кицюня, нагадай мені завтра",
    "Кицюня, нагадай",
    "Кицюня, нагадай якщо забуду",
    "Кицюня, нагадай чимось себе",
  ])("%s → the model", (text) => {
    expect(recall(text)).toEqual([{ kind: "invoke_llm_reply", replyTo: 1 }]);
  });
});

describe("match: forward reactions", () => {
  const owner = state({ policy: { botUserId: 9999, adminUserId: 1 } });
  const fwd = {
    messageId: 50,
    authorId: 1,
    authorName: "x",
    forwardOrigin: { kind: "channel" as const, chatId: -1005, title: "Новини" },
  };

  it("passes a non-admin's command on to the model, like other admin commands", () => {
    const st = state({ dynamic: [], policy: { botUserId: 9999, adminUserId: 777 } });
    for (const text of [
      "Кицюня, додай реакцію на канал кіт.гіф",
      "Кицюня, прибери реакцію з каналу",
      "Кицюня, реакції на канали",
    ]) {
      expect(match(input({ text, replyTo: fwd }), st)?.map((a) => a.kind)).toEqual([
        "invoke_llm_reply",
      ]);
    }
  });

  it("takes the add command without a comma from the owner", () => {
    const result = match(
      input({ text: "Кицюня додай реакцію на канал кіт.гіф", senderId: 1, replyTo: fwd }),
      owner,
    );
    expect(result?.map((a) => a.kind)).toEqual(["set_forward_response", "reply_text"]);
  });

  it("answers a forwarded channel post before any fixed rule", () => {
    const st = state({
      forwardResponses: {
        global: new Map([[-1005, { channelId: -1005, type: "gif" as const, fileId: "G" }]]),
        chat: new Map(),
      },
    });
    expect(
      match(
        input({
          text: "Кицюня!",
          kind: "forward",
          forwardOrigin: { kind: "channel", chatId: -1005 },
        }),
        st,
      ),
    ).toEqual([{ kind: "send_animation", chatId: -100, fileId: "G", replyTo: 1 }]);
  });
});
