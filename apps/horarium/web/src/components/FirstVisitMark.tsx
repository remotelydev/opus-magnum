/**
 * "Pacjent pierwszorazowy" on a calendar tile: none of the patient's earlier visits took place (closed or
 * "Obecny"), the Versum history included. A solid amber pill, so it reads at a glance across the day.
 */
export function FirstVisitMark() {
  return (
    <span
      className="ml-1 inline-block rounded-sm bg-warning px-1 text-[10px] font-semibold uppercase leading-4 tracking-wide text-white"
      title="Pacjent pierwszorazowy: pierwsza wizyta w klinice"
      aria-label="Pacjent pierwszorazowy"
      data-first-visit
    >
      nowy
    </span>
  );
}
