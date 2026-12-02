import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { Input } from "@opus-magnum/dentaplus-ui/components/field";
import { useState } from "react";
import { api } from "../lib/api.ts";
import { ATTENTION_CODES, ATTENTION_LABEL, attentionText, hasAttention } from "../lib/attention.ts";

/**
 * The discreet mark by a patient's name: a small grey diamond with no word next to it. Staff know what it means;
 * a patient glancing at the monitor sees an ornament. The reasons show only on hover (or a tap on a tablet).
 */
export function AttentionSymbol({ codes, note, className = "" }: { codes?: string[]; note?: string | null; className?: string }) {
  const [shown, setShown] = useState(false);
  if (!hasAttention(codes, note)) return null;
  const text = attentionText(codes, note);
  return (
    <span className={`relative inline-flex align-baseline ${className}`} data-testid="attention-mark">
      <button
        type="button"
        aria-label={text}
        title={text}
        onClick={(e) => {
          e.stopPropagation();
          setShown((s) => !s);
        }}
        onBlur={() => setShown(false)}
        className="cursor-default px-0.5 text-[0.7em] leading-none text-muted-foreground/70"
      >
        ◆
      </button>
      {shown && (
        <span
          role="tooltip"
          className="absolute top-full left-0 z-50 mt-1 w-max max-w-64 rounded-md border border-border bg-surface px-2 py-1 text-xs font-normal text-foreground shadow-lg"
        >
          {text}
        </span>
      )}
    </span>
  );
}

/** Setting the mark, on the card: a short list of reasons and a note, folded away until needed. */
export function AttentionEditor({
  patientId,
  codes,
  note,
  onSaved,
}: {
  patientId: number;
  codes: string[];
  note: string | null;
  onSaved: (codes: string[], note: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>(codes);
  const [text, setText] = useState(note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) {
    return (
      <button
        type="button"
        className="text-xs text-muted-foreground underline-offset-2 hover:underline"
        onClick={() => {
          setPicked(codes);
          setText(note ?? "");
          setOpen(true);
        }}
      >
        {hasAttention(codes, note) ? "Zmień oznaczenie ◆" : "Oznacz ◆"}
      </button>
    );
  }

  const save = async (nextCodes: string[], nextNote: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await api.saveAttention(patientId, nextCodes, nextNote);
      onSaved(nextCodes, nextNote);
      setOpen(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-md space-y-2 rounded-md border border-border bg-surface p-3 text-sm" data-testid="attention-editor">
      <p className="text-xs text-muted-foreground">
        Widoczne dla personelu jako mały symbol ◆ przy nazwisku; powód pokazuje się dopiero po najechaniu kursorem.
      </p>
      <div className="grid gap-1 sm:grid-cols-2">
        {ATTENTION_CODES.map((c) => (
          <label key={c} className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={picked.includes(c)}
              onChange={(e) => setPicked(e.target.checked ? [...picked, c] : picked.filter((x) => x !== c))}
            />
            {ATTENTION_LABEL[c]}
          </label>
        ))}
      </div>
      <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Uwagi (nieobowiązkowe)" maxLength={500} aria-label="Uwagi do oznaczenia" className="h-8" />
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={() => save(ATTENTION_CODES.filter((c) => picked.includes(c)), text.trim() || null)}>
          Zapisz
        </Button>
        {hasAttention(codes, note) && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => save([], null)}>
            Usuń oznaczenie
          </Button>
        )}
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setOpen(false)}>
          Anuluj
        </Button>
      </div>
    </div>
  );
}
