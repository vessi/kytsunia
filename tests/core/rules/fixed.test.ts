import { describe, expect, it } from "vitest";
import { fixedRules } from "../../../src/core/rules/fixed.js";
import type { MessageInput, State } from "../../../src/core/types.js";

function buildInput(overrides: Partial<MessageInput> = {}): MessageInput {
  return {
    text: "",
    messageId: 100,
    chatId: 200,
    senderId: 300,
    senderName: "Test",
    ts: 1_000_000,
    kind: "text",
    ...overrides,
  };
}

function buildState(overrides: Partial<State> = {}): State {
  return {
    dynamic: [],
    policy: {},
    optedOutUserIds: new Set(),
    ignoredUserIds: new Set(),
    forwardResponses: new Map(),
    ...overrides,
  };
}

function findRule(name: string) {
  const rule = fixedRules.find((r) => r.name === name);
  if (!rule) throw new Error(`rule ${name} not found`);
  return rule;
}

// існуючі describe блоки лишаються, тільки кожен виклик produce
// тепер має третій аргумент buildState():
//   rule.produce(input, m, buildState())

describe("fixedRules: address_react", () => {
  const rule = findRule("address_react");

  it("matches Кицюня!", () => {
    expect(rule.pattern.test("Кицюня!")).toBe(true);
  });

  it("matches Кицюню! vocative", () => {
    expect(rule.pattern.test("Кицюню!")).toBe(true);
  });

  it("matches with lowercase к", () => {
    expect(rule.pattern.test("кицюня!")).toBe(true);
  });

  it("does not match without exclamation", () => {
    expect(rule.pattern.test("Кицюня")).toBe(false);
  });

  it("matches only the bare name as the whole message", () => {
    expect(rule.pattern.test("  Кицюня!!  ")).toBe(true);
    expect(rule.pattern.test("дякую, Кицюня!")).toBe(false);
    expect(rule.pattern.test("Кицюня! Як справи?")).toBe(false);
  });

  it("produces react action", () => {
    const input = buildInput({ text: "Кицюня!" });
    const m = rule.pattern.exec(input.text);
    expect(m).not.toBeNull();
    if (m) {
      expect(rule.produce(input, m, buildState())).toEqual([{ kind: "react", emoji: "🤔" }]);
    }
  });
});

describe("fixedRules: human_or_computer", () => {
  const rule = findRule("human_or_computer");

  it("produces reply_text with replyTo to current message", () => {
    const input = buildInput({ text: "Кицюня, ти людина чи компʼютер?", messageId: 555 });
    const m = rule.pattern.exec(input.text);
    expect(m).not.toBeNull();
    if (m) {
      expect(rule.produce(input, m, buildState())).toEqual([
        { kind: "reply_text", text: "Я компʼютер!", replyTo: 555 },
      ]);
    }
  });
});

describe("fixedRules: discipline", () => {
  const rule = findRule("discipline");

  it("targets reply_to message when present", () => {
    const input = buildInput({
      text: "Кицюня, виховуй",
      messageId: 999,
      replyTo: { messageId: 555, authorId: 1, authorName: "x" },
    });
    const m = rule.pattern.exec(input.text);
    expect(m).not.toBeNull();
    if (m) {
      expect(rule.produce(input, m, buildState())).toEqual([
        { kind: "discipline_with_random_insult", replyTo: 555 },
      ]);
    }
  });

  it("targets self when no reply", () => {
    const input = buildInput({ text: "Кицюня, виховуй", messageId: 999 });
    const m = rule.pattern.exec(input.text);
    expect(m).not.toBeNull();
    if (m) {
      expect(rule.produce(input, m, buildState())).toEqual([
        { kind: "discipline_with_random_insult", replyTo: 999 },
      ]);
    }
  });
});

describe("fixedRules: ack_save", () => {
  const rule = findRule("ack_save");

  it("matches and produces snarky reply", () => {
    const input = buildInput({ text: "Кицюня, запишись!", messageId: 42 });
    const m = rule.pattern.exec(input.text);
    expect(m).not.toBeNull();
    if (m) {
      expect(rule.produce(input, m, buildState())).toEqual([
        {
          kind: "reply_text",
          text: "Дядя, ти дурак? Автоматично зберігаюсь вже",
          replyTo: 42,
        },
      ]);
    }
  });
});

describe("fixedRules: mention_chance", () => {
  const rule = findRule("mention_chance");
  const admin = buildState({ policy: { adminUserId: 100 } });
  const run = (text: string, senderId = 100) => {
    const input = buildInput({ text, senderId, chatId: -5 });
    const m = rule.pattern.exec(text);
    return m ? rule.produce(input, m, admin) : null;
  };

  it("sets the chance from a percentage", () => {
    const base = { replyTo: 100, chatId: -5 };
    expect(run("Кицюня, реакція 30")).toEqual([
      { kind: "set_mention_chance", ...base, chance: 0.3 },
    ]);
    expect(run("Кицюня, реакція 2,5%")).toEqual([
      { kind: "set_mention_chance", ...base, chance: 0.025 },
    ]);
    expect(run("Кицюня, реакція 0")).toEqual([{ kind: "set_mention_chance", ...base, chance: 0 }]);
    expect(run("Кицюня, реакція 150")).toEqual([
      { kind: "set_mention_chance", ...base, chance: 1 },
    ]);
  });

  it("shows the chance without a number", () => {
    expect(run("Кицюня, реакція")).toEqual([
      { kind: "show_mention_chance", replyTo: 100, chatId: -5 },
    ]);
    expect(run("Кицюня, реакція?")).toEqual([
      { kind: "show_mention_chance", replyTo: 100, chatId: -5 },
    ]);
  });

  it("ignores non-admins and unrelated phrases", () => {
    expect(run("Кицюня, реакція 30", 999)).toBeNull();
    expect(run("Кицюня, реакція на це дивна")).toBeNull();
  });
});

describe("fixedRules: leave_chat", () => {
  const byId = findRule("leave_chat_by_id");
  const here = findRule("leave_here");
  const admin = buildState({ policy: { adminUserId: 100 } });

  it("leaves a chat by id from anywhere (admin only)", () => {
    const input = buildInput({ text: "Кицюня, покинь -100123", senderId: 100, chatId: 100 });
    const m = byId.pattern.exec(input.text);
    expect(m).not.toBeNull();
    if (m) {
      expect(byId.produce(input, m, admin)).toEqual([
        { kind: "leave_chat", chatId: -100123, replyTo: 100, replyChatId: 100 },
      ]);
      expect(byId.produce({ ...input, senderId: 999 }, m, admin)).toBeNull();
    }
  });

  it("leaves the current chat (admin only)", () => {
    for (const text of ["Кицюня, покинь чат", "Кицюня, покинь цей чат!"]) {
      const input = buildInput({ text, senderId: 100, chatId: -5 });
      const m = here.pattern.exec(input.text);
      expect(m, text).not.toBeNull();
      if (m) {
        expect(here.produce(input, m, admin)).toEqual([
          { kind: "leave_chat", chatId: -5, replyTo: 100, replyChatId: -5 },
        ]);
        expect(here.produce({ ...input, senderId: 999 }, m, admin)).toBeNull();
      }
    }
  });

  it("does not confuse the two forms", () => {
    expect(here.pattern.test("Кицюня, покинь -100123")).toBe(false);
    expect(byId.pattern.test("Кицюня, покинь чат")).toBe(false);
    expect(here.pattern.test("Кицюня, покинь чатик")).toBe(false);
  });
});

describe("fixedRules: say_in_chat", () => {
  const rule = findRule("say_in_chat");

  it("works for admin sender", () => {
    const input = buildInput({
      text: "Кицюня, скажи в -100123 привіт всім",
      senderId: 100,
    });
    const m = rule.pattern.exec(input.text);
    expect(m).not.toBeNull();
    if (m) {
      const result = rule.produce(input, m, buildState({ policy: { adminUserId: 100 } }));
      expect(result).toEqual([
        { kind: "send_message_to_chat", chatId: -100123, text: "привіт всім" },
      ]);
    }
  });

  it("falls through to the model for a non-admin sender", () => {
    const input = buildInput({
      text: "Кицюня, скажи в -100123 привіт",
      senderId: 999,
    });
    const m = rule.pattern.exec(input.text);
    if (m) {
      expect(rule.produce(input, m, buildState({ policy: { adminUserId: 100 } }))).toBeNull();
    }
  });

  it("rejects when no admin configured", () => {
    const input = buildInput({
      text: "Кицюня, скажи в -100123 привіт",
      senderId: 100,
    });
    const m = rule.pattern.exec(input.text);
    if (m) {
      expect(rule.produce(input, m, buildState({ policy: {} }))).toBeNull();
    }
  });

  it("returns empty when chat_id missing even for admin", () => {
    const input = buildInput({
      text: "Кицюня, скажи в - привіт",
      senderId: 100,
    });
    const m = rule.pattern.exec(input.text);
    if (m) {
      expect(rule.produce(input, m, buildState({ policy: { adminUserId: 100 } }))).toEqual([]);
    }
  });
});

describe("fixedRules: list_all", () => {
  const rule = findRule("list_all");

  it("lists fixed and dynamic patterns", () => {
    const input = buildInput({ text: "Кицюня, список!", messageId: 77 });
    const m = rule.pattern.exec(input.text);
    expect(m).not.toBeNull();
    if (m) {
      const result = rule.produce(
        input,
        m,
        buildState({
          dynamic: [{ pattern: "тест\\.гіф", type: "gif", fileId: "x" }],
        }),
      );
      expect(result).toHaveLength(1);
      const action = result?.[0];
      expect(action?.kind).toBe("reply_text");
      if (action?.kind === "reply_text") {
        expect(action.text).toContain("ицюн");
        expect(action.text).toContain("тест\\.гіф");
        expect(action.replyTo).toBe(77);
      }
    }
  });
});

describe("fixedRules: register_gif", () => {
  const rule = findRule("register_gif");

  it("registers a gif rule when reply has animation", () => {
    const input = buildInput({
      text: "Кицюня, запиши як test.гіф",
      messageId: 99,
      replyTo: { messageId: 50, authorId: 1, authorName: "x", animationFileId: "ANIM_FILE" },
    });
    const m = rule.pattern.exec(input.text);
    expect(m).not.toBeNull();
    if (m) {
      const result = rule.produce(input, m, buildState());
      expect(result).toEqual([
        {
          kind: "register_dynamic_rule",
          spec: { pattern: "test.гіф", type: "gif", fileId: "ANIM_FILE" },
        },
        { kind: "reply_text", text: "Записала як test", replyTo: 99 },
      ]);
    }
  });

  it("returns empty when no animation in reply", () => {
    const input = buildInput({
      text: "Кицюня, запиши як test.гіф",
      replyTo: { messageId: 50, authorId: 1, authorName: "x" },
    });
    const m = rule.pattern.exec(input.text);
    if (m) {
      expect(rule.produce(input, m, buildState())).toEqual([]);
    }
  });
});

describe("fixedRules: forget_gif", () => {
  const rule = findRule("forget_gif");

  it("returns 'Такого правила немає' when rule absent", () => {
    const input = buildInput({ text: "Кицюня, забудь test.гіф", messageId: 99 });
    const m = rule.pattern.exec(input.text);
    if (m) {
      expect(rule.produce(input, m, buildState({ policy: { adminUserId: 300 } }))).toEqual([
        { kind: "reply_text", text: "Такого правила немає", replyTo: 99 },
      ]);
    }
  });

  it("forgets and acks when rule present", () => {
    const input = buildInput({ text: "Кицюня, забудь test.гіф", messageId: 99 });
    const state = buildState({
      dynamic: [{ pattern: "test.гіф", type: "gif", fileId: "X" }],
      policy: { adminUserId: 300 },
    });
    const m = rule.pattern.exec(input.text);
    if (m) {
      expect(rule.produce(input, m, state)).toEqual([
        { kind: "forget_dynamic_rule", pattern: "test.гіф" },
        { kind: "reply_text", text: "Забула", replyTo: 99 },
      ]);
    }
  });

  it("lets a chat moderator forget, but not a plain member or chat admin", () => {
    const input = buildInput({ text: "Кицюня, забудь test.гіф", messageId: 99 });
    const m = rule.pattern.exec(input.text);
    if (!m) throw new Error("no match");
    const dynamic = [{ pattern: "test.гіф", type: "gif" as const, fileId: "X" }];
    expect(
      rule.produce(
        input,
        m,
        buildState({ dynamic, policy: { chatModeratorUserIds: new Set([300]) } }),
      ),
    ).toEqual([
      { kind: "forget_dynamic_rule", pattern: "test.гіф" },
      { kind: "reply_text", text: "Забула", replyTo: 99 },
    ]);
    expect(
      rule.produce(input, m, buildState({ dynamic, policy: { chatAdminUserIds: new Set([300]) } })),
    ).toBeNull();
    expect(rule.produce(input, m, buildState({ dynamic }))).toBeNull();
  });
});

describe("fixedRules: forget_gif hint about channel reactions", () => {
  const rule = findRule("forget_gif");

  it("says the file id lives on as a channel reaction", () => {
    const input = buildInput({ text: "Кицюня, забудь test.гіф", messageId: 99 });
    const state = buildState({
      dynamic: [{ pattern: "test.гіф", type: "gif" as const, fileId: "X" }],
      policy: { adminUserId: 300 },
      forwardResponses: new Map([
        [-1005, { channelId: -1005, type: "gif" as const, fileId: "X", title: "Новини" }],
      ]),
    });
    const m = rule.pattern.exec(input.text);
    if (m) {
      expect(rule.produce(input, m, state)).toEqual([
        { kind: "forget_dynamic_rule", pattern: "test.гіф" },
        {
          kind: "reply_text",
          text: "Забула, але file_id збережено для каналу «Новини»",
          replyTo: 99,
        },
      ]);
    }
  });

  it("lists every channel using the file id", () => {
    const input = buildInput({ text: "Кицюня, забудь test.гіф", messageId: 99 });
    const state = buildState({
      dynamic: [{ pattern: "test.гіф", type: "gif" as const, fileId: "X" }],
      policy: { adminUserId: 300 },
      forwardResponses: new Map([
        [-1005, { channelId: -1005, type: "gif" as const, fileId: "X", title: "Новини" }],
        [-1006, { channelId: -1006, type: "gif" as const, fileId: "X" }],
      ]),
    });
    const m = rule.pattern.exec(input.text);
    if (m) {
      expect(rule.produce(input, m, state)?.[1]).toEqual({
        kind: "reply_text",
        text: "Забула, але file_id збережено для каналів «Новини», -1006",
        replyTo: 99,
      });
    }
  });

  it("stays plain «Забула» when no channel uses the file id", () => {
    const input = buildInput({ text: "Кицюня, забудь test.гіф", messageId: 99 });
    const state = buildState({
      dynamic: [{ pattern: "test.гіф", type: "gif" as const, fileId: "X" }],
      policy: { adminUserId: 300 },
      forwardResponses: new Map([
        [-1005, { channelId: -1005, type: "gif" as const, fileId: "OTHER", title: "Новини" }],
      ]),
    });
    const m = rule.pattern.exec(input.text);
    if (m) {
      expect(rule.produce(input, m, state)?.[1]).toEqual({
        kind: "reply_text",
        text: "Забула",
        replyTo: 99,
      });
    }
  });
});

describe("fixedRules: forget_sticker hint", () => {
  const rule = findRule("forget_sticker");

  it("says the file id lives on as a channel reaction", () => {
    const input = buildInput({ text: "Кицюня, забудь test.стікер", messageId: 99 });
    const state = buildState({
      dynamic: [{ pattern: "test.стікер", type: "sticker" as const, fileId: "X" }],
      policy: { adminUserId: 300 },
      forwardResponses: new Map([
        [-1005, { channelId: -1005, type: "sticker" as const, fileId: "X", title: "Новини" }],
      ]),
    });
    const m = rule.pattern.exec(input.text);
    if (m) {
      expect(rule.produce(input, m, state)).toEqual([
        { kind: "forget_dynamic_rule", pattern: "test.стікер" },
        {
          kind: "reply_text",
          text: "Забула, але file_id збережено для каналу «Новини»",
          replyTo: 99,
        },
      ]);
    }
  });
});

describe("fixedRules: add_forward_reaction", () => {
  const rule = findRule("add_forward_reaction");
  const fwd = {
    messageId: 50,
    authorId: 1,
    authorName: "x",
    forwardOrigin: { kind: "channel" as const, chatId: -1005, title: "Новини" },
  };
  const dynamic = [
    { pattern: "кіт.гіф", type: "gif" as const, fileId: "G" },
    { pattern: "пес.стікер", type: "sticker" as const, fileId: "S" },
  ];
  const owner = buildState({ dynamic, policy: { adminUserId: 300 } });

  it("adds a gif reaction from a saved dynamic rule", () => {
    const input = buildInput({
      text: "Кицюня, додай реакцію на канал кіт.гіф",
      messageId: 99,
      replyTo: fwd,
    });
    const m = rule.pattern.exec(input.text);
    expect(m).not.toBeNull();
    if (m) {
      expect(rule.produce(input, m, owner)).toEqual([
        {
          kind: "set_forward_response",
          response: { channelId: -1005, type: "gif", fileId: "G", title: "Новини" },
        },
        { kind: "reply_text", text: "Додала реакцію на канал «Новини»", replyTo: 99 },
      ]);
    }
  });

  it("adds a sticker reaction", () => {
    const input = buildInput({
      text: "Кицюня, додай реакцію на канал пес.стікер",
      messageId: 99,
      replyTo: fwd,
    });
    const m = rule.pattern.exec(input.text);
    if (m) {
      expect(rule.produce(input, m, owner)).toEqual([
        {
          kind: "set_forward_response",
          response: { channelId: -1005, type: "sticker", fileId: "S", title: "Новини" },
        },
        { kind: "reply_text", text: "Додала реакцію на канал «Новини»", replyTo: 99 },
      ]);
    }
  });

  it("replaces an existing reaction and says so", () => {
    const st = buildState({
      dynamic,
      policy: { adminUserId: 300 },
      forwardResponses: new Map([
        [-1005, { channelId: -1005, type: "sticker" as const, fileId: "OLD" }],
      ]),
    });
    const input = buildInput({
      text: "Кицюня, додай реакцію на канал кіт.гіф",
      messageId: 99,
      replyTo: fwd,
    });
    const m = rule.pattern.exec(input.text);
    if (m) {
      const result = rule.produce(input, m, st);
      expect(result?.[0]).toEqual({
        kind: "set_forward_response",
        response: { channelId: -1005, type: "gif", fileId: "G", title: "Новини" },
      });
      expect(result?.[1]).toEqual({
        kind: "reply_text",
        text: "Замінила реакцію на канал «Новини»",
        replyTo: 99,
      });
    }
  });

  it("falls back to the channel id when the origin has no title", () => {
    const input = buildInput({
      text: "Кицюня, додай реакцію на канал кіт.гіф",
      messageId: 99,
      replyTo: { ...fwd, forwardOrigin: { kind: "channel" as const, chatId: -1005 } },
    });
    const m = rule.pattern.exec(input.text);
    if (m) {
      // toStrictEqual: ключа title у відповіді взагалі немає.
      expect(rule.produce(input, m, owner)?.[0]).toStrictEqual({
        kind: "set_forward_response",
        response: { channelId: -1005, type: "gif", fileId: "G" },
      });
      expect(rule.produce(input, m, owner)?.[1]).toEqual({
        kind: "reply_text",
        text: "Додала реакцію на канал -1005",
        replyTo: 99,
      });
    }
  });

  it("accepts an uppercase extension", () => {
    const input = buildInput({
      text: "Кицюня, додай реакцію на канал кіт.ГІФ",
      messageId: 99,
      replyTo: fwd,
    });
    const m = rule.pattern.exec(input.text);
    if (m) {
      expect(rule.produce(input, m, owner)).toEqual([
        {
          kind: "set_forward_response",
          response: { channelId: -1005, type: "gif", fileId: "G", title: "Новини" },
        },
        { kind: "reply_text", text: "Додала реакцію на канал «Новини»", replyTo: 99 },
      ]);
    }
  });

  it("asks to save the name first when the dynamic rule is unknown", () => {
    const input = buildInput({
      text: "Кицюня, додай реакцію на канал нема.гіф",
      messageId: 99,
      replyTo: fwd,
    });
    const m = rule.pattern.exec(input.text);
    if (m) {
      expect(rule.produce(input, m, owner)).toEqual([
        {
          kind: "reply_text",
          text: "Не знаю нема.гіф. Спершу запиши: «Кицюня, запиши як нема.гіф» у відповідь на гіфку чи стікер.",
          replyTo: 99,
        },
      ]);
    }
  });

  it("asks to reply to a channel forward", () => {
    const text = "Кицюня, додай реакцію на канал кіт.гіф";
    const expected = [
      {
        kind: "reply_text" as const,
        text: "Відповідай цією командою на повідомлення, переслане з каналу.",
        replyTo: 99,
      },
    ];
    const withPlainReply = buildInput({
      text,
      messageId: 99,
      replyTo: { messageId: 50, authorId: 1, authorName: "x" },
    });
    const withoutReply = buildInput({ text, messageId: 99 });
    for (const input of [withPlainReply, withoutReply]) {
      const m = rule.pattern.exec(input.text);
      if (m) {
        expect(rule.produce(input, m, owner)).toEqual(expected);
      }
    }
  });

  it("is owner-only: moderators and strangers get silence", () => {
    const input = buildInput({
      text: "Кицюня, додай реакцію на канал кіт.гіф",
      messageId: 99,
      replyTo: fwd,
    });
    const m = rule.pattern.exec(input.text);
    if (!m) throw new Error("no match");
    expect(rule.produce(input, m, buildState({ dynamic, policy: { adminUserId: 1 } }))).toEqual([]);
    expect(
      rule.produce(
        input,
        m,
        buildState({ dynamic, policy: { adminUserId: 1, chatModeratorUserIds: new Set([300]) } }),
      ),
    ).toEqual([]);
  });
});

describe("fixedRules: remove_forward_reaction", () => {
  const rule = findRule("remove_forward_reaction");
  const fwd = {
    messageId: 50,
    authorId: 1,
    authorName: "x",
    forwardOrigin: { kind: "channel" as const, chatId: -1005, title: "Новини" },
  };
  const owner = buildState({ policy: { adminUserId: 300 } });

  it("removes the reaction of the replied channel", () => {
    const st = buildState({
      policy: { adminUserId: 300 },
      forwardResponses: new Map([
        [-1005, { channelId: -1005, type: "gif" as const, fileId: "G", title: "Новини" }],
      ]),
    });
    const input = buildInput({
      text: "Кицюня, прибери реакцію з каналу",
      messageId: 99,
      replyTo: fwd,
    });
    const m = rule.pattern.exec(input.text);
    if (m) {
      expect(rule.produce(input, m, st)).toEqual([
        { kind: "remove_forward_response", channelId: -1005 },
        { kind: "reply_text", text: "Прибрала реакцію з каналу «Новини»", replyTo: 99 },
      ]);
    }
  });

  it("says there is no reaction for the channel", () => {
    const input = buildInput({
      text: "Кицюня, прибери реакцію з каналу",
      messageId: 99,
      replyTo: fwd,
    });
    const m = rule.pattern.exec(input.text);
    if (m) {
      expect(rule.produce(input, m, owner)).toEqual([
        { kind: "reply_text", text: "Для цього каналу реакції немає", replyTo: 99 },
      ]);
    }
  });

  it("asks to reply to a channel forward", () => {
    const input = buildInput({ text: "Кицюня, прибери реакцію з каналу", messageId: 99 });
    const m = rule.pattern.exec(input.text);
    if (m) {
      expect(rule.produce(input, m, owner)).toEqual([
        {
          kind: "reply_text",
          text: "Відповідай цією командою на повідомлення, переслане з каналу.",
          replyTo: 99,
        },
      ]);
    }
  });

  it("is owner-only", () => {
    const input = buildInput({
      text: "Кицюня, прибери реакцію з каналу",
      messageId: 99,
      replyTo: fwd,
    });
    const m = rule.pattern.exec(input.text);
    if (!m) throw new Error("no match");
    expect(rule.produce(input, m, buildState({ policy: { adminUserId: 1 } }))).toEqual([]);
  });

  it("matches only the exact phrase terminator", () => {
    expect(rule.pattern.test("Кицюня, прибери реакцію з каналу!")).toBe(true);
    expect(rule.pattern.test("Кицюня, прибери реакцію з каналубу")).toBe(false);
  });
});

describe("fixedRules: name forms and case", () => {
  it("accepts «Кицюне» / «Кицюні» and capital letters in commands", () => {
    const rule = findRule("digest");
    for (const text of ["Кицюне, дайджест", "кицюні, дайджест", "КИЦЮНЯ, ДАЙДЖЕСТ"]) {
      expect(rule.pattern.test(text), text).toBe(true);
    }
  });
});

describe("fixedRules: list_gifs", () => {
  const rule = findRule("list_gifs");

  it("returns 'Список порожній' when no gifs", () => {
    const input = buildInput({ text: "Кицюня, які знаєш гіфки?", messageId: 1 });
    const m = rule.pattern.exec(input.text);
    if (m) {
      expect(rule.produce(input, m, buildState())).toEqual([
        { kind: "reply_text", text: "Список порожній", replyTo: 1 },
      ]);
    }
  });

  it("lists gif names without extension", () => {
    const input = buildInput({ text: "Кицюня, які знаєш гіфки?", messageId: 1 });
    const state = buildState({
      dynamic: [
        { pattern: "test.гіф", type: "gif", fileId: "X" },
        { pattern: "another.гіф", type: "gif", fileId: "Y" },
        { pattern: "skip.стікер", type: "sticker", fileId: "Z" },
      ],
    });
    const m = rule.pattern.exec(input.text);
    if (m) {
      const result = rule.produce(input, m, state);
      const action = result?.[0];
      if (action?.kind === "reply_text") {
        expect(action.text).toBe("test\nanother");
      }
    }
  });
});

describe("fixedRules: opt_out_profile", () => {
  const rule = findRule("opt_out_profile");

  it("matches plain phrase", () => {
    expect(rule.pattern.test("Кицюня, забудь мене")).toBe(true);
  });

  it("matches with exclamation", () => {
    expect(rule.pattern.test("Кицюня, забудь мене!")).toBe(true);
  });

  it("matches inside a longer sentence", () => {
    expect(rule.pattern.test("Кицюня, забудь мене будь ласка")).toBe(true);
  });

  it("does not match longer word boundary like 'менеее'", () => {
    expect(rule.pattern.test("Кицюня, забудь менеее")).toBe(false);
  });

  it("produces opt_out_profile action with sender id", () => {
    const input = buildInput({
      text: "Кицюня, забудь мене",
      messageId: 42,
      senderId: 777,
    });
    const m = rule.pattern.exec(input.text);
    expect(m).not.toBeNull();
    if (m) {
      expect(rule.produce(input, m, buildState())).toEqual([
        { kind: "opt_out_profile", userId: 777, replyTo: 42 },
      ]);
    }
  });
});

describe("fixedRules: opt_in_profile", () => {
  const rule = findRule("opt_in_profile");

  it("matches with proper apostrophe ʼ", () => {
    expect(rule.pattern.test("Кицюня, запамʼятай мене")).toBe(true);
  });

  it("matches with ascii apostrophe '", () => {
    expect(rule.pattern.test("Кицюня, запам'ятай мене")).toBe(true);
  });

  it("produces opt_in_profile action", () => {
    const input = buildInput({
      text: "Кицюня, запамʼятай мене",
      messageId: 42,
      senderId: 777,
    });
    const m = rule.pattern.exec(input.text);
    expect(m).not.toBeNull();
    if (m) {
      expect(rule.produce(input, m, buildState())).toEqual([
        { kind: "opt_in_profile", userId: 777, replyTo: 42 },
      ]);
    }
  });
});

describe("fixedRules: opt_out_status", () => {
  const rule = findRule("opt_out_status");

  it("matches with question mark", () => {
    expect(rule.pattern.test("Кицюня, ти мене знаєш?")).toBe(true);
  });

  it("matches without question mark", () => {
    expect(rule.pattern.test("Кицюня, ти мене знаєш")).toBe(true);
  });

  it("produces report_opt_out_status action", () => {
    const input = buildInput({
      text: "Кицюня, ти мене знаєш?",
      messageId: 42,
      senderId: 777,
    });
    const m = rule.pattern.exec(input.text);
    expect(m).not.toBeNull();
    if (m) {
      expect(rule.produce(input, m, buildState())).toEqual([
        { kind: "report_opt_out_status", userId: 777, replyTo: 42 },
      ]);
    }
  });
});

// Перевіряємо, що "забудь мене.гіф" все ще йде через forget_gif (порядок rules).
// Це гарантує, що додавання opt_out_profile нічого не зламало.
describe("fixedRules: forget_gif vs opt_out_profile precedence", () => {
  it("'забудь Х.гіф' не ловиться opt_out_profile", () => {
    const optOut = findRule("opt_out_profile");
    expect(optOut.pattern.test("Кицюня, забудь test.гіф")).toBe(false);
  });

  it("'забудь Х.стікер' не ловиться opt_out_profile", () => {
    const optOut = findRule("opt_out_profile");
    expect(optOut.pattern.test("Кицюня, забудь wow.стікер")).toBe(false);
  });
});

describe("fixedRules: digest", () => {
  const rule = findRule("digest");

  function produce(text: string) {
    const m = rule.pattern.exec(text);
    expect(m).not.toBeNull();
    if (!m) throw new Error("no match");
    return rule.produce(buildInput({ text }), m, buildState());
  }

  it("matches bare дайджест without a count", () => {
    expect(produce("Кицюня, дайджест")).toEqual([{ kind: "invoke_digest", replyTo: 100 }]);
  });

  it("matches «дай дайджест»", () => {
    expect(rule.pattern.test("Кицюня, дай дайджест")).toBe(true);
  });

  it("matches vocative and lowercase", () => {
    expect(rule.pattern.test("кицюню, дайджест")).toBe(true);
  });

  it("parses «за N»", () => {
    expect(produce("Кицюня, дайджест за 300")).toEqual([
      { kind: "invoke_digest", replyTo: 100, count: 300 },
    ]);
  });

  it("parses a bare number without «за»", () => {
    expect(produce("Кицюня, дай дайджест 50")).toEqual([
      { kind: "invoke_digest", replyTo: 100, count: 50 },
    ]);
  });

  it("omits count when the trailing token is not a number", () => {
    expect(produce("Кицюня, дайджест за сьогодні")).toEqual([
      { kind: "invoke_digest", replyTo: 100 },
    ]);
  });

  it("does not match a different word", () => {
    expect(rule.pattern.test("Кицюня, дай джем")).toBe(false);
  });
});

describe("fixedRules: web_search", () => {
  const rule = findRule("web_search");

  function produce(text: string, overrides: Partial<MessageInput> = {}) {
    const m = rule.pattern.exec(text);
    if (!m) throw new Error(`no match: ${text}`);
    return rule.produce(buildInput({ text, ...overrides }), m, buildState());
  }

  function replyTo(text?: string) {
    return {
      messageId: 50,
      authorId: 1,
      authorName: "Olha",
      ...(text !== undefined ? { text } : {}),
    };
  }

  it("takes the query typed after «пошукай»", () => {
    expect(produce("Кицюня, пошукай курс долара")).toEqual([
      { kind: "invoke_web_search", replyTo: 100, query: "курс долара" },
    ]);
  });

  it("accepts a colon and a lowercase vocative address", () => {
    expect(produce("кицюню, пошукай: курс долара")).toEqual([
      { kind: "invoke_web_search", replyTo: 100, query: "курс долара" },
    ]);
  });

  it("keeps a multiline query whole", () => {
    expect(produce("Кицюня, пошукай\nрецепт борщу\nбез буряка")?.[0]).toMatchObject({
      query: "рецепт борщу\nбез буряка",
    });
  });

  it("searches for the replied message when nothing is typed", () => {
    expect(produce("Кицюня, пошукай", { replyTo: replyTo("хто зараз міністр оборони?") })).toEqual([
      { kind: "invoke_web_search", replyTo: 100, query: "хто зараз міністр оборони?" },
    ]);
  });

  it("prefers the typed query over the replied message", () => {
    expect(
      produce("Кицюня, пошукай курс євро", { replyTo: replyTo("курс долара") })?.[0],
    ).toMatchObject({ query: "курс євро" });
  });

  it("leaves the query empty for a reply to a photo", () => {
    const photo = { ...replyTo(), photoFileId: "f", photoUniqueId: "u" };
    expect(produce("Кицюня, пошукай", { replyTo: photo })).toEqual([
      { kind: "invoke_web_search", replyTo: 100, query: "" },
    ]);
  });

  it("asks what to search when there is neither a query nor a reply", () => {
    expect(produce("Кицюня, пошукай")).toEqual([
      { kind: "reply_text", text: "Що шукати?", replyTo: 100 },
    ]);
  });

  it("does not match other forms of the verb", () => {
    expect(rule.pattern.test("Кицюня, пошукайте курс")).toBe(false);
  });
});

describe("fixedRules: chat_recall", () => {
  const rule = findRule("chat_recall");

  function produce(text: string, overrides: Partial<MessageInput> = {}) {
    const m = rule.pattern.exec(text);
    if (!m) throw new Error(`no match: ${text}`);
    return rule.produce(buildInput({ text, ...overrides }), m, buildState());
  }

  const reply = { messageId: 50, authorId: 1, authorName: "Olha" };

  it("takes the query typed after «пригадай»", () => {
    expect(produce("Кицюня, пригадай, що Оля казала про сінабон")).toEqual([
      { kind: "invoke_chat_recall", replyTo: 100, query: "що Оля казала про сінабон" },
    ]);
  });

  it("accepts «згадай» and a lowercase vocative address", () => {
    expect(produce("кицюню, згадай: сінабон")).toEqual([
      { kind: "invoke_chat_recall", replyTo: 100, query: "сінабон" },
    ]);
  });

  it("recalls by the replied message when nothing is typed", () => {
    expect(
      produce("Кицюня, пригадай", { replyTo: { ...reply, text: "а де той рецепт?" } }),
    ).toEqual([{ kind: "invoke_chat_recall", replyTo: 100, query: "а де той рецепт?" }]);
  });

  it("asks what to recall when there is neither a query nor a reply text", () => {
    expect(produce("Кицюня, пригадай")).toEqual([
      { kind: "reply_text", text: "Що пригадати?", replyTo: 100 },
    ]);
    expect(
      produce("Кицюня, пригадай", { replyTo: { ...reply, photoFileId: "f", photoUniqueId: "u" } }),
    ).toEqual([{ kind: "reply_text", text: "Що пригадати?", replyTo: 100 }]);
  });

  it("does not match a longer word", () => {
    expect(rule.pattern.test("Кицюня, пригадайте всі, що було")).toBe(false);
    expect(rule.pattern.test("Кицюня, згадайте")).toBe(false);
  });
});

describe("fixedRules: factcheck", () => {
  const rule = findRule("factcheck");

  function produce(text: string, overrides: Partial<MessageInput> = {}) {
    const m = rule.pattern.exec(text);
    if (!m) throw new Error(`no match: ${text}`);
    return rule.produce(buildInput({ text, ...overrides }), m, buildState());
  }

  const reply = { messageId: 50, authorId: 1, authorName: "Olha" };

  it("takes the claim typed after «фактчек»", () => {
    expect(produce("Кицюня, фактчек: Київ заснували 482 року")).toEqual([
      { kind: "invoke_factcheck", replyTo: 100, claim: "Київ заснували 482 року" },
    ]);
  });

  it("checks the replied message when nothing is typed", () => {
    expect(produce("кицюню, фактчек", { replyTo: { ...reply, text: "Місяць — це сир" } })).toEqual([
      { kind: "invoke_factcheck", replyTo: 100, claim: "Місяць — це сир" },
    ]);
  });

  it("leaves the claim empty for a reply to a photo", () => {
    expect(
      produce("Кицюня, фактчек", { replyTo: { ...reply, photoFileId: "f", photoUniqueId: "u" } }),
    ).toEqual([{ kind: "invoke_factcheck", replyTo: 100, claim: "" }]);
  });

  it("asks what to check when there is neither a claim nor a reply", () => {
    expect(produce("Кицюня, фактчек")).toEqual([
      { kind: "reply_text", text: "Що перевіряти?", replyTo: 100 },
    ]);
  });

  it("does not match a longer word", () => {
    expect(rule.pattern.test("Кицюня, фактчекер ти наш")).toBe(false);
  });
});

describe("fixedRules: usage_report", () => {
  const rule = findRule("usage_report");
  const admin = buildState({ policy: { adminUserId: 300 } });

  it("defaults to 7 days for the admin", () => {
    const input = buildInput({ text: "Кицюня, звіт" });
    const m = rule.pattern.exec(input.text);
    expect(m).not.toBeNull();
    if (!m) return;
    expect(rule.produce(input, m, admin)).toEqual([
      { kind: "report_usage", replyTo: 100, days: 7 },
    ]);
  });

  it("parses an explicit day count and clamps it to 90", () => {
    for (const [text, days] of [
      ["Кицюня, звіт 30", 30],
      ["Кицюня, звіт 365", 90],
      ["Кицюня, звіт 0", 1],
    ] as const) {
      const input = buildInput({ text });
      const m = rule.pattern.exec(text);
      expect(m).not.toBeNull();
      if (!m) return;
      expect(rule.produce(input, m, admin)).toEqual([{ kind: "report_usage", replyTo: 100, days }]);
    }
  });

  it("falls through to the model for non-admins", () => {
    const input = buildInput({ text: "Кицюня, звіт", senderId: 301 });
    const m = rule.pattern.exec(input.text);
    if (!m) throw new Error("no match");
    expect(rule.produce(input, m, admin)).toBeNull();
    expect(rule.produce(input, m, buildState())).toBeNull();
  });

  it("does not match words that merely start with звіт", () => {
    expect(rule.pattern.test("Кицюня, звітність це нудно")).toBe(false);
  });
});

describe("fixedRules: special_instruction_add", () => {
  const rule = findRule("special_instruction_add");
  const admin = buildState({ policy: { adminUserId: 300 } });

  it("takes everything after the command, including line breaks", () => {
    const text = "Кицюня, спеціальна інструкція\nНе згадуй котів.\nІ собак теж.";
    const input = buildInput({ text });
    const m = rule.pattern.exec(text);
    expect(m).not.toBeNull();
    if (!m) return;
    expect(rule.produce(input, m, admin)).toEqual([
      {
        kind: "add_special_instruction",
        replyTo: 100,
        chatId: 200,
        text: "Не згадуй котів.\nІ собак теж.",
      },
    ]);
  });

  it("accepts a colon or space after the command", () => {
    for (const text of [
      "Кицюня, спеціальна інструкція: сьогодні свято",
      "Кицюня, спеціальна інструкція сьогодні свято",
    ]) {
      const m = rule.pattern.exec(text);
      if (!m) throw new Error("no match");
      expect(rule.produce(buildInput({ text }), m, admin)).toEqual([
        { kind: "add_special_instruction", replyTo: 100, chatId: 200, text: "сьогодні свято" },
      ]);
    }
  });

  it("falls back to the replied-to message when no text is typed", () => {
    const input = buildInput({
      text: "Кицюня, спеціальна інструкція",
      replyTo: { messageId: 5, authorId: 300, authorName: "Test", text: " Хвали Олю. " },
    });
    const m = rule.pattern.exec(input.text);
    if (!m) throw new Error("no match");
    expect(rule.produce(input, m, admin)).toEqual([
      { kind: "add_special_instruction", replyTo: 100, chatId: 200, text: "Хвали Олю." },
    ]);
  });

  it("asks for the text when there is none", () => {
    const input = buildInput({ text: "Кицюня, спеціальна інструкція" });
    const m = rule.pattern.exec(input.text);
    if (!m) throw new Error("no match");
    expect(rule.produce(input, m, admin)).toEqual([
      { kind: "reply_text", text: "Яка інструкція?", replyTo: 100 },
    ]);
  });

  it("falls through to the model for non-admins", () => {
    const input = buildInput({ text: "Кицюня, спеціальна інструкція: щось", senderId: 301 });
    const m = rule.pattern.exec(input.text);
    if (!m) throw new Error("no match");
    expect(rule.produce(input, m, admin)).toBeNull();
    expect(rule.produce(input, m, buildState())).toBeNull();
  });

  it("does not match the plural list command", () => {
    expect(rule.pattern.test("Кицюня, спеціальні інструкції")).toBe(false);
  });
});

describe("fixedRules: special_instructions_list", () => {
  const rule = findRule("special_instructions_list");
  const admin = buildState({ policy: { adminUserId: 300 } });

  it("produces the list action for the admin", () => {
    for (const text of ["Кицюня, спеціальні інструкції", "Кицюня, спеціальні інструкції?"]) {
      const m = rule.pattern.exec(text);
      if (!m) throw new Error("no match");
      expect(rule.produce(buildInput({ text }), m, admin)).toEqual([
        { kind: "list_special_instructions", replyTo: 100, chatId: 200 },
      ]);
    }
  });

  it("falls through to the model for non-admins", () => {
    const input = buildInput({ text: "Кицюня, спеціальні інструкції", senderId: 301 });
    const m = rule.pattern.exec(input.text);
    if (!m) throw new Error("no match");
    expect(rule.produce(input, m, admin)).toBeNull();
  });
});

describe("fixedRules: special_instruction_remove", () => {
  const rule = findRule("special_instruction_remove");
  const admin = buildState({ policy: { adminUserId: 300 } });

  it("parses the id, with or without #", () => {
    for (const text of ["Кицюня, забудь інструкцію 12", "Кицюня, забудь інструкцію #12"]) {
      const m = rule.pattern.exec(text);
      if (!m) throw new Error("no match");
      expect(rule.produce(buildInput({ text }), m, admin)).toEqual([
        { kind: "remove_special_instruction", replyTo: 100, chatId: 200, id: 12 },
      ]);
    }
  });

  it("falls through to the model for non-admins", () => {
    const input = buildInput({ text: "Кицюня, забудь інструкцію 12", senderId: 301 });
    const m = rule.pattern.exec(input.text);
    if (!m) throw new Error("no match");
    expect(rule.produce(input, m, admin)).toBeNull();
  });

  it("does not steal «забудь мене» or «забудь x.гіф»", () => {
    expect(rule.pattern.test("Кицюня, забудь мене")).toBe(false);
    expect(rule.pattern.test("Кицюня, забудь інструкцію.гіф")).toBe(false);
  });
});

describe("fixedRules: chat_model", () => {
  const rule = findRule("chat_model");
  const admin = buildState({ policy: { adminUserId: 300 } });
  const base = { replyTo: 100, chatId: 200 };

  function run(text: string, state = admin) {
    const m = rule.pattern.exec(text);
    if (!m) throw new Error(`no match: ${text}`);
    return rule.produce(buildInput({ text }), m, state);
  }

  it("shows the current model without an argument", () => {
    for (const text of ["Кицюня, модель", "Кицюня, модель?", "кицюню, модель!"]) {
      expect(run(text)).toEqual([{ kind: "show_chat_model", ...base }]);
    }
  });

  it("passes the requested model through as typed", () => {
    expect(run("Кицюня, модель opus")).toEqual([
      { kind: "set_chat_model", ...base, model: "opus" },
    ]);
    expect(run("Кицюня, модель: claude-sonnet-5.")).toEqual([
      { kind: "set_chat_model", ...base, model: "claude-sonnet-5" },
    ]);
  });

  it("resets on «скинь» and «за замовчуванням»", () => {
    for (const text of ["Кицюня, модель скинь", "Кицюня, модель за замовчуванням"]) {
      expect(run(text)).toEqual([{ kind: "reset_chat_model", ...base }]);
    }
  });

  it("falls through to the model for non-admins", () => {
    const input = buildInput({ text: "Кицюня, модель opus", senderId: 301 });
    const m = rule.pattern.exec(input.text);
    if (!m) throw new Error("no match");
    expect(rule.produce(input, m, admin)).toBeNull();
    expect(rule.produce(input, m, buildState())).toBeNull();
  });

  it("does not match words that merely start with модель", () => {
    expect(rule.pattern.test("Кицюня, модельєр це професія")).toBe(false);
  });
});

describe("fixedRules: evolution commands", () => {
  const admin = buildState({ policy: { adminUserId: 300 } });
  const base = { replyTo: 100, chatId: 200 };

  function runAll(text: string, state = admin) {
    const full = buildInput({ text });
    for (const rule of fixedRules) {
      const m = rule.pattern.exec(full.text);
      if (m) return { name: rule.name, actions: rule.produce(full, m, state) };
    }
    return null;
  }

  it("turns evolution on with the default or an explicit step", () => {
    expect(runAll("Кицюня, еволюціонуй")).toEqual({
      name: "evolve_on",
      actions: [{ kind: "set_evolve", ...base }],
    });
    expect(runAll("Кицюня, еволюціонуй 500!")).toEqual({
      name: "evolve_on",
      actions: [{ kind: "set_evolve", ...base, every: 500 }],
    });
  });

  it("runs one step now, before the on-rule can swallow it", () => {
    expect(runAll("Кицюня, еволюціонуй зараз")).toEqual({
      name: "evolve_now",
      actions: [{ kind: "evolve_now", ...base }],
    });
  });

  it("turns evolution off without matching the on-rule", () => {
    expect(runAll("Кицюня, не еволюціонуй")).toEqual({
      name: "evolve_off",
      actions: [{ kind: "stop_evolve", ...base }],
    });
  });

  it("shows, lists, rolls back and resets via «еволюція»", () => {
    expect(runAll("Кицюня, еволюція")?.actions).toEqual([{ kind: "show_evolution", ...base }]);
    expect(runAll("Кицюня, еволюція?")?.actions).toEqual([{ kind: "show_evolution", ...base }]);
    expect(runAll("Кицюня, еволюція історія")?.actions).toEqual([
      { kind: "list_evolution", ...base },
    ]);
    expect(runAll("Кицюня, еволюція відкоти")?.actions).toEqual([
      { kind: "rollback_evolution", ...base },
    ]);
    expect(runAll("Кицюня, еволюцію скинь")?.actions).toEqual([
      { kind: "reset_evolution", ...base },
    ]);
  });

  it("does not confuse «еволюціонуй» with «еволюція»", () => {
    expect(runAll("Кицюня, еволюціонуй")?.name).toBe("evolve_on");
    expect(runAll("Кицюня, еволюція")?.name).toBe("evolution");
  });

  it("falls through to the model for non-admins", () => {
    const user = buildState({ policy: { adminUserId: 999 } });
    for (const text of [
      "Кицюня, еволюціонуй",
      "Кицюня, еволюціонуй зараз",
      "Кицюня, не еволюціонуй",
      "Кицюня, еволюція скинь",
    ]) {
      expect(runAll(text, user)?.actions).toBeNull();
    }
  });
});

describe("fixedRules: chat_persona", () => {
  const rule = findRule("chat_persona");
  const admin = buildState({ policy: { adminUserId: 300 } });
  const base = { replyTo: 100, chatId: 200 };

  function run(input: Partial<MessageInput>, state = admin) {
    const full = buildInput(input);
    const m = rule.pattern.exec(full.text);
    if (!m) throw new Error(`no match: ${full.text}`);
    return rule.produce(full, m, state);
  }

  it("shows the current persona without text or reply", () => {
    for (const text of ["Кицюня, персона", "Кицюня, персона?"]) {
      expect(run({ text })).toEqual([{ kind: "show_chat_persona", ...base }]);
    }
  });

  it("sets the persona from the typed text, keeping line breaks", () => {
    const text = "Кицюня, персона:\nТи сумна сова.\nВідповідаєш коротко.";
    expect(run({ text })).toEqual([
      { kind: "set_chat_persona", ...base, text: "Ти сумна сова.\nВідповідаєш коротко." },
    ]);
  });

  it("sets the persona from the replied-to message when nothing is typed", () => {
    expect(
      run({
        text: "Кицюня, персона",
        replyTo: { messageId: 5, authorId: 300, authorName: "Test", text: " Ти сумна сова. " },
      }),
    ).toEqual([{ kind: "set_chat_persona", ...base, text: "Ти сумна сова." }]);
  });

  it("resets on «скинь»", () => {
    for (const text of ["Кицюня, персона скинь", "Кицюня, персона за замовчуванням!"]) {
      expect(run({ text })).toEqual([{ kind: "reset_chat_persona", ...base }]);
    }
  });

  it("falls through to the model for non-admins", () => {
    expect(run({ text: "Кицюня, персона скинь", senderId: 301 })).toBeNull();
  });

  it("does not match words that merely start with персона", () => {
    expect(rule.pattern.test("Кицюня, персональні дані це серйозно")).toBe(false);
  });
});

describe("fixedRules: digest_max", () => {
  const rule = findRule("digest_max");
  const admin = buildState({ policy: { adminUserId: 300 } });
  const base = { replyTo: 100, chatId: 200 };

  function run(text: string, state = admin) {
    const m = rule.pattern.exec(text);
    if (!m) throw new Error(`no match: ${text}`);
    return rule.produce(buildInput({ text }), m, state);
  }

  it("shows the ceiling without an argument, with zero or with a non-number", () => {
    for (const text of [
      "Кицюня, ліміт дайджесту",
      "Кицюня, ліміт дайджесту?",
      "Кицюня, ліміт дайджесту 0",
      "Кицюня, ліміт дайджесту багато",
    ]) {
      expect(run(text)).toEqual([{ kind: "show_digest_max", ...base }]);
    }
  });

  it("sets the ceiling from a positive number", () => {
    expect(run("Кицюня, ліміт дайджесту 200")).toEqual([
      { kind: "set_digest_max", ...base, max: 200 },
    ]);
    expect(run("Кицюня, ліміт дайджесту: 50.")).toEqual([
      { kind: "set_digest_max", ...base, max: 50 },
    ]);
  });

  it("resets on «скинь»", () => {
    expect(run("Кицюня, ліміт дайджесту скинь")).toEqual([{ kind: "reset_digest_max", ...base }]);
  });

  it("falls through to the model for non-admins", () => {
    const input = buildInput({ text: "Кицюня, ліміт дайджесту 200", senderId: 301 });
    const m = rule.pattern.exec(input.text);
    if (!m) throw new Error("no match");
    expect(rule.produce(input, m, admin)).toBeNull();
  });

  it("does not collide with the digest command itself", () => {
    expect(rule.pattern.test("Кицюня, дайджест 200")).toBe(false);
  });
});

describe("fixedRules: digest_model", () => {
  const rule = findRule("digest_model");
  const admin = buildState({ policy: { adminUserId: 300 } });
  const base = { replyTo: 100, chatId: 200 };

  function run(text: string, state = admin) {
    const m = rule.pattern.exec(text);
    if (!m) throw new Error(`no match: ${text}`);
    return rule.produce(buildInput({ text }), m, state);
  }

  it("shows, sets and resets", () => {
    expect(run("Кицюня, модель дайджесту")).toEqual([{ kind: "show_digest_model", ...base }]);
    expect(run("Кицюня, модель дайджесту haiku")).toEqual([
      { kind: "set_digest_model", ...base, model: "haiku" },
    ]);
    expect(run("Кицюня, модель дайджесту скинь")).toEqual([
      { kind: "reset_digest_model", ...base },
    ]);
  });

  it("falls through to the model for non-admins", () => {
    const input = buildInput({ text: "Кицюня, модель дайджесту haiku", senderId: 301 });
    const m = rule.pattern.exec(input.text);
    if (!m) throw new Error("no match");
    expect(rule.produce(input, m, admin)).toBeNull();
  });

  it("wins over chat_model in rule order", () => {
    const digestIdx = fixedRules.findIndex((r) => r.name === "digest_model");
    const chatIdx = fixedRules.findIndex((r) => r.name === "chat_model");
    expect(digestIdx).toBeLessThan(chatIdx);
    expect(findRule("chat_model").pattern.test("Кицюня, модель дайджесту haiku")).toBe(true);
  });
});

describe("fixedRules: refresh_profiles", () => {
  const rule = findRule("refresh_profiles");
  const owner = buildState({ policy: { adminUserId: 300 } });
  const withChatAdmins = buildState({
    policy: { adminUserId: 300, chatAdminUserIds: new Set([500]), chatModeratorUserIds: new Set() },
  });

  function run(text: string, senderId: number, state: State) {
    const m = rule.pattern.exec(text);
    if (!m) throw new Error("no match");
    return rule.produce(buildInput({ text, senderId }), m, state);
  }

  it("marks the bot owner's request as byOwner", () => {
    expect(run("Кицюня, онови профілі", 300, owner)).toEqual([
      { kind: "refresh_profiles", replyTo: 100, chatId: 200, byOwner: true },
    ]);
  });

  it("lets any chat admin request it, not as owner", () => {
    expect(run("Кицюня, онови профілі", 500, withChatAdmins)).toEqual([
      { kind: "refresh_profiles", replyTo: 100, chatId: 200, byOwner: false },
    ]);
  });

  it("falls through to the model for everyone else", () => {
    expect(run("Кицюня, онови профілі", 301, withChatAdmins)).toBeNull();
  });
});

describe("fixedRules: roster", () => {
  const rule = findRule("roster");

  it("is available to everyone", () => {
    for (const text of ["Кицюня, розкажи про учасників", "Кицюня, розкажи про учасників?"]) {
      const m = rule.pattern.exec(text);
      if (!m) throw new Error("no match");
      expect(rule.produce(buildInput({ text, senderId: 301 }), m, buildState())).toEqual([
        { kind: "invoke_roster", replyTo: 100 },
      ]);
    }
  });
});

describe("fixedRules: ignore_user / unignore_user / list_ignored", () => {
  // 300 — адмін бота, 500 — модератор чату, 600 — адмін чату без права
  // обмежувати, 42 — звичайний учасник, 9999 — бот.
  const state = buildState({
    policy: {
      adminUserId: 300,
      botUserId: 9999,
      chatAdminUserIds: new Set([500, 600]),
      chatModeratorUserIds: new Set([500]),
    },
  });
  const troll = { messageId: 5, authorId: 42, authorName: "Troll" };

  function run(name: string, input: Partial<MessageInput>) {
    const rule = findRule(name);
    const full = buildInput(input);
    const m = rule.pattern.exec(full.text);
    if (!m) throw new Error(`no match: ${full.text}`);
    return rule.produce(full, m, state);
  }

  it("the bot owner ignores globally", () => {
    expect(run("ignore_user", { text: "Кицюня, ігноруй", senderId: 300, replyTo: troll })).toEqual([
      {
        kind: "ignore_user",
        replyTo: 100,
        chatId: 200,
        userId: 42,
        userName: "Troll",
        scope: "global",
      },
    ]);
  });

  it("a chat moderator ignores within the chat only", () => {
    expect(run("ignore_user", { text: "Кицюня, ігноруй", senderId: 500, replyTo: troll })).toEqual([
      {
        kind: "ignore_user",
        replyTo: 100,
        chatId: 200,
        userId: 42,
        userName: "Troll",
        scope: "chat",
      },
    ]);
  });

  it("a plain chat admin and a regular member fall through to the model", () => {
    for (const senderId of [600, 42]) {
      expect(run("ignore_user", { text: "Кицюня, ігноруй", senderId, replyTo: troll })).toBeNull();
      expect(
        run("unignore_user", { text: "Кицюня, не ігноруй", senderId, replyTo: troll }),
      ).toBeNull();
      expect(run("list_ignored", { text: "Кицюня, кого ігноруєш?", senderId })).toBeNull();
    }
  });

  it("asks whom without a reply", () => {
    expect(run("ignore_user", { text: "Кицюня, ігноруй", senderId: 500 })).toEqual([
      { kind: "reply_text", text: "Кого?", replyTo: 100 },
    ]);
  });

  it("nobody ignores the bot or themselves", () => {
    for (const [senderId, authorId] of [
      [300, 9999],
      [300, 300],
      [500, 9999],
      [500, 500],
    ] as const) {
      expect(
        run("ignore_user", { text: "Кицюня, ігноруй!", senderId, replyTo: { ...troll, authorId } }),
      ).toEqual([{ kind: "reply_text", text: "Оце вже ні.", replyTo: 100 }]);
    }
  });

  it("a moderator cannot ignore the bot owner or other chat admins, the owner can", () => {
    for (const authorId of [300, 600]) {
      expect(
        run("ignore_user", {
          text: "Кицюня, ігноруй",
          senderId: 500,
          replyTo: { ...troll, authorId },
        }),
      ).toEqual([{ kind: "reply_text", text: "Оце вже ні.", replyTo: 100 }]);
    }
    expect(
      run("ignore_user", {
        text: "Кицюня, ігноруй",
        senderId: 300,
        replyTo: { ...troll, authorId: 600 },
      }),
    ).toMatchObject([{ kind: "ignore_user", userId: 600, scope: "global" }]);
  });

  it("scopes unignore and the list by role", () => {
    expect(
      run("unignore_user", { text: "Кицюня, не ігноруй", senderId: 300, replyTo: troll }),
    ).toMatchObject([{ kind: "unignore_user", scope: "global" }]);
    expect(
      run("unignore_user", { text: "Кицюня, не ігноруй", senderId: 500, replyTo: troll }),
    ).toMatchObject([{ kind: "unignore_user", scope: "chat" }]);
    expect(run("list_ignored", { text: "Кицюня, кого ігноруєш?", senderId: 300 })).toEqual([
      { kind: "list_ignored", replyTo: 100, chatId: 200, scope: "global" },
    ]);
    expect(run("list_ignored", { text: "Кицюня, кого ігноруєш?", senderId: 500 })).toEqual([
      { kind: "list_ignored", replyTo: 100, chatId: 200, scope: "chat" },
    ]);
  });

  it("does not let «не ігноруй» fall into the ignore rule", () => {
    expect(findRule("ignore_user").pattern.test("Кицюня, не ігноруй")).toBe(false);
  });
});

describe("fixedRules: describe_chats", () => {
  const rule = findRule("describe_chats");
  const admin = buildState({ policy: { adminUserId: 300 } });

  it("matches both phrasings for the admin", () => {
    for (const text of ["Кицюня, опиши всі чати, в яких ти сидиш", "Кицюня, опиши чати"]) {
      const m = rule.pattern.exec(text);
      if (!m) throw new Error("no match");
      expect(rule.produce(buildInput({ text }), m, admin)).toEqual([
        { kind: "describe_chats", replyTo: 100 },
      ]);
    }
  });

  it("falls through to the model for non-admins", () => {
    const input = buildInput({ text: "Кицюня, опиши всі чати", senderId: 301 });
    const m = rule.pattern.exec(input.text);
    if (!m) throw new Error("no match");
    expect(rule.produce(input, m, admin)).toBeNull();
  });
});

describe("fixedRules: chime_in", () => {
  const rule = findRule("chime_in");
  const admin = buildState({ policy: { adminUserId: 300 } });
  const base = { replyTo: 100, chatId: 200 };

  function run(text: string, senderId = 300) {
    const m = rule.pattern.exec(text);
    if (!m) throw new Error(`no match: ${text}`);
    return rule.produce(buildInput({ text, senderId }), m, admin);
  }

  it("turns chiming on with the default or an explicit chance, off, and shows status", () => {
    expect(run("Кицюня, влазь")).toEqual([{ kind: "set_chime_in", ...base, chance: -1 }]);
    expect(run("Кицюня, влазь 5%")).toEqual([{ kind: "set_chime_in", ...base, chance: 0.05 }]);
    expect(run("Кицюня, влазь 2,5 %")).toEqual([{ kind: "set_chime_in", ...base, chance: 0.025 }]);
    expect(run("Кицюня, влазь: 10")).toEqual([{ kind: "set_chime_in", ...base, chance: 0.1 }]);
    expect(run("Кицюня, не влазь")).toEqual([{ kind: "set_chime_in", ...base, chance: 0 }]);
    expect(run("Кицюня, влазиш?")).toEqual([{ kind: "show_chime_in", ...base }]);
  });

  it("falls through to the model for non-admins", () => {
    expect(run("Кицюня, влазь", 301)).toBeNull();
  });
});

describe("fixedRules: list_abuse / forgive_abuse", () => {
  const admin = buildState({ policy: { adminUserId: 300 } });

  function run(name: string, input: Partial<MessageInput>) {
    const rule = findRule(name);
    const full = buildInput(input);
    const m = rule.pattern.exec(full.text);
    if (!m) throw new Error(`no match: ${full.text}`);
    return rule.produce(full, m, admin);
  }

  it("lists strikes for the bot owner only", () => {
    expect(run("list_abuse", { text: "Кицюня, хто абʼюзить?" })).toEqual([
      { kind: "list_abuse", replyTo: 100 },
    ]);
    expect(run("list_abuse", { text: "Кицюня, хто аб'юзить", senderId: 301 })).toBeNull();
  });

  it("forgives the author of the replied-to message, owner only", () => {
    const reply = { messageId: 5, authorId: 42, authorName: "Troll" };
    expect(run("forgive_abuse", { text: "Кицюня, пробач", replyTo: reply })).toEqual([
      { kind: "forgive_abuse", replyTo: 100, userId: 42, userName: "Troll" },
    ]);
    expect(run("forgive_abuse", { text: "Кицюня, пробач" })).toEqual([
      { kind: "reply_text", text: "Кого?", replyTo: 100 },
    ]);
    // Не-адмін: «пробач» іде моделі як звичайне звернення.
    expect(
      run("forgive_abuse", { text: "Кицюня, пробач", senderId: 301, replyTo: reply }),
    ).toBeNull();
  });
});

describe("fixedRules: announce / set_announce", () => {
  const admin = buildState({ policy: { adminUserId: 300 } });

  function run(name: string, input: Partial<MessageInput>) {
    const rule = findRule(name);
    const full = buildInput(input);
    const m = rule.pattern.exec(full.text);
    if (!m) throw new Error(`no match: ${full.text}`);
    return rule.produce(full, m, admin);
  }

  it("announces as is or in persona, with multi-line text or the replied-to message", () => {
    expect(run("announce", { text: "Кицюня, оголоси: Перше.\nДруге." })).toEqual([
      { kind: "announce", replyTo: 100, text: "Перше.\nДруге.", inPersona: false },
    ]);
    expect(run("announce", { text: "Кицюня, оголоси своїми словами: є новини" })).toEqual([
      { kind: "announce", replyTo: 100, text: "є новини", inPersona: true },
    ]);
    expect(
      run("announce", {
        text: "Кицюня, оголоси",
        replyTo: { messageId: 5, authorId: 300, authorName: "Admin", text: "з реплаю" },
      }),
    ).toEqual([{ kind: "announce", replyTo: 100, text: "з реплаю", inPersona: false }]);
    expect(run("announce", { text: "Кицюня, оголоси" })).toEqual([
      { kind: "reply_text", text: "Що оголосити?", replyTo: 100 },
    ]);
  });

  it("toggles announcements for the chat", () => {
    expect(run("set_announce", { text: "Кицюня, без оголошень" })).toEqual([
      { kind: "set_announce", replyTo: 100, chatId: 200, on: false },
    ]);
    expect(run("set_announce", { text: "Кицюня, з оголошеннями!" })).toEqual([
      { kind: "set_announce", replyTo: 100, chatId: 200, on: true },
    ]);
  });

  it("falls through to the model for non-admins", () => {
    expect(run("announce", { text: "Кицюня, оголоси: x", senderId: 301 })).toBeNull();
    expect(run("set_announce", { text: "Кицюня, без оголошень", senderId: 301 })).toBeNull();
  });
});

describe("fixedRules: register names with regex characters", () => {
  it("refuses a gif name that would break the dynamic regex", () => {
    const rule = findRule("register_gif");
    const text = "Кицюня, запиши як (кіт.гіф";
    const input = buildInput({
      text,
      replyTo: { messageId: 5, authorId: 1, authorName: "x", animationFileId: "GIF" },
    });
    const m = rule.pattern.exec(text);
    if (!m) throw new Error("no match");
    const result = rule.produce(input, m, buildState());
    expect(result).toHaveLength(1);
    expect(result?.[0]?.kind).toBe("reply_text");
  });

  it("still registers a plain name with a dot", () => {
    const rule = findRule("register_sticker");
    const text = "Кицюня, запиши як кіт.руда.стікер";
    const input = buildInput({
      text,
      replyTo: { messageId: 5, authorId: 1, authorName: "x", stickerFileId: "ST" },
    });
    const m = rule.pattern.exec(text);
    if (!m) throw new Error("no match");
    expect(rule.produce(input, m, buildState())?.[0]).toMatchObject({
      kind: "register_dynamic_rule",
      spec: { pattern: "кіт.руда.стікер", type: "sticker", fileId: "ST" },
    });
  });
});

describe("fixedRules: model_price", () => {
  const admin = buildState({ policy: { adminUserId: 300 } });
  const set = { kind: "set_model_price", replyTo: 100, chatId: 200 };

  // Через увесь список правил: заодно видно, що команди про модель не перехоплюють одна одну.
  function first(text: string, state = admin) {
    const input = buildInput({ text });
    for (const rule of fixedRules) {
      const m = rule.pattern.exec(text);
      const actions = m && rule.produce(input, m, state);
      if (actions) return actions;
    }
    return null;
  }

  it("looks the price up without an argument", () => {
    for (const text of ["Кицюня, ціна моделі", "кицюню, ціна моделі?"]) {
      expect(first(text)).toEqual([{ kind: "lookup_model_price", replyTo: 100 }]);
    }
  });

  it("parses the price in the usual spellings", () => {
    for (const arg of ["4/20/0.2", "$4 / $20 / $0,2", "4 20 0.2", ": 4/20/0.2."]) {
      expect(first(`Кицюня, ціна моделі ${arg}`)).toEqual([
        { ...set, input: 4, output: 20, cacheRead: 0.2 },
      ]);
    }
  });

  it("explains the format instead of saving nonsense", () => {
    for (const arg of ["4/20", "20/4/0.2", "4/20/5", "4/20/0", "дайджесту", "opus 4/20/0.2"]) {
      expect(first(`Кицюня, ціна моделі ${arg}`)).toEqual([
        expect.objectContaining({ kind: "reply_text" }),
      ]);
    }
  });

  it("does not cross with the other model commands", () => {
    expect(first("Кицюня, модель")?.[0]?.kind).toBe("show_chat_model");
    expect(first("Кицюня, модель claude-opus-5-6")?.[0]?.kind).toBe("set_chat_model");
    expect(first("Кицюня, модель дайджесту haiku")?.[0]?.kind).toBe("set_digest_model");
  });

  it("falls through to the model for non-admins", () => {
    expect(first("Кицюня, ціна моделі 4/20/0.2", buildState())).toBeNull();
  });
});
