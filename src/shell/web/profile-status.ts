import type { RegularProfile } from "../storage/regulars.js";

/**
 * Чому в людини є чи немає профілю в чаті. Та сама логіка, що в
 * findCandidates/refreshProfiles: opt-out пропускається, поріг — текстові
 * повідомлення за останні KYTSUNIA_PROFILE_DAYS днів. Причина не зберігається
 * в базі, тож рахуємо її на льоту.
 */
export type ProfileStatus =
  | { kind: "profile"; profile: RegularProfile }
  | { kind: "opted_out" }
  | { kind: "below_threshold"; count: number; threshold: number; days: number }
  | { kind: "not_generated"; count: number; days: number };

export function profileStatus(input: {
  optedOut: boolean;
  profile: RegularProfile | null;
  recentTextCount: number;
  threshold: number;
  days: number;
}): ProfileStatus {
  // Після opt-out профілі стираються, але якщо якийсь лишився (ручне
  // втручання в базу) — показуємо opt-out: він головніший.
  if (input.optedOut) return { kind: "opted_out" };
  if (input.profile) return { kind: "profile", profile: input.profile };
  if (input.recentTextCount < input.threshold) {
    return {
      kind: "below_threshold",
      count: input.recentTextCount,
      threshold: input.threshold,
      days: input.days,
    };
  }
  return { kind: "not_generated", count: input.recentTextCount, days: input.days };
}

export function describeStatus(s: ProfileStatus): string {
  switch (s.kind) {
    case "profile":
      return "Профіль є";
    case "opted_out":
      return "Не профайлю: людина попросила «забудь мене»";
    case "below_threshold":
      return `Замало повідомлень: ${s.count} з ${s.threshold} за ${s.days} днів`;
    case "not_generated":
      return `Повідомлень вистачає (${s.count} за ${s.days} днів), але профілі в цьому чаті ще не оновлювали`;
  }
}
