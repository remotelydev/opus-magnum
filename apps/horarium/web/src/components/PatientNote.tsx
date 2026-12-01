/**
 * The note about the patient ("nie umawiać do…", "dojeżdża autobusem") and "brak przypomnienia",
 * shown the same way on the card, in the visit panel and when booking, so reception cannot miss them.
 */
export function PatientNote({ note, noReminders }: { note: string | null | undefined; noReminders?: boolean }) {
  if (!note && !noReminders) return null;
  return (
    <div className="space-y-1" data-patient-note>
      {note && (
        <div role="note" className="rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Notatka o pacjencie</p>
          <p className="whitespace-pre-line">{note}</p>
        </div>
      )}
      {noReminders && <NoRemindersBadge />}
    </div>
  );
}

export function NoRemindersBadge() {
  return (
    <span
      className="inline-block rounded-sm border border-border bg-muted px-1.5 py-0.5 text-xs font-medium"
      title="Ten pacjent nie dostaje SMS-ów z przypomnieniem o wizycie."
      data-no-reminders
    >
      Brak przypomnienia SMS
    </span>
  );
}
