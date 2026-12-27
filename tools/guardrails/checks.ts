// Each check returns the problems it finds in one file's text. The comment on each names the breakage behind it.

const lines = (text: string) => text.split("\n").map((line, i) => [i + 1, line] as const);

export function shellProblems(text: string): string[] {
  const pipefail = /^\s*set\s.*pipefail/m.test(text);
  const problems: string[] = [];
  for (const [n, line] of lines(text)) {
    if (/^\s*#/.test(line)) continue;
    // grep -q stops at the first match, the command feeding it gets SIGPIPE and the pipeline "fails" (eb28df8).
    if (pipefail && /(^|[^|])\|\s*grep\s+(-\S*\s+)*-[a-zA-Z]*q/.test(line)) problems.push(`${n}: under pipefail, use grep -q ... <(command) instead of a pipe`);
    // The env file holds the gateway password and keys; it was printed to the terminal once (d6359df).
    if (/\b(cat|head|tail|less|more)\s+(-\S+\s+)*[^|<>;&)]*\.env\b(?![^\n]*>)/.test(line)) problems.push(`${n}: prints an .env file, which holds secrets`);
    // "fetch && checkout": a failed fetch does not stop the script, and it goes on to build the old code (aa75131).
    if (/\bgit\b.*\b(fetch|pull)\b[^|;]*&&/.test(line)) problems.push(`${n}: put git ${/pull/.test(line) ? "pull" : "fetch"} on its own line so that set -e sees it fail`);
  }
  return problems;
}

export function asteriskProblems(name: string, text: string): string[] {
  const problems: string[] = [];
  let section = "";
  for (const [n, line] of lines(text)) {
    const code = line.trim();
    if (!code || code.startsWith(";")) continue;
    if (code.startsWith("[")) {
      section = code;
      continue;
    }
    // A wrapped comment that lost its ";" made Asterisk refuse the whole dialplan (b435176).
    if (!/^(exten|same|include|switch|noload|preload|load|require)\s*=>?/.test(code) && !/^[\w./-]+(\([\w+!-]*\))?\s*=>?/.test(code)) {
      problems.push(`${n}: neither a setting nor a comment (missing ";"?)`);
    }
    // The container clock runs in UTC, so hours must name their zone (9470bca).
    for (const [, args] of code.matchAll(/GotoIfTime\(([^?]*)\?/g)) {
      if (args.split(",").length < 5) problems.push(`${n}: GotoIfTime without a time zone (add Europe/Warsaw)`);
    }
    // At verbose level Asterisk logs every dialplan step, with the API key and callers' numbers (b7cf93f).
    if (name === "logger.conf" && section === "[logfiles]" && /\b(verbose|debug|dtmf)\b/.test(code)) problems.push(`${n}: verbose logging prints secrets and phone numbers`);
  }
  return problems;
}

/** The preview runs made-up patients on a Mac: it must never remind them or read real patients' answers (09effe8). */
export function previewProblems(compose: string): string[] {
  const problems: string[] = [];
  if (!/^\s*SMS_REMINDERS:\s*"off"\s*$/m.test(compose)) problems.push('preview must set SMS_REMINDERS: "off"');
  if (!/^\s*SMS_REQUIRE_ALLOWLIST:\s*"1"\s*$/m.test(compose)) problems.push('preview must set SMS_REQUIRE_ALLOWLIST: "1"');
  return problems;
}

const numberOf = (file: string) => Number(file.split("_")[0]);

/**
 * `before` is the migration files of the branch being merged into, `now` this one's, `changed` those of `before`
 * whose text differs. A database remembers migrations by file name: a renamed one runs again (5b2d33b, 68b7371,
 * a85aa0f), an edited one never does.
 */
export function migrationProblems(before: string[], now: string[], changed: string[]): string[] {
  const problems = [
    ...before.filter((f) => !now.includes(f)).map((f) => `${f}: renamed or removed, but databases have already applied it`),
    ...changed.map((f) => `${f}: edited after merging; databases that applied it will not see the change. Add a new migration.`),
  ];
  const highest = Math.max(0, ...before.map(numberOf));
  const seen = new Set<number>();
  for (const file of now.filter((f) => !before.includes(f))) {
    if (numberOf(file) <= highest) problems.push(`${file}: number it above ${highest}, the last one merged`);
    if (seen.has(numberOf(file))) problems.push(`${file}: two new migrations with one number`);
    seen.add(numberOf(file));
  }
  return problems;
}
