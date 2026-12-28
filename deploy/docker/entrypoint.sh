#!/bin/sh
# Apply database migrations, then run the server (or whatever command was given).
set -e
if [ "${MIGRATE:-1}" != 0 ] && [ "$1" = node ]; then
  [ -n "$DATABASE_URL" ] || { echo "Tabdoor: set DATABASE_URL (postgresql://user:password@host:5432/db)" >&2; exit 1; }
  tries=0
  # Waits for a database that is still starting (about a minute).
  until out="$(cd /opt/prisma && ./node_modules/.bin/prisma migrate deploy 2>&1)"; do
    tries=$((tries + 1))
    if [ "$tries" -ge 30 ]; then
      echo "$out" >&2
      echo "Tabdoor: database migration failed" >&2
      exit 1
    fi
    sleep 2
  done
  echo "$out" | grep -E 'Applying migration|No pending migrations|applied' | sed 's/^/Tabdoor: /' || true
fi
exec "$@"
