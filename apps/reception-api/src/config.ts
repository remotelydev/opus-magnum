import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export interface DayHours {
  open: string;
  close: string;
}

export type WeekHours = {
  monday: DayHours | null;
  tuesday: DayHours | null;
  wednesday: DayHours | null;
  thursday: DayHours | null;
  friday: DayHours | null;
  saturday: DayHours | null;
  sunday: DayHours | null;
};

export interface LocationConfig {
  id: string;
  name: string;
  address: string;
  parking: string;
  phone: string;
  email: string;
  hours: WeekHours;
  closedDates?: string[];
  /** Who the voice notice names as the data controller, e.g. the company running the clinic. */
  dataController?: string;
  /** Where the full RODO clause is, as the bot says it aloud ("dentaplus kropka pl ukośnik rodo" when unset). */
  privacySpoken?: string;
  services: string[];
}

export interface ServerConfig {
  host: string;
  port: number;
}

export interface PrismicConfig {
  api: string;
  cennikUid: string;
  lang: string;
}

export interface AppConfig {
  server: ServerConfig;
  brand: string;
  timezone: string;
  ringCount: number;
  /** The shared cennik; left out (e.g. the demo clinic), /pricelist answers 404. */
  prismic?: PrismicConfig;
  locations: LocationConfig[];
}

function loadJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function loadConfig(): AppConfig {
  const path = process.env.CONFIG_PATH
    ? process.env.CONFIG_PATH
    : join(root, "config/default.json");
  return loadJson(path) as AppConfig;
}

export function findLocation(
  config: AppConfig,
  id: string,
): LocationConfig | undefined {
  return config.locations.find((location) => location.id === id);
}
