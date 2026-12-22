import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import type { ReactNode } from "react";

/** "Nie ma takiej strony", "Brak dostępu", "Nie ma takiego pacjenta": what happened and one way on. */
export function MissingPage({
  code,
  title,
  text,
  action,
  onAction,
  children,
}: {
  code?: string;
  title: string;
  text: ReactNode;
  action: string;
  onAction: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 overflow-auto p-6" data-testid="missing-page">
      <div className="m-auto max-w-md space-y-3 text-center">
        {code && <p className="text-5xl font-semibold text-primary/70">{code}</p>}
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        <p className="text-sm text-muted-foreground">{text}</p>
        <div className="flex flex-wrap justify-center gap-2 pt-2">
          <Button onClick={onAction}>{action}</Button>
          {children}
        </div>
      </div>
    </div>
  );
}
