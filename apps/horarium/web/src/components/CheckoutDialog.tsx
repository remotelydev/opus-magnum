import { Button } from "@opus-magnum/dentaplus-ui/components/button";
import { Input } from "@opus-magnum/dentaplus-ui/components/field";
import { Modal } from "@opus-magnum/dentaplus-ui/components/modal";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, PAYMENT_METHOD_LABEL, type Appointment, type CheckoutPayment, type PaymentMethod, type Service } from "../lib/api.ts";
import { formatMoney, suggestedPrice } from "../lib/money.ts";

/** A line with no service from the price list: only an amount, as reception asked ("bez podania rodzaju usługi"). */
const OFF_LIST = "Usługa spoza cennika";

interface Line {
  key: number;
  serviceId: number | null;
  name: string;
  price: number;
}

interface Props {
  appointment: Appointment;
  services: Service[];
  onDone: (message: string) => void;
  onCancel: () => void;
  /** Doctors, hygienists and admins write the treatment description here too; absent for reception. */
  treatment?: { text: string; onSaved: (text: string) => void };
}

/**
 * Closing a visit: what was done (from the price list) and how the patient paid. With nothing to pay (nothing from the
 * price list, or only services at 0 zł, e.g. a free check-up) the visit closes without a payment: the treatment description is kept all the same. A price reads as plain
 * text, as on a receipt; clicking it lets reception change it. Nothing on screen says it can be changed,
 * so a patient looking at the monitor does not see room to haggle.
 */
export function CheckoutDialog({ appointment: a, services, onDone, onCancel, treatment }: Props) {
  const nextKey = useRef(1);
  const [lines, setLines] = useState<Line[] | null>(null);
  const [method, setMethod] = useState<PaymentMethod | null>(null);
  // Split payment: the cash part as typed; the card pays the rest. Off by default (one way to pay).
  const [cashPart, setCashPart] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [description, setDescription] = useState(treatment?.text ?? "");
  // Only the price list: a treatment stage (e.g. a denture try-in) is part of a larger treatment, not a charge.
  const active = useMemo(() => services.filter((s) => s.active && s.priced !== false), [services]);

  const line = (s: { id: number | null; name: string }, price: number): Line => ({ key: nextKey.current++, serviceId: s.id, name: s.name, price });

  useEffect(() => {
    // Closed before: show what was entered. Otherwise start from the booked service.
    api
      .checkout(a.id)
      .then((saved) => {
        if (saved.items.length) {
          setLines(saved.items.map((i) => line({ id: i.serviceId, name: i.serviceId === null ? OFF_LIST : i.name }, i.price)));
          const [first, second] = saved.payments;
          if (second) setCashPart(String(saved.payments.find((p) => p.method === "cash")?.amount ?? 0).replace(".", ","));
          else if (first && first.method in PAYMENT_METHOD_LABEL) setMethod(first.method as PaymentMethod);
          return;
        }
        // Closed before with nothing from the price list: keep it that way.
        const booked = a.status === "done" ? undefined : services.find((s) => s.id === a.serviceId && s.priced !== false);
        setLines(booked ? [line(booked, suggestedPrice(booked))] : []);
      })
      // What was saved is unknown, so nothing can be saved over it: the lines stay unloaded.
      .catch((e: Error) => setError(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a.id]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return active.filter((s) => `${s.category} ${s.name}`.toLowerCase().includes(q)).slice(0, 8);
  }, [active, query]);

  const add = (s: Service) => {
    setLines((ls) => [...(ls ?? []), line(s, suggestedPrice(s))]);
    setQuery("");
  };
  // Only an amount, no service named: the price opens for typing straight away.
  const addAmount = () => {
    const l = line({ id: null, name: OFF_LIST }, 0);
    setLines((ls) => [...(ls ?? []), l]);
    setEditing(l.key);
  };
  const total = (lines ?? []).reduce((sum, l) => sum + l.price, 0);
  const cash = cashPart === null ? null : Number(cashPart.replace(/\s/g, "").replace(",", "."));
  const cashValid = cash !== null && Number.isFinite(cash) && cash >= 0 && cash <= total;

  // Nothing to pay: no services, or only free ones (e.g. a check-up at 0 zł). No payment method is asked for then.
  const free = lines !== null && Math.round(total * 100) === 0;

  const save = async () => {
    if (!lines) return;
    let payments: CheckoutPayment[];
    if (free) {
      payments = [];
    } else if (cashPart !== null) {
      if (!cashValid) return setError("Część gotówkowa musi być między 0 a kwotą razem.");
      const c = Math.round(cash! * 100) / 100;
      payments = [
        { method: "cash", amount: c },
        { method: "card", amount: Math.round((total - c) * 100) / 100 },
      ];
    } else {
      if (!method) return setError("Wybierz formę płatności.");
      payments = [{ method, amount: Math.round(total * 100) / 100 }];
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.saveCheckout(
        a.id,
        lines.map((l) => ({ serviceId: l.serviceId, price: l.price })),
        payments,
      );
      const how = payments.length > 1 ? "gotówka i karta" : payments.length ? PAYMENT_METHOD_LABEL[payments[0].method].toLowerCase() : "";
      const closed = payments.length
        ? `Wizyta zakończona: ${formatMoney(res.total)}, ${how}.`
        : lines.length
          ? "Wizyta zakończona bez opłaty."
          : "Wizyta zakończona bez pozycji z cennika.";
      const text = description.trim();
      if (treatment && text !== (a.treatmentNotes ?? "")) {
        try {
          await api.saveTreatment(a.id, text || null);
          treatment.onSaved(text);
        } catch (e) {
          // The visit is closed; only the description is missing, so say so and let it be saved in the panel.
          treatment.onSaved(description);
          return onDone(`${closed} Opisu leczenia nie zapisano (${(e as Error).message}), zapisz go w panelu wizyty.`);
        }
      }
      onDone(closed);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Zakończ wizytę" onClose={onCancel}>
      <div className="space-y-4 text-sm">
        <p className="font-medium">{a.patientName ?? a.title}</p>

        {lines === null ? (
          <p className="text-muted-foreground">{error ? "Nie udało się wczytać wizyty. Zamknij okno i otwórz je ponownie." : "Ładowanie…"}</p>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border" aria-label="Wykonane usługi">
            {lines.length === 0 && (
              <li className="px-3 py-2 text-muted-foreground">
                Bez pozycji z cennika: wizyta zamknie się bez opłaty (np. bezpłatna kontrola).
              </li>
            )}
            {lines.map((l) => (
              <li key={l.key} className="flex items-center gap-2 px-3 py-2">
                <span className="min-w-0 flex-1">{l.name}</span>
                {editing === l.key ? (
                  <PriceInput
                    value={l.price}
                    onDone={(price) => {
                      setLines((ls) => ls!.map((x) => (x.key === l.key ? { ...x, price } : x)));
                      setEditing(null);
                    }}
                  />
                ) : (
                  <span className="tabular-nums" onClick={() => setEditing(l.key)} data-testid="price">
                    {formatMoney(l.price)}
                  </span>
                )}
                <button
                  type="button"
                  aria-label={`Usuń ${l.name}`}
                  onClick={() => setLines((ls) => ls!.filter((x) => x.key !== l.key))}
                  className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  ✕
                </button>
              </li>
            ))}
            <li className="flex items-center justify-between px-3 py-2 font-medium">
              <span>Razem</span>
              <span className="tabular-nums">{formatMoney(total)}</span>
            </li>
          </ul>
        )}

        <div className="relative space-y-1">
          <Input
            aria-label="Dodaj usługę z cennika"
            placeholder="Dodaj usługę z cennika…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && matches[0]) {
                e.preventDefault();
                add(matches[0]);
              }
            }}
          />
          {matches.length > 0 && (
            <ul className="absolute z-10 mt-1 max-h-64 w-full overflow-auto rounded-md border border-border bg-surface shadow-lg" role="listbox">
              {matches.map((s) => (
                <li key={s.id} role="option" aria-selected={false}>
                  <button type="button" className="flex w-full justify-between gap-3 px-3 py-2 text-left hover:bg-muted" onClick={() => add(s)}>
                    <span>
                      {s.name} <span className="text-xs text-muted-foreground">{s.category}</span>
                    </span>
                    <span className="tabular-nums text-muted-foreground">{formatMoney(suggestedPrice(s))}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <Button type="button" variant="link" size="sm" className="px-0" onClick={addAmount}>
            Sama kwota, bez usługi
          </Button>
        </div>

        {!free && (
          <fieldset className="space-y-1">
            <legend className="text-xs font-medium text-muted-foreground">Forma płatności</legend>
            {cashPart === null ? (
              <div className="flex flex-wrap items-center gap-2">
                {(Object.keys(PAYMENT_METHOD_LABEL) as PaymentMethod[]).map((m) => (
                  <Button key={m} type="button" variant={method === m ? "primary" : "outline"} aria-pressed={method === m} onClick={() => setMethod(m)}>
                    {PAYMENT_METHOD_LABEL[m]}
                  </Button>
                ))}
                <Button type="button" variant="link" size="sm" onClick={() => setCashPart("")}>
                  Podziel płatność
                </Button>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="grid grid-cols-[auto_8rem] items-center gap-x-3 gap-y-2">
                  <label htmlFor="pay-cash">Gotówka</label>
                  <Input id="pay-cash" inputMode="decimal" autoFocus value={cashPart} onChange={(e) => setCashPart(e.target.value)} className="text-right" />
                  <span>Karta</span>
                  <span className="pr-3 text-right tabular-nums">{cashValid ? formatMoney(total - cash!) : "—"}</span>
                </div>
                <Button type="button" variant="link" size="sm" className="px-0" onClick={() => setCashPart(null)}>
                  Jedna forma płatności
                </Button>
              </div>
            )}
          </fieldset>
        )}

        {treatment && (
          <div className="space-y-1">
            <label htmlFor="checkout-treatment" className="text-xs font-medium text-muted-foreground">
              Opis leczenia
            </label>
            <textarea
              id="checkout-treatment"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-md border border-input bg-surface px-3 py-2 text-sm shadow-xs"
              placeholder="Co zostało zrobione, zalecenia, plan na następną wizytę"
            />
          </div>
        )}

        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button disabled={busy || lines === null} onClick={save}>
            {free ? "Zakończ bez opłaty" : "Zakończ wizytę"}
          </Button>
          <Button variant="outline" disabled={busy} onClick={onCancel}>
            Anuluj
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** Opened by a click on the price; Enter or leaving the field keeps the new amount, Escape the old one. */
function PriceInput({ value, onDone }: { value: number; onDone: (price: number) => void }) {
  const [text, setText] = useState(String(value).replace(".", ","));
  const commit = () => {
    const n = Number(text.replace(/\s/g, "").replace(",", "."));
    onDone(Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : value);
  };
  return (
    <input
      autoFocus
      inputMode="decimal"
      aria-label="Cena"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") {
          e.stopPropagation();
          onDone(value);
        }
      }}
      className="w-24 rounded border border-input bg-surface px-1 text-right tabular-nums"
    />
  );
}
