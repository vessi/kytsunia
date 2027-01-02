export type MessageInput = {
  text: string;
  messageId: number;
  chatId: number;
  senderId: number;
  senderName: string;
  // Telegram @username без @, якщо є.
  senderUsername?: string;
  ts: number;
  replyTo?: ReplyContext;
  forwardOrigin?: ForwardOrigin;
  kind: MessageKind;
  // Найбільший розмір з m.photo. Caption йде в text вище.
  photoFileId?: string;
  photoUniqueId?: string;
  // Альбом: всі фото-update-и з одним media_group_id належать одному повідомленню юзера.
  mediaGroupId?: string;
};

export type ReplyContext = {
  messageId: number;
  authorId: number;
  authorName: string;
  authorUsername?: string;
  text?: string;
  animationFileId?: string;
  stickerFileId?: string;
  photoFileId?: string;
  photoUniqueId?: string;
  mediaGroupId?: string;
  // Якщо повідомлення, на яке відповіли, переслане з каналу.
  forwardOrigin?: ForwardOrigin;
};

export type ForwardOrigin = {
  kind: "channel";
  chatId: number;
  title?: string;
};

export type MessageKind = "text" | "animation" | "sticker" | "photo" | "forward" | "other";

export type Action =
  | { kind: "react"; emoji: string }
  | { kind: "reply_text"; text: string; replyTo?: number }
  // name — слово, на яке гіфку чи стікер записали: з ним надіслане йде в історію.
  | { kind: "send_animation"; chatId: number; fileId: string; replyTo?: number; name?: string }
  | { kind: "send_sticker"; chatId: number; fileId: string; replyTo?: number; name?: string }
  | { kind: "send_message_to_chat"; chatId: number; text: string }
  // Вийти з чату chatId. replyChatId — звідки прийшла команда: якщо це той самий
  // чат, прощаємось у ньому; якщо інший (особисті з адміном) — звітуємо туди.
  | { kind: "leave_chat"; chatId: number; replyTo: number; replyChatId: number }
  | { kind: "register_dynamic_rule"; spec: DynamicRuleSpec }
  | { kind: "forget_dynamic_rule"; pattern: string }
  // Реакція на пересилання з каналу: записати (або замінити) і прибрати.
  // Адмін бота — для всіх чатів, адмін чату — лише для свого.
  | {
      kind: "set_forward_response";
      chatId: number;
      scope: ForwardResponseScope;
      response: ForwardResponse;
    }
  | {
      kind: "remove_forward_response";
      chatId: number;
      scope: ForwardResponseScope;
      channelId: number;
    }
  | { kind: "discipline_with_random_insult"; replyTo: number }
  | { kind: "report_user_rate_status"; userId: number; replyTo: number }
  | { kind: "opt_out_profile"; userId: number; replyTo: number }
  | { kind: "opt_in_profile"; userId: number; replyTo: number }
  | { kind: "report_opt_out_status"; userId: number; replyTo: number }
  // mention: імʼя згадали посеред фрази, а не звернулись. Shell відповідає на
  // таке з шансом mention_chance чату (за замовчуванням завжди).
  | { kind: "invoke_llm_reply"; replyTo: number; mention?: boolean }
  // count відсутній — беремо дефолт із конфіга. Клампимо до максимуму вже в
  // shell, щоб core лишався без знання про env.
  | { kind: "invoke_digest"; replyTo: number; count?: number }
  // Явний пошук. query порожній, коли шукати треба за повідомленням чи фото, на яке відповіли.
  | { kind: "invoke_web_search"; replyTo: number; query: string }
  // Фактчек (роль Касандри): перевірка твердження через пошук. claim порожній,
  // коли перевіряти треба повідомлення чи фото, на яке відповіли.
  | { kind: "invoke_factcheck"; replyTo: number; claim: string }
  // Пригадати з історії чату (пошук по збережених повідомленнях). query
  // порожній, коли пригадувати треба за повідомленням, на яке відповіли.
  | { kind: "invoke_chat_recall"; replyTo: number; query: string }
  // Відповідь із розширеним вікном історії (адміни чату). untilMsgId —
  // повідомлення, на яке відповіли командою: вікно йде назад від нього, разом із
  // ним. Без нього — від самої команди. Клампить shell.
  | { kind: "invoke_context_reply"; replyTo: number; count: number; untilMsgId?: number }
  // Оголошення в усі чати: текст як є або переказ моделлю в персоні кожного чату.
  | { kind: "announce"; replyTo: number; text: string; inPersona: boolean }
  // Чи отримує цей чат оголошення.
  | { kind: "set_announce"; replyTo: number; chatId: number; on: boolean }
  // Абʼюз: список ударів і банів; «пробач» у відповідь скидає все для людини.
  | { kind: "list_abuse"; replyTo: number }
  | { kind: "forgive_abuse"; replyTo: number; userId: number; userName: string }
  // Адмінський перемикач «влазити в розмову без звернення» для чату.
  // chance — 0..1; shell клампить до стелі з конфіга.
  | { kind: "set_chime_in"; replyTo: number; chatId: number; chance: number }
  | { kind: "show_chime_in"; replyTo: number; chatId: number }
  // Шанс відповісти на згадку імені посеред фрази, 0..1.
  | { kind: "set_mention_chance"; replyTo: number; chatId: number; chance: number }
  | { kind: "show_mention_chance"; replyTo: number; chatId: number }
  // Адмінський опис усіх групових чатів, де є бот: по одному виклику моделі на чат.
  | { kind: "describe_chats"; replyTo: number }
  // Адмінський звіт про витрати на модель за останні days днів (включно з сьогодні).
  | { kind: "report_usage"; replyTo: number; days: number }
  // Адмінські спеціальні інструкції — довільний текст, який дописується до
  // промпту моделі в цьому чаті.
  | { kind: "add_special_instruction"; replyTo: number; chatId: number; text: string }
  | { kind: "list_special_instructions"; replyTo: number; chatId: number }
  | { kind: "remove_special_instruction"; replyTo: number; chatId: number; id: number }
  // Адмінський вибір моделі для чату. model — як написав адмін («opus» чи повний
  // id): розбирає й перевіряє shell, бо список моделей живе там.
  | { kind: "show_chat_model"; replyTo: number; chatId: number }
  | { kind: "set_chat_model"; replyTo: number; chatId: number; model: string }
  | { kind: "reset_chat_model"; replyTo: number; chatId: number }
  // Ціна поточної моделі чату: Кицюня дивиться її на сторінці Anthropic і каже
  // адміну; записує в таблицю лише set_model_price (USD за мільйон токенів).
  | { kind: "lookup_model_price"; replyTo: number }
  | {
      kind: "set_model_price";
      replyTo: number;
      chatId: number;
      input: number;
      output: number;
      cacheRead: number;
    }
  // Те саме для моделі дайджесту, окремо від моделі відповідей.
  | { kind: "show_digest_model"; replyTo: number; chatId: number }
  | { kind: "set_digest_model"; replyTo: number; chatId: number; model: string }
  | { kind: "reset_digest_model"; replyTo: number; chatId: number }
  // Адмінська персона для чату: текст характеру замість зашитого в коді.
  | { kind: "show_chat_persona"; replyTo: number; chatId: number }
  | { kind: "set_chat_persona"; replyTo: number; chatId: number; text: string }
  | { kind: "reset_chat_persona"; replyTo: number; chatId: number }
  // Адмінська стеля на кількість повідомлень у дайджесті для чату.
  | { kind: "show_digest_max"; replyTo: number; chatId: number }
  | { kind: "set_digest_max"; replyTo: number; chatId: number; max: number }
  | { kind: "reset_digest_max"; replyTo: number; chatId: number }
  // «Розкажи про учасників»: короткий портрет кожного постійного з профілів у базі.
  | { kind: "invoke_roster"; replyTo: number }
  // Самоеволюція промпту під чат (admin only). every відсутній — крок за
  // замовчуванням з конфіга; shell клампить до стелі.
  | { kind: "set_evolve"; replyTo: number; chatId: number; every?: number }
  | { kind: "stop_evolve"; replyTo: number; chatId: number }
  | { kind: "evolve_now"; replyTo: number; chatId: number }
  | { kind: "show_evolution"; replyTo: number; chatId: number }
  | { kind: "list_evolution"; replyTo: number; chatId: number }
  | { kind: "rollback_evolution"; replyTo: number; chatId: number }
  | { kind: "reset_evolution"; replyTo: number; chatId: number }
  // Чорний список: userId з повідомлення, на яке відповіли. Адмін бота ігнорує
  // глобально, адмін чату з правом обмежувати — лише у своєму чаті.
  | {
      kind: "ignore_user";
      replyTo: number;
      chatId: number;
      userId: number;
      userName: string;
      scope: IgnoreScope;
    }
  | {
      kind: "unignore_user";
      replyTo: number;
      chatId: number;
      userId: number;
      userName: string;
      scope: IgnoreScope;
    }
  | { kind: "list_ignored"; replyTo: number; chatId: number; scope: IgnoreScope }
  // Оновлення профілів постійних учасників цього чату: адмін бота без
  // обмежень, адмін чату — раз на добу і без рахунку.
  | { kind: "refresh_profiles"; replyTo: number; chatId: number; byOwner: boolean };

export type IgnoreScope = "global" | "chat";

export type DynamicRuleSpec = {
  pattern: string;
  type: "gif" | "sticker";
  fileId: string;
};

export type ForwardResponse = {
  channelId: number;
  type: "gif" | "sticker";
  fileId: string;
  // Назва каналу на момент додавання; у перенесених із коду рядках її немає.
  title?: string;
};

export type ForwardResponseScope = "global" | "chat";

// Канал -> чим відповідати на пересланий звідти пост. chat — реакції поточного
// чату, вони переважають global.
export type ForwardResponses = Readonly<
  Record<ForwardResponseScope, ReadonlyMap<number, ForwardResponse>>
>;

export type Policy = {
  adminUserId?: number;
  botUserId?: number;
  // Telegram-username бота без @, наприклад "kytsynia_bot". Заповнюється з
  // bot.botInfo.username при старті. Якщо undefined — тригер по @mention
  // вимкнено (наприклад у тестах без живого Telegram).
  botUsername?: string;
  // Адміни поточного чату (з Telegram, кешовано). Заповнюється лише коли
  // повідомлення схоже на команду, якій це потрібно.
  chatAdminUserIds?: ReadonlySet<number>;
  // Підмножина адмінів із правом обмежувати учасників: їм довіряємо ігнор.
  chatModeratorUserIds?: ReadonlySet<number>;
};

export type State = {
  dynamic: readonly DynamicRuleSpec[];
  policy: Policy;
  optedOutUserIds: ReadonlySet<number>;
  // Кого Кицюня ігнорує повністю. Для них працює лише «забудь мене».
  ignoredUserIds: ReadonlySet<number>;
  forwardResponses: ForwardResponses;
};
