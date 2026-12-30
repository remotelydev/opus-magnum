// Thin client for the clinic API. The session lives in an HttpOnly cookie set at login.
import { forgetKept } from "./kept-days.ts";

export interface User {
  id: number;
  login: string;
  name: string;
  role: "admin" | "reception" | "doctor" | "hygienist";
  /** The person's staff card (doctors): their own visits and numbers. */
  staffId: number | null;
  /** Features switched on for this login only, e.g. "hidden_reports". */
  features: string[];
  /** Made on the server with a temporary password: the person sets their own before anything else. */
  mustChangePassword?: boolean;
}
/**
 * After the password: a full session (trusted clinic computer), or a pending one that first sets up the
 * authenticator app ("setup") or takes its code ("verify").
 */
export interface LoginResult {
  user: User;
  twoFactor?: "setup" | "verify";
  /** Whether this computer is in the clinic network and may be remembered for 30 days. */
  canTrustDevice?: boolean;
}
/** A staff login as the admin sees it on "Konta". */
export interface Account {
  id: number;
  login: string;
  name: string;
  role: User["role"];
  staffId: number | null;
  staffName: string | null;
  active: boolean;
  /** Asked for on a clinic computer, not approved yet. */
  pending: boolean;
  twoFactor: boolean;
  requestedAt: string | null;
  lastLoginAt: string | null;
}
/** "Powiadomienia": the server's key and the devices this login gets notifications on. */
export interface PushState {
  publicKey: string;
  /** Tied to a person in the calendar: only then do visits proposed by the bot reach this login. */
  inCalendar: boolean;
  devices: { id: number; device: string | null; createdAt: string; lastSentAt: string | null; endpoint: string }[];
}
export type RequestableRole = "reception" | "doctor" | "hygienist";
/** Doctors and hygienists: they treat (dental chart, treatment plans) and are tied to a staff card. */
export const isClinical = (role: User["role"]) => role === "doctor" || role === "hygienist";
/**
 * The front desk: edits patient cards, takes iPad registrations, works the SMS reminders. Reception and admins,
 * and hygienists too (the same rights as reception, as the clinic asked); not doctors.
 */
export const worksAtDesk = (role: User["role"]) => role !== "doctor";
/** Who books, edits and deletes visits in the calendar: everyone (as the clinic asked), hygienists too. */
export const canBook = (_role: User["role"]) => true;

export type PaymentMethod = "cash" | "card" | "transfer";
export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = { cash: "Gotówka", card: "Karta", transfer: "Przelew" };
export interface CheckoutPayment {
  method: PaymentMethod;
  amount: number;
}
/** Whose visits this login closes (services, amount, payment): anyone's, for every role, as the clinic asked. */
export function closesVisitsOf(_user: User): "all" | number | null {
  return "all";
}
export interface CheckoutItem {
  serviceId: number | null;
  name: string;
  price: number;
}
/** Report bounds: clinic ("all" = both) and whole days "YYYY-MM-DD". */
export interface StatsRange {
  site: string;
  from: string;
  to: string;
}
export interface FinancialReport {
  staff: { staffId: number; siteId: string; visits: number; minutes: number; revenue: number }[];
  totals: { visits: number; minutes: number; revenue: number };
  methods: { method: string; label: string; amount: number }[];
}
export interface ServiceStat {
  staffId: number;
  done: boolean;
  serviceId: number | null;
  name: string;
  category: string | null;
  count: number;
  amount: number;
  minutes: number;
}
export interface ReturningStat {
  staffId: number;
  served: number;
  new: number;
  backToClinic: number;
  backToStaff: number;
}
export interface WorktimeStat {
  staffId: number;
  workMinutes: number;
  workDays: number;
  absenceDays: number;
  visitMinutes: number;
}
/** Reports the clinic does not use yet (client origins, commissions): only logins with this feature. */
export const HIDDEN_REPORTS = "hidden_reports";
export const seesHiddenReports = (user: User) => user.features.includes(HIDDEN_REPORTS);
export interface OriginStat {
  origin: string | null;
  patients: number;
  visits: number;
  revenue: number;
  average: number;
}
export interface CommissionStat {
  staffId: number;
  siteId: string;
  visits: number;
  revenue: number;
  rate: number;
  commission: number;
}
export type CashKind = "in" | "out" | "open" | "close";
export interface CashReport {
  balance: number;
  open: boolean;
  counted: { kind: CashKind; amount: number; at: string; userName: string | null } | null;
  visits: { id: number; at: string; amount: number; appointmentId: number; patientName: string | null; staffName: string | null; what: string }[];
  operations: { id: number; kind: CashKind; amount: number; note: string | null; at: string; userName: string | null }[];
}
export interface Site {
  id: string;
  name: string;
  /** For {telefon} in the texts to patients. */
  phone?: string | null;
}
export interface Staff {
  id: number;
  name: string;
  kind: "person" | "calendar";
  title: string | null;
  phone: string | null;
  email: string | null;
  active: boolean;
  sortOrder: number;
  /** Column colour, "#rrggbb"; null only for rows saved before colours existed. */
  color: string | null;
  /** The reception bot may offer this person's free times ("Bot proponuje terminy"). */
  botOffers?: boolean;
  /** What the bot tells callers this person specialises in, e.g. "implantologia, protetyka". */
  specialties?: string | null;
  /** The bot offers this person only for specialist visits, never for an ordinary one. */
  botSpecialistOnly?: boolean;
  sites: string[];
}
export type StaffInput = Omit<Staff, "id">;
/** One opening range of a site on a weekday (1 = Monday ... 7 = Sunday), clinic time "HH:MM". */
export interface OpeningDay {
  weekday: number;
  opens: string;
  closes: string;
}
export interface OpeningException {
  date: string;
  opens: string | null;
  closes: string | null;
  closed: boolean;
  note: string | null;
}
export interface SiteOpening {
  id: string;
  name: string;
  week: OpeningDay[];
  exceptions: OpeningException[];
}
/** One range of a person's weekly work pattern. */
export interface PatternDay {
  weekday: number;
  siteId: string;
  starts: string;
  ends: string;
  /** 2 = every other week, counted from the week of `validFrom` (a working week). Default 1. */
  everyWeeks?: number;
  /** First day the range applies; required with everyWeeks 2. */
  validFrom?: string | null;
}
export interface Service {
  id: number;
  category: string;
  name: string;
  description: string | null;
  durationMinutes: number;
  priceMin: number | null;
  priceMax: number | null;
  priceNote: string | null;
  showOnline: boolean;
  sortOrder: number;
  active: boolean;
  /** false: a treatment stage ("Etapy leczenia"): booked in the calendar, not on the price list, never charged. */
  priced: boolean;
}
export type ServiceInput = Omit<Service, "id">;
export interface Patient {
  id: number;
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
  birthDate: string | null;
  medicalFlags: string[];
  notes: string | null;
  smsConsent: boolean;
  /** "Brak przypomnienia": no SMS visit reminders for this patient. */
  noReminders: boolean;
  /** The note about the patient ("nie umawiać do…"), shown wherever a visit is booked; Versum's "Opis". */
  description: string | null;
  gender: "female" | "male" | null;
  pesel: string | null;
  cardNumber: string | null;
  taxId: string | null;
  street: string | null;
  houseNumber: string | null;
  unitNumber: string | null;
  postalCode: string | null;
  city: string | null;
  emailConsent: boolean;
  marketingConsent: boolean;
}
/** The card fields a search result lacks, as empty values (when the full card cannot be loaded). */
export const EMPTY_PATIENT_FIELDS = {
  email: null,
  medicalFlags: [],
  notes: null,
  smsConsent: false,
  noReminders: false,
  description: null,
  gender: null,
  pesel: null,
  cardNumber: null,
  taxId: null,
  street: null,
  houseNumber: null,
  unitNumber: null,
  postalCode: null,
  city: null,
  emailConsent: false,
  marketingConsent: false,
} satisfies Omit<Patient, keyof PatientSummary>;
/** Read-only details of a full card (mostly from the Versum import). */
export interface PatientCardDetails {
  province: string | null;
  country: string | null;
  nameDay: string | null;
  groups: string[];
  origin: string | null;
  referredBy: { id: number; name: string } | null;
  importedFrom: "versum" | null;
  createdAt: string | null;
  /** Dental diagram entries (from Versum), newest first. */
  dentalEntries: DentalEntry[];
  /** "Porady telefoniczne": calls written into the record, newest first. Not visits: no calendar, no statistics. */
  phoneConsultations: PhoneConsultation[];
  /** Calendar notes about the patient (e.g. a remote check-up), newest first. Not visits: no statistics, no SMS. */
  calendarNotes?: Appointment[];
  /** Photos and files attached to the card, newest first; the content is at attachmentUrl(). */
  attachments: Attachment[];
  /** The doctor's panel: what matters before treatment, always in view on the card. */
  medical: MedicalInfo;
  /** The discreet staff-only mark: reasons (codes, see lib/attention.ts) and an optional note. */
  attention: string[];
  attentionNote: string | null;
  /** Taken off the patient list by an admin ("Zarchiwizowani"); the card and its history stay. */
  archivedAt: string | null;
  /** This card was merged into that one ("Scal karty"): open that card instead. */
  mergedIntoId?: number | null;
  /** Numbers of the cards merged into this one, other than its own. */
  previousPhones?: string[];
  /** Merges into this card that can still be undone, newest first. */
  merges?: PatientMergeEntry[];
}
export interface PatientMergeEntry {
  id: number;
  mergedId: number;
  mergedName: string;
  mergedPhone: string | null;
  mergedAt: string;
  mergedByName: string | null;
}
/** Fields where two cards may differ and reception picks one when merging them. */
export type MergeChoiceField =
  | "firstName" | "lastName" | "phone" | "email" | "birthDate" | "gender" | "pesel" | "cardNumber" | "taxId"
  | "street" | "houseNumber" | "unitNumber" | "postalCode" | "city" | "province" | "country" | "nameDay" | "origin"
  | "smsConsent" | "emailConsent" | "marketingConsent" | "noReminders";
/** One card in the side-by-side view before "Scal karty". */
export interface MergeSide {
  id: number;
  mergedIntoId: number | null;
  archivedAt: string | null;
  createdAt: string | null;
  fields: Record<MergeChoiceField, string | boolean | null>;
  hasMedical: boolean;
  visits: number;
  firstVisit: string | null;
  lastVisit: string | null;
  dentalEntries: number;
  files: number;
  plans: number;
  phoneConsultations: number;
}
/** A card in a proposed pair ("Do scalenia"). */
export interface DuplicateCard extends PatientSummary {
  createdAt: string | null;
  visits: number;
  firstVisit: string | null;
  lastVisit: string | null;
}
/** pesel: the same PESEL; phone: the same name and number; name: the same name, visits in different periods. */
export type DuplicateReason = "pesel" | "phone" | "name";
export interface DuplicatePair {
  reason: DuplicateReason;
  /** The card proposed to keep: the one with the latest visit. */
  keep: DuplicateCard;
  other: DuplicateCard;
}
export interface MedicalInfo {
  generalDiseases: string | null;
  medications: string | null;
  anticoagulants: string | null;
  allergies: string | null;
  other: string | null;
  /** "YYYY-MM-DD" of the last CBCT and the last OPG (pantomogram). */
  lastCbctOn: string | null;
  lastOpgOn: string | null;
}
/** A phone call with the patient, written into the medical record ("Porada telefoniczna"). */
export interface PhoneConsultation {
  id: number;
  calledAt: string;
  staffId: number | null;
  /** Who spoke with the patient (the staff card), else who wrote it. */
  staffName: string | null;
  description: string;
  createdById: number | null;
  createdByName: string | null;
  updatedAt: string | null;
}
export interface PhoneConsultationBody {
  calledAt: string;
  staffId: number | null;
  description: string;
}

/** An entry of the dental chart: imported from Versum (imported) or marked in Horarium. */
export interface DentalEntry extends ChartMark {
  /** Versum's own surface code, on imported entries. */
  surface: string | null;
  /** Versum's diagnosis and treatment names, on imported entries. */
  diagnosis: string | null;
  treatment: string | null;
  doctorName: string | null;
  description: string | null;
  imported: boolean;
  /** Who marked it in Horarium (they, or an admin, may remove it). */
  createdById: number | null;
  planItemId: number | null;
}
export interface Attachment {
  id: number;
  kind: "photo" | "file";
  name: string;
  contentType: string;
  size: number;
  description: string | null;
  addedAt: string;
  /** Who added it in Horarium; null for files imported from Versum (those cannot be deleted). */
  addedById: number | null;
  addedByName: string | null;
  /** The tile shows a small picture (`?thumbnail`) instead of the original. */
  hasThumbnail?: boolean;
}
/** Largest file that can be added to a card (the server says the same). */
export const MAX_ATTACHMENT_MB = 20;
export const attachmentUrl = (patientId: number, attachmentId: number, download = false) =>
  `/api/patients/${patientId}/attachments/${attachmentId}${download ? "?download" : ""}`;
// ---- "Pomysły i uwagi" ----
export type FeedbackKind = "idea" | "problem";
export type FeedbackStatus = "new" | "in_progress" | "done" | "rejected";
export interface FeedbackAttachment {
  id: number;
  kind: "photo" | "video" | "file";
  name: string;
  contentType: string;
  size: number;
}
export interface FeedbackPost {
  id: number;
  kind: FeedbackKind;
  body: string;
  authorId: number | null;
  authorName: string | null;
  createdAt: string;
  status: FeedbackStatus;
  /** The admin's answer: why not, for a rejected post. */
  answer: string | null;
  answeredByName: string | null;
  answeredAt: string | null;
  attachments: FeedbackAttachment[];
  /** Questions and answers under the post, oldest first. */
  comments: FeedbackComment[];
}
export interface FeedbackComment {
  id: number;
  authorId: number | null;
  authorName: string | null;
  authorIsAdmin: boolean;
  body: string;
  createdAt: string;
  /** Written by someone else since this login last opened the page, on a post it takes part in. */
  unread: boolean;
}
/** Largest screenshot or recording for a post (the server says the same). */
export const MAX_FEEDBACK_FILE_MB = 100;
export const MAX_FEEDBACK_FILES = 10;
export const feedbackFileUrl = (postId: number, attachmentId: number, download = false) =>
  `/api/feedback/${postId}/attachments/${attachmentId}${download ? "?download" : ""}`;
/** What the patient search returns: no notes or medical flags. */
/** How far ahead a person's working hours go: the last day with hours (null: none at all). */
export interface ScheduleCoverage {
  staffId: number;
  lastDay: string | null;
  hasPattern: boolean;
}

/** A hit of the calendar bar's search: the patient, their next visits and when they last came. */
export interface PatientLookup extends PatientSummary {
  lastVisit: string | null;
  upcoming: {
    id: number;
    startsAt: string;
    siteId: string;
    staffId: number;
    staffName: string;
    serviceName: string | null;
    status: AppointmentStatus;
  }[];
}

export type PatientSummary = Pick<Patient, "id" | "firstName" | "lastName" | "phone" | "birthDate">;
/** What is missing on a suspicious card ("Do archiwizacji"). */
export type SuspectReason = "firstName" | "lastName" | "phone" | "visits";
export type PatientListView = "all" | "suspect" | "archived" | "duplicates";
export interface PatientListItem extends PatientSummary {
  suspect: SuspectReason[];
  archivedAt: string | null;
}
export interface PatientPage {
  items: PatientListItem[];
  total: number;
  page: number;
  pageSize: number;
}
/** Sizes of the "Do archiwizacji" and "Zarchiwizowani" tabs, whatever the search. */
export interface PatientCounts {
  suspect: number;
  archived: number;
  /** Pairs of cards proposed in "Do scalenia". */
  duplicates: number;
}
export interface HistoryEntry {
  id: number;
  at: string;
  action: string;
  entity: "patient" | "appointment";
  entityId: string;
  changes: Record<string, unknown> | null;
  userName: string | null;
}
/** One visit's story (GET /api/appointments/:id/history). */
export interface VisitTerm {
  startsAt: string;
  endsAt: string;
}
export type VisitChange =
  | { field: "time"; from: VisitTerm | null; to: VisitTerm }
  | { field: "status"; from: AppointmentStatus | null; to: AppointmentStatus }
  | { field: "staff" | "site" | "service" | "patient"; from: string | null; to: string | null }
  | { field: "tags"; added: string[]; removed: string[] }
  | { field: "notes" | "description" | "payment" | "treatment" };
export interface VisitEvent {
  at: string;
  by: string | null;
  kind: "created" | "changed" | "reminder" | "notified" | "closed";
  via?: "versum" | "sms" | "bot";
  changes: VisitChange[];
  note?: string;
}
export interface VisitHistoryData {
  createdAt: string | null;
  createdBy: string | null;
  createdVia: "versum" | "bot" | null;
  events: VisitEvent[];
}
/** "deleted": in "Kosz" (deleted in Horarium), or removed in Versum before the move (history only). */
export type AppointmentStatus = "tentative" | "booked" | "confirmed" | "arrived" | "cancelled" | "no_show" | "done" | "deleted";
export interface Payment {
  method: string;
  methodLabel: string | null;
  amount: number;
}
export interface Appointment {
  id: number;
  siteId: string;
  staffId: number;
  patientId: number | null;
  patientName: string | null;
  serviceId: number | null;
  serviceName: string | null;
  title: string | null;
  startsAt: string;
  endsAt: string;
  status: AppointmentStatus;
  source: "desk" | "bot" | "import";
  notes: string | null;
  /** The doctor's description of the treatment ("opis leczenia"). */
  treatmentNotes: string | null;
  /** Labels from Versum ("pierwsza wizyta", "sms", ...). */
  tags: string[];
  /** Where the SMS reminder for this visit's current time stands; null when none was sent. */
  smsReminder?: SmsReminderStatus | null;
  /** The patient's note ("nie umawiać do…"); null when none. */
  patientNote?: string | null;
  /** The patient has "brak przypomnienia": no SMS reminders. */
  patientNoReminders?: boolean;
  /** The patient's phone number, for the hover card over a visit. */
  patientPhone?: string | null;
  /** The patient's discreet mark (codes) and its note, for the small symbol by the name. */
  patientAttention?: string[];
  patientAttentionNote?: string | null;
  /** "Pacjent pierwszorazowy": none of the patient's visits before this one took place (Versum history included). */
  firstVisit?: boolean;
  /** "Podwójna wizyta": booked on purpose beside another visit of the same person. */
  overlapAllowed?: boolean;
  /** "note": a note in the calendar ("Notatka w grafiku"), its text in `notes`; no patient, so no SMS.
   *  "block": "Blokada", the time closed for visits (may span days); an optional note in `notes`. */
  kind?: "visit" | "note" | "block";
  /** A note only: the patient it is about (e.g. a remote check-up). It shows on their card; patientId stays empty. */
  notePatientId?: number | null;
  notePatientName?: string | null;
  /** "Bez SMS": no SMS reminder goes out for this visit (confirmed by phone); switched on or off at any time. */
  noSms?: boolean;
  /** Money taken for a closed visit (amount and how it was paid): in the calendar and the patient card. */
  payments?: Payment[];
  /** Services entered when the visit was closed, by name; present in the patient card. */
  services?: string[];
  /** Put in by the reception bot ("Do potwierdzenia"): the caller as they introduced themselves. */
  botRequest?: BotCaller | null;
}
export interface BotCaller {
  id: number;
  name: string;
  phone: string;
  urgent: boolean;
  returning: boolean | null;
  preferred: string | null;
  createdAt: string;
}
/** A call the reception bot took, on reception's "Od bota" list. */
export interface BotRequest {
  id: number;
  siteId: string;
  category: "book" | "callback" | "other";
  urgent: boolean;
  returning: boolean | null;
  name: string;
  phone: string;
  preferred: string | null;
  patientId: number | null;
  patientName: string | null;
  createdAt: string;
  handledAt: string | null;
  handledBy: string | null;
  outcome: "booked" | "called" | "dismissed" | null;
  visit: { id: number; status: AppointmentStatus; startsAt: string; staffId: number; staffName: string; siteId: string } | null;
}
/** A visit in "Kosz": who deleted it, when, and what it was before (it comes back as that). */
export interface TrashedAppointment extends Appointment {
  deletedAt: string;
  deletedBy: string | null;
  deletedFromStatus: AppointmentStatus;
}
export type SmsReminderStatus =
  | "sending"
  | "sent"
  | "failed"
  | "confirmed"
  | "cancelled"
  | "unclear"
  | "no_reply"
  | "no_reply_cancelled";
/** Short labels for the calendar and the reminders page. */
export const SMS_REMINDER_LABEL: Record<SmsReminderStatus, string> = {
  sending: "SMS: wysyłanie",
  sent: "SMS wysłany, czeka na odpowiedź",
  failed: "SMS nie wysłany",
  confirmed: "Potwierdził(a) SMS-em",
  cancelled: "Odwołał(a) SMS-em",
  unclear: "Niejasna odpowiedź SMS",
  no_reply: "Brak odpowiedzi na SMS",
  no_reply_cancelled: "Odwołana: brak odpowiedzi na SMS",
};
/** One character on the calendar block, so reception sees at a glance who confirmed. */
export const SMS_REMINDER_MARK: Record<SmsReminderStatus, string> = {
  sending: "✉",
  sent: "✉",
  failed: "✉!",
  confirmed: "✓",
  cancelled: "✕",
  unclear: "?",
  no_reply: "✉?",
  no_reply_cancelled: "✕",
};
export interface SmsReminderSettings {
  enabled: boolean;
  /** The day before the visit, from this clinic-local time ("08:00"). */
  remindAt: string;
  /** The day before the visit, at this time an unanswered reminder counts as "brak odpowiedzi" ("18:00"). */
  cancelAt: string;
  windowStart: string;
  windowEnd: string;
  noReply: "keep" | "cancel";
  /** Test mode: reminders only to these numbers while the list is not empty. */
  testPhones: string[];
}
export interface SmsRemindersOverview {
  settings: SmsReminderSettings;
  gateway: { sending: boolean; receiving: boolean };
  lastWeek: Partial<Record<SmsReminderStatus, number>>;
  attention: {
    reminderId: number;
    status: SmsReminderStatus;
    reason: string | null;
    phone: string;
    sentAt: string | null;
    appointmentId: number;
    startsAt: string;
    siteId: string;
    patientName: string | null;
  }[];
  /** Texts reception was told are being sent, and that failed or have no result. */
  failedTexts: {
    id: number;
    kind: SmsTextKey | "custom";
    phone: string;
    /** No confirmation came, but the patient may have got it. */
    mayHaveGone: boolean;
    reason: string | null;
    at: string;
    appointmentId: number | null;
    startsAt: string | null;
    siteId: string | null;
    patientId: number | null;
    patientName: string | null;
  }[];
  inbox: {
    id: number;
    phone: string;
    body: string;
    receivedAt: string;
    outcome: "confirmed" | "cancelled" | "unclear" | "unmatched";
    handled: boolean;
    appointmentId: number | null;
    startsAt: string | null;
    siteId: string | null;
    patientName: string | null;
  }[];
  preview: string;
  texts: SmsTextEntry[];
}
export interface SmsTextEntry {
  key: SmsTextKey;
  body: string;
  default: string;
  label: string;
  when: string;
  vars: string[];
}
export interface SmsLogEntry {
  direction: "out" | "in";
  id: number;
  at: string;
  phone: string;
  body: string;
  kind: SmsTextKey | "custom" | null;
  sent: boolean | null;
  /** The gateway has not confirmed it yet (sent is false until it does). */
  sending?: true;
  reason: string | null;
  outcome: "confirmed" | "cancelled" | "unclear" | "unmatched" | null;
  patientId: number | null;
  patientName: string | null;
  userName: string | null;
  appointmentId: number | null;
  startsAt: string | null;
  siteId: string | null;
}
export interface ScheduleBlock {
  id: number;
  staffId: number;
  siteId: string;
  startsAt: string;
  endsAt: string;
  kind: "work" | "absence";
}

import type { Answers, IntakeForm, PatientDraft } from "../../../src/intake-form.ts";
import type { ChartMark, DentalKind } from "../../../src/dental-chart.ts";
import type { SmsTextKey } from "../../../src/sms-texts.ts";

export type KioskState =
  | { paired: false; sites: Site[] }
  | { paired: true; device: { name: string; siteName: string }; form: IntakeForm };

export interface IntakeSummary {
  id: number;
  createdAt: string;
  siteId: string;
  deviceName: string | null;
  firstName: string;
  lastName: string;
  phone: string | null;
  birthDate: string | null;
  status: "new" | "accepted";
  patientId: number | null;
}
export interface IntakeDetail extends IntakeSummary {
  formVersion: string;
  answers: Answers;
  draft: PatientDraft;
  matches: PatientSummary[];
}
export interface KioskDevice {
  id: number;
  name: string;
  siteId: string;
  createdAt: string;
  lastSeenAt: string | null;
  createdByName: string | null;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Per-field messages, when the server checked a form. */
    readonly fields?: Record<string, string>,
    /** What went wrong, for the UI to offer a way on: "overlap" = the person already has a visit then. */
    readonly code?: string,
  ) {
    super(message);
  }
}

// ---- "Plan leczenia" ------------------------------------------------------------------------------
export type PlanStatus = "active" | "completed" | "cancelled";
/** Where a plan stands: see src/treatment-plans.ts. "stalled" = the patient stopped coming ("przerwał leczenie"). */
export type PlanState = "completed" | "cancelled" | "on_break" | "scheduled" | "follow_up" | "in_progress" | "stalled";
export type ContactChannel = "phone" | "sms" | "visit" | "other";
export type ContactOutcome = "reached" | "no_answer" | "booked" | "declined" | "sent";
export interface PlanItem {
  id: number;
  name: string;
  serviceId: number | null;
  /** FDI tooth numbers ("36"), as the odontogram uses. */
  teeth: string[];
  notes: string | null;
  doneAt: string | null;
  doneByName: string | null;
  appointmentId: number | null;
  appointmentStartsAt: string | null;
}
export interface PlanStage {
  id: number;
  name: string;
  kind: "treatment" | "break";
  breakDays: number | null;
  breakStartedOn: string | null;
  doneAt: string | null;
  doneByName: string | null;
  done: boolean;
  breakStartsOn: string | null;
  breakEndsOn: string | null;
  items: PlanItem[];
}
export interface PlanContact {
  id: number;
  at: string;
  userName: string | null;
  channel: ContactChannel;
  outcome: ContactOutcome;
  note: string | null;
  nextContactOn: string | null;
}
interface PlanBase {
  id: number;
  patientId: number;
  patientName: string;
  patientPhone: string | null;
  title: string;
  staffId: number | null;
  staffName: string | null;
  status: PlanStatus;
  notes: string | null;
  statusNote: string | null;
  createdAt: string;
  createdByName: string | null;
  closedAt: string | null;
  nextVisitAt: string | null;
  lastVisitAt: string | null;
  state: PlanState;
  done: number;
  total: number;
  lastActivityOn: string;
  dueOn: string | null;
}
export interface TreatmentPlan extends PlanBase {
  stages: PlanStage[];
  contacts: PlanContact[];
}
export interface PlanPrintPatient {
  firstName: string;
  lastName: string;
  birthDate: string | null;
  pesel: string | null;
  cardNumber: string | null;
}
export interface TreatmentPlanRow extends PlanBase {
  lastContact: PlanContact | null;
  contacts: number;
}
export interface PlanItemInput {
  name: string;
  serviceId?: number | null;
  teeth?: string[];
  notes?: string | null;
}
export interface PlanStageInput {
  name: string;
  kind?: "treatment" | "break";
  breakDays?: number | null;
  breakStartedOn?: string | null;
  items?: PlanItemInput[];
}
export type PlanListState = Exclude<PlanState, "completed" | "cancelled"> | "active" | "completed" | "cancelled";

/** Sent on window when a staff call answers 401: the session is over. */
export const SESSION_EXPIRED_EVENT = "horarium:session-expired";

async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const raw = body instanceof Blob;
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? {} : { "content-type": raw ? "application/octet-stream" : "application/json" },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    signal,
  }).finally(() => {
    // Whatever was saved (or perhaps saved, when the answer got lost), also a login or logout.
    if (method !== "GET") forgetKept();
  });
  if (res.status === 401) forgetKept();
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    // The session ended under the user (12 hours passed, logged out in another tab): the app goes to the login page.
    if (res.status === 401 && !path.startsWith("/api/auth/") && typeof window !== "undefined") {
      window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
    }
    const err = data as { error?: string; fields?: Record<string, string>; code?: string } | null;
    throw new ApiError(res.status, err?.error ?? `Błąd ${res.status}`, err?.fields, err?.code);
  }
  return data as T;
}

const qs = (params: Record<string, string | number | undefined>) =>
  new URLSearchParams(
    Object.entries(params).filter(([, v]) => v !== undefined) as [string, string][],
  ).toString();

export const api = {
  login: (login: string, password: string) => request<LoginResult>("POST", "/api/auth/login", { login, password }),
  registerAllowed: () => request<{ allowed: boolean }>("GET", "/api/auth/register"),
  register: (body: { name: string; login: string; password: string; role: RequestableRole }) =>
    request<{ ok: true }>("POST", "/api/auth/register", body),
  accounts: () => request<Account[]>("GET", "/api/users"),
  updateAccount: (id: number, body: { role?: User["role"]; staffId?: number | null; active?: boolean }) =>
    request<{ ok: true }>("PATCH", `/api/users/${id}`, body),
  rejectAccount: (id: number) => request<{ ok: true }>("DELETE", `/api/users/${id}`),
  resetTwoFactor: (id: number) => request<{ ok: true }>("POST", `/api/users/${id}/2fa/reset`),
  twoFactorSetup: () => request<{ secret: string; uri: string; qrSvg: string }>("POST", "/api/auth/2fa/setup"),
  twoFactorEnable: (code: string, trustDevice: boolean) =>
    request<{ user: User; backupCodes: string[]; trustedDevice: boolean }>("POST", "/api/auth/2fa/enable", { code, trustDevice }),
  twoFactorVerify: (code: string, trustDevice: boolean) =>
    request<{ user: User; trustedDevice: boolean; backupCodesLeft: number }>("POST", "/api/auth/2fa/verify", { code, trustDevice }),
  logout: () => request<{ ok: true }>("POST", "/api/auth/logout"),
  me: () => request<User>("GET", "/api/me"),
  pushState: () => request<PushState>("GET", "/api/push"),
  pushSubscribe: (body: { endpoint: string; keys: { p256dh: string; auth: string } }) => request<{ ok: true }>("POST", "/api/push/subscriptions", body),
  pushUnsubscribe: (endpoint: string) => request<{ ok: true; removed: number }>("POST", "/api/push/unsubscribe", { endpoint }),
  pushTest: () => request<{ sent: number; failed: number; removed: number }>("POST", "/api/push/test"),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ user: User }>("POST", "/api/auth/password", { currentPassword, newPassword }),
  sites: () => request<Site[]>("GET", "/api/sites"),
  staff: () => request<Staff[]>("GET", "/api/staff"),
  services: () => request<Service[]>("GET", "/api/services"),
  allServices: () => request<Service[]>("GET", "/api/services?all=true"),
  createService: (body: Partial<ServiceInput>) => request<{ id: number }>("POST", "/api/services", body),
  updateService: (id: number, body: Partial<ServiceInput>) => request<{ ok: true }>("PATCH", `/api/services/${id}`, body),
  createStaff: (body: Partial<StaffInput>) => request<{ id: number }>("POST", "/api/staff", body),
  updateStaff: (id: number, body: Partial<StaffInput>) => request<{ ok: true }>("PATCH", `/api/staff/${id}`, body),
  openingHours: () => request<{ timezone: string; sites: SiteOpening[] }>("GET", "/api/opening-hours"),
  saveOpeningWeek: (site: string, week: OpeningDay[]) => request<{ ok: true }>("PUT", `/api/opening-hours/${site}`, { week }),
  saveOpeningException: (site: string, date: string, body: { opens: string | null; closes: string | null; note: string | null }) =>
    request<{ ok: true }>("PUT", `/api/opening-hours/${site}/exceptions/${date}`, body),
  deleteOpeningException: (site: string, date: string) =>
    request<{ ok: true }>("DELETE", `/api/opening-hours/${site}/exceptions/${date}`),
  // When someone is at each site's reception desk: the phone rings there only then (Poddębice), else Turek or a callback.
  deskHours: () => request<{ timezone: string; sites: SiteOpening[] }>("GET", "/api/desk-hours"),
  saveDeskWeek: (site: string, week: OpeningDay[]) => request<{ ok: true }>("PUT", `/api/desk-hours/${site}`, { week }),
  saveDeskException: (site: string, date: string, body: { opens: string | null; closes: string | null; note: string | null }) =>
    request<{ ok: true }>("PUT", `/api/desk-hours/${site}/exceptions/${date}`, body),
  deleteDeskException: (site: string, date: string) => request<{ ok: true }>("DELETE", `/api/desk-hours/${site}/exceptions/${date}`),
  workPattern: (staffId: number) => request<PatternDay[]>("GET", `/api/staff/${staffId}/pattern`),
  saveWorkPattern: (staffId: number, days: PatternDay[]) => request<{ ok: true }>("PUT", `/api/staff/${staffId}/pattern`, { days }),
  scheduleCoverage: () => request<ScheduleCoverage[]>("GET", "/api/schedules/coverage"),
  generateSchedule: (staffId: number, from: string, to: string) =>
    request<{ created: number; removed: number; skippedClosed: number }>("POST", `/api/staff/${staffId}/schedule/generate`, { from, to }),
  staffSchedules: (staffId: number, from: string, to: string) =>
    request<ScheduleBlock[]>("GET", `/api/staff/${staffId}/schedules?${qs({ from, to })}`),
  createSchedule: (body: { staffId: number; siteId: string; startsAt: string; endsAt: string; kind: "work" | "absence" }) =>
    request<{ id: number }>("POST", "/api/schedules", body),
  deleteSchedule: (id: number) => request<{ ok: true }>("DELETE", `/api/schedules/${id}`),
  /** The preview's made-up call ("Kto dzwoni"); only where the server runs with PHONE_DEMO=on. */
  demoCall: (site: string, known: boolean) => request<{ ok: true }>("POST", "/api/calls/demo", { site, known }),
  lookupPatients: (q: string) => request<PatientLookup[]>("GET", `/api/patients/lookup?${qs({ q })}`),
  searchPatients: (q: string) => request<PatientSummary[]>("GET", `/api/patients?${qs({ q, limit: 15 })}`),
  listPatients: (q: string, page: number, pageSize: number, view: PatientListView = "all") =>
    request<PatientPage>("GET", `/api/patients/list?${qs({ q, page, pageSize, view, counts: "false" })}`),
  /** Slower than a page of the list, so the list does not wait for them. */
  patientCounts: () => request<PatientCounts>("GET", "/api/patients/list/counts"),
  /** Admins: off the patient list ("Archiwizuj"), or back on it ("Przywróć"). Nothing is deleted. */
  archivePatient: (id: number) => request<{ ok: true }>("POST", `/api/patients/${id}/archive`),
  restorePatient: (id: number) => request<{ ok: true }>("DELETE", `/api/patients/${id}/archive`),
  /** "Do scalenia": pairs of cards that look like one person, the surest first. */
  duplicatePairs: (page: number, pageSize: number) =>
    request<{ items: DuplicatePair[]; total: number; page: number; pageSize: number }>(
      "GET",
      `/api/patients/duplicates?${qs({ page, pageSize })}`,
    ),
  /** "To różne osoby": the pair is not proposed again. */
  dismissDuplicate: (a: number, b: number) => request<{ ok: true }>("POST", "/api/patients/duplicates/dismiss", { ids: [a, b] }),
  /** Both cards side by side before merging `otherId` into `keptId`. */
  mergePreview: (keptId: number, otherId: number) =>
    request<{ kept: MergeSide; other: MergeSide }>("GET", `/api/patients/${keptId}/merge/${otherId}`),
  /** `take`: the fields where the other card's value wins. */
  mergePatients: (keptId: number, otherId: number, take: MergeChoiceField[]) =>
    request<{ mergeId: number; moved: Record<string, number> }>("POST", `/api/patients/${keptId}/merge`, { otherId, take }),
  undoMerge: (mergeId: number) => request<{ keptId: number; mergedId: number }>("POST", `/api/patient-merges/${mergeId}/undo`),
  patient: (id: number) => request<Patient & PatientCardDetails & { appointments: Appointment[] }>("GET", `/api/patients/${id}`),
  /** The same card for "Drukuj"; the server logs it as a printout. */
  patientPrint: (id: number) =>
    request<Patient & PatientCardDetails & { appointments: Appointment[] }>("GET", `/api/patients/${id}/print`),
  /** Adds a file to the card: the bytes as they are, the name and type in the address. */
  addAttachment: (patientId: number, file: File, description?: string) =>
    request<{ id: number }>(
      "POST",
      `/api/patients/${patientId}/attachments?${qs({ name: file.name, type: file.type || undefined, description: description?.trim() || undefined })}`,
      file,
    ),
  /** The small picture for the card's tile, kept beside the photo (JPEG). */
  addThumbnail: (patientId: number, attachmentId: number, thumbnail: Blob) =>
    request<{ ok: true }>("PUT", `/api/patients/${patientId}/attachments/${attachmentId}/thumbnail`, thumbnail),
  deleteAttachment: (patientId: number, attachmentId: number) =>
    request<{ ok: true }>("DELETE", `/api/patients/${patientId}/attachments/${attachmentId}`),
  addPhoneConsultation: (patientId: number, body: PhoneConsultationBody) =>
    request<{ id: number }>("POST", `/api/patients/${patientId}/phone-consultations`, body),
  updatePhoneConsultation: (patientId: number, id: number, body: Partial<PhoneConsultationBody>) =>
    request<{ ok: true }>("PATCH", `/api/patients/${patientId}/phone-consultations/${id}`, body),
  removePhoneConsultation: (patientId: number, id: number) =>
    request<{ ok: true }>("DELETE", `/api/patients/${patientId}/phone-consultations/${id}`),
  addDentalMarks: (
    patientId: number,
    body: { teeth: number[]; kind: DentalKind; code: string; surfaces: string[]; description: string | null },
  ) => request<{ ids: number[] }>("POST", `/api/patients/${patientId}/dental-entries`, body),
  dentalDone: (patientId: number, entryId: number, resolve: number[]) =>
    request<{ ok: true; resolved: number[] }>("POST", `/api/patients/${patientId}/dental-entries/${entryId}/done`, { resolve }),
  dentalResolve: (patientId: number, entryId: number) =>
    request<{ ok: true }>("POST", `/api/patients/${patientId}/dental-entries/${entryId}/resolve`),
  dentalRemove: (patientId: number, entryId: number) =>
    request<{ ok: true }>("DELETE", `/api/patients/${patientId}/dental-entries/${entryId}`),
  appointmentHistory: (id: number) => request<VisitHistoryData>("GET", `/api/appointments/${id}/history`),
  patientHistory: (id: number) => request<HistoryEntry[]>("GET", `/api/patients/${id}/history`),
  createPatient: (body: Partial<Patient>) => request<{ id: number }>("POST", "/api/patients", body),
  updatePatient: (id: number, body: Partial<Omit<Patient, "id">>) =>
    request<{ ok: true }>("PATCH", `/api/patients/${id}`, body),
  intake: (status: "new" | "accepted") => request<IntakeSummary[]>("GET", `/api/intake?${qs({ status })}`),
  intakeDetail: (id: number) => request<IntakeDetail>("GET", `/api/intake/${id}`),
  acceptIntake: (id: number, patientId?: number) =>
    request<{ ok: true; patientId: number }>("POST", `/api/intake/${id}/accept`, patientId ? { patientId } : {}),
  deleteIntake: (id: number) => request<{ ok: true }>("DELETE", `/api/intake/${id}`),
  botRequests: () => request<{ open: BotRequest[]; handled: BotRequest[] }>("GET", "/api/bot-requests"),
  feedback: () => request<FeedbackPost[]>("GET", "/api/feedback"),
  /** `seen`: this login has opened the page (no green "NEW" on the menu item any more). `replies`: new comments
   *  under the posts it takes part in. */
  feedbackCount: () => request<{ new: number; replies: number; seen: boolean }>("GET", "/api/feedback/count"),
  feedbackSeen: () => request<{ ok: true }>("POST", "/api/feedback/seen"),
  createFeedback: (body: { kind: FeedbackKind; body: string }) => request<{ id: number }>("POST", "/api/feedback", body),
  addFeedbackFile: (postId: number, file: File) =>
    request<{ id: number }>("POST", `/api/feedback/${postId}/attachments?${qs({ name: file.name, type: file.type || undefined })}`, file),
  answerFeedback: (postId: number, status: FeedbackStatus, answer?: string | null) =>
    request<{ ok: true }>("POST", `/api/feedback/${postId}/status`, { status, answer: answer ?? null }),
  deleteFeedback: (postId: number) => request<{ ok: true }>("DELETE", `/api/feedback/${postId}`),
  commentFeedback: (postId: number, body: string) => request<{ id: number }>("POST", `/api/feedback/${postId}/comments`, { body }),
  deleteFeedbackComment: (postId: number, commentId: number) =>
    request<{ ok: true }>("DELETE", `/api/feedback/${postId}/comments/${commentId}`),
  botRequestCount: () => request<{ open: number; urgent: number }>("GET", "/api/bot-requests/count"),
  handleBotRequest: (id: number, outcome: "called" | "dismissed" | "open") =>
    request<{ ok: true }>("POST", `/api/bot-requests/${id}/handle`, { outcome }),
  kioskDevices: () => request<KioskDevice[]>("GET", "/api/kiosk-devices"),
  revokeKioskDevice: (id: number) => request<{ ok: true }>("DELETE", `/api/kiosk-devices/${id}`),
  kioskState: () => request<KioskState>("GET", "/api/kiosk/state"),
  kioskPair: (body: { login: string; password: string; siteId: string; name: string }) =>
    request<{ ok: true }>("POST", "/api/kiosk/pair", body),
  kioskUnpair: (login: string, password: string) => request<{ ok: true }>("POST", "/api/kiosk/unpair", { login, password }),
  kioskSubmit: (answers: Answers) => request<{ ok: true }>("POST", "/api/kiosk/submissions", { answers }),
  appointments: (site: string, from: string, to: string, staffId?: number, signal?: AbortSignal) =>
    request<Appointment[]>("GET", `/api/appointments?${qs({ site, from, to, ...(staffId ? { staffId } : {}) })}`, undefined, signal),
  schedules: (site: string, from: string, to: string, signal?: AbortSignal) =>
    request<ScheduleBlock[]>("GET", `/api/schedules?${qs({ site, from, to })}`, undefined, signal),
  createAppointment: (body: {
    siteId: string;
    staffId: number;
    patientId?: number | null;
    serviceId?: number | null;
    title?: string | null;
    startsAt: string;
    endsAt?: string;
    notes?: string | null;
    /** "Podwójna wizyta": book it even though the person has another visit then. */
    allowOverlap?: boolean;
    /** "note": a note in the calendar with no patient; its text goes in `notes`. "block": "Blokada". */
    kind?: "visit" | "note" | "block";
    /** A note only: the patient it is about; it then shows on their card. */
    notePatientId?: number | null;
    /** "Bez SMS": no SMS reminder for this visit. */
    noSms?: boolean;
  }) => request<{ id: number; endsAt: string; warnings: string[] }>("POST", "/api/appointments", body),
  /** "Usuń notatkę" / "Usuń blokadę": gone from the calendar, not to "Kosz". */
  deleteNote: (id: number) => request<{ ok: true }>("DELETE", `/api/appointments/${id}`),
  /** "Usuń wizytę": to "Kosz", from where anyone can bring it back. */
  deleteAppointment: (id: number) => request<{ ok: true }>("DELETE", `/api/appointments/${id}`),
  trash: (site: string) => request<TrashedAppointment[]>("GET", `/api/appointments/trash?site=${encodeURIComponent(site)}`),
  restoreAppointment: (id: number, allowOverlap = false) =>
    request<{ ok: true; status: AppointmentStatus }>("POST", `/api/appointments/${id}/restore`, allowOverlap ? { allowOverlap: true } : {}),
  updateAppointment: (
    id: number,
    body: Partial<{
      staffId: number;
      siteId: string;
      startsAt: string;
      endsAt: string;
      status: AppointmentStatus;
      notes: string | null;
      /** "Zamień pacjenta": the same slot for someone else (not for a closed visit). */
      patientId: number;
      /** Ask the server to text the patient the new time (after a confirmed move). */
      notifyPatient: boolean;
      /** Move it onto another visit of the same person, as a double visit. */
      allowOverlap: boolean;
      /** "Bez SMS": switch the SMS reminder for this visit off (true) or back on (false). */
      noSms: boolean;
      /** A note only: the patient it is about, or null to take them off. */
      notePatientId: number | null;
    }>,
  ) => request<{ ok: true; endsAt: string; siteId: string; warnings: string[]; sms?: string }>("PATCH", `/api/appointments/${id}`, body),
  checkout: (id: number) =>
    request<{ items: CheckoutItem[]; payments: { method: string; amount: number }[] }>("GET", `/api/appointments/${id}/checkout`),
  saveCheckout: (id: number, items: { serviceId: number | null; price: number }[], payments: CheckoutPayment[]) =>
    request<{ ok: true; total: number }>("PUT", `/api/appointments/${id}/checkout`, { items, payments }),
  financial: (r: StatsRange) => request<FinancialReport>("GET", `/api/stats/financial?${qs({ ...r })}`),
  serviceStats: (r: StatsRange) => request<ServiceStat[]>("GET", `/api/stats/services?${qs({ ...r })}`),
  returning: (r: StatsRange) => request<ReturningStat[]>("GET", `/api/stats/returning?${qs({ ...r })}`),
  worktime: (r: StatsRange) => request<WorktimeStat[]>("GET", `/api/stats/worktime?${qs({ ...r })}`),
  cash: (r: StatsRange) => request<CashReport>("GET", `/api/cash?${qs({ ...r })}`),
  originStats: (r: StatsRange) => request<OriginStat[]>("GET", `/api/stats/origins?${qs({ ...r })}`),
  origins: () => request<{ origin: string; patients: number }[]>("GET", "/api/origins"),
  setOrigin: (patientId: number, origin: string | null) =>
    request<{ ok: true; origin: string | null }>("PUT", `/api/patients/${patientId}/origin`, { origin }),
  commissionStats: (r: StatsRange) => request<CommissionStat[]>("GET", `/api/stats/commissions?${qs({ ...r })}`),
  commissionRates: () => request<{ staffId: number; rate: number }[]>("GET", "/api/commissions"),
  setCommission: (staffId: number, rate: number) => request<{ ok: true; rate: number }>("PUT", `/api/commissions/${staffId}`, { rate }),
  addCash: (body: { siteId: string; kind: CashKind; amount: number; note?: string | null }) =>
    request<{ id: number }>("POST", "/api/cash", body),
  smsReminders: () => request<SmsRemindersOverview>("GET", "/api/sms-reminders"),
  smsReminderCount: () => request<{ open: number; attention: number; inbox: number }>("GET", "/api/sms-reminders/count"),
  saveSmsReminderSettings: (body: SmsReminderSettings) => request<SmsReminderSettings>("PUT", "/api/sms-reminders/settings", body),
  sendPatientSms: (patientId: number, text: string, siteId?: string) =>
    request<{ ok: true; phone: string; sending?: true }>("POST", `/api/patients/${patientId}/sms`, siteId ? { text, siteId } : { text }),
  smsLog: (patientId?: number) => request<SmsLogEntry[]>("GET", patientId ? `/api/sms-log?patient=${patientId}` : "/api/sms-log"),
  saveSmsTexts: (texts: Partial<Record<SmsTextKey, string | null>>) => request<{ ok: true }>("PUT", "/api/sms-texts", { texts }),
  smsReminderDone: (id: number) => request<{ ok: true }>("POST", `/api/sms-reminders/${id}/done`),
  smsOutboxDone: (id: number) => request<{ ok: true }>("POST", `/api/sms-outbox/${id}/done`),
  smsInboxDone: (id: number) => request<{ ok: true }>("POST", `/api/sms-inbox/${id}/done`),
  saveMedical: (patientId: number, body: Partial<MedicalInfo>) =>
    request<{ ok: true }>("PUT", `/api/patients/${patientId}/medical`, body),
  saveAttention: (patientId: number, codes: string[], note: string | null) =>
    request<{ ok: true }>("PUT", `/api/patients/${patientId}/attention`, { codes, note }),
  saveTreatment: (id: number, text: string | null) =>
    request<{ ok: true }>("PUT", `/api/appointments/${id}/treatment`, { text }),
  treatmentPlans: (patientId: number) => request<TreatmentPlan[]>("GET", `/api/patients/${patientId}/treatment-plans`),
  /** One plan to print for the patient, with who they are and the dental chart; the server logs it as a printout. */
  treatmentPlanPrint: (planId: number) =>
    request<{ plan: TreatmentPlan; patient: PlanPrintPatient; dentalEntries: DentalEntry[] }>("GET", `/api/treatment-plans/${planId}/print`),
  treatmentPlan: (id: number) => request<TreatmentPlan>("GET", `/api/treatment-plans/${id}`),
  /** One tab of "Plany leczenia", with how many active plans stand where (the numbers on the tabs). */
  treatmentPlanList: (state: PlanListState, days?: number) =>
    request<{ rows: TreatmentPlanRow[]; counts: Partial<Record<PlanListState, number>> }>(
      "GET",
      `/api/treatment-plans?${qs({ state, days, counts: "true" })}`,
    ),
  createTreatmentPlan: (patientId: number, body: { title: string; staffId?: number | null; notes?: string | null; stages?: PlanStageInput[] }) =>
    request<{ id: number }>("POST", `/api/patients/${patientId}/treatment-plans`, body),
  updateTreatmentPlan: (id: number, body: { title?: string; staffId?: number | null; notes?: string | null; status?: PlanStatus; statusNote?: string | null }) =>
    request<{ ok: true }>("PATCH", `/api/treatment-plans/${id}`, body),
  deleteTreatmentPlan: (id: number) => request<{ ok: true }>("DELETE", `/api/treatment-plans/${id}`),
  addPlanStage: (planId: number, body: PlanStageInput) => request<{ id: number }>("POST", `/api/treatment-plans/${planId}/stages`, body),
  updatePlanStage: (id: number, body: { name?: string; breakDays?: number; breakStartedOn?: string | null; done?: boolean; move?: "up" | "down" }) =>
    request<{ ok: true }>("PATCH", `/api/treatment-plan-stages/${id}`, body),
  deletePlanStage: (id: number) => request<{ ok: true }>("DELETE", `/api/treatment-plan-stages/${id}`),
  addPlanItem: (stageId: number, body: PlanItemInput) => request<{ id: number }>("POST", `/api/treatment-plan-stages/${stageId}/items`, body),
  updatePlanItem: (
    id: number,
    body: { name?: string; teeth?: string[]; notes?: string | null; done?: boolean; appointmentId?: number | null; move?: "up" | "down" },
  ) => request<{ ok: true }>("PATCH", `/api/treatment-plan-items/${id}`, body),
  deletePlanItem: (id: number) => request<{ ok: true }>("DELETE", `/api/treatment-plan-items/${id}`),
  addPlanContact: (planId: number, body: { channel: ContactChannel; outcome: ContactOutcome; note?: string | null; nextContactOn?: string | null }) =>
    request<{ id: number }>("POST", `/api/treatment-plans/${planId}/contacts`, body),
  planReminder: (planId: number) =>
    request<{ text: string; phone: string | null; smsConsent: boolean; canSend: boolean }>("GET", `/api/treatment-plans/${planId}/reminder`),
  sendPlanReminder: (planId: number, text: string, nextContactOn?: string | null) =>
    request<{ ok: true; phone: string; sending?: true }>("POST", `/api/treatment-plans/${planId}/reminder`, { text, nextContactOn }),
};

export { STATUS_LABEL } from "@opus-magnum/dentaplus-ui/components/status";

/** The server refused because the person already has a visit then: the UI can offer a double visit. */
export const isOverlap = (err: unknown): boolean => err instanceof ApiError && err.code === "overlap";
