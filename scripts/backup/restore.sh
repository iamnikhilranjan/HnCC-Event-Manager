#!/usr/bin/env bash
# Restore drill / disaster recovery (plan §16). The TARGET must be a fresh project (or local stack)
# with every migration applied and NO app data yet; the script refuses otherwise.
#
#   TARGET_DB_URL=postgresql://...  AGE_IDENTITY=/path/to/key.txt  scripts/backup/restore.sh <file.tar.age>
#
# Order: auth rows first (profiles reference auth.users), then app data, all in ONE transaction.
set -euo pipefail
file="${1:?backup file (.tar.age)}"
: "${TARGET_DB_URL:?TARGET_DB_URL is required}" "${AGE_IDENTITY:?AGE_IDENTITY (private key file) is required}"

existing="$(psql "$TARGET_DB_URL" -XtAc "select (select count(*) from public.events) + (select count(*) from public.profiles)")"
if [ "$existing" != "0" ] && [ "${FORCE_RESTORE:-}" != "yes" ]; then
  echo "Refusing: the target already has events or staff profiles. Restore only into an empty, migrated database." >&2
  exit 2
fi
existing_users="$(psql "$TARGET_DB_URL" -XtAc "select count(*) from auth.users")"
if [ "$existing_users" != "0" ] && [ "${FORCE_RESTORE:-}" != "yes" ]; then
  echo "Refusing: the target already has auth users." >&2
  exit 2
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
age --decrypt --identity "$AGE_IDENTITY" "$file" | tar -C "$work" -xf -
cat "$work/manifest.json"

# One transaction for everything: a failure leaves the target exactly as it was.
# app_config rows are seeded by the migrations; the backup's values replace them.
{
  echo "begin;"
  echo "delete from public.app_config;"
  pg_restore --data-only --no-owner --no-privileges --file=- "$work/auth.dump"
  pg_restore --data-only --no-owner --no-privileges --file=- "$work/app.dump"
  echo "commit;"
} | psql "$TARGET_DB_URL" -X -q -v ON_ERROR_STOP=1 >/dev/null

psql "$TARGET_DB_URL" -XtA <<'SQL'
select 'events ' || count(*) from public.events
union all select 'participants ' || count(*) from public.participants
union all select 'attendance ' || count(*) from public.attendance
union all select 'audit_logs ' || count(*) from public.audit_logs
union all select 'staff ' || count(*) from public.profiles;
SQL
echo "Restored. Re-create Vault secrets and function secrets before sending email (docs/runbook.md)."
