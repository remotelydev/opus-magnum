/**
 * "Pacjent pierwszorazowy" on a calendar tile: none of the patient's earlier visits took place (closed or
 * "Obecny"), the Versum history included. A small amber dot after the name: a third of the tiles carry it,
 * and a solid pill on each of them drowned out everything else. The visit's panel spells it out.
 * A text character joined to the name by a no-break space, so it never drops to a line of its own.
 */
export function FirstVisitMark() {
  return (
    <span
      className="text-[0.85em] leading-none text-warning"
      title="Pacjent pierwszorazowy: pierwsza wizyta w klinice"
      aria-label="Pacjent pierwszorazowy"
      role="img"
      data-first-visit
    >
      {" ●"}
    </span>
  );
}
