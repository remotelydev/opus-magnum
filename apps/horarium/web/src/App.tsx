import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { ChevronLeftIcon, ChevronRightIcon } from "@heroicons/react/20/solid";
import { UserGroupIcon } from "@heroicons/react/24/outline";
import { useEffect, useMemo, useRef, useState } from "react";
import { DayStaffPanel } from "./components/DayStaffPanel.tsx";
import { DayView } from "./components/DayView.tsx";
import { WeekView } from "./components/WeekView.tsx";
import { TrashPage } from "./components/TrashPage.tsx";
import { IntakePage } from "./components/IntakePage.tsx";
import { BotRequestsPage } from "./components/BotRequestsPage.tsx";
import { PatientsPage } from "./components/PatientsPage.tsx";
import { PatientSearch } from "./components/PatientSearch.tsx";
import { TreatmentPlansPage } from "./components/TreatmentPlansPage.tsx";
import { OpeningHoursPage } from "./components/OpeningHoursPage.tsx";
import { SchedulePage } from "./components/SchedulePage.tsx";
import { ServicesPage } from "./components/ServicesPage.tsx";
import { SmsRemindersPage } from "./components/SmsRemindersPage.tsx";
import { AccountsPage } from "./components/AccountsPage.tsx";
import { StaffPage } from "./components/StaffPage.tsx";
import { StatisticsPage } from "./components/StatisticsPage.tsx";
import { ChangePassword, Login } from "./components/Login.tsx";
import { BottomNav, Sidebar, type View } from "./components/Sidebar.tsx";
import { api, ApiError, canBook, closesVisitsOf, seesHiddenReports, worksAtDesk, type Appointment, type Service, type Site, type Staff, type User } from "./lib/api.ts";
import { only, readChoice, saveChoice, selectedIds, showAll, workHours, workingIds, type ColumnChoice } from "./lib/columns.ts";
import { readCollapsed, saveCollapsed } from "./lib/sidebar.ts";
import { ALL_SITES, calendarColumns, siteColor } from "./lib/sites.ts";
import { addDays, formatDay, toClinicTime, todayInClinic } from "./lib/time.ts";
import { useDayData } from "./lib/useDayData.ts";
import { useWeekData } from "./lib/useWeekData.ts";
import { formatWeek, mondayOf, readMode, saveMode, type CalendarMode } from "./lib/week.ts";
import { useMediaQuery } from "./lib/useMediaQuery.ts";
import { backLabel, captureScrolls, forgetReturn } from "./lib/view-memory.ts";

const SITE_KEY = "horarium.site";
/** Whether the day-and-staff panel is shown beside the calendar on wide screens. */
const DAY_PANEL_KEY = "horarium.dayPanel";

function readPanelPinned(): boolean {
  try {
    return localStorage.getItem(DAY_PANEL_KEY) !== "hidden";
  } catch {
    return true;
  }
}

function readSite(): string | null {
  try {
    return localStorage.getItem(SITE_KEY);
  } catch {
    return null;
  }
}

export function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);

  useEffect(() => {
    api
      .me()
      .then(setUser)
      .catch((error) => setUser(error instanceof ApiError && error.status === 401 ? null : null));
  }, []);

  if (user === undefined) return <div className="p-6 text-sm text-muted-foreground">Ładowanie…</div>;
  if (!user) return <Login onLogin={setUser} />;
  if (user.mustChangePassword) {
    return (
      <ChangePassword
        user={user}
        onChanged={setUser}
        onLogout={async () => {
          await api.logout().catch(() => {});
          setUser(null);
        }}
      />
    );
  }
  return <Workspace user={user} onLogout={() => setUser(null)} />;
}

function Workspace({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [sites, setSites] = useState<Site[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [site, setSite] = useState<string>(readSite() ?? "turek");
  const [date, setDate] = useState(todayInClinic());
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>("calendar");
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [scheduleStaff, setScheduleStaff] = useState<number | null>(null);
  const [openPatient, setOpenPatient] = useState<number | null>(null);
  // "Plan" on the "Plany leczenia" list opens the card on its "Plan leczenia" tab.
  const [openPlanTab, setOpenPlanTab] = useState(false);
  // "Powróć" on the card: the view it was opened from (and the visit open there), or null for the patient list.
  const [cardReturn, setCardReturn] = useState<{ view: View; visit: number | null } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  // Which people get a column: whoever works that day, or the user's own ticks (remembered per site).
  const [choice, setChoice] = useState<ColumnChoice>(() => readChoice(readSite() ?? "turek"));
  // Wide screens (1024 px and up) dock the day-and-staff panel beside the calendar; narrower ones
  // open it over the calendar from the button in the bar.
  const wide = useMediaQuery("(min-width: 64rem)");
  const [panelPinned, setPanelPinned] = useState(readPanelPinned);
  const [panelOpen, setPanelOpen] = useState(false);
  // "Dzień": everyone at the site. "Tydzień": one person's seven days, in both clinics.
  const [mode, setMode] = useState<CalendarMode>(readMode);
  const [weekStaff, setWeekStaff] = useState<number | null>(null);
  // "Zmień termin" in a visit: the week of its doctor, waiting for the new slot.
  const [moving, setMoving] = useState<Appointment | null>(null);
  const week = mode === "week";
  const day = useDayData(site, date, view === "calendar" && !week);
  const [showCancelled, setShowCancelled] = useState(true);
  // Links between the calendar and the patient card: the visit to open, the card to open.
  const [focusVisit, setFocusVisit] = useState<number | null>(null);
  const all = site === ALL_SITES;
  // The numbers in the menu: unhandled calls from the reception bot ("Od bota") and texts reception still has
  // to deal with ("Przypomnienia SMS"). Checked every 20 seconds and whenever the window comes back to front,
  // so they change without reloading the page.
  const [botCount, setBotCount] = useState(0);
  const [smsCount, setSmsCount] = useState(0);
  const desk = worksAtDesk(user.role);
  const refreshBotCount = () => {
    if (desk) api.botRequestCount().then((c) => setBotCount(c.open)).catch(() => {});
  };
  const refreshSmsCount = () => {
    if (desk) api.smsReminderCount().then((c) => setSmsCount(c.open)).catch(() => {});
  };
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      refreshBotCount();
      refreshSmsCount();
    };
    refresh();
    if (!desk) return;
    const timer = setInterval(refresh, 20_000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desk, view]);

  useEffect(() => {
    if (!menuOpen && !panelOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setMenuOpen(false);
      setPanelOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen, panelOpen]);

  useEffect(() => {
    if (wide) setPanelOpen(false);
  }, [wide]);

  const toggleCollapsed = () => {
    setCollapsed((was) => {
      saveCollapsed(!was);
      return !was;
    });
  };

  useEffect(() => {
    // Reference data for the calendar and patients; reloaded on return so settings changes show up.
    if (view !== "calendar" && view !== "patients" && view !== "intake" && view !== "bot" && view !== "stats") return;
    Promise.all([api.sites(), api.staff(), api.services()])
      .then(([si, st, se]) => {
        setSites(si);
        setStaff(st);
        setServices(se);
      })
      .catch((e: Error) => setError(e.message));
  }, [view]);

  /** The user moving to another day: a visit opened from the patient card stays behind. */
  const goTo = (d: string) => {
    setDate(d);
    setFocusVisit(null);
  };

  const chooseSite = (id: string) => {
    setSite(id);
    setFocusVisit(null);
    setChoice(readChoice(id));
    try {
      localStorage.setItem(SITE_KEY, id);
    } catch {
      /* private mode: remember for this tab only */
    }
  };

  const logout = async () => {
    await api.logout().catch(() => {});
    onLogout();
  };

  const openVisit = (siteId: string, day: string, appointmentId: number) => {
    forgetReturn();
    setCardReturn(null);
    // Stay on "Wszystkie" when it is on: the visit is there too.
    if (!all) chooseSite(siteId);
    // The visit opens in the day view, where every column of its day is visible.
    setMode("day");
    setMoving(null);
    setDate(day);
    setFocusVisit(appointmentId);
    setView("calendar");
  };

  const openPatientCard = (patientId: number, opts: { planTab?: boolean; visit?: number | null } = {}) => {
    // Where the user was: "Powróć" brings that view back with its scroll position.
    if (view !== "patients") {
      captureScrolls();
      setCardReturn({ view, visit: opts.visit ?? null });
    }
    setOpenPatient(patientId);
    setOpenPlanTab(opts.planTab ?? false);
    setView("patients");
  };

  const backFromCard = () => {
    if (!cardReturn) return;
    setOpenPatient(null);
    setOpenPlanTab(false);
    // The calendar comes back on the same day, site and columns (kept here), with the visit's panel open again.
    if (cardReturn.view === "calendar") setFocusVisit(cardReturn.visit);
    setView(cardReturn.view);
    setCardReturn(null);
  };

  const openView = (next: View) => {
    forgetReturn();
    setCardReturn(null);
    if (next === "schedule") setScheduleStaff(null);
    if (next === "patients") {
      setOpenPatient(null);
      setOpenPlanTab(false);
    }
    setView(next);
    setMenuOpen(false);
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
  const monday = mondayOf(date);
  const weekData = useWeekData(weekPerson?.id ?? null, monday, view === "calendar" && week);
  // The person picker: the site's people, plus the week's person when they belong to the other clinic.
  const pickable = weekPerson && !siteStaff.some((s) => s.id === weekPerson.id) ? [...siteStaff, weekPerson] : siteStaff;

  const chooseMode = (next: CalendarMode) => {
    setMode(next);
    saveMode(next);
    setMoving(null);
    setFocusVisit(null);
  };
  const startReschedule = (a: Appointment) => {
    setMoving(a);
    setWeekStaff(a.staffId);
    setDate(toClinicTime(a.startsAt).date);
    setFocusVisit(null);
    // Not remembered: the next visit to the calendar opens the view reception chose themselves.
    setMode("week");
  };
  const openDay = (d: string) => {
    goTo(d);
    chooseMode("day");
  };

  // Notes in the calendar are not visits: they do not count.
  const liveVisits = day.appointments.filter((a) => a.status !== "cancelled" && a.kind !== "note");
  const visitCount = liveVisits.filter((a) => selected.has(a.staffId)).length;
  const hiddenVisits = liveVisits.length - visitCount;

  const changeChoice = (next: ColumnChoice) => {
    setChoice(next);
    saveChoice(site, next);
  };
  // "tylko" (the column header or the panel) and the way back to what was shown before.
  const showOnly = (id: number) => changeChoice(only(choice, selected, id));
  const backFromOnly = selected.size === 1 ? showAll(choice) : null;
  const openWeekOf = (id: number) => {
    setWeekStaff(id);
    chooseMode("week");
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
  const panel = (drawer: boolean) => (
    <DayStaffPanel
      date={date}
      onDate={(d) => {
        goTo(d);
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
    />
  );

  return (
    <div className="flex h-full bg-background text-foreground">
      {/* Tablets and desktops: the side panel. Phones: a bottom bar and the same panel as a drawer. */}
      <div className="hidden md:flex">
        <Sidebar
          user={user}
          view={view}
          onView={openView}
          collapsed={collapsed}
          onToggleCollapsed={toggleCollapsed}
          onLogout={logout}
          botCount={botCount}
          smsCount={smsCount}
        />
      </div>
      {menuOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-black/40" onClick={() => setMenuOpen(false)} />
          <Sidebar
            className="relative h-full max-w-[85vw] shadow-xl"
            user={user}
            view={view}
            onView={openView}
            collapsed={false}
            onLogout={logout}
            onClose={() => setMenuOpen(false)}
            botCount={botCount}
            smsCount={smsCount}
          />
        </div>
      )}
      {panelOpen && view === "calendar" && (
        <div className="fixed inset-0 z-40 flex lg:hidden" role="dialog" aria-modal="true" aria-label="Dzień i pracownicy">
          <div className="absolute inset-0 bg-black/40" onClick={() => setPanelOpen(false)} />
          <div className="relative h-full w-80 max-w-full shadow-xl max-sm:w-full">{panel(true)}</div>
        </div>
      )}
      <main className="flex min-w-0 flex-1 flex-col">
        {view === "calendar" && (
          <header className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-surface px-3 py-2 sm:px-4">
            <h1 className={`mr-1 text-base font-semibold ${week ? "" : "capitalize"}`}>{week ? formatWeek(monday) : formatDay(date)}</h1>
            <div className="flex items-center gap-1 max-sm:order-last max-sm:w-full">
              <Button
                variant="outline"
                size="icon"
                aria-label={week ? "Poprzedni tydzień" : "Poprzedni dzień"}
                onClick={() => (week ? setDate(addDays(date, -7)) : goTo(addDays(date, -1)))}
              >
                <ChevronLeftIcon />
              </Button>
              <Button variant="outline" size="sm" onClick={() => (week ? setDate(todayInClinic()) : goTo(todayInClinic()))}>
                Dziś
              </Button>
              <Button
                variant="outline"
                size="icon"
                aria-label={week ? "Następny tydzień" : "Następny dzień"}
                onClick={() => (week ? setDate(addDays(date, 7)) : goTo(addDays(date, 1)))}
              >
                <ChevronRightIcon />
              </Button>
              <div className="ml-1 flex overflow-hidden rounded-md border border-input" role="tablist" aria-label="Widok">
                {(["day", "week"] as const).map((m) => (
                  <button
                    key={m}
                    role="tab"
                    aria-selected={mode === m}
                    onClick={() => chooseMode(m)}
                    className={`px-3 py-1 text-xs pointer-coarse:py-2 ${mode === m ? "bg-primary text-primary-foreground" : "bg-surface hover:bg-muted"}`}
                  >
                    {m === "day" ? "Dzień" : "Tydzień"}
                  </button>
                ))}
              </div>
              {week ? (
                <select
                  aria-label="Czyj tydzień"
                  className="ml-1 h-8 max-w-48 rounded-md border border-input bg-surface px-2 text-xs max-sm:ml-auto max-sm:min-w-0 max-sm:flex-1 pointer-coarse:h-10"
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
                variant={panelShown ? "primary" : "outline"}
                size="sm"
                className="ml-1 max-sm:ml-auto"
                onClick={togglePanel}
                aria-expanded={panelShown}
                title={panelShown ? "Ukryj panel dnia i pracowników" : "Wybierz dzień i pracowników"}
              >
                <UserGroupIcon className="size-4" aria-hidden="true" />
                Pracownicy {selected.size}/{siteStaff.length}
              </Button>
              )}
            </div>
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              {week ? (
                <span>{weekData.appointments.filter((a) => a.status !== "cancelled" && a.kind !== "note").length} wizyt w tygodniu</span>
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
              <label className="flex items-center gap-1 pointer-coarse:py-1">
                <input type="checkbox" checked={showCancelled} onChange={(e) => setShowCancelled(e.target.checked)} />
                Pokaż odwołane
              </label>
            </div>
            <div
              className="ml-auto flex overflow-hidden rounded-md border border-input"
              role="tablist"
              aria-label="Placówka"
            >
              {[...sites, { id: ALL_SITES, name: "Wszystkie" }].map((s) => {
                // Each clinic in its own colour, the same as on the calendar: filled when chosen, a dot otherwise.
                const color = s.id === ALL_SITES ? null : siteColor(s.id);
                const on = s.id === site;
                return (
                  <button
                    key={s.id}
                    role="tab"
                    aria-selected={on}
                    onClick={() => chooseSite(s.id)}
                    className={`flex items-center gap-1.5 px-3 py-1 text-xs pointer-coarse:py-2 ${on ? (color ? "text-white" : "bg-primary text-primary-foreground") : "bg-surface hover:bg-muted"}`}
                    style={on && color ? { background: color } : undefined}
                  >
                    {color && !on && <span className="size-2 rounded-full" style={{ background: color }} aria-hidden="true" />}
                    {s.name}
                  </button>
                );
              })}
            </div>
            <PatientSearch sites={sites} onOpenVisit={openVisit} onOpenPatient={(id) => openPatientCard(id)} />
          </header>
        )}
        {error && <p className="px-4 py-2 text-sm text-destructive">{error}</p>}
        {view === "stats" ? (
          <StatisticsPage user={user} sites={sites} staff={staff} />
        ) : view === "services" ? (
          <ServicesPage />
        ) : view === "accounts" ? (
          <AccountsPage me={user} />
        ) : view === "staff" ? (
          <StaffPage
            onOpenSchedule={(id) => {
              setScheduleStaff(id);
              setView("schedule");
            }}
          />
        ) : view === "schedule" ? (
          <SchedulePage initialStaffId={scheduleStaff} />
        ) : view === "opening" ? (
          <OpeningHoursPage />
        ) : view === "trash" ? (
          <TrashPage site={site} sites={sites} staff={staff} onOpenVisit={openVisit} />
        ) : view === "sms" ? (
          <SmsRemindersPage canChangeSettings={user.role === "admin"} sites={sites} onOpenVisit={openVisit} onOpenPatient={(id) => openPatientCard(id)} onCountChanged={refreshSmsCount} />
        ) : view === "bot" ? (
          <BotRequestsPage sites={sites} onOpenVisit={openVisit} onOpenPatient={(id) => openPatientCard(id)} onCountChanged={refreshBotCount} />
        ) : view === "intake" ? (
          <IntakePage sites={sites} onOpenPatient={(id) => openPatientCard(id)} />
        ) : view === "plans" ? (
          <TreatmentPlansPage onOpenPatient={(id) => openPatientCard(id, { planTab: true })} />
        ) : view === "patients" ? (
          <PatientsPage
            key={`${openPatient ?? "list"}-${openPlanTab}`}
            initialPatientId={openPatient}
            initialTab={openPlanTab ? "plan" : "card"}
            canPlan={user.role !== "reception"}
            myStaffId={user.staffId}
            sites={sites}
            services={services}
            site={site}
            staff={staff}
            canEdit={worksAtDesk(user.role)}
            canBook={canBook(user.role)}
            canSeeHistory={user.role === "admin"}
            canSetOrigin={seesHiddenReports(user)}
            userName={user.name}
            userId={user.id}
            isAdmin={user.role === "admin"}
            canChart={user.role !== "reception"}
            onOpenDay={openVisit}
            backLabel={cardReturn ? backLabel(cardReturn.view) : undefined}
            onBack={cardReturn ? backFromCard : undefined}
          />
        ) : (
          week ? (
            weekPerson ? (
              <WeekView
                key={`${weekPerson.id}-${monday}`}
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
                canEdit={canBook(user.role)}
                canSeeHistory={user.role === "admin"}
                canDescribe
                closesVisitsOf={closesVisitsOf(user)}
                showCancelled={showCancelled}
                moving={moving}
                initialSelected={focusVisit}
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
              key={`${site}-${date}-${focusVisit ?? ""}`}
              site={site}
              sites={sites}
              initialSelected={focusVisit}
              onOpenPatient={(id, visit) => openPatientCard(id, { visit })}
              onOpenVisit={openVisit}
              date={date}
              staff={siteStaff}
              columns={columns}
              appointments={day.appointments}
              schedules={day.schedules}
              error={day.error}
              reload={day.reload}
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
              onShowEveryone={siteStaff.length ? () => changeChoice({ mode: "manual", ids: siteStaff.map((s) => s.id) }) : undefined}
            />
          </div>
          )
        )}
        <BottomNav view={view} onView={openView} onMenu={() => setMenuOpen((o) => !o)} menuOpen={menuOpen} />
      </main>
    </div>
  );
}
