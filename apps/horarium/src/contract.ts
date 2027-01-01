// What the server sends and the browser reads, declared once. Types only: the browser must not import server code.

interface ServiceBase {
  id: number;
  category: string;
  name: string;
  description: string | null;
  durationMinutes: number;
  sortOrder: number;
  active: boolean;
}

/**
 * On the price list, or a treatment stage ("Etapy leczenia"): booked in the calendar, never charged, never on
 * the website. The type rules out a stage with a price.
 */
export type Service = ServiceBase &
  (
    | { priced: true; priceMin: number | null; priceMax: number | null; priceNote: string | null; showOnline: boolean }
    | { priced: false; priceMin: null; priceMax: null; priceNote: null; showOnline: false }
  );

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;
export type ServiceInput = DistributiveOmit<Service, "id">;
/** A PATCH names only what changes, so nothing ties its fields together; the server checks the result. */
export type ServicePatch = Partial<Omit<ServiceBase, "id">> & {
  priced?: boolean;
  priceMin?: number | null;
  priceMax?: number | null;
  priceNote?: string | null;
  showOnline?: boolean;
};
