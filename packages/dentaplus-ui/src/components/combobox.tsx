import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cx } from "../lib/cx.ts";
import { filterOptions, matchRanges, moveActive, type ComboboxOption } from "../lib/combobox.ts";

export type { ComboboxOption } from "../lib/combobox.ts";

interface Props {
  options: readonly ComboboxOption[];
  /** The chosen option's value, "" for none. */
  value: string;
  onChange: (value: string) => void;
  id?: string;
  placeholder?: string;
  /** Said in the list when nothing fits what was typed. */
  emptyText?: string;
  className?: string;
  "aria-invalid"?: boolean;
  "data-testid"?: string;
}

/**
 * A select whose field takes typing: the list narrows to the options that fit, accents ignored ("zab" finds
 * "ząb"). Arrows move, Enter picks, Escape closes the list (and only the list, not the dialog around it).
 * The list is drawn over the page, so a dialog's scrolling never cuts it off.
 */
export function Combobox({
  options,
  value,
  onChange,
  id,
  placeholder = "Wybierz…",
  emptyText = "Nic nie pasuje.",
  className,
  "aria-invalid": invalid,
  "data-testid": testId,
}: Props) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const selected = options.find((o) => o.value === value);
  const shown = useMemo(() => filterOptions(options, query), [options, query]);
  const optionId = (i: number) => `${listId}-${i}`;

  const show = () => {
    setQuery("");
    setActive(options.findIndex((o) => o.value === value));
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    setQuery("");
  };
  const pick = (o: ComboboxOption) => {
    onChange(o.value);
    close();
  };

  // Under the field, or over it when there is more room above (a sheet at the bottom of a phone).
  useLayoutEffect(() => {
    const input = inputRef.current;
    const list = listRef.current;
    if (!open || !input || !list) return;
    const place = () => {
      const r = input.getBoundingClientRect();
      const viewport = window.visualViewport?.height ?? window.innerHeight;
      const below = viewport - r.bottom - 8;
      const above = r.top - 8;
      const up = below < 240 && above > below;
      list.style.left = `${r.left}px`;
      list.style.width = `${r.width}px`;
      list.style.maxHeight = `${Math.min(320, Math.max(up ? above : below, 120))}px`;
      list.style.top = up ? "" : `${r.bottom + 4}px`;
      list.style.bottom = up ? `${window.innerHeight - r.top + 4}px` : "";
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    window.visualViewport?.addEventListener("resize", place);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      window.visualViewport?.removeEventListener("resize", place);
    };
  }, [open]);

  // The highlighted option stays in sight while the arrows move through a long list.
  useEffect(() => {
    if (open && active >= 0) document.getElementById(optionId(active))?.scrollIntoView({ block: "nearest" });
  });

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return show();
      setActive((a) => moveActive(a, shown.length, e.key === "ArrowDown" ? 1 : -1));
    } else if (e.key === "Enter") {
      if (!open) return;
      // Picks instead of sending the form around it.
      e.preventDefault();
      const o = shown[active] ?? (shown.length === 1 ? shown[0] : undefined);
      if (o) pick(o);
    } else if (e.key === "Escape" && open) {
      e.stopPropagation();
      close();
    } else if (e.key === "Tab") {
      close();
    }
  };

  let lastGroup: string | undefined;
  const items: ReactNode[] = [];
  shown.forEach((o, i) => {
    if (o.group && o.group !== lastGroup) {
      items.push(
        <li key={`g-${i}-${o.group}`} role="presentation" className="sticky top-0 z-10 bg-surface px-3 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
          {o.group}
        </li>,
      );
    }
    lastGroup = o.group;
    items.push(
      <li
        key={o.value}
        id={optionId(i)}
        role="option"
        aria-selected={i === active}
        data-value={o.value}
        onMouseMove={() => i !== active && setActive(i)}
        onClick={() => pick(o)}
        className={cx(
          "flex cursor-pointer items-baseline justify-between gap-3 px-3 py-1.5 text-sm pointer-coarse:py-2.5",
          i === active && "bg-muted",
          o.always && "border-t border-border text-muted-foreground",
        )}
      >
        <span className={cx("min-w-0", o.value === value && "font-semibold text-primary")}>
          <Highlight text={o.label} query={query} />
        </span>
        {o.hint && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{o.hint}</span>}
      </li>,
    );
  });
  if (shown.length === 0) items.push(<li key="empty" className="px-3 py-2 text-sm text-muted-foreground">{emptyText}</li>);

  return (
    <div className={cx("relative", className)}>
      <input
        ref={inputRef}
        id={id}
        data-testid={testId}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
        aria-invalid={invalid}
        autoComplete="off"
        spellCheck={false}
        // Closed: the chosen option. Open: what is typed, with the chosen option shown faintly until then.
        value={open ? query : (selected?.label ?? "")}
        placeholder={open && selected ? selected.label : placeholder}
        onFocus={show}
        onClick={() => !open && show()}
        onBlur={close}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(e.target.value.trim() ? 0 : -1);
          if (!open) setOpen(true);
        }}
        onKeyDown={onKeyDown}
        className="h-9 w-full truncate rounded-md border border-input bg-surface pr-8 pl-3 text-sm shadow-xs transition-[border-color] duration-150 placeholder:text-muted-foreground hover:border-muted-foreground/45 aria-invalid:border-destructive"
      />
      <svg
        aria-hidden
        viewBox="0 0 20 20"
        fill="currentColor"
        className={cx("pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground transition-transform", open && "rotate-180")}
      >
        <path fillRule="evenodd" d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06Z" clipRule="evenodd" />
      </svg>
      {open &&
        createPortal(
          <ul
            ref={listRef}
            id={listId}
            role="listbox"
            // Keeps the focus in the field, so a click picks instead of closing the list first.
            onMouseDown={(e) => e.preventDefault()}
            className="fixed z-[60] overflow-y-auto overscroll-contain rounded-md border border-border bg-surface py-1 shadow-lg"
          >
            {items}
          </ul>,
          document.body,
        )}
    </div>
  );
}

function Highlight({ text, query }: { text: string; query: string }) {
  const ranges = matchRanges(text, query);
  if (ranges.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [start, end] of ranges) {
    if (start > at) parts.push(text.slice(at, start));
    parts.push(
      <mark key={start} className="bg-transparent font-semibold text-foreground">
        {text.slice(start, end)}
      </mark>,
    );
    at = end;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}
