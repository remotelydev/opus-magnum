import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { Input } from "@opus-magnum/dentaplus-ui/components/field";
import { useRef, useState } from "react";
import { api, attachmentUrl, MAX_ATTACHMENT_MB, type Attachment, type DentalEntry } from "../lib/api.ts";
import { filesLabel, formatSize, rejectedFiles } from "../lib/attachments.ts";
import { surfaceLabel } from "../lib/dental.ts";
import { toClinicTime } from "../lib/time.ts";

const dateFmt = new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const formatDay = (iso: string) => dateFmt.format(new Date(`${toClinicTime(iso).date}T12:00:00Z`));

/** Entries of the dental diagram kept in Versum, newest first. Read-only. */
export function DentalHistory({ entries }: { entries: DentalEntry[] }) {
  if (!entries.length) return null;
  return (
    <details className="space-y-2">
      <summary className="cursor-pointer text-sm font-medium">Diagram uzębienia z Versum ({entries.length})</summary>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-muted-foreground">
            <tr>
              <th className="py-1 pr-3 font-normal">Data</th>
              <th className="py-1 pr-3 font-normal">Ząb</th>
              <th className="py-1 pr-3 font-normal">Rozpoznanie</th>
              <th className="py-1 pr-3 font-normal">Leczenie</th>
              <th className="py-1 pr-3 font-normal">Lekarz</th>
              <th className="py-1 font-normal">Opis</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id} className="border-t border-border align-top">
                <td className="whitespace-nowrap py-1 pr-3">{formatDay(e.recordedAt)}</td>
                <td className="whitespace-nowrap py-1 pr-3">
                  {e.color && (
                    <span aria-hidden className="mr-1 inline-block size-2 rounded-full" style={{ backgroundColor: e.color }} />
                  )}
                  {e.tooth}
                  {surfaceLabel(e.tooth, e.surface) && (
                    <span className="text-muted-foreground"> · {surfaceLabel(e.tooth, e.surface)}</span>
                  )}
                </td>
                <td className="py-1 pr-3">{e.diagnosis ?? "—"}</td>
                <td className="py-1 pr-3">{e.treatment ?? "—"}</td>
                <td className="py-1 pr-3">{e.doctorName ?? "—"}</td>
                <td className="whitespace-pre-line py-1">{e.description ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/**
 * Photos and files attached to the card: imported from Versum, or added here ("Dodaj pliki" or dropped onto
 * the section). Photos load only when the section is opened (each view is logged).
 */
export function Attachments({
  patientId,
  items,
  userId,
  isAdmin = false,
  onChanged,
}: {
  patientId: number;
  items: Attachment[];
  /** The logged-in person: they may add files, and delete the ones they added. */
  userId?: number;
  /** Admins may delete any file added in Horarium. */
  isAdmin?: boolean;
  /** After a file was added or deleted: reload the card. */
  onChanged?: () => void;
}) {
  const canAdd = userId !== undefined && onChanged !== undefined;
  const [open, setOpen] = useState(false);
  const [description, setDescription] = useState("");
  const [uploading, setUploading] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  if (!items.length && !canAdd) return null;
  const photos = items.filter((a) => a.kind === "photo");
  const files = items.filter((a) => a.kind === "file");
  const canDelete = (a: Attachment) => a.addedById !== null && (isAdmin || a.addedById === userId);

  async function add(list: File[]) {
    if (!list.length || uploading) return;
    const rejected = rejectedFiles(list);
    const ok = list.filter((f) => f.size > 0 && f.size <= MAX_ATTACHMENT_MB * 1024 * 1024);
    const failed = [...rejected];
    let added = 0;
    for (const file of ok) {
      setUploading(file.name);
      try {
        await api.addAttachment(patientId, file, description);
        added++;
      } catch (e) {
        failed.push(`${file.name}: ${(e as Error).message}`);
      }
    }
    setUploading(null);
    setErrors(failed);
    if (added) {
      setDescription("");
      setOpen(true);
      onChanged!();
    }
  }

  async function remove(a: Attachment) {
    if (!window.confirm(`Usunąć plik „${a.name}” z karty pacjenta?`)) return;
    try {
      await api.deleteAttachment(patientId, a.id);
      onChanged!();
    } catch (e) {
      setErrors([`${a.name}: ${(e as Error).message}`]);
    }
  }

  const removeButton = (a: Attachment) =>
    canDelete(a) && (
      <button type="button" onClick={() => remove(a)} className="text-xs text-destructive underline-offset-2 hover:underline">
        usuń
      </button>
    );
  const meta = (a: Attachment) =>
    [formatDay(a.addedAt), a.kind === "file" && formatSize(a.size), a.addedByName ?? (a.addedById === null ? "z Versum" : null), a.description]
      .filter(Boolean)
      .join(" · ");
  const summary = [photos.length && `${photos.length} zdj.`, files.length && filesLabel(files.length)].filter(Boolean).join(", ");

  return (
    <details
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      onDragOver={(e) => {
        if (!canAdd || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        if (!canAdd) return;
        e.preventDefault();
        setDragging(false);
        void add([...e.dataTransfer.files]);
      }}
      className={dragging ? "rounded-md outline-2 outline-dashed outline-primary" : undefined}
    >
      <summary className="cursor-pointer text-sm font-medium">Zdjęcia i pliki ({summary || "brak"})</summary>
      {open && (
        <div className="mt-2 space-y-3">
          {canAdd && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <div className="w-80 max-w-full">
                <Input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Opis (nieobowiązkowy), np. RTG pantomogram"
                  maxLength={500}
                  className="h-8"
                  aria-label="Opis dodawanych plików"
                />
              </div>
              <Button size="sm" variant="outline" disabled={uploading !== null} onClick={() => input.current?.click()}>
                {uploading ? "Dodawanie…" : "Dodaj pliki"}
              </Button>
              <input
                ref={input}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  const list = [...(e.target.files ?? [])];
                  e.target.value = "";
                  void add(list);
                }}
              />
              <span className="text-xs text-muted-foreground">
                {uploading ? `Wysyłanie: ${uploading}` : `albo przeciągnij je tutaj · do ${MAX_ATTACHMENT_MB} MB każdy`}
              </span>
            </div>
          )}
          {errors.length > 0 && (
            <ul className="space-y-0.5 text-sm text-destructive" role="alert">
              {errors.map((e) => (
                <li key={e}>Nie dodano: {e}</li>
              ))}
            </ul>
          )}
          {!items.length && <p className="text-sm text-muted-foreground">Na karcie nie ma jeszcze plików.</p>}
          {photos.length > 0 && (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-2">
              {photos.map((a) => (
                <li key={a.id} className="space-y-1 text-xs">
                  <a href={attachmentUrl(patientId, a.id)} target="_blank" rel="noreferrer">
                    <img
                      src={attachmentUrl(patientId, a.id)}
                      alt={a.description ?? a.name}
                      loading="lazy"
                      className="aspect-square w-full rounded-md border border-border object-cover"
                    />
                  </a>
                  <p className="truncate text-muted-foreground" title={`${a.name} · ${meta(a)}`}>
                    {meta(a)}
                  </p>
                  {removeButton(a)}
                </li>
              ))}
            </ul>
          )}
          {files.length > 0 && (
            <ul className="space-y-1 text-sm">
              {files.map((a) => (
                <li key={a.id} className="flex flex-wrap items-baseline gap-x-2">
                  <a href={attachmentUrl(patientId, a.id)} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
                    {a.name}
                  </a>
                  <span className="text-xs text-muted-foreground">{meta(a)}</span>
                  <a href={attachmentUrl(patientId, a.id, true)} className="text-xs underline-offset-2 hover:underline">
                    pobierz
                  </a>
                  {removeButton(a)}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </details>
  );
}
