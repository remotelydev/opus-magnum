/** "Obecny" on a calendar tile: the patient is in the clinic. A solid pill, so it reads even in both-clinics view. */
export function ArrivedMark() {
  return (
    <span
      className="inline-block rounded-[0.25rem] bg-status-arrived-accent px-1 text-[10px] font-semibold leading-[0.875rem] first-letter:uppercase text-white"
      title="Pacjent jest w gabinecie (Obecny)"
      data-arrived
    >
      obecny
    </span>
  );
}
