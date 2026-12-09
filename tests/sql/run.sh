#!/usr/bin/env bash
# Runs every migration and SQL suite against an EMPTY plain Postgres database (CI service container
# or a throwaway Docker one). Connection from the usual PG* variables. NEVER point it at Supabase.
#   docker run -d --name hncc-pg -e POSTGRES_PASSWORD=pw -p 55432:5432 postgres:16-alpine
#   PGHOST=127.0.0.1 PGPORT=55432 PGUSER=postgres PGPASSWORD=pw PGDATABASE=postgres tests/sql/run.sh
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
psql=(psql -v ON_ERROR_STOP=1 -q -X)

if [ "$("${psql[@]}" -tAc "select count(*) from pg_roles where rolname = 'authenticated'")" != "0" ]; then
  echo "Refusing to run: this database already has Supabase roles. Use an empty scratch database." >&2
  exit 2
fi

"${psql[@]}" -f "$root/tests/sql/support/bootstrap.sql"
for file in "$root"/supabase/migrations/*.sql; do
  echo "migrate $(basename "$file")"
  "${psql[@]}" -f "$file"
done

fail=0
for test in "$root"/tests/sql/*.sql; do
  if output=$("${psql[@]}" -f "$test" 2>&1); then
    echo "PASS $(basename "$test")"
  else
    echo "FAIL $(basename "$test")"
    echo "$output" | tail -5
    fail=1
  fi
done

if [ "$fail" = 0 ]; then
  "$root/tests/sql/concurrency.sh"
fi
exit "$fail"
