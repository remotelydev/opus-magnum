// The wording of every text Horarium sends to patients. Admins can change each one on the
// "Przypomnienia SMS" page; what they have not changed uses the default below. No imports, so the
// web page renders the same preview as the server sends.

export type SmsTextKey =
  | "reminder"
  | "moved"
  | "booked"
  | "confirmed"
  | "cancelled"
  | "noReplyCancelled"
  | "unclear"
  | "severalVisits"
  | "callCheck"
  | "planReminder";

export const SMS_TEXT_KEYS: SmsTextKey[] = [
  "reminder",
  "moved",
  "booked",
  "confirmed",
  "cancelled",
  "noReplyCancelled",
  "unclear",
  "severalVisits",
  "callCheck",
  "planReminder",
];

export type SmsTexts = Record<SmsTextKey, string>;

/** Where admins see each text and when it goes out. */
export const SMS_TEXT_INFO: Record<SmsTextKey, { label: string; when: string; vars: string[] }> = {
  reminder: {
    label: "Przypomnienie o wizycie",
    when: "Przed wizytą, zgodnie z ustawieniami powyżej, nie wcześniej niż 15 minut po umówieniu wizyty.",
    vars: ["data", "godzina", "godzina_odpowiedzi", "placówka", "telefon", "brak_potwierdzenia"],
  },
  moved: {
    label: "Przeniesienie wizyty",
    when: "Gdy recepcja przeniesie wizytę i wybierze „Powiadom pacjenta”.",
    vars: ["data", "godzina", "placówka", "telefon"],
  },
  booked: {
    label: "Potwierdzenie wizyty od bota",
    when: "15 minut po tym, jak recepcja potwierdzi wizytę zgłoszoną przez Recepcję AI z zaznaczonym „Wyślij SMS” (nie wychodzi, jeśli wizytę w tym czasie usunięto lub odwołano).",
    vars: ["data", "godzina", "placówka", "telefon"],
  },
  confirmed: { label: "Po odpowiedzi TAK", when: "Gdy pacjent potwierdzi wizytę.", vars: ["data", "godzina"] },
  cancelled: { label: "Po odpowiedzi NIE", when: "Gdy pacjent odwoła wizytę.", vars: ["data", "godzina"] },
  noReplyCancelled: {
    label: "Odwołanie z braku odpowiedzi",
    when: "Gdy wizyta zostanie odwołana, bo pacjent nie odpowiedział (ustawienie „Brak odpowiedzi”).",
    vars: ["data", "godzina"],
  },
  unclear: { label: "Niejasna odpowiedź", when: "Gdy odpowiedź nie jest ani TAK, ani NIE (raz na wizytę).", vars: [] },
  severalVisits: {
    label: "Kilka wizyt na jednym numerze",
    when: "Gdy pacjent odpisze NIE, a na jego numer jest umówionych kilka wizyt.",
    vars: [],
  },
  callCheck: {
    label: "Przerwana rozmowa z botem",
    when: "Gdy pacjent poprosił Recepcję AI o odwołanie wizyty, a rozmowa skończyła się przed potwierdzeniem, i na jego numer jest dokładnie jedna przyszła wizyta. TAK zostawia wizytę, NIE ją odwołuje.",
    vars: ["data", "godzina", "placówka", "telefon"],
  },
  planReminder: {
    label: "Przypomnienie o kontynuacji leczenia",
    when: "Gdy rejestracja wyśle je z planu leczenia pacjenta, który nie umówił kolejnego etapu (treść można zmienić przed wysłaniem).",
    vars: ["placówka", "telefon"],
  },
};

/** What {brak_potwierdzenia} turns into under the "cancel" policy; under "keep" it disappears. */
export const NO_REPLY_LINE = "Brak potwierdzenia oznacza rezygnację z wizyty.";

// The reminder is the clinic's own wording, as Versum sent it.
export const SMS_TEXT_DEFAULTS: SmsTexts = {
  reminder:
    "Klinika DentaPlus+ przypomina o wizycie umówionej na dzień {data}, o godzinie {godzina}.\n\n" +
    "Potwierdź odpisując TAK, odwołaj odpisując NIE.\n\n" +
    "{brak_potwierdzenia}\n\n" +
    "W razie pytań zadzwoń: {telefon} ({placówka}).\n\n" +
    "Pozdrawiamy!",
  moved: "DentaPlus+: Państwa wizyta została przeniesiona na {data} godz. {godzina}, {placówka}. W razie pytań zadzwoń: {telefon}.",
  booked: "DentaPlus+: potwierdzamy wizytę {data} godz. {godzina}, {placówka}. W razie zmiany prosimy o telefon: {telefon}.",
  confirmed: "DentaPlus+: dziękujemy, wizyta {data} godz. {godzina} jest potwierdzona. Do zobaczenia!",
  cancelled: "DentaPlus+: wizyta {data} godz. {godzina} została odwołana. Aby umówić nowy termin, prosimy o kontakt z rejestracją.",
  noReplyCancelled:
    "DentaPlus+: z powodu braku potwierdzenia wizyta {data} godz. {godzina} została odwołana. Aby umówić nowy termin, prosimy o kontakt z rejestracją.",
  unclear: "DentaPlus+: nie rozpoznaliśmy odpowiedzi. Prosimy odpisać TAK (potwierdzam wizytę) lub NIE (odwołuję).",
  severalVisits: "DentaPlus+: na ten numer są umówione różne wizyty. Rejestracja skontaktuje się, aby ustalić, którą odwołać.",
  callCheck:
    "DentaPlus+ {placówka}: rozmowa z naszą asystentką została przerwana. Czy wizyta {data} o godz. {godzina} jest aktualna? Odpisz TAK, jeśli przyjdziesz, lub NIE, aby ją odwołać.",
  planReminder:
    "Klinika DentaPlus+ przypomina o kontynuacji rozpoczętego leczenia. Prosimy o kontakt w celu umówienia kolejnej wizyty: {telefon} ({placówka}). Pozdrawiamy!",
};

export const SMS_TEXT_MAX = 640;

const dayFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", day: "2-digit", month: "2-digit", year: "numeric" });
const timeFmt = new Intl.DateTimeFormat("pl-PL", { timeZone: "Europe/Warsaw", hour: "2-digit", minute: "2-digit" });

export interface SmsTextValues {
  startsAt?: Date;
  site?: string;
  /** The clinic's phone number, for {telefon}. */
  phone?: string;
  noReply?: "keep" | "cancel";
  /** The "brak odpowiedzi" hour from the settings ("18:00"), for {godzina_odpowiedzi}. */
  replyBy?: string;
}

/** Fills in a template. A line left empty (e.g. {brak_potwierdzenia} under "keep") leaves no gap. */
export function renderSmsText(template: string, v: SmsTextValues = {}): string {
  const values: Record<string, string> = {
    data: v.startsAt ? dayFmt.format(v.startsAt) : "",
    godzina: v.startsAt ? timeFmt.format(v.startsAt) : "",
    placówka: v.site ?? "",
    telefon: v.phone ?? "",
    godzina_odpowiedzi: v.replyBy ?? "",
    brak_potwierdzenia: (v.noReply ?? "cancel") === "cancel" ? NO_REPLY_LINE : "",
  };
  return template
    .replace(/\{([^{}\s]+)\}/g, (all, name: string) => values[name] ?? all)
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Placeholders in a template that the text does not offer, e.g. a typo like {godz}. */
export function unknownSmsVars(key: SmsTextKey, template: string): string[] {
  const allowed = new Set(SMS_TEXT_INFO[key].vars);
  return [...template.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]).filter((name) => !allowed.has(name));
}

// GSM 03.38 basic set and extension table: texts using only these fit 160 characters per SMS. Anything
// else (Polish letters among them) switches the whole text to 70 per SMS.
const GSM = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXT = "^{}\\[~]|€";

/** How the gateway will send it: characters and number of SMS parts (newlines go as spaces). */
export function smsLength(text: string): { chars: number; parts: number; unicode: boolean } {
  const flat = text.replace(/\r?\n/g, " ");
  const chars = [...flat];
  const unicode = chars.some((c) => !GSM.includes(c) && !GSM_EXT.includes(c));
  if (unicode) {
    const n = chars.length;
    return { chars: n, parts: n <= 70 ? 1 : Math.ceil(n / 67), unicode };
  }
  const n = chars.reduce((sum, c) => sum + (GSM_EXT.includes(c) ? 2 : 1), 0);
  return { chars: n, parts: n <= 160 ? 1 : Math.ceil(n / 153), unicode };
}
