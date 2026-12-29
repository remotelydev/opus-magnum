import type { AppConfig, LocationConfig, DayHours, WeekHours } from "./config.js";

export type VoiceLocation = Omit<LocationConfig, "name"> & {
  readonly voice: true;
  readonly name: string;
};
import { isClosedDate } from "./holidays.js";

export type Intent = "hours" | "book" | "emergency" | "human" | "other";
export type Consent = "pending" | "yes" | "no";
export type ScriptAction = "none" | "transfer" | "ticket" | "collect_booking";

export interface ScriptInput {
  locationId: string;
  now: Date;
  consent: Consent;
  intent?: Intent;
  angry?: boolean;
}

export interface ScriptResult {
  lines: string[];
  transcribe: boolean;
  action: ScriptAction;
  locationId: string;
}

const JS_WEEKDAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;

type WeekdayKey = (typeof JS_WEEKDAYS)[number];

const CLINIC_WEEK: WeekdayKey[] = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
];

const WEEKDAY_NOMINATIVE: Record<WeekdayKey, string> = {
  monday: "poniedziałek",
  tuesday: "wtorek",
  wednesday: "środa",
  thursday: "czwartek",
  friday: "piątek",
  saturday: "sobota",
  sunday: "niedziela",
};

const WEEKDAY_ACCUSATIVE: Record<WeekdayKey, string> = {
  monday: "poniedziałek",
  tuesday: "wtorek",
  wednesday: "środę",
  thursday: "czwartek",
  friday: "piątek",
  saturday: "sobotę",
  sunday: "niedzielę",
};

function zoned(
  now: Date,
  timeZone: string,
): { weekday: WeekdayKey; minutes: number; date: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "long",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const weekdayName = get("weekday") || "Monday";
  const hour = Number(get("hour") || "0");
  const minute = Number(get("minute") || "0");
  const weekday = JS_WEEKDAYS.find(
    (key) => key === weekdayName.toLowerCase(),
  ) as WeekdayKey;
  return {
    weekday,
    minutes: hour * 60 + minute,
    date: `${get("year")}-${get("month")}-${get("day")}`,
  };
}

function parseHm(value: string): number {
  const [h, m] = value.split(":").map(Number);
  return h * 60 + m;
}

function sameHours(a: DayHours | null, b: DayHours | null): boolean {
  if (a === null && b === null) {
    return true;
  }
  if (a === null || b === null) {
    return false;
  }
  return a.open === b.open && a.close === b.close;
}

export function hoursSummary(hours: WeekHours): string {
  const groups: { start: WeekdayKey; end: WeekdayKey; spec: DayHours | null }[] =
    [];
  for (const day of CLINIC_WEEK) {
    const spec = hours[day];
    const last = groups[groups.length - 1];
    if (last && sameHours(last.spec, spec)) {
      last.end = day;
      continue;
    }
    groups.push({ start: day, end: day, spec });
  }
  return groups
    .map((group) => {
      const days =
        group.start === group.end
          ? WEEKDAY_NOMINATIVE[group.start]
          : `${WEEKDAY_NOMINATIVE[group.start]}–${WEEKDAY_NOMINATIVE[group.end]}`;
      if (!group.spec) {
        return `${days} nieczynne`;
      }
      return `${days} ${group.spec.open}–${group.spec.close}`;
    })
    .join(", ");
}

/** The hours of one date: a changed day wins; otherwise the week, closed on holidays and closed dates. */
function hoursOn(
  hours: WeekHours,
  weekday: WeekdayKey,
  date: string,
  closedDates: readonly string[],
  changedDays: Record<string, DayHours | null>,
): DayHours | null {
  if (date in changedDays) {
    return changedDays[date];
  }
  return isClosedDate(date, closedDates) ? null : hours[weekday];
}

export function isOpenAt(
  hours: WeekHours,
  now: Date,
  timeZone: string,
  closedDates: readonly string[] = [],
  changedDays: Record<string, DayHours | null> = {},
): boolean {
  const { weekday, minutes, date } = zoned(now, timeZone);
  const day = hoursOn(hours, weekday, date, closedDates, changedDays);
  if (!day) {
    return false;
  }
  const open = parseHm(day.open);
  const close = parseHm(day.close);
  return minutes >= open && minutes < close;
}

export function nextOpenLabel(
  hours: WeekHours,
  now: Date,
  timeZone: string,
  closedDates: readonly string[] = [],
  changedDays: Record<string, DayHours | null> = {},
): string {
  for (let offset = 0; offset < 8; offset += 1) {
    const candidate = new Date(now.getTime() + offset * 24 * 60 * 60 * 1000);
    const { weekday, minutes, date } = zoned(candidate, timeZone);
    const day = hoursOn(hours, weekday, date, closedDates, changedDays);
    if (!day) {
      continue;
    }
    const open = parseHm(day.open);
    const close = parseHm(day.close);
    if (offset === 0 && minutes >= close) {
      continue;
    }
    if (offset === 0 && minutes < open) {
      return `dziś o ${day.open}`;
    }
    if (offset === 1) {
      return `jutro o ${day.open}`;
    }
    return `w ${WEEKDAY_ACCUSATIVE[weekday]} o ${day.open}`;
  }
  return "w godzinach otwarcia";
}

export function toVoiceLocation(location: LocationConfig): VoiceLocation {
  const name = location.name.replace(/\+/g, "").replace(/\s+/g, " ").trim();
  return { ...location, name, voice: true };
}

/** The question that ends the greeting: the bot's own work when nobody is at reception. */
export const DOCTOR_QUESTION = "Do którego lekarza szukać terminu?";

export function noticeLine(location: VoiceLocation, question = DOCTOR_QUESTION): string {
  // Short opening Bartosz chose on 9.12: says it is an AI, that the call is kept and where the rest of the
  // RODO clause is. It is kept as text, not audio (record_voice is off), so "zapisywana", not "nagrywana".
  // Who processes and the opt-out the bot gives when asked; how long data is kept only the RODO clause says.
  return `Dzień dobry, tu ${location.name}. Jestem Ola, wirtualna asystentka. Rozmowa jest zapisywana, szczegóły na dentaplus kropka pl ukośnik rodo. ${question}`;
}

function hoursLine(location: VoiceLocation): string {
  return `${location.name}, ${location.address}. ${hoursSummary(location.hours)}. Telefon ${location.phone}.`;
}

function bookingLine(): string {
  return "Nie umawiam wizyty w kalendarzu od razu — recepcja potwierdzi SMS-em. Proszę o imię i nazwisko, numer telefonu, czy byli Państwo u nas, preferowany dzień i porę dnia oraz czy sprawa jest pilna: tak czy nie. Nie obiecuję konkretnej godziny.";
}

export function reply(config: AppConfig, input: ScriptInput): ScriptResult {
  const found = config.locations.find((item) => item.id === input.locationId);
  if (!found) {
    throw new Error(`unknown location ${input.locationId}`);
  }
  const location = toVoiceLocation(found);

  const transcribe = input.consent !== "no";
  const closedDates = location.closedDates ?? [];
  const open = isOpenAt(location.hours, input.now, config.timezone, closedDates);
  const nextOpen = nextOpenLabel(location.hours, input.now, config.timezone, closedDates);

  if (input.consent === "pending") {
    return {
      lines: [noticeLine(location)],
      transcribe: false,
      action: "none",
      locationId: location.id,
    };
  }

  const lines: string[] = [];
  if (input.consent === "no") {
    lines.push(
      "Rozumiem. Nie będę transkrybować tej rozmowy. Nadal mogę podać godziny albo przyjąć zgłoszenie wizyty.",
    );
  }

  const intent = input.angry ? "human" : input.intent;

  if (!intent || intent === "other") {
    lines.push(
      "W czym mogę pomóc? Umówić wizytę, godziny i dojazd, czy połączyć z recepcją?",
    );
    return {
      lines,
      transcribe,
      action: "none",
      locationId: location.id,
    };
  }

  if (intent === "hours") {
    lines.push(hoursLine(location));
    return { lines, transcribe, action: "none", locationId: location.id };
  }

  if (intent === "book") {
    lines.push(bookingLine());
    return {
      lines,
      transcribe,
      action: "collect_booking",
      locationId: location.id,
    };
  }

  if (intent === "emergency") {
    lines.push("Rozumiem, że to pilne. Nie stawiam diagnozy przez telefon.");
    if (open) {
      lines.push("Łączę z recepcją.");
      return { lines, transcribe, action: "transfer", locationId: location.id };
    }
    lines.push(
      `W silnym bólu, krwawieniu lub urazie proszę zgłosić się na SOR. Zostawiam zgłoszenie — recepcja oddzwoni, gdy otworzymy ${nextOpen}.`,
    );
    return { lines, transcribe, action: "ticket", locationId: location.id };
  }

  if (open) {
    lines.push("Łączę z recepcją.");
    return { lines, transcribe, action: "transfer", locationId: location.id };
  }
  lines.push(
    `Recepcja jest nieczynna. Zostawiam zgłoszenie. Proszę zadzwonić ${nextOpen} albo poczekać na oddzwonienie. Nie łączę teraz z człowiekiem.`,
  );
  return { lines, transcribe, action: "ticket", locationId: location.id };
}
