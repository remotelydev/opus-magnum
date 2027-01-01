# attic

Finished code kept for reference. Nothing here is built, linted, tested or deployed, and nothing may import it.

## versum

The one-off move of the clinic from Versum to Horarium, finished on 26.12.2026: browser export scripts, importers
and their tests, as they were in `apps/horarium`. Imports of `../../src/db.js` and the like no longer resolve.

**Never run an import again:** it would overwrite what was entered in Horarium since. The import scripts still
stop at `versum/scripts/versum/closed.ts`; leave that in place.

The imported data stays in Horarium's database (`import_refs`, `import_raw`, `patients.import_data`) and the app
still reads it, for example for a visit's history.
