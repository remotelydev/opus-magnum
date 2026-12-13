// The staff app's addresses (see lib/routes.ts for what each one holds). /rejestracja, the patient form on
// the clinic iPad, is not here: main.tsx starts it on its own, with no staff screens around it.
import { createRootRoute, createRoute, createRouter, redirect } from "@tanstack/react-router";
import {
  AccountsRoute,
  BotRoute,
  CalendarPage,
  FeedbackRoute,
  IntakeRoute,
  LoggedOutPage,
  LoginPage,
  NotFoundPage,
  OpeningRoute,
  PatientsRoute,
  PlansRoute,
  Root,
  ScheduleRoute,
  ServicesRoute,
  SmsRoute,
  StaffRoute,
  StatsRoute,
  TrashRoute,
  Workspace,
} from "./App.tsx";
import { parseCalendarSearch } from "./lib/routes.ts";

const rootRoute = createRootRoute({ component: Root });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/terminarz", replace: true });
  },
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/logowanie",
  validateSearch: (raw: Record<string, unknown>): { powrot?: string } =>
    typeof raw.powrot === "string" ? { powrot: raw.powrot } : {},
  component: LoginPage,
});

const loggedOutRoute = createRoute({ getParentRoute: () => rootRoute, path: "/wylogowano", component: LoggedOutPage });

/** Everything behind the login: the menu around the screens. */
const appRoute = createRoute({ getParentRoute: () => rootRoute, id: "app", component: Workspace });

const page = (path: string, component: () => React.ReactNode) =>
  createRoute({ getParentRoute: () => appRoute, path, component });

const calendarRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/terminarz",
  validateSearch: parseCalendarSearch,
  component: CalendarPage,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  loginRoute,
  loggedOutRoute,
  appRoute.addChildren([
    calendarRoute,
    // One route each for the list and its cards (/pacjenci, /pacjenci/123, /pacjenci/123/plan): the list keeps its
    // search and scroll while a card is open. The same for the reports and the work schedule.
    page("/pacjenci/$", PatientsRoute),
    page("/plany", PlansRoute),
    page("/od-bota", BotRoute),
    page("/rejestracje", IntakeRoute),
    page("/sms", SmsRoute),
    page("/kosz", TrashRoute),
    page("/pomysly", FeedbackRoute),
    page("/statystyki/$", StatsRoute),
    page("/ustawienia/grafik/$", ScheduleRoute),
    page("/ustawienia/pracownicy", StaffRoute),
    page("/ustawienia/godziny", OpeningRoute),
    page("/ustawienia/uslugi", ServicesRoute),
    page("/ustawienia/konta", AccountsRoute),
    // Any other address: "Nie ma takiej strony", inside the app's menu.
    page("$", NotFoundPage),
  ]),
]);

export function createAppRouter() {
  return createRouter({ routeTree, defaultPreload: false, trailingSlash: "never" });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
