/** "Obecny" on a calendar tile: the patient is in the clinic. A solid pill, so it reads even in both-clinics view. */
export function ArrivedMark() {
  return (
    <span
      className="ml-1 inline-block rounded-sm bg-status-arrived-accent px-1 text-[10px] font-semibold uppercase leading-4 tracking-wide text-white"
      title="Pacjent jest w gabinecie (Obecny)"
      data-arrived
    >
      obecny
    </span>
  );
}
