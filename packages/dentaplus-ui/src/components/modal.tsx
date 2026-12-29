import { useEffect, type ReactNode } from "react";
import { CloseIcon } from "./close-icon.tsx";

export function Modal({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Room for two things side by side (e.g. two patient cards) on a wide screen. */
  wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="dp-sheet-backdrop fixed inset-0 z-50 flex items-end justify-center overflow-auto bg-[oklch(0.2_0.03_200/0.45)] sm:items-start sm:p-4 sm:pt-[8vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        // Phones: a sheet from the bottom edge, full width, scrolling inside. Wider screens: a centred dialog.
        className={`dp-sheet max-h-[92dvh] w-full ${wide ? "max-w-3xl" : "max-w-lg"} overflow-y-auto rounded-t-xl border border-border bg-surface p-5 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-xl sm:max-h-none sm:rounded-xl sm:p-6`}
      >
        <div className="mb-5 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zamknij"
            className="-mr-2 flex size-9 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <CloseIcon />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
