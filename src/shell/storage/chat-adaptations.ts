import type { Db } from "./db.js";

export type AdaptationTrigger = "auto" | "manual";

export type Adaptation = {
  chatId: number;
  version: number;
  ts: number;
  text: string;
  note: string;
  fromMsgId: number;
  toMsgId: number;
  toTs: number;
  count: number;
  trigger: AdaptationTrigger;
  model: string;
  costUsd: number | null;
};

export type NewAdaptation = Omit<Adaptation, "version">;

export type AdaptationStore = {
  // Активний шар чату: остання версія. null — шару немає.
  latest: (chatId: number) => Adaptation | null;
  // Усі версії чату, від першої до останньої.
  list: (chatId: number) => Adaptation[];
  // Записує нову версію (latest + 1) і повертає її номер.
  insert: (a: NewAdaptation) => number;
  // Відкат: видаляє останню версію. Повертає версію, що лишилась активною,
  // або null, якщо версій не було чи не лишилось.
  dropLatest: (chatId: number) => { dropped: number; current: number | null } | null;
  // Скидання: видаляє всі версії. Повертає, скільки видалено.
  dropAll: (chatId: number) => number;
};

interface Row {
  chat_id: number;
  version: number;
  ts: number;
  text: string;
  note: string;
  from_msg_id: number;
  to_msg_id: number;
  to_ts: number;
  count: number;
  trigger: string;
  model: string;
  cost_usd: number | null;
}

function fromRow(r: Row): Adaptation {
  return {
    chatId: r.chat_id,
    version: r.version,
    ts: r.ts,
    text: r.text,
    note: r.note,
    fromMsgId: r.from_msg_id,
    toMsgId: r.to_msg_id,
    toTs: r.to_ts,
    count: r.count,
    trigger: r.trigger === "manual" ? "manual" : "auto",
    model: r.model,
    costUsd: r.cost_usd,
  };
}

const COLUMNS =
  "chat_id, version, ts, text, note, from_msg_id, to_msg_id, to_ts, count, trigger, model, cost_usd";

export function makeAdaptationStore(db: Db): AdaptationStore {
  const latestStmt = db.prepare(
    `SELECT ${COLUMNS} FROM chat_adaptations WHERE chat_id = ? ORDER BY version DESC LIMIT 1`,
  );
  const listStmt = db.prepare(
    `SELECT ${COLUMNS} FROM chat_adaptations WHERE chat_id = ? ORDER BY version ASC`,
  );
  const insertStmt = db.prepare(
    `INSERT INTO chat_adaptations (${COLUMNS})
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const deleteVersionStmt = db.prepare(
    "DELETE FROM chat_adaptations WHERE chat_id = ? AND version = ?",
  );
  const deleteAllStmt = db.prepare("DELETE FROM chat_adaptations WHERE chat_id = ?");

  const latest = (chatId: number): Adaptation | null => {
    const r = latestStmt.get(chatId) as Row | undefined;
    return r ? fromRow(r) : null;
  };

  const insert = db.transaction((a: NewAdaptation): number => {
    const version = (latest(a.chatId)?.version ?? 0) + 1;
    insertStmt.run(
      a.chatId,
      version,
      a.ts,
      a.text,
      a.note,
      a.fromMsgId,
      a.toMsgId,
      a.toTs,
      a.count,
      a.trigger,
      a.model,
      a.costUsd,
    );
    return version;
  });

  const dropLatest = db.transaction((chatId: number) => {
    const current = latest(chatId);
    if (!current) return null;
    deleteVersionStmt.run(chatId, current.version);
    return { dropped: current.version, current: latest(chatId)?.version ?? null };
  });

  return {
    latest,
    list: (chatId) => (listStmt.all(chatId) as Row[]).map(fromRow),
    insert: (a) => insert(a),
    dropLatest: (chatId) => dropLatest(chatId),
    dropAll: (chatId) => deleteAllStmt.run(chatId).changes,
  };
}
