#!/usr/bin/env bash
# Encrypted data backup (plan §16). Schema lives in supabase/migrations, so only DATA is dumped:
#   app.dump   schemas public and private (every app table, including audit_logs and backup_runs)
#   auth.dump  auth.users, auth.identities, auth.mfa_factors (staff accounts and their TOTP factors)
# Both go into one tar, encrypted to an age public key. Nothing unencrypted is left behind.
# Vault secrets, function secrets and cron schedules are NOT in the backup (see docs/runbook.md).
#
#   DB_URL=postgresql://...  AGE_RECIPIENT=age1...  scripts/backup/dump.sh <label> <out-dir>
# Prints the path of the .tar.age file.
set -euo pipefail
label="${1:?label, e.g. staging}"
out="${2:?output directory}"
: "${DB_URL:?DB_URL is required}" "${AGE_RECIPIENT:?AGE_RECIPIENT is required}"
case "$AGE_RECIPIENT" in age1*) ;; *) echo "AGE_RECIPIENT must be an age public key (age1...)" >&2; exit 2 ;; esac

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
stamp="$(date -u +%Y%m%dT%H%M%SZ)"

pg_dump "$DB_URL" --format=custom --data-only --no-owner --no-privileges \
  --schema=public --schema=private --file="$work/app.dump"
pg_dump "$DB_URL" --format=custom --data-only --no-owner --no-privileges \
  --table=auth.users --table=auth.identities --table=auth.mfa_factors --file="$work/auth.dump"
printf '{"label":"%s","created_at":"%s","pg_dump":"%s"}\n' "$label" "$stamp" "$(pg_dump --version)" > "$work/manifest.json"

mkdir -p "$out"
file="$out/hncc-$label-$stamp.tar.age"
tar -C "$work" -cf - manifest.json auth.dump app.dump | age --encrypt --recipient "$AGE_RECIPIENT" --output "$file"
echo "$file"
