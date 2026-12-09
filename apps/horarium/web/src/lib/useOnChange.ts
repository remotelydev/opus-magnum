import { useEffect, useRef } from "react";

/** Calls `onChange` when `value` changes after the first render (e.g. to write it into the address). */
export function useOnChange<T>(value: T, onChange: ((value: T) => void) | undefined): void {
  const last = useRef(value);
  const callback = useRef(onChange);
  callback.current = onChange;
  useEffect(() => {
    if (Object.is(last.current, value)) return;
    last.current = value;
    callback.current?.(value);
  }, [value]);
}
