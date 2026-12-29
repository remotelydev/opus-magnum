import {
  ArrowRightStartOnRectangleIcon,
  Bars3Icon,
  BellIcon,
  BuildingStorefrontIcon,
  CalendarDaysIcon,
  ChartBarIcon,
  ChatBubbleLeftRightIcon,
  ChevronDoubleLeftIcon,
  ChevronDoubleRightIcon,
  ClipboardDocumentCheckIcon,
  ClipboardDocumentListIcon,
  MoonIcon,
  SunIcon,
  ClockIcon,
  IdentificationIcon,
  KeyIcon,
  LightBulbIcon,
  PhoneArrowDownLeftIcon,
  TagIcon,
  TrashIcon,
  UsersIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import type { ComponentType, MouseEvent, ReactNode, SVGProps } from "react";
import { worksAtDesk, type User } from "../lib/api.ts";
import { useTheme } from "./ThemeToggle.tsx";
import { VIEW_PATH, VIEW_TITLE, type View } from "../lib/routes.ts";

export type { View };

type Icon = ComponentType<SVGProps<SVGSVGElement>>;

const cx = (...parts: Array<string | false | undefined>) => parts.filter(Boolean).join(" ");

const ROLE_LABEL: Record<User["role"], string> = {
  admin: "administrator",
  reception: "recepcja",
  doctor: "lekarz",
  hygienist: "higienistka",
};

/** Left panel: logo, sections, and the user's settings at the bottom. Collapses to icons. */
export function Sidebar({
  user,
  view,
  onView,
  collapsed,
  onToggleCollapsed,
  onLogout,
  onNotifications,
  onClose,
  className,
  botCount = 0,
  smsCount = 0,
  feedbackCount = 0,
  feedbackNew = false,
}: {
  /** This login has not opened "Pomysły i uwagi" yet: a green "NEW" on the item. */
  feedbackNew?: boolean;
  /** Posts on "Pomysły i uwagi" nobody has answered yet (admins only) and new replies to this login: a number on the item. */
  feedbackCount?: number;
  /** Requests from the reception bot nobody has handled yet: a number on "Od bota". */
  botCount?: number;
  /** SMS reminders reception still has to deal with (visits to call, unread texts): a number on "Przypomnienia SMS". */
  smsCount?: number;
  user: User;
  /** The section shown, or null on a page outside the menu ("Nie ma takiej strony"). */
  view: View | null;
  onView: (view: View) => void;
  collapsed: boolean;
  /** Left out on phones, where the panel opens as a drawer instead of collapsing. */
  onToggleCollapsed?: () => void;
  onLogout: () => void;
  /** "Powiadomienia": notifications on this phone or computer. */
  onNotifications?: () => void;
  /** Phone drawer: shows a close button in the header. */
  onClose?: () => void;
  className?: string;
}) {
  const theme = useTheme();
  const items: Array<{ id: View; label: string; icon: Icon; badge?: number; badgeLabel?: string }> = [
    { id: "calendar", label: "Terminarz", icon: CalendarDaysIcon },
    { id: "patients", label: "Pacjenci", icon: UsersIcon },
    { id: "plans", label: "Plany leczenia", icon: ClipboardDocumentCheckIcon },
    ...(worksAtDesk(user.role) ? [{ id: "bot" as const, label: "Od bota", icon: PhoneArrowDownLeftIcon, badge: botCount }] : []),
    ...(worksAtDesk(user.role) ? [{ id: "intake" as const, label: "Rejestracje", icon: ClipboardDocumentListIcon }] : []),
    ...(worksAtDesk(user.role) ? [{ id: "sms" as const, label: "Przypomnienia SMS", icon: ChatBubbleLeftRightIcon, badge: smsCount, badgeLabel: "do obsłużenia" }] : []),
    // Admins see the whole clinic, a doctor their own numbers; reception and hygienists do not see it.
    ...(user.role === "admin" || user.role === "doctor" ? [{ id: "stats" as const, label: "Statystyki", icon: ChartBarIcon }] : []),
    // Deleted visits, for everyone: anyone deletes a visit, so anyone brings one back.
    { id: "trash", label: "Kosz", icon: TrashIcon },
  ];
  const admin = user.role === "admin";
  const settings: Array<{ id: View; label: string; icon: Icon }> = [
    ...(admin
      ? [
          { id: "schedule" as const, label: "Grafik pracy", icon: ClockIcon },
          { id: "staff" as const, label: "Pracownicy", icon: IdentificationIcon },
          { id: "opening" as const, label: "Godziny otwarcia", icon: BuildingStorefrontIcon },
          { id: "services" as const, label: "Usługi i cennik", icon: TagIcon },
          { id: "accounts" as const, label: "Konta", icon: KeyIcon },
        ]
      : []),
  ];
  const initials = user.name
    .split(/\s+/)
    .map((part) => part.replace(/[^\p{L}]/gu, ""))
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join("");

  return (
    <aside
      className={cx(
        "flex shrink-0 flex-col border-border transition-[width] duration-150 max-lg:border-r",
        collapsed ? "w-16" : "w-62",
        className,
      )}
      aria-label="Panel boczny"
    >
      <div
        className={cx("flex h-16 items-center gap-3", collapsed ? "justify-center" : "px-4")}
      >
        <Logo />
        {!collapsed && (
          <div className="min-w-0 leading-tight">
            <div className="text-base font-semibold tracking-tight text-foreground">Horarium</div>
            <div className="text-xs text-muted-foreground">DentaPlus+</div>
          </div>
        )}
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Zamknij menu"
            className="-mr-1 ml-auto flex size-10 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <XMarkIcon className="size-6" aria-hidden="true" />
          </button>
        )}
      </div>

      <nav className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-2.5 py-1" aria-label="Sekcje">
        {items.map((item) => (
          <Item
            key={item.id}
            icon={item.icon}
            label={item.label}
            collapsed={collapsed}
            active={view === item.id}
            href={VIEW_PATH[item.id]}
            onClick={() => onView(item.id)}
            badge={item.badge}
            badgeLabel={item.badgeLabel}
          />
        ))}
        {settings.length > 0 &&
          (collapsed ? (
            <div className="mx-2 my-2 border-t border-border" role="separator" />
          ) : (
            <div className="px-2.5 pt-4 pb-1 text-xs font-semibold text-muted-foreground">
              Ustawienia
            </div>
          ))}
        {settings.map((item) => (
          <Item
            key={item.id}
            icon={item.icon}
            label={item.label}
            collapsed={collapsed}
            active={view === item.id}
            href={VIEW_PATH[item.id]}
            onClick={() => onView(item.id)}
          />
        ))}
      </nav>

      <div className="flex flex-col gap-0.5 px-2.5 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        {/* Ideas and problems from everyone, at the bottom where it is always in view. */}
        <Item
          icon={LightBulbIcon}
          label={VIEW_TITLE.feedback}
          collapsed={collapsed}
          active={view === "feedback"}
          href={VIEW_PATH.feedback}
          onClick={() => onView("feedback")}
          badge={feedbackCount}
          isNew={feedbackNew}
        />
        <div
          className={cx("my-1 flex items-center gap-2.5 border-t border-border pt-3 pb-1.5", collapsed ? "justify-center" : "px-1.5")}
          title={collapsed ? `${user.name} (${ROLE_LABEL[user.role]})` : undefined}
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
            {initials || "?"}
          </span>
          {!collapsed && (
            <div className="min-w-0 leading-tight">
              <div className="truncate text-sm font-medium">{user.name}</div>
              <div className="text-xs text-muted-foreground">{ROLE_LABEL[user.role]}</div>
            </div>
          )}
        </div>
        <Item
          icon={theme.theme === "dark" ? MoonIcon : SunIcon}
          label={theme.theme === "dark" ? "Motyw: ciemny" : "Motyw: jasny"}
          title={theme.label}
          collapsed={collapsed}
          onClick={theme.toggle}
        />
        {onNotifications && <Item icon={BellIcon} label="Powiadomienia" collapsed={collapsed} onClick={onNotifications} />}
        <Item icon={ArrowRightStartOnRectangleIcon} label="Wyloguj" collapsed={collapsed} onClick={onLogout} />
        {onToggleCollapsed && (
          <Item
            icon={collapsed ? ChevronDoubleRightIcon : ChevronDoubleLeftIcon}
            label="Zwiń panel"
            title={collapsed ? "Rozwiń panel" : "Zwiń panel"}
            collapsed={collapsed}
            onClick={onToggleCollapsed}
            ariaExpanded={!collapsed}
          />
        )}
      </div>
    </aside>
  );
}

function Item({
  icon: Icon,
  label,
  title,
  collapsed,
  active,
  onClick,
  ariaExpanded,
  badge,
  badgeLabel = "nowych",
  href,
  isNew = false,
}: {
  /** A section this login has not opened yet: a green "NEW" (a green dot when the panel is collapsed). */
  isNew?: boolean;
  /** A section's address: a real link, so a middle click or Ctrl+click opens it in a new tab. */
  href?: string;
  badge?: number;
  /** Read out after the number by screen readers: "3 nowych", "3 do obsłużenia". */
  badgeLabel?: string;
  icon: Icon;
  label: string;
  title?: string;
  collapsed: boolean;
  active?: boolean;
  onClick: () => void;
  ariaExpanded?: boolean;
}): ReactNode {
  const name = title ?? label;
  const Tag = href ? "a" : "button";
  return (
    <Tag
      type={href ? undefined : "button"}
      href={href}
      onClick={(e: MouseEvent) => {
        if (href && !plainClick(e)) return;
        e.preventDefault();
        onClick();
      }}
      aria-current={active ? "page" : undefined}
      aria-expanded={ariaExpanded}
      aria-label={collapsed || title ? name : undefined}
      title={collapsed || title ? name : undefined}
      className={cx(
        "flex h-9 shrink-0 items-center gap-2 rounded-md text-sm font-medium pointer-coarse:h-11",
        collapsed ? "justify-center" : "px-2.5",
        active
          ? "bg-surface font-semibold text-foreground shadow-sm ring-1 ring-border [&_svg]:text-primary"
          : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
      )}
    >
      <span className="relative shrink-0">
        <Icon className="size-5" aria-hidden="true" />
        {collapsed && !!badge && <span className="absolute -top-1 -right-1 size-2.5 rounded-full bg-destructive" aria-hidden="true" />}
        {collapsed && isNew && !badge && (
          <span className="absolute -top-1 -right-1 size-2.5 rounded-full bg-status-confirmed-accent" aria-hidden="true" />
        )}
      </span>
      {!collapsed && <span className="truncate">{label}</span>}
      {isNew && (
        <span
          className={cx(
            "rounded-full bg-status-confirmed-accent px-1.5 text-[10px] font-bold leading-[1.125rem] text-white",
            collapsed ? "sr-only" : "ml-auto",
          )}
          aria-label="nowość"
          data-new
        >
          NEW
        </span>
      )}
      {!!badge && (
        <span
          className={cx("rounded-full bg-destructive px-1.5 min-w-5 text-center text-[11px] font-semibold leading-5 tabular-nums text-white", collapsed ? "sr-only" : !isNew && "ml-auto")}
          aria-label={`${badge} ${badgeLabel}`}
          data-badge
        >
          {badge}
        </span>
      )}
    </Tag>
  );
}

/** A click the app handles itself; a middle click or one with Ctrl, Cmd or Shift is left to the browser (new tab). */
export function plainClick(e: Pick<MouseEvent, "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

/** Phones: the sections people open most, always at the thumb, and the full menu as a drawer. */
export function BottomNav({
  view,
  onView,
  onMenu,
  menuOpen,
}: {
  view: View | null;
  onView: (view: View) => void;
  onMenu: () => void;
  menuOpen: boolean;
}) {
  const tab = (active: boolean) =>
    cx(
      "flex flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium",
      active ? "text-primary" : "text-muted-foreground",
    );
  const settingsActive = view !== "calendar" && view !== "patients";
  return (
    <nav
      className="flex shrink-0 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
      aria-label="Nawigacja"
    >
      <a
        href={VIEW_PATH.calendar}
        className={cx("h-14", tab(view === "calendar"))}
        onClick={(e) => {
          if (!plainClick(e)) return;
          e.preventDefault();
          onView("calendar");
        }}
        aria-current={view === "calendar" ? "page" : undefined}
      >
        <CalendarDaysIcon className="size-6" aria-hidden="true" />
        Terminarz
      </a>
      <a
        href={VIEW_PATH.patients}
        className={cx("h-14", tab(view === "patients"))}
        onClick={(e) => {
          if (!plainClick(e)) return;
          e.preventDefault();
          onView("patients");
        }}
        aria-current={view === "patients" ? "page" : undefined}
      >
        <UsersIcon className="size-6" aria-hidden="true" />
        Pacjenci
      </a>
      <button type="button" className={cx("h-14", tab(settingsActive || menuOpen))} onClick={onMenu} aria-expanded={menuOpen} aria-haspopup="dialog">
        <Bars3Icon className="size-6" aria-hidden="true" />
        Menu
      </button>
    </nav>
  );
}

/** Placeholder mark until the clinic supplies its own logo. */
function Logo() {
  return (
    <svg viewBox="0 0 32 32" className="size-8 shrink-0" aria-hidden="true">
      <rect width="32" height="32" rx="8" className="fill-primary" />
      <path
        d="M10 9v14M22 9v14M10 16h12"
        className="stroke-primary-foreground"
        strokeWidth="3"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  );
}
