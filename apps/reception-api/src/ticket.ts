// A request from the voice agent, checked before it goes to Horarium: fixed fields only, never a transcript,
// symptoms or a free-text reason. Reception sees it on Horarium's "Od bota" list; a booking at a free time
// the caller agreed to also holds that time in the calendar as a visit "do potwierdzenia".
import { findLocation, type AppConfig } from "./config.js";

export const TICKET_CATEGORIES = ["book", "callback", "other"] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];

/** wizyta: an ordinary visit; higienizacja: hygiene; specjalistyczna: a visit in a doctor's field (implants, ...). */
export const VISIT_KINDS = ["wizyta", "higienizacja", "specjalistyczna"] as const;
export type VisitKind = (typeof VISIT_KINDS)[number];

export const SLOT_MAX_LENGTH = 80;
export const NAME_MAX_LENGTH = 80;

export interface BookingTicket {
  locationId: string;
  name: string;
  phone: string;
  category: TicketCategory;
  /** What the caller asked for or picked, as the agent says it: "wtorek 08.12 10:30, Anna Nowak", "wtorek rano". */
  slot: string;
  urgent: boolean;
  returning: boolean | null;
  /** The free time the caller agreed to, exactly as the availability tool gave it (start and person). */
  start?: string;
  staffId?: number;
  kind?: VisitKind;
}

export interface TicketInput {
  locationId?: string;
  name?: string;
  phone?: string;
  category?: string;
  slot?: string;
  urgent?: boolean;
  returning?: boolean | null;
  start?: string;
  staffId?: number;
  kind?: string;
}

function oneLine(value: string, max: number, error: string): string {
  const text = value.replace(/\s+/g, " ").trim();
  if (!text || text.length > max) {
    throw new Error(error);
  }
  return text;
}

function isCategory(value: string): value is TicketCategory {
  return (TICKET_CATEGORIES as readonly string[]).includes(value);
}

export function buildTicket(config: AppConfig, input: TicketInput): BookingTicket {
  const location = findLocation(config, input.locationId ?? "");
  if (!location) {
    throw new Error("unknown_location");
  }
  const category = input.category ?? "book";
  if (!isCategory(category)) {
    throw new Error("invalid_category");
  }
  const phone = (input.phone ?? "").replace(/[\s-]/g, "");
  if (!/^\+?\d{9,15}$/.test(phone)) {
    throw new Error("invalid_phone");
  }
  const ticket: BookingTicket = {
    locationId: location.id,
    name: oneLine(input.name ?? "", NAME_MAX_LENGTH, "invalid_name"),
    phone,
    category,
    slot: oneLine(input.slot ?? "", SLOT_MAX_LENGTH, "invalid_slot"),
    urgent: input.urgent === true,
    returning: input.returning ?? null,
  };
  // A time is only taken over when the agent passes both, as the availability tool returned them.
  if (category === "book" && input.start && Number.isInteger(input.staffId) && !Number.isNaN(Date.parse(input.start))) {
    ticket.start = new Date(input.start).toISOString();
    ticket.staffId = input.staffId;
    ticket.kind = (VISIT_KINDS as readonly string[]).includes(input.kind ?? "") ? (input.kind as VisitKind) : "wizyta";
  }
  return ticket;
}
