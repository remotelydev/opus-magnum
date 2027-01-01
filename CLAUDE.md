# Working notes for Claude

## Horarium: Bartosz checks every change on his Mac, without commands

- A launchd watcher on Bartosz's Mac (`apps/horarium/preview/install.sh`) checks GitHub every 2 minutes and rebuilds the local preview at http://127.0.0.1:8791 from the **most recently updated open pull request** (or `main` when none is open). Demo data only, its own database, its own clone in `.preview/src`; it never touches his working copy.
- A Horarium task is finished only when he can check it there. After pushing, read `/Users/bartosz/Projects/opus-magnum/.preview/status.json` with the device folder tools (the folder is approved). Wait until it shows `"state":"ok"` with your PR's head `sha`. On `"failed"`, read `.preview/watch.log`, fix and push again.
- With a shell on the Mac, don't write your own polling loop: run `apps/horarium/preview/wait.sh <sha>` (in the foreground, Bash timeout 600000). It wakes the watcher and returns as soon as the build is ready, failed or already replaced.
- Then tell him the change is live at http://127.0.0.1:8791. Never ask him to pull, check out a branch or run a command to see it.
- Only one PR is shown at a time: the one pushed last. If another thread pushed after you, say which PR the preview shows.
- The public tunnel is off by default. He starts it himself when he wants to show the app to others: `apps/horarium/preview/share.sh` (and `share.sh stop`).

## Horarium: SQL and shell

- Before writing SQL, read `apps/horarium/docs/schema.md` instead of querying `information_schema`.
- SQL for the clinic server goes to `psql` on stdin, never nested in quotes: `ssh <host> 'cd ~/opus-magnum/apps/horarium/deploy && docker compose exec -T db psql -U horarium -d horarium -X -v ON_ERROR_STOP=1' <<'SQL'`.
- The Mac's shell is zsh: quote globs (`--include='*.ts'`); a glob that matches nothing fails the whole command.

## Horarium: no more Versum imports

- The clinic works on the real database. Never import anything from Versum again, never run `import-versum-*` (kept for reference in `apps/attic/versum`), and never remove or get around the guard in `apps/attic/versum/scripts/versum/closed.ts`. If Bartosz asks for an import, warn him first that it would overwrite data entered in Horarium.

## Fixing a bug

Add the check that would have caught it in the same change, then put the bug back once and see it fail. `docs/guardrails.md` lists the checks.
