// The only timed waits tests may use (lint bans writing one inline).

/** Waits until `ok()` is true, however slow the machine; fails after `timeoutMs`. */
export async function until(ok: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const end = performance.now() + timeoutMs;
  while (!(await ok())) {
    if (performance.now() > end) throw new Error(`condition not met in ${timeoutMs} ms`);
    await quiet(10);
  }
}

/**
 * Lets `ms` pass, for checking that something does NOT happen, or for a time window the code itself measures.
 * Never to wait for something that should happen: use until().
 */
export function quiet(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
