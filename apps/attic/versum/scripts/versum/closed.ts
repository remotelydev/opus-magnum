// The move from Versum is over (26.12.2026): the clinic works in Horarium's database, and another import would
// overwrite what was entered since. Every import script stops here, before it opens the database.
// Typed void, not never: with never TypeScript reads the rest of each script as unreachable and rejects it.
export function refuseVersumImport(): void {
  console.error(
    [
      "UWAGA: import z Versum jest zamknięty (od 26.12.2026).",
      "Klinika pracuje już na prawdziwej bazie Horarium. Ponowny import nadpisałby dane wpisane po przeniesieniu:",
      "pacjentów, wizyty, płatności i diagramy. Nic nie zostało zmienione.",
    ].join("\n"),
  );
  process.exit(1);
}
