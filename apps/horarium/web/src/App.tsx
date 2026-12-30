import { SEGMENTED, segment } from "@opus-magnum/dentaplus-ui/components/segmented";
import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { ChevronLeftIcon, ChevronRightIcon } from "@heroicons/react/20/solid";
import { UserGroupIcon } from "@heroicons/react/24/outline";
import { Outlet, useLocation, useNavigate, useParams, useRouter, type HistoryState } from "@tanstack/react-router";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePresence } from "./lib/presence.ts";
import { useRequestsChanged } from "./lib/visit-changes.ts";
import { DayStaffPanel } from "./components/DayStaffPanel.tsx";
import { DayView } from "./components/DayView.tsx";
import { WeekView } from "./components/WeekView.tsx";
import { TrashPage } from "./components/TrashPage.tsx";
import { FeedbackPage } from "./components/FeedbackPage.tsx";
import { IntakePage } from "./components/IntakePage.tsx";
import { BotRequestsPage } from "./components/BotRequestsPage.tsx";
import { PatientsPage } from "./components/PatientsPage.tsx";
import { CalendarLegend } from "./components/CalendarLegend.tsx";
import { PatientSearch } from "./components/PatientSearch.tsx";
import { CallerCorner, useLiveCalls } from "./components/CallerCorner.tsx";
import { TreatmentPlansPage } from "./components/TreatmentPlansPage.tsx";
import { OpeningHoursPage } from "./components/OpeningHoursPage.tsx";
import { SchedulePage } from "./components/SchedulePage.tsx";
import { ServicesPage } from "./components/ServicesPage.tsx";
import { SmsRemindersPage } from "./components/SmsRemindersPage.tsx";
import { AccountsPage } from "./components/AccountsPage.tsx";
import { StaffPage } from "./components/StaffPage.tsx";
import { StatisticsPage } from "./components/StatisticsPage.tsx";
import { ChangePassword, Login } from "./components/Login.tsx";
import { SignInFrame } from "./components/SignInFrame.tsx";
import { MissingPage } from "./components/MissingPage.tsx";
import { BottomNav, Sidebar } from "./components/Sidebar.tsx";
import {
  api,
  canBook,
  closesVisitsOf,
  seesHiddenReports,
  SESSION_EXPIRED_EVENT,
  worksAtDesk,
  type Appointment,
  type Service,
  type Site,
  type Staff,
  type User,
} from "./lib/api.ts";
import { AUTO, only, readChoice, saveChoice, selectedIds, showAll, workHours, workingIds, type ColumnChoice } from "./lib/columns.ts";
import {
  calendarHref,
  canOpen,
  LOGGED_OUT_PATH,
  LOGIN_PATH,
  loginHref,
  parseCalendarSearch,
  parsePatientPath,
  parseSchedulePath,
  parseStatsPath,
  patientPath,
  safeReturn,
  statsPath,
  VIEW_PATH,
  VIEW_TITLE,
  viewOf,
  type CalendarSearch,
  type View,
} from "./lib/routes.ts";
import { readCompact, saveCompact } from "./lib/compact.ts";
import { readCollapsed, saveCollapsed } from "./lib/sidebar.ts";
import { ALL_SITES, calendarColumns, siteColor } from "./lib/sites.ts";
import { addDays, formatDay, toClinicTime, todayInClinic } from "./lib/time.ts";
import { poll } from "./lib/poll.ts";
import { useDayData } from "./lib/useDayData.ts";
import { usePageTitle } from "./lib/usePageTitle.ts";
import { useWeekData } from "./lib/useWeekData.ts";
import { formatWeek, mondayOf, readMode, saveMode, type CalendarMode } from "./lib/week.ts";
import { useMediaQuery } from "./lib/useMediaQuery.ts";
import { refreshPush } from "./lib/push.ts";
import { PushDialog } from "./components/PushDialog.tsx";
import { backLabel, captureScrolls, forgetReturn, useRemembered } from "./lib/view-memory.ts";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The section a patient card was opened from: "Powróć" goes back there (the browser's back). */
    from?: View;
    /** Set when a screen is opened afresh (the menu, a jump to a visit): it starts over instead of staying as it was. */
    nav?: number;
  }
}

const SITE_KEY = "horarium.site";
/** Whether the day-and-staff panel is shown beside the calendar on wide screens. */
const DAY_PANEL_KEY = "horarium.dayPanel";

/** Below this width the day-and-staff panel starts hidden, so the doctors' columns get the room. */
const ROOMY_SCREEN_PX = 1600;

function readPanelPinned(): boolean {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(DAY_PANEL_KEY);
  } catch {
    /* storage blocked */
  }
  if (saved === "hidden") return false;
  if (saved === "shown") return true;
  return typeof window === "undefined" || window.innerWidth >= ROOMY_SCREEN_PX;
}

function readSite(): string | null {
  try {
    return localStorage.getItem(SITE_KEY);
  } catch {
    return null;
  }
}

/**
 * Moving to another address. A new step for "back" by default; `replace` swaps the current one (a day
 * forward, a filter) and keeps what was noted on it, such as where a patient card was opened from.
 */
function useGo() {
  const navigate = useNavigate();
  return useCallback(
    (href: string, options: { replace?: boolean; state?: HistoryState } = {}) =>
      navigate({
        href,
        replace: options.replace,
        state: options.replace ? (prev: HistoryState) => ({ ...prev, ...options.state }) : (options.state ?? {}),
      } as Parameters<typeof navigate>[0]),
    [navigate],
  );
}

// ---- Logging in and out --------------------------------------------------------------------------------

interface Auth {
  user: User | null;
  setUser: (user: User | null) => void;
  /** The last session ended by itself (not by "Wyloguj"): the login page says so. */
  expired: boolean;
  logout: () => Promise<void>;
}

const AuthContext = createContext<Auth | null>(null);
const useAuth = () => useContext(AuthContext)!;

/**
 * The whole app: who is logged in, and the way to the login page for anyone who is not. An address
 * opened without a session comes back once logged in (/logowanie?powrot=/pacjenci/123).
 */
export function Root() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [expired, setExpired] = useState(false);
  const location = useLocation();
  const go = useGo();
  const { pathname, href } = location;
  const publicPage = pathname === LOGIN_PATH || pathname === LOGGED_OUT_PATH;
  const back = (location.search as { powrot?: unknown }).powrot;

  useEffect(() => {
    api
      .me()
      .then(setUser)
      .catch(() => setUser(null));
  }, []);

  // A call answered "log in" while working: the session ran out. Nothing of the patient's stays on screen.
  const userRef = useRef(user);
  userRef.current = user;
  useEffect(() => {
    const onExpired = () => {
      if (!userRef.current) return;
      forgetReturn();
      setExpired(true);
      setUser(null);
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, []);

  useEffect(() => {
    if (user === undefined) return;
    if (!user && !publicPage) void go(loginHref(href), { replace: true });
    else if (user && pathname === LOGIN_PATH) void go(safeReturn(back), { replace: true });
  }, [user, publicPage, pathname, href, back, go]);

  const logout = useCallback(async () => {
    await api.logout().catch(() => {});
    forgetReturn();
    // To the "Wylogowano" page first, in place of the screen that was open: "back" does not bring it again.
    await go(LOGGED_OUT_PATH, { replace: true, state: { from: undefined, nav: undefined } });
    setExpired(false);
    setUser(null);
  }, [go]);

  const auth = useMemo<Auth>(
    () => ({
      user: user ?? null,
      setUser: (next) => {
        if (next) setExpired(false);
        setUser(next);
      },
      expired,
      logout,
    }),
    [user, expired, logout],
  );

  if (user === undefined) return <div className="p-6 text-sm text-muted-foreground">Ładowanie…</div>;
  if (!publicPage && !user) return null;
  if (!publicPage && user?.mustChangePassword) {
    return <ChangePassword user={user} onChanged={setUser} onLogout={logout} />;
  }
  return (
    <AuthContext.Provider value={auth}>
      <Outlet />
    </AuthContext.Provider>
  );
}

export function LoginPage() {
  const { setUser, expired } = useAuth();
  usePageTitle("Logowanie");
  return (
    <Login
      notice={expired ? "Sesja wygasła. Po zalogowaniu Horarium wróci do ostatniego ekranu." : undefined}
      onLogin={setUser}
    />
  );
}

export function LoggedOutPage() {
  const go = useGo();
  usePageTitle("Wylogowano");
  return (
    <SignInFrame>
      <div className="space-y-2" data-testid="logged-out">
        <h2 className="text-base font-semibold">Wylogowano</h2>
        <p className="text-sm text-muted-foreground">
          Sesja jest zamknięta. Dane pacjentów nie są już widoczne na tym komputerze, także po cofnięciu w przeglądarce.
        </p>
      </div>
      <Button type="button" className="w-full" onClick={() => go(LOGIN_PATH)}>
        Zaloguj się ponownie
      </Button>
    </SignInFrame>
  );
}

// ---- The staff app around every screen ------------------------------------------------------------------

interface WorkspaceData {
  user: User;
  sites: Site[];
  staff: Staff[];
  services: Service[];
  /** The clinic chosen in the calendar (or ALL_SITES), remembered per browser. */
  site: string;
  chooseSite: (id: string) => void;
  openVisit: (siteId: string, day: string, appointmentId: number) => void;
  /** `visit`: the visit open beside it; it is already in the calendar's address, so "back" opens it again. */
  openPatientCard: (patientId: number, opts?: { planTab?: boolean; visit?: number | null }) => void;
  openView: (view: View) => void;
  refreshBotCount: () => void;
  refreshSmsCount: () => void;
  refreshFeedbackCount: () => void;
}

const WorkspaceContext = createContext<WorkspaceData | null>(null);
const useWorkspace = () => useContext(WorkspaceContext)!;

export function Workspace() {
  const { user, logout } = useAuth();
  // While the app moves to the login page, the screen that was open can be drawn once more: not without a user.
  return user ? <LoggedIn user={user} logout={logout} /> : null;
}

function LoggedIn({ user, logout }: { user: User; logout: () => Promise<void> }) {
  const go = useGo();
  const pathname = useLocation({ select: (l) => l.pathname });
  const view = viewOf(pathname);
  const [sites, setSites] = useState<Site[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [site, setSite] = useState<string>(readSite() ?? "turek");
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pushOpen, setPushOpen] = useState(false);
  const openPush = useCallback(() => {
    setMenuOpen(false);
    setPushOpen(true);
  }, []);
  // A device with notifications on tells the server again at each start: they reach whoever is logged in here.
  useEffect(() => {
    refreshPush().catch(() => {});
  }, []);
  const menu = usePresence(menuOpen);
  // Unhandled calls from the reception bot (the number on "Od bota") and SMS reminders to deal with (the
  // number on "Przypomnienia SMS"): checked at once when the server says so, every half minute (every 5 minutes
  // in a hidden tab) and whenever the tab comes back into view.
  const [botCount, setBotCount] = useState(0);
  const [smsCount, setSmsCount] = useState(0);
  // Posts on "Pomysły i uwagi" nobody has answered yet (for admins, who answer them) plus new replies under
  // the posts this login takes part in (for everyone): one number on the item.
  const [feedbackCount, setFeedbackCount] = useState(0);
  // A green "NEW" on the item until this login first opens the page (remembered on the server, per login).
  const [feedbackNew, setFeedbackNew] = useState(false);
  const desk = worksAtDesk(user.role);
  // "Kto dzwoni": who is calling reception right now, for reception only. Every role hears of changed visits.
  const live = useLiveCalls(user.role === "reception");
  const refreshBotCount = useCallback(() => {
    if (desk) return api.botRequestCount().then((c) => setBotCount(c.open)).catch(() => {});
  }, [desk]);
  const refreshSmsCount = useCallback(() => {
    if (desk) return api.smsReminderCount().then((c) => setSmsCount(c.open)).catch(() => {});
  }, [desk]);
  useRequestsChanged(
    useCallback(() => Promise.all([refreshBotCount(), refreshSmsCount()]), [refreshBotCount, refreshSmsCount]),
    desk,
  );
  const isAdmin = user.role === "admin";
  const refreshFeedbackCount = useCallback(() => {
    api
      .feedbackCount()
      .then((c) => {
        setFeedbackCount((isAdmin ? c.new : 0) + c.replies);
        setFeedbackNew(!c.seen);
      })
      .catch(() => {});
  }, [isAdmin]);
  useEffect(() => {
    const refresh = () => {
      void refreshBotCount();
      void refreshSmsCount();
    };
    refresh();
    if (!desk) return;
    return poll(refresh, 30_000);
  }, [desk, view, refreshBotCount, refreshSmsCount]);
  // Posts and replies are rare, so this count is asked for less often than the two above.
  useEffect(() => {
    refreshFeedbackCount();
    if (!desk) return;
    return poll(refreshFeedbackCount, 5 * 60_000);
  }, [desk, view, refreshFeedbackCount]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  useEffect(() => {
    // Reference data for the calendar, patients and the SMS page (clinic name and phone in the texts); reloaded on return so settings changes show up.
    if (view !== "calendar" && view !== "patients" && view !== "intake" && view !== "bot" && view !== "stats" && view !== "sms") return;
    Promise.all([api.sites(), api.staff(), api.services()])
      .then(([si, st, se]) => {
        setSites(si);
        setStaff(st);
        setServices(se);
      })
      .catch((e: Error) => setError(e.message));
  }, [view]);

  const toggleCollapsed = () => {
    setCollapsed((was) => {
      saveCollapsed(!was);
      return !was;
    });
  };

  const chooseSite = useCallback((id: string) => {
    setSite(id);
    try {
      localStorage.setItem(SITE_KEY, id);
    } catch {
      /* private mode: remember for this tab only */
    }
  }, []);

  const data: WorkspaceData = {
    user,
    sites,
    staff,
    services,
    site,
    chooseSite,
    openVisit: (siteId, day, appointmentId) => {
      forgetReturn();
      // Stay on "Wszystkie" when it is on: the visit is there too.
      const target = site === ALL_SITES ? ALL_SITES : siteId;
      if (target !== ALL_SITES) chooseSite(siteId);
      // The visit opens in the day view, where every column of its day is visible.
      void go(calendarHref({ data: day, placowka: target, widok: "dzien", wizyta: appointmentId }), { state: { nav: Date.now() } });
    },
    openPatientCard: (patientId, opts = {}) => {
      // Where the user was: "Powróć" (or the browser's back) brings that view back with its scroll position.
      if (view !== "patients") captureScrolls();
      void go(patientPath(patientId, opts.planTab ? "plan" : "card"), { state: { from: view ?? undefined } });
    },
    openView: (next) => {
      forgetReturn();
      setMenuOpen(false);
      void go(VIEW_PATH[next], { state: { nav: Date.now() } });
    },
    refreshBotCount: () => void refreshBotCount(),
    refreshSmsCount: () => void refreshSmsCount(),
    refreshFeedbackCount,
  };

  return (
    <WorkspaceContext.Provider value={data}>
      <div className="flex h-full bg-background text-foreground">
        {/* Tablets and desktops: the side panel. Phones: a bottom bar and the same panel as a drawer. */}
        <div className="hidden md:flex">
          <Sidebar
            user={user}
            view={view}
            onView={data.openView}
            collapsed={collapsed}
            onToggleCollapsed={toggleCollapsed}
            onLogout={logout}
            onNotifications={openPush}
            botCount={botCount}
            smsCount={smsCount}
            feedbackCount={feedbackCount}
            feedbackNew={feedbackNew}
          />
        </div>
        {menu.mounted && (
          <div
            className="fixed inset-0 z-50 flex md:hidden"
            role="dialog"
            aria-modal="true"
            aria-label="Menu"
            data-closing={menu.closing || undefined}
            inert={menu.closing}
          >
            <div className="drawer-backdrop absolute inset-0 bg-[oklch(0.2_0.03_200/0.45)]" onClick={() => setMenuOpen(false)} />
            <Sidebar
              className="drawer-left relative h-full max-w-[85vw] bg-background shadow-xl"
              user={user}
              view={view}
              onView={data.openView}
              collapsed={false}
              onLogout={logout}
              onNotifications={openPush}
              onClose={() => setMenuOpen(false)}
              botCount={botCount}
              smsCount={smsCount}
              feedbackCount={feedbackCount}
            feedbackNew={feedbackNew}
            />
          </div>
        )}
        {/* From a laptop up the work lies on the page as one sheet; the menu sits on the desk around it. */}
        <main className="flex min-w-0 flex-1 flex-col bg-surface lg:my-2 lg:mr-2 lg:overflow-hidden lg:rounded-xl lg:shadow-sm lg:ring-1 lg:ring-border">
          {error && <p className="px-4 py-2 text-sm text-destructive">{error}</p>}
          <Outlet />
          <BottomNav view={view} onView={data.openView} onMenu={() => setMenuOpen((o) => !o)} menuOpen={menuOpen} />
        </main>
        <CallerCorner
          calls={live.calls}
          demo={live.demo}
          site={site}
          sites={sites}
          onOpenPatient={(id) => data.openPatientCard(id)}
          onOpenVisit={data.openVisit}
        />
        {pushOpen && <PushDialog onClose={() => setPushOpen(false)} />}
      </div>
    </WorkspaceContext.Provider>
  );
}

/** A section of the menu: its title in the browser tab, and "Brak dostępu" for a role that does not see it. */
function Section({ view, title = VIEW_TITLE[view], children }: { view: View; title?: string | null; children: ReactNode }) {
  const { user, openView } = useWorkspace();
  const allowed = canOpen(view, user);
  usePageTitle(allowed ? title : "Brak dostępu");
  if (!allowed) {
    return (
      <MissingPage
        code="403"
        title="Brak dostępu"
        text={`„${VIEW_TITLE[view]}” nie jest dostępne dla Twojego konta. Jeśli powinno być, poproś administratora o zmianę roli.`}
        action="Do terminarza"
        onAction={() => openView("calendar")}
      />
    );
  }
  return <>{children}</>;
}

export function NotFoundPage() {
  const { openView } = useWorkspace();
  const pathname = useLocation({ select: (l) => l.pathname });
  usePageTitle("Nie ma takiej strony");
  return (
    <MissingPage
      code="404"
      title="Nie ma takiej strony"
      text={
        <>
          Adres <span className="font-mono text-foreground">{pathname}</span> nie prowadzi do żadnego ekranu Horarium. Mógł
          się zmienić albo zawierać literówkę.
        </>
      }
      action="Do terminarza"
      onAction={() => openView("calendar")}
    >
      <Button variant="outline" onClick={() => openView("patients")}>
        Pacjenci
      </Button>
    </MissingPage>
  );
}

/** The fresh-start mark of the current address (see HistoryState.nav), for a screen's key. */
const useNav = () => useLocation({ select: (l) => l.state.nav ?? 0 });

/** The part of the address after a section's prefix: "123/plan" in /pacjenci/123/plan. */
const useRest = () => useParams({ strict: false, select: (p) => (p as { _splat?: string })._splat });

// ---- Calendar ------------------------------------------------------------------------------------------

export function CalendarPage() {
  const w = useWorkspace();
  const { user, sites, staff, services, openVisit, openPatientCard } = w;
  usePageTitle("Terminarz");
  const go = useGo();
  const rawSearch = useLocation({ select: (l) => l.search });
  const search = useMemo(() => parseCalendarSearch(rawSearch as Record<string, unknown>), [rawSearch]);
  const nav = useNav();
  // Every change goes into the address. A step for "back" only for a change of screen (a day from the
  // week, someone's week, a visit to move); days, filters and the open visit replace the current step.
  const setSearch = (patch: Partial<CalendarSearch>, push = false) =>
    go(calendarHref({ ...search, ...patch }), { replace: !push });

  // The clinic: the one in the address (a link, a refresh), else the one chosen last on this computer.
  const known = (id: string) => id === ALL_SITES || sites.some((s) => s.id === id);
  const site = search.placowka && (!sites.length || known(search.placowka)) ? search.placowka : w.site;
  useEffect(() => {
    if (search.placowka && sites.length && known(search.placowka) && search.placowka !== w.site) w.chooseSite(search.placowka);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.placowka, sites]);
  const all = site === ALL_SITES;
  const date = search.data ?? todayInClinic();
  // "Dzień": everyone at the site. "Tydzień": one person's seven days at the site (both clinics with "Wszystkie").
  // "Kompaktowy" (a toggle beside the clinics): the day with narrow columns that all fit a phone's screen.
  const compact = search.widok ? search.widok === "kompakt" : readCompact();
  const mode: CalendarMode = search.widok && search.widok !== "kompakt" ? (search.widok === "tydzien" ? "week" : "day") : readMode();
  const week = !compact && mode === "week";
  const weekStaff = search.osoba ?? null;
  // The visit whose panel is open: a link from the patient card, the search, or the user's own click.
  const focusVisit = search.wizyta ?? null;

  // Which people get a column: whoever works that day, or the user's own ticks (remembered per site).
  const [picked, setPicked] = useState<{ site: string; choice: ColumnChoice }>(() => ({ site, choice: readChoice(site) }));
  const choice = picked.site === site ? picked.choice : readChoice(site);
  // Wide screens (1024 px and up) dock the day-and-staff panel beside the calendar; narrower ones
  // open it over the calendar from the button in the bar.
  const wide = useMediaQuery("(min-width: 64rem)");
  const roomy = useMediaQuery("(min-width: 80rem)");
  const [panelPinned, setPanelPinned] = useState(readPanelPinned);
  const [panelOpen, setPanelOpen] = useState(false);
  const dayDrawer = usePresence(panelOpen);
  // "Zmień termin" in a visit: the week of its doctor, waiting for the new slot.
  const [moving, setMoving] = useState<Appointment | null>(null);
  const [showCancelled, setShowCancelled] = useRemembered("calendar.showCancelled", true);
  const day = useDayData(site, date, !week);
  const monday = mondayOf(date);

  // Opened afresh (the menu, a jump to a visit) or back in the day view: no visit is waiting to be moved.
  useEffect(() => setMoving(null), [nav]);
  useEffect(() => {
    if (!week) setMoving(null);
  }, [week]);

  useEffect(() => {
    if (wide) setPanelOpen(false);
  }, [wide]);
  useEffect(() => {
    if (!panelOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPanelOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panelOpen]);

  /** The user moving to another day: a visit opened from the patient card stays behind. */
  const goTo = (d: string) => setSearch({ data: d, wizyta: undefined });
  const setDate = goTo;

  const chooseSite = (id: string) => {
    w.chooseSite(id);
    void setSearch({ placowka: id, wizyta: undefined });
  };

  const siteStaff = useMemo(
    () => staff.filter((s) => s.active && (site === ALL_SITES || s.sites.includes(site))),
    [staff, site],
  );

  // Until the new day's schedule arrives, keep the previous day's set so the columns do not jump.
  const lastWorking = useRef<Set<number>>(new Set());
  const working = useMemo(() => {
    if (!day.loaded) return lastWorking.current;
    return (lastWorking.current = workingIds(date, day.schedules, day.appointments));
  }, [day.loaded, day.schedules, day.appointments, date]);
  const hours = useMemo(() => workHours(date, day.schedules), [date, day.schedules]);
  const selected = useMemo(() => selectedIds(siteStaff, choice, working), [siteStaff, choice, working]);
  const columns = useMemo(
    () => calendarColumns(siteStaff.filter((s) => selected.has(s.id))),
    [siteStaff, selected],
  );
  // The week's person: the one chosen, else the user's own card (doctors), else the first ticked column.
  const weekPerson = useMemo(() => {
    const pick = (id: number | null | undefined) => (id ? staff.find((s) => s.id === id && s.active) : undefined);
    return pick(weekStaff) ?? pick(user.staffId) ?? columns[0]?.staff ?? siteStaff[0] ?? null;
  }, [staff, weekStaff, user.staffId, columns, siteStaff]);
  const weekData = useWeekData(site, weekPerson?.id ?? null, monday, week);
  // The person picker: the site's people, plus the week's person when they belong to the other clinic.
  const pickable = weekPerson && !siteStaff.some((s) => s.id === weekPerson.id) ? [...siteStaff, weekPerson] : siteStaff;
  const setWeekStaff = (id: number) => setSearch({ osoba: id, wizyta: undefined });

  const toggleCompact = () => {
    saveCompact(!compact);
    setMoving(null);
    void setSearch({ widok: compact ? "dzien" : "kompakt", wizyta: undefined });
  };
  const chooseMode = (next: CalendarMode) => {
    saveMode(next);
    setMoving(null);
    // Back to the day: narrow columns again when "Kompaktowy" is on.
    void setSearch({ widok: next === "week" ? "tydzien" : readCompact() ? "kompakt" : "dzien", wizyta: undefined });
  };
  const startReschedule = (a: Appointment) => {
    setMoving(a);
    // Not remembered: the next visit to the calendar opens the view reception chose themselves.
    void setSearch({ osoba: a.staffId, data: toClinicTime(a.startsAt).date, widok: "tydzien", wizyta: undefined }, true);
  };
  const openDay = (d: string) => {
    saveMode("day");
    setMoving(null);
    void setSearch({ data: d, widok: "dzien", wizyta: undefined }, true);
  };
  const selectVisit = (id: number | null) => setSearch({ wizyta: id ?? undefined });
  // "Dziś" (asked for by reception): today's day with the columns of everyone on today's schedule,
  // whatever view or ticks were on before. Only while a visit is being moved does it stay in the week,
  // so the new slot can still be picked.
  const openToday = () => {
    if (week && moving) return setDate(todayInClinic());
    saveMode("day");
    changeChoice(AUTO);
    void setSearch({ data: todayInClinic(), widok: compact ? "kompakt" : "dzien", wizyta: undefined });
  };

  // Notes in the calendar are not visits: they do not count.
  const liveVisits = day.appointments.filter((a) => a.status !== "cancelled" && (a.kind ?? "visit") === "visit");
  const visitCount = liveVisits.filter((a) => selected.has(a.staffId)).length;
  const hiddenVisits = liveVisits.length - visitCount;

  const changeChoice = (next: ColumnChoice) => {
    setPicked({ site, choice: next });
    saveChoice(site, next);
  };
  // "tylko" (the column header or the panel) and the way back to what was shown before.
  const showOnly = (id: number) => changeChoice(only(choice, selected, id));
  const backFromOnly = selected.size === 1 ? showAll(choice) : null;
  const openWeekOf = (id: number) => {
    saveMode("week");
    setMoving(null);
    void setSearch({ osoba: id, widok: "tydzien", wizyta: undefined }, true);
  };
  const togglePanel = () => {
    if (!wide) return setPanelOpen((open) => !open);
    setPanelPinned((was) => {
      try {
        localStorage.setItem(DAY_PANEL_KEY, was ? "hidden" : "shown");
      } catch {
        /* private mode */
      }
      return !was;
    });
  };
  const panelShown = wide ? panelPinned : panelOpen;
  // How many visits, the cancelled ones and the legend: in the header, or in the panel where it has no room.
  const viewOptions = (
    <>
      {week ? (
        <span>{weekData.appointments.filter((a) => a.status !== "cancelled" && (a.kind ?? "visit") === "visit").length} wizyt w tygodniu</span>
      ) : (
      <span>
        {visitCount} wizyt
        {hiddenVisits > 0 && (
          <span className="text-foreground" title="Wizyty osób, które nie są zaznaczone w panelu Pracownicy">
            {" "}
            (+{hiddenVisits} u niezaznaczonych)
          </span>
        )}
      </span>
      )}
      <label className="flex items-center gap-1.5 pointer-coarse:py-1">
        <input type="checkbox" checked={showCancelled} onChange={(e) => setShowCancelled(e.target.checked)} />
        Pokaż odwołane
      </label>
      <CalendarLegend />
    </>
  );
  const panel = (drawer: boolean) => (
    <DayStaffPanel
      date={date}
      onDate={(d) => {
        void goTo(d);
        if (drawer) setPanelOpen(false);
      }}
      staff={siteStaff}
      selected={selected}
      working={working}
      hours={hours}
      auto={choice.mode === "auto"}
      onChoice={changeChoice}
      onOnly={showOnly}
      onClose={drawer ? () => setPanelOpen(false) : undefined}
      extra={roomy ? null : viewOptions}
    />
  );

  return (
    <>
      {dayDrawer.mounted && (
        <div
          className="fixed inset-0 z-40 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Dzień i pracownicy"
          data-closing={dayDrawer.closing || undefined}
          inert={dayDrawer.closing}
        >
          <div className="drawer-backdrop absolute inset-0 bg-[oklch(0.2_0.03_200/0.45)]" onClick={() => setPanelOpen(false)} />
          <div className="drawer-left relative h-full w-80 max-w-full shadow-xl max-sm:w-full">{panel(true)}</div>
        </div>
      )}
      {/* From 640 px two calm rows: the day and the search, then what is shown. The order is set here, so the tab
          order and the phone layout stay as they were. */}
      <header className="flex min-h-14 flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-2.5 sm:px-5">
        <h1 className={`text-xl font-semibold tracking-tight max-sm:text-base sm:max-md:text-lg sm:order-1 ${week ? "" : "first-letter:uppercase"}`}>{week ? formatWeek(monday) : formatDay(date)}</h1>
        <div className="flex items-center gap-2 max-sm:order-last max-sm:w-full max-sm:flex-wrap sm:contents">
          <div className="flex items-center gap-0.5 sm:order-1">
          <Button
            variant="outline"
            size="icon"
            className="pointer-coarse:size-10!"
            aria-label={week ? "Poprzedni tydzień" : "Poprzedni dzień"}
            onClick={() => (week ? setDate(addDays(date, -7)) : goTo(addDays(date, -1)))}
          >
            <ChevronLeftIcon />
          </Button>
          <Button variant="outline" size="sm" className="max-sm:px-2 pointer-coarse:h-10!" onClick={openToday} title="Dzisiejszy dzień i grafik wszystkich pracujących">
            Dziś
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="pointer-coarse:size-10!"
            aria-label={week ? "Następny tydzień" : "Następny dzień"}
            onClick={() => (week ? setDate(addDays(date, 7)) : goTo(addDays(date, 1)))}
          >
            <ChevronRightIcon />
          </Button>
          </div>
          <div className={`${SEGMENTED} flex-nowrap! max-sm:flex-1 sm:order-4`} role="tablist" aria-label="Widok">
            {(["day", "week"] as const).map((m) => (
              <button
                key={m}
                role="tab"
                aria-selected={(week ? "week" : "day") === m}
                onClick={() => chooseMode(m)}
                className={`${segment((week ? "week" : "day") === m)} max-sm:flex-auto max-sm:justify-center`}
              >
                {m === "day" ? "Dzień" : "Tydzień"}
              </button>
            ))}
          </div>
          {week ? (
            <select
              aria-label="Czyj tydzień"
              className="h-8 max-w-64 rounded-md border border-input bg-surface pl-2.5 text-[13px] shadow-xs sm:order-4 max-sm:min-w-40 max-sm:flex-1 pointer-coarse:h-10"
              value={weekPerson?.id ?? ""}
              onChange={(e) => setWeekStaff(Number(e.target.value))}
            >
              {pickable.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          ) : (
          <Button
            // A toggle, not an action: pressed looks like "Kompaktowy", never like a filled main button.
            variant="outline"
            size="sm"
            className={`tabular-nums pointer-coarse:h-10! max-sm:px-2 max-sm:text-xs sm:order-4 ${panelShown ? "border-primary/50 bg-primary-soft text-primary hover:border-primary/50 hover:bg-primary-soft" : ""}`}
            onClick={togglePanel}
            aria-expanded={panelShown}
            title={panelShown ? "Ukryj panel dnia i pracowników" : "Wybierz dzień i pracowników"}
          >
            <UserGroupIcon className="size-4" aria-hidden="true" />
            {/* On a phone or small tablet the icon stands for the word, so the whole row fits. */}
            <span className="max-lg:sr-only">Pracownicy</span> {selected.size}/{siteStaff.length}
          </Button>
          )}
        </div>
        {/* On a phone these give way to the calendar itself (the switches are remembered from a bigger screen). Below
            1280 px they do not fit the second row: the day view has them in the "Pracownicy" panel, the week below. */}
        <div className={`flex items-center gap-3 text-[13px] text-muted-foreground max-sm:hidden sm:order-5 ${week ? "sm:max-xl:order-7 sm:max-xl:basis-full" : "max-xl:hidden"}`}>
          {viewOptions}
        </div>
        <div className={`ml-auto flex items-center gap-2 max-sm:w-full max-sm:flex-wrap sm:order-6 ${week ? "sm:max-lg:ml-0 sm:max-lg:basis-full" : ""}`}>
        <button
          type="button"
          onClick={toggleCompact}
          aria-pressed={compact}
          title="Wąskie kolumny: wszyscy zaznaczeni naraz na ekranie telefonu"
          // Narrow columns are for phones and tablets; on a big screen the switch only shows while it is on, to turn it off.
          className={`flex shrink-0 items-center gap-1.5 rounded-md border h-8 px-2 text-xs max-sm:gap-1 max-sm:px-1.5 pointer-coarse:h-10 ${compact ? "border-primary bg-primary-soft text-primary" : "border-input bg-surface hover:bg-muted xl:hidden"}`}
        >
          <span
            className={`relative inline-block h-3 w-5 rounded-full transition-colors ${compact ? "bg-primary" : "bg-muted-foreground/40"}`}
            aria-hidden="true"
          >
            <span className={`absolute top-0.5 size-2 rounded-full bg-white transition-all ${compact ? "left-2.5" : "left-0.5"}`} />
          </span>
          Kompaktowy
        </button>
        <div
          className={`${SEGMENTED} flex-nowrap! max-sm:flex-1`}
          role="tablist"
          aria-label="Placówka"
        >
          {[...sites, { id: ALL_SITES, name: "Wszystkie" }].map((s) => {
            // Each clinic keeps its colour as a dot, the same as on the calendar; the chosen one is filled with the
            // app's one action colour, like "Dzień" / "Tydzień", so blue and orange only ever mean a clinic.
            const color = s.id === ALL_SITES ? null : siteColor(s.id);
            const on = s.id === site;
            return (
              <button
                key={s.id}
                role="tab"
                aria-selected={on}
                onClick={() => chooseSite(s.id)}
                className={`${segment(on)} max-sm:flex-auto max-sm:justify-center max-sm:px-1.5! sm:max-md:px-2!`}
              >
                {color && <span className={`size-2 rounded-full ${on ? "ring-1 ring-white" : ""}`} style={{ background: color }} aria-hidden="true" />}
                {s.name}
              </button>
            );
          })}
        </div>
        </div>
        <div className="order-3 hidden basis-full sm:block" aria-hidden="true" />
        <PatientSearch sites={sites} onOpenVisit={openVisit} onOpenPatient={(id) => openPatientCard(id)} />
      </header>
      {
      week ? (
        weekPerson ? (
          <WeekView
            key={`${site}-${weekPerson.id}-${monday}-${nav}`}
            person={weekPerson}
            monday={monday}
            site={site}
            sites={sites}
            staff={staff.filter((s) => s.active)}
            services={services}
            appointments={weekData.appointments}
            schedules={weekData.schedules}
            error={weekData.error}
            reload={weekData.reload}
            confirmed={weekData.confirmed}
            canEdit={canBook(user.role)}
            canSeeHistory={user.role === "admin"}
            canDescribe
            closesVisitsOf={closesVisitsOf(user)}
            showCancelled={showCancelled}
            moving={moving}
            initialSelected={focusVisit}
            onSelectedChange={selectVisit}
            onCancelMove={() => setMoving(null)}
            onMoved={() => setMoving(null)}
            onReschedule={startReschedule}
            onOpenDay={openDay}
            onOpenPatient={(id, visit) => openPatientCard(id, { visit })}
            onOpenVisit={openVisit}
          />
        ) : (
          <p className="p-6 text-sm text-muted-foreground">Brak lekarzy przypisanych do tej placówki.</p>
        )
      ) : (
      <div className="flex min-h-0 min-w-0 flex-1">
        {wide && panelPinned && (
          <aside className="w-64 shrink-0 border-r border-border" aria-label="Dzień i pracownicy">
            {panel(false)}
          </aside>
        )}
        <DayView
          key={`${site}-${date}-${nav}`}
          site={site}
          sites={sites}
          initialSelected={focusVisit}
          onSelectedChange={selectVisit}
          onOpenPatient={(id, visit) => openPatientCard(id, { visit })}
          onOpenVisit={openVisit}
          date={date}
          staff={siteStaff}
          columns={columns}
          appointments={day.appointments}
          schedules={day.schedules}
          error={day.error}
          reload={day.reload}
          confirmed={day.confirmed}
          services={services}
          canEdit={canBook(user.role)}
          canSeeHistory={user.role === "admin"}
          canDescribe
          closesVisitsOf={closesVisitsOf(user)}
          showCancelled={showCancelled}
          onReschedule={startReschedule}
          onOnly={showOnly}
          onShowAll={backFromOnly ? () => changeChoice(backFromOnly) : undefined}
          onOpenWeek={openWeekOf}
          compact={compact}
          onShowEveryone={siteStaff.length ? () => changeChoice({ mode: "manual", ids: siteStaff.map((s) => s.id) }) : undefined}
        />
      </div>
      )
      }
    </>
  );
}

// ---- Patients ------------------------------------------------------------------------------------------

export function PatientsRoute() {
  const w = useWorkspace();
  const { user } = w;
  const go = useGo();
  const router = useRouter();
  const address = parsePatientPath(useRest());
  const from = useLocation({ select: (l) => l.state.from });
  const nav = useNav();
  // The card names the patient in the tab itself.
  usePageTitle(address?.kind === "card" ? null : address?.kind === "new" ? "Nowy pacjent" : "Pacjenci");
  if (!address) return <NotFoundPage />;
  const selected = address.kind === "list" ? null : address.kind === "new" ? "new" : address.id;
  return (
    <PatientsPage
      key={nav}
      selected={selected}
      initialTab={address.kind === "card" ? address.tab : "card"}
      onSelect={(next, opts = {}) =>
        go(patientPath(next), opts.replace ? { replace: true } : { state: { from: "patients" } })
      }
      onTab={(tab) => address.kind === "card" && go(patientPath(address.id, tab), { replace: true })}
      // Opened from somewhere in the app: "Powróć" is the browser's back. Opened from a link: the list.
      onBack={from ? () => router.history.back() : () => go(VIEW_PATH.patients)}
      backLabel={backLabel(from ?? "patients")}
      canPlan={user.role !== "reception"}
      myStaffId={user.staffId}
      sites={w.sites}
      services={w.services}
      site={w.site}
      staff={w.staff}
      canEdit={worksAtDesk(user.role)}
      canBook={canBook(user.role)}
      canSeeHistory={user.role === "admin"}
      canSetOrigin={seesHiddenReports(user)}
      userName={user.name}
      userId={user.id}
      isAdmin={user.role === "admin"}
      canChart={user.role !== "reception"}
      onOpenDay={w.openVisit}
    />
  );
}

// ---- The other sections --------------------------------------------------------------------------------

export function PlansRoute() {
  const w = useWorkspace();
  return (
    <Section view="plans">
      <TreatmentPlansPage onOpenPatient={(id) => w.openPatientCard(id, { planTab: true })} />
    </Section>
  );
}

export function BotRoute() {
  const w = useWorkspace();
  return (
    <Section view="bot">
      <BotRequestsPage sites={w.sites} onOpenVisit={w.openVisit} onOpenPatient={(id) => w.openPatientCard(id)} onCountChanged={w.refreshBotCount} />
    </Section>
  );
}

export function IntakeRoute() {
  const w = useWorkspace();
  return (
    <Section view="intake">
      <IntakePage sites={w.sites} onOpenPatient={(id) => w.openPatientCard(id)} />
    </Section>
  );
}

export function SmsRoute() {
  const w = useWorkspace();
  return (
    <Section view="sms">
      <SmsRemindersPage
        canChangeSettings={w.user.role === "admin"}
        sites={w.sites}
        onOpenVisit={w.openVisit}
        onOpenPatient={(id) => w.openPatientCard(id)}
        onCountChanged={w.refreshSmsCount}
      />
    </Section>
  );
}

export function TrashRoute() {
  const w = useWorkspace();
  return (
    <Section view="trash">
      <TrashPage site={w.site} sites={w.sites} staff={w.staff} onOpenVisit={w.openVisit} />
    </Section>
  );
}

export function FeedbackRoute() {
  const w = useWorkspace();
  return (
    <Section view="feedback">
      <FeedbackPage user={w.user} onCountChanged={w.refreshFeedbackCount} />
    </Section>
  );
}

export function StatsRoute() {
  const w = useWorkspace();
  const go = useGo();
  const tab = parseStatsPath(useRest());
  if (!tab) return <NotFoundPage />;
  return (
    <Section view="stats">
      <StatisticsPage user={w.user} sites={w.sites} staff={w.staff} tab={tab} onTab={(next) => go(statsPath(next))} />
    </Section>
  );
}

export function ScheduleRoute() {
  const go = useGo();
  const nav = useNav();
  const staffId = parseSchedulePath(useRest());
  if (staffId === null) return <NotFoundPage />;
  return (
    <Section view="schedule">
      <SchedulePage
        key={nav}
        initialStaffId={staffId}
        onStaffChange={(id) => go(id ? `${VIEW_PATH.schedule}/${id}` : VIEW_PATH.schedule, { replace: true })}
      />
    </Section>
  );
}

export function StaffRoute() {
  const go = useGo();
  return (
    <Section view="staff">
      <StaffPage onOpenSchedule={(id) => go(`${VIEW_PATH.schedule}/${id}`, { state: { nav: Date.now() } })} />
    </Section>
  );
}

export function OpeningRoute() {
  return (
    <Section view="opening">
      <OpeningHoursPage />
    </Section>
  );
}

export function ServicesRoute() {
  return (
    <Section view="services">
      <ServicesPage />
    </Section>
  );
}

export function AccountsRoute() {
  const w = useWorkspace();
  return (
    <Section view="accounts">
      <AccountsPage me={w.user} />
    </Section>
  );
}
