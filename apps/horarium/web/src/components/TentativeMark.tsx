/**
 * A visit the reception bot put in, waiting for reception to confirm it: a small "bot" pill on the dashed
 * tile, so it is not taken for a booked visit.
 */
export function TentativeMark() {
  return (
    <span
      className="mr-1 inline-block rounded-sm bg-status-tentative-accent px-1 text-[10px] font-semibold not-italic uppercase leading-4 tracking-wide text-white"
      title="Zgłoszenie od Recepcji AI: wizyta do potwierdzenia"
      aria-label="Od bota, do potwierdzenia"
      data-tentative
    >
      bot
    </span>
  );
}
