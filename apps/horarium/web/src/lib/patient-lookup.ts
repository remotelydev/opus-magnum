import { useEffect, useState } from "react";
import { api, type PatientLookup } from "./api.ts";

/** Pause after the last key before asking the server, so fast typing sends one request and not one per letter. */
export const LOOKUP_PAUSE_MS = 120;

/** One answer of the patient search, together with the text it answers. */
export interface LookupAnswer {
  text: string;
  rows: PatientLookup[];
  error: string | null;
}

/** Asks for `text` after the pause. The returned function drops it: nothing is shown, however late the answer comes. */
export function lookupAfterPause(
  text: string,
  search: (text: string) => Promise<PatientLookup[]>,
  show: (answer: LookupAnswer) => void,
): () => void {
  let live = true;
  const timer = setTimeout(() => {
    search(text).then(
      (rows) => live && show({ text, rows, error: null }),
      (e: Error) => live && show({ text, rows: [], error: e.message }),
    );
  }, LOOKUP_PAUSE_MS);
  return () => {
    live = false;
    clearTimeout(timer);
  };
}

/**
 * The patient search behind the calendar bar and the booking form. While a new text is being looked up the
 * previous answer stays, so the list does not flicker, but with `stale` set: its patients must not be picked.
 * `answer` is null before the first answer and for a text under two characters.
 */
export function usePatientLookup(q: string): { answer: LookupAnswer | null; stale: boolean } {
  const text = q.trim();
  const [answer, setAnswer] = useState<LookupAnswer | null>(null);
  useEffect(() => {
    if (text.length < 2) {
      setAnswer(null);
      return;
    }
    return lookupAfterPause(text, api.lookupPatients, setAnswer);
    // Not [text]: after a failed search, one more space tries again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  return { answer: text.length < 2 ? null : answer, stale: answer?.text !== text };
}
