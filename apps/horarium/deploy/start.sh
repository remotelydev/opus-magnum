#!/bin/sh
# Clinic start: apply migrations, then serve. No demo data, ever.
set -e
./node_modules/.bin/tsx scripts/migrate.ts
exec ./node_modules/.bin/tsx src/index.ts
