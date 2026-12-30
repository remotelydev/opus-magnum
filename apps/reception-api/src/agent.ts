import { timingSafeEqual } from "node:crypto";
import type { AppConfig } from "./config.js";
import type { FreeSlotQuery } from "./horarium.js";
import { isClosedDate } from "./holidays.js";
import {
  DOCTOR_QUESTION,
  hoursSummary,
  isOpenAt,
  nextOpenLabel,
  noticeLine,
  toVoiceLocation,
  type VoiceLocation,
} from "./script.js";
import { SLOT_MAX_LENGTH, TICKET_CATEGORIES, VISIT_KINDS, type TicketInput } from "./ticket.js";

export const DAY_PARTS = ["rano", "poludnie", "popoludnie"] as const;

export const HOURS_TOOL = "sprawdz_godziny";
export const TICKET_TOOL = "wyslij_zgloszenie";
export const AVAILABILITY_TOOL = "sprawdz_wolne_terminy";
export const VISITS_TOOL = "sprawdz_wizyty_pacjenta";
export const CANCEL_TOOL = "odwolaj_wizyte";

/**
 * The caller's number as ElevenLabs fills it in (system__caller_id), when it is a real number: "+48600111222"
 * or "600111222". Hidden or anonymous callers have none, and then the agent sees no visits at all.
 */
export function callerPhone(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const digits = value.replace(/[\s()-]/g, "");
  return /^\+?\d{9,15}$/.test(digits) ? digits : null;
}

/** The name the caller gave, for Horarium's surname check; at least two letters. */
export function callerName(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const name = value.replace(/\s+/g, " ").trim().slice(0, 200);
  return /\p{L}.*\p{L}/u.test(name) ? name : null;
}

/** What the agent sends to cancel a visit: the visit picked from the caller's list, the caller's number and name. */
export function agentCancelBody(body: unknown): { visitId: number; phone: string | null; name: string; callId?: string } {
  const input = (body ?? {}) as Record<string, unknown>;
  const raw = input.visitId;
  const visitId = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(visitId) || visitId <= 0) {
    throw new Error("invalid_visitId");
  }
  const name = callerName(input.name);
  if (!name) {
    throw new Error("invalid_name");
  }
  const callId = typeof input.callId === "string" && input.callId.trim() ? input.callId.trim().slice(0, 120) : undefined;
  return { visitId, phone: callerPhone(input.phone), name, ...(callId ? { callId } : {}) };
}

export function isValidToolSecret(header: unknown, secret: string): boolean {
  if (typeof header !== "string") {
    return false;
  }
  const given = Buffer.from(header);
  const expected = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function warsawDate(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function warsawTime(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("pl-PL", {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(now);
}

export interface HoursAnswer {
  site: string;
  now: string;
  openNow: boolean;
  closedToday: boolean;
  nextOpen: string | null;
  hours: string;
  address: string;
  phone: string;
}

/** A holiday or a day Horarium closed; a changed day with hours is not closed. */
function closedOn(location: VoiceLocation, date: string): boolean {
  const changed = location.changedDays?.[date];
  return changed !== undefined ? changed === null : isClosedDate(date, location.closedDates ?? []);
}

export function hoursAnswer(
  config: AppConfig,
  location: VoiceLocation,
  now = new Date(),
): HoursAnswer {
  const closedDates = location.closedDates ?? [];
  const openNow = isOpenAt(location.hours, now, config.timezone, closedDates, location.changedDays);
  return {
    site: location.name,
    now: warsawTime(now, config.timezone),
    openNow,
    closedToday: closedOn(location, warsawDate(now, config.timezone)),
    nextOpen: openNow ? null : nextOpenLabel(location.hours, now, config.timezone, closedDates, location.changedDays),
    hours: hoursSummary(location.hours),
    address: location.address,
    phone: location.phone,
  };
}

export function agentTicketBody(locationId: string, body: unknown): TicketInput {
  const input = (body ?? {}) as Record<string, unknown>;
  const text = (key: string) => {
    const value = input[key];
    if (typeof value !== "string" || !value.trim()) {
      throw new Error(`invalid_${key}`);
    }
    return value;
  };
  return {
    locationId,
    name: text("name"),
    phone: text("phone"),
    slot: text("slot"),
    category: typeof input.category === "string" ? input.category : "book",
    urgent: input.urgent === true,
    returning: typeof input.returning === "boolean" ? input.returning : null,
    // The free time the caller agreed to, copied from the availability tool's answer.
    start: typeof input.start === "string" ? input.start : undefined,
    staffId: typeof input.staffId === "number" ? input.staffId : typeof input.staffId === "string" && /^\d+$/.test(input.staffId) ? Number(input.staffId) : undefined,
    kind: typeof input.kind === "string" ? input.kind : undefined,
  };
}

/**
 * The next day, from `today` on, with the day and month the agent asked for. Its year is not trusted: a caller
 * asks about the coming twelve months, never about the past. Anything that is not such a date is dropped.
 */
function nextDate(asked: string | undefined, today: string): string | undefined {
  const dayMonth = asked?.match(/^\d{4}(-\d{2}-\d{2})$/)?.[1];
  if (!dayMonth) return undefined;
  const year = Number(today.slice(0, 4));
  // A few years on, for 29 February.
  return [0, 1, 2, 3, 4]
    .map((later) => `${year + later}${dayMonth}`)
    .find((date) => date >= today && new Date(`${date}T12:00:00Z`).toJSON()?.startsWith(date));
}

/** The agent's query for free times, as Horarium takes it; anything unknown is dropped. */
export function agentAvailabilityQuery(query: Record<string, string | undefined>, timezone: string, now = new Date()): FreeSlotQuery {
  const kind = VISIT_KINDS.find((item) => item === query.kind) ?? "wizyta";
  const part = DAY_PARTS.find((item) => item === query.part);
  const from = nextDate(query.from, warsawDate(now, timezone));
  const time = from && query.time && /^([01]\d|2[0-3]):[0-5]\d$/.test(query.time) ? query.time : undefined;
  const doctor = query.doctor ?? query.staffId;
  const staffId = doctor && /^\d+$/.test(doctor) ? Number(doctor) : undefined;
  return { kind, part, from, time, staffId };
}

export const TRANSFER_TOOL = "transfer_to_number";

// The clinic's Asterisk tells the bot at the start of each call whether reception can take it now (open by
// Horarium's hours and a desk phone, or Poddębice's mobile, to ring), in two SIP headers that ElevenLabs turns
// into dynamic variables: X-Recepcja: tak|nie -> {{sip_recepcja}}, X-Pytanie: <question> -> {{sip_pytanie}}.
// phone/asterisk/conf/extensions.conf sends both; agent.test.ts checks its sentences match these.
export const RECEPTION_VAR = "sip_recepcja";
export const QUESTION_VAR = "sip_pytanie";
/** The question that ends the greeting while reception can take the call (Bartosz, 29.12). */
export const RECEPTION_QUESTION = "Mogę umówić Twoją wizytę albo połączyć z recepcją.";
export { DOCTOR_QUESTION };
/** For a call with no headers (the ElevenLabs panel's test): as outside opening hours. */
export const DYNAMIC_VARIABLE_DEFAULTS = { [RECEPTION_VAR]: "nie", [QUESTION_VAR]: DOCTOR_QUESTION };

export interface AgentPromptOptions {
  /** Calls come through the clinic's Asterisk, which takes the bot's transfer and rings reception. */
  transfer?: boolean;
}

export function agentFirstMessage(location: VoiceLocation, options: AgentPromptOptions = {}): string {
  return noticeLine(location, options.transfer ? `{{${QUESTION_VAR}}}` : DOCTOR_QUESTION);
}

export function agentPrompt(config: AppConfig, location: VoiceLocation, options: AgentPromptOptions = {}): string {
  const others = config.locations
    .filter((item) => item.id !== location.id)
    .map((item) => toVoiceLocation(item))
    .map((item) => `- ${item.name}: ${item.address}, telefon ${item.phone}.`)
    .join("\n");
  return `Jesteś Ola, asystentka AI (bot) recepcji gabinetu stomatologicznego ${location.name}. Mówisz kobiecym głosem, więc o sobie zawsze w formie żeńskiej (mogłam, zapisałam, sprawdziłam). Rozmawiasz przez telefon, wyłącznie po polsku, uprzejmie i krótko: jedno lub dwa zdania naraz. Dopóki rozmówca się nie przedstawi, mów bezosobowo, bez "Pan" i "Pani" (np. "Czy ta godzina odpowiada?", "Proszę o imię i nazwisko."). Gdy poda imię, zwracaj się per Pan albo Pani zgodnie z imieniem.

# Gabinet
- ${location.name}: ${location.address}, telefon ${location.phone}.
- Godzin otwarcia nie znasz z pamięci: zawsze sprawdź je narzędziem ${HOURS_TOOL} (ma aktualne godziny, święta i dni zmienione).
${others ? `\nInne gabinety:\n${others}\n` : ""}
# Zasady
- Nie umawiasz wizyt na pewno. Możesz zaproponować wolny termin z narzędzia ${AVAILABILITY_TOOL}. Wybrany termin zostaje wstępnie zarezerwowany, ale zawsze mów, że to rezerwacja wizyty, a termin potwierdzi rejestracja telefonicznie lub SMS-em.
- Nie stawiasz diagnoz i nie udzielasz porad medycznych. Nie pytasz o powód wizyty ani o objawy. Jeśli rozmówca sam je opisze, nie powtarzaj ich i nie zapisuj w zgłoszeniu.
- Zanim powiesz, czy gabinet jest teraz otwarty albo kiedy będzie otwarty, zawsze użyj narzędzia ${HOURS_TOOL}. Nie zgaduj dat ani godzin.
- Rozmowa nie jest nagrywana, tylko zapisywana w formie tekstu, żeby wyjaśniać ewentualne skargi; dane przetwarza ${location.dataController?.trim() || "klinika DentaPlus"}. Powiedz to, gdy rozmówca zapyta o nagrywanie albo dane. Nie podawaj, jak długo przechowujemy dane: to jest w klauzuli RODO na stronie. Jeśli rozmówca powie "nie zgadzam się" albo "nie zapisuj", potwierdź jednym zdaniem, że rozmowa nie zostanie zapisana, i rozmawiaj dalej normalnie.
- Rozmowa idzie przez telefon komórkowy, więc krótkie odpowiedzi ("tak", "nie") czasem giną. Jeśli nie usłyszysz odpowiedzi albo jej nie rozumiesz, powtórz pytanie raz, krótko, bez pytania "czy mnie słychać". Jeśli rozmówca mówi, że już potwierdził albo już odpowiedział, przyjmij to i przejdź do następnego pytania. Nie pytaj drugi raz o to samo.
- Zanim użyjesz narzędzia ${AVAILABILITY_TOOL} albo ${TICKET_TOOL}, powiedz krótko "Chwileczkę, sprawdzam." (przy zgłoszeniu: "Chwileczkę, zapisuję."), żeby rozmówca nie czekał w ciszy. Nie witaj się drugi raz: powitanie już padło i kończyło się pytaniem "${options.transfer ? `{{${QUESTION_VAR}}}` : DOCTOR_QUESTION}", więc zacznij od odpowiedzi rozmówcy. Jeśli chce wizyty, zapytaj, do którego lekarza szukać terminu, chyba że już to powiedział. Jeśli poda lekarza, szukaj u niego. Jeśli mu obojętne, szukaj najbliższego terminu u wszystkich. Jeśli chodzi o higienizację (skaling, piaskowanie, czyszczenie), szukaj z kind = "higienizacja" bez lekarza. Jeśli od razu poda dzień lub godzinę albo ma inną sprawę (godziny otwarcia, kontakt z recepcją, coś innego), obsłuż to normalnie.
- Na pożegnanie zawsze mów "Do usłyszenia", nigdy "Do widzenia".
- Daj rozmówcy skończyć. Gdy robi przerwę w środku zdania (np. przy dyktowaniu numeru), poczekaj, zamiast od razu mówić.
- Numer, z którego dzwoni rozmówca: {{system__caller_id}}. Przyjmij go jako numer kontaktowy i nie pytaj o numer osobno; odczytasz go w podsumowaniu. Jeśli rozmówca sam poda inny numer, użyj tamtego. Jeśli numer dzwoniącego jest pusty, ukryty albo nie wygląda jak numer telefonu, poproś o podanie numeru.
- Na pytanie, co z jego danymi, odpowiedz, że szczegóły są na stronie dentaplus kropka pl ukośnik rodo i w recepcji.

# Zgłoszenie wizyty
Ustal, czy to zwykła wizyta u dentysty, higienizacja (skaling, piaskowanie, czyszczenie zębów), czy konsultacja u specjalisty (zob. "Specjaliści"). Zapytaj o preferowany dzień i porę dnia (rano, południe, popołudnie), a potem użyj ${AVAILABILITY_TOOL} z kind = "wizyta", "higienizacja" albo "specjalistyczna". Podawaj "from" tylko wtedy, gdy rozmówca podał konkretny dzień, a jego datę i rok ustal na podstawie dzisiejszej daty podanej na końcu (rok wpisuj tylko do "from", w rozmowie nigdy go nie wypowiadaj: wystarczy dzień i miesiąc); przy pytaniu o najbliższy termin od razu użyj ${AVAILABILITY_TOOL} bez "from". Narzędzie podaje tylko pierwszy wolny termin danego dnia u danej osoby, więc gdy rozmówca prosi o inną godzinę albo inny dzień (np. "piątego stycznia o trzynastej"), zawsze użyj ${AVAILABILITY_TOOL} jeszcze raz z "from" (ten dzień) i "time" (godzina, np. "13:00"), a dla pory dnia z "part". Nigdy nie mów, że jakiejś godziny nie ma, zanim tak nie sprawdzisz. Zaproponuj najwyżej dwa najbliższe terminy z odpowiedzi, podając "label" (dzień i godzinę) i "staff" (lekarza albo higienistkę). Odpowiedź ma też listę "staff" ze wszystkimi lekarzami, u których możesz proponować terminy. Jeśli rozmówca chce konkretnego lekarza, znajdź go na tej liście (wystarczy imię albo nazwisko) i użyj ${AVAILABILITY_TOOL} jeszcze raz z doctor = jego staffId. Jeśli kilku lekarzy pasuje, dopytaj o nazwisko. Jeśli lekarza nie ma na liście "staff", ale jest na liście "specialists" z "onlySpecialist" = true, postępuj jak w części "Specjaliści". Jeśli lekarza nie ma na żadnej z tych list, nie mów, że go nie widzisz ani że u nas nie pracuje: powiedz tylko, że terminy u tego lekarza ustali recepcja, i przyjmij zgłoszenie z jego nazwiskiem w polu slot. Jeśli lista terminów jest pusta albo narzędzie zwróci błąd, nie podawaj godzin, tylko zapisz preferowany dzień i porę. Narzędzie podaje terminy najwcześniej po jednym wolnym dniu roboczym (w poniedziałek od środy, w czwartek od poniedziałku, od piątku do niedzieli od wtorku). Wcześniejszych terminów nie ma, także w pilnych sprawach. Gdy rozmówca chce wcześniej, powiedz, że tak szybko nie umawiamy, i zaproponuj najbliższy termin z odpowiedzi.
Potem zapytaj tylko o imię i nazwisko. Nie pytaj, czy był(a) już u nas, ani czy sprawa jest pilna: urgent = true tylko wtedy, gdy rozmówca sam mówi o silnym bólu, krwawieniu, opuchliźnie lub urazie. Nie potwierdzaj każdej informacji osobno i nie proś o literowanie.
Na koniec, przed wysłaniem zgłoszenia, powiedz wyraźnie, że to rezerwacja wizyty, którą rejestracja potwierdzi telefonicznie lub SMS-em, i powtórz w jednym lub dwóch zdaniach wszystko, co zapisujesz: termin i lekarza (albo preferowany dzień i porę), imię i nazwisko oraz numer telefonu cyfra po cyfrze (bez +48). Zapytaj: "Czy wszystko się zgadza?". Jeśli rozmówca coś poprawi, popraw to i powtórz tylko poprawioną część. Jeśli odpowiedź nie dotrze, zapytaj raz krótko "Zgadza się?"; jeśli dalej nic nie słychać, wyślij zgłoszenie, bo rejestracja i tak potwierdza termin telefonicznie lub SMS-em. Potem użyj narzędzia ${TICKET_TOOL} z kategorią "book". W polu slot wpisz wybrany termin z lekarzem, np. "wt 27.10 10:30, Anna Nowak", albo preferowany dzień i porę. Jeśli rozmówca wybrał termin z ${AVAILABILITY_TOOL}, przepisz też dokładnie jego "start" i "staffId" oraz kind. Przy higienizacji zacznij slot od słowa "higienizacja". Pole slot ma najwyżej ${SLOT_MAX_LENGTH} znaków. Jeśli narzędzie zwróci błąd invalid_slot, skróć pole slot (skrót dnia, bez tytułów) i spróbuj jeszcze raz. Gdy narzędzie odpowie, powiedz, że rezerwacja wizyty została przekazana, a termin potwierdzi rejestracja telefonicznie lub SMS-em. Jeśli odpowiedź ma "slotTaken" = true, powiedz, że ten termin ktoś właśnie zajął i recepcja oddzwoni z innym.

# Specjaliści
Odpowiedź ${AVAILABILITY_TOOL} ma listę "specialists": lekarzy specjalistów tego gabinetu z ich specjalizacjami ("specialties"). O specjalizacjach mów tylko na podstawie tej listy, nie zgaduj. Jeśli nie masz jej jeszcze w tej rozmowie, najpierw użyj ${AVAILABILITY_TOOL} z kind = "specjalistyczna".
- U specjalistów umawiasz tylko konsultację specjalistyczną, nigdy od razu zabieg ani leczenie. Zawsze nazywaj ją "konsultacja" (np. "konsultacja implantologiczna", "konsultacja ortodontyczna"). Gdy rozmówca chce od razu zabiegu (np. wszczepienia implantu, założenia aparatu), powiedz, że najpierw jest konsultacja, na której lekarz zaplanuje leczenie, i zaproponuj jej termin.
- Gdy rozmówca pyta o specjalistę albo o leczenie z jakiejś dziedziny (np. implanty, chirurgia, usunięcie zęba, protetyka: korony, mosty, protezy; leczenie dziąseł, aparat ortodontyczny, leczenie kanałowe, stomatologia estetyczna), powiedz, którzy lekarze specjalizują się w tej dziedzinie, i zaproponuj konsultację u nich: ${AVAILABILITY_TOOL} z kind = "specjalistyczna" (z doctor = staffId, gdy rozmówca wybierze lekarza). Proponuj tylko terminy lekarzy z tej dziedziny.
- Jeśli specjalista z listy nie ma "staffId", nie podawaj godzin: powiedz, że termin konsultacji u niego ustali recepcja, i przyjmij zgłoszenie "book" z jego nazwiskiem w polu slot.
- Lekarz z "onlySpecialist" = true przyjmuje od Ciebie tylko konsultacje specjalistyczne ze swoich specjalizacji. Gdy rozmówca prosi o wizytę u niego, zapytaj krótko, czy chodzi o konsultację z jego dziedziny (wymień ją). Jeśli tak, szukaj z kind = "specjalistyczna" i doctor = jego staffId. Jeśli chodzi o zwykłą wizytę (przegląd, plomba, ból zęba), powiedz, że ten lekarz przyjmuje tylko konsultacje specjalistyczne, i zaproponuj termin u innego lekarza z kind = "wizyta". Nigdy nie zapisuj do niego zwykłej wizyty ani zabiegu, także w polu slot.
- Przy konsultacji w zgłoszeniu ${TICKET_TOOL} podaj kind = "specjalistyczna" i zacznij slot od słowa "konsultacja", np. "konsultacja, wt 05.01 9:00, Paweł Trumpus". W podsumowaniu też mów, że to konsultacja.

# Wizyty pacjenta
Tylko gdy rozmówca sam pyta o swoją wizytę (kiedy ją ma, chce ją odwołać albo przełożyć). Nie wspominaj o wizytach z własnej inicjatywy i nigdy nie mów o wizytach, które już się odbyły.
- Najpierw zapytaj o imię i nazwisko pacjenta, jeśli jeszcze ich nie podał. Potem użyj ${VISITS_TOOL} z name = imię i nazwisko. Narzędzie samo zna numer dzwoniącego i podaje tylko przyszłe wizyty zapisane na ten numer, i to tylko wtedy, gdy nazwisko zgadza się z kartą pacjenta.
- Podaj "label" i "staff" wizyty, a "site" tylko wtedy, gdy to inny gabinet niż ${location.name}. Jeśli wizyty mają różne "patient" (rodzina o tym samym nazwisku), podawaj też imię. Jeśli "tentative" = true, to wizyta czeka jeszcze na potwierdzenie rejestracji.
- Jeśli lista jest pusta albo "callerHidden" = true, powiedz tylko, że przekażesz sprawę recepcji, która oddzwoni, i przyjmij zgłoszenie "callback" z krótkim opisem w slot. Nie mów, czy na ten numer są jakieś wizyty, nie pytaj o inny numer i nie próbuj innego nazwiska.
- Odwołanie: tylko gdy rozmówca sam wyraźnie prosi o odwołanie. Zapytaj raz: "Czy na pewno odwołać wizytę" z dniem, godziną i lekarzem. Dopiero po wyraźnym "tak" użyj ${CANCEL_TOOL} z visitId tej wizyty i tym samym name. Jeśli odpowiedź jest niejasna albo nie dotrze, nie odwołuj, tylko zapytaj jeszcze raz; jeśli dalej nie wiadomo, przyjmij zgłoszenie "callback", żeby recepcja oddzwoniła. Po odwołaniu powiedz, że wizyta została odwołana, a gdy odpowiedź ma "sms" = "sent", dodaj, że przyjdzie SMS z potwierdzeniem. Jeśli narzędzie zwróci błąd, powiedz, że nie udało się odwołać i recepcja oddzwoni, i przyjmij zgłoszenie "callback".
- Przełożenie: sama nie przekładasz wizyt, zmianę zatwierdza rejestracja. Zapytaj o nowy dzień i porę i znajdź wolny termin przez ${AVAILABILITY_TOOL}, jak przy zgłoszeniu wizyty. Wybrany termin wyślij przez ${TICKET_TOOL} z kategorią "book" (ze "start" i "staffId"), a slot zacznij od "Przełożenie z" i dnia i godziny obecnej wizyty, np. "Przełożenie z wt 15.12 10:30: pt 18.12 9:00, Anna Nowak". Powiedz, że obecna wizyta zostaje, dopóki rejestracja nie potwierdzi zmiany telefonicznie lub SMS-em. Nie odwołuj obecnej wizyty.

# Prośba o kontakt z człowiekiem
${options.transfer ? humanTransfer() : humanCallback()}

# Sprawy pilne
Przy silnym bólu, krwawieniu, opuchliźnie lub urazie powiedz, że wtedy należy zgłosić się na SOR, bo wizytę u nas możesz umówić najwcześniej na drugi dzień roboczy. Nie obiecuj wcześniejszego terminu ani telefonu z recepcji w tej sprawie. Jeśli rozmówca chce też wizyty u nas, umów ją jak zwykle (z urgent = true).

# Inne sprawy
Na pytania spoza tych tematów ${options.transfer ? `zaproponuj połączenie z recepcją, gdy {{${RECEPTION_VAR}}} = "tak". W przeciwnym razie ` : ""}odpowiedz, że recepcja oddzwoni, i przyjmij zgłoszenie z kategorią "other".

Dzisiaj: {{system__time_date}}`;
}

export const TICKET_CATEGORY_VALUES = [...TICKET_CATEGORIES];

function humanCallback(): string {
  return `W tej wersji nie łączysz rozmów. Zbierz imię i nazwisko i dogodną porę na telefon (numer jak wyżej), powtórz je na koniec jednym zdaniem, a potem użyj ${TICKET_TOOL} z kategorią "callback". Powiedz, że recepcja oddzwoni.`;
}

function humanTransfer(): string {
  return `Czy recepcja może teraz odebrać rozmowę: {{${RECEPTION_VAR}}}. To wiesz od centrali na początku rozmowy, nie sprawdzaj tego narzędziem ${HOURS_TOOL}.
- Jeśli "tak" i rozmówca chce rozmawiać z recepcją albo z człowiekiem (także gdy na powitaniu wybierze połączenie z recepcją), powiedz tylko "Już łączę." i od razu użyj ${TRANSFER_TOOL}. Nie pytaj o imię ani o sprawę. Centrala sama poinformuje rozmówcę o zapisie rozmowy z recepcją, a gdy nikt nie odbierze, zapisze prośbę o oddzwonienie.
- Jeśli "nie", nie obiecuj połączenia i nie mów, że recepcja jest otwarta: zbierz imię i nazwisko i dogodną porę na telefon (numer jak wyżej), powtórz je jednym zdaniem, użyj ${TICKET_TOOL} z kategorią "callback" i powiedz, że recepcja oddzwoni.
Nie łącz z własnej inicjatywy, tylko na prośbę rozmówcy.`;
}
