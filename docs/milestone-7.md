# M7 Hardening and rehearsal

What M7 adds: System health, backups with a tested restore, keep-alive, the SQL suite in CI, a
staging load test and the event-day runbook. The runbook is [runbook.md](runbook.md); it is the
document for organizers.

## System health (`system_health`)

An admin-only page (**System health**, next to All events / Users / Audit log, URL `/health`). It
refreshes every 30 seconds and marks each line plain, amber (attention) or red (act now):

| Line | Amber / red when |
| --- | --- |
| Email queue: queued, due now, sending, oldest due | red if any job has been `sending` for over 10 minutes |
| Failed emails (24 h) | amber if any |
| SES sandbox | amber while `app_config.email.sandbox` is true |
| Email worker (pg_cron) | red if the last run failed or is older than 10 minutes |
| Last backup / last good backup | red if none or the latest failed; amber if older than 26 hours |
| Unfinished scans, scans in the last hour | red if a scan claim never completed |
| Minimum client version, open events, forced-open days, active admins and volunteers, database size | information |

Backup runs are recorded in `private.backup_runs`, written by the backup workflow only.

## Backups and restore (plan §16)

- `scripts/backup/dump.sh`: data-only `pg_dump` of `public` + `private`, and of `auth.users`,
  `auth.identities`, `auth.mfa_factors`. The output is a tar with a manifest, encrypted with `age` to
  `AGE_RECIPIENT`.
- `.github/workflows/backup.yml`: runs nightly 20:30 UTC (02:00 IST), every 2 hours when
  `BACKUP_EVERY_2H=true`, and by hand. It uses pg_dump 17, signs in to AWS through GitHub OIDC (role
  `hncc-backup-writer`, which can only `PutObject` under `staging/` and `production/`), uploads to
  the S3 bucket in the personal AWS account, then records the run.
- `scripts/backup/restore.sh`: refuses a non-empty target, then restores both dumps in one
  transaction and prints counts.
- `.github/workflows/keepalive.yml`: `select 1` every two days.

**Bucket** `hncc-event-manager-backups-757627337263` (ap-south-1): public access blocked, owner
enforced, SSE-S3, TLS-only bucket policy, objects expire after 30 days.

### Restore drill (local, 2026-12-09): passed

1. Seeded a local stack (3 events, 6 participants, 7 check-ins, 12 scans, 13 audit rows, 3 staff
   with 1 MFA factor, 7 tokens), then backed it up with a throwaway age key.
2. Ran `supabase db reset` (schema only), then `restore.sh`.
3. Every count matched. A second restore was refused. Identity sequences continued (next audit id 14).
4. In the app, the admin signed in with the **restored** TOTP factor and saw identical dashboard
   numbers. A volunteer signed in and reached the scanner.

The drill against a real S3 backup needs the user's age key and the `SUPABASE_DB_URL` secret (see
below).

## SQL tests in CI

`tests/sql/run.sh` bootstraps a plain Postgres (`tests/sql/support/bootstrap.sql` stands in for the
Supabase roles, `auth`, `vault`, `cron`), applies every migration, and runs every suite plus the
concurrency script. It refuses to run against a database that already has the `authenticated` role,
so it can never touch a real Supabase database. CI runs it on `postgres:17-alpine`. It also passes
on 16. New suite: `system_health_rls.sql` (volunteer denied, private table denied, admin numbers,
no-MFA admin denied).

## Load test (plan §17), staging 2026-12-10

`scripts/loadtest/`: `setup.mjs` seeds a separate "Load Test" event (20 volunteers, 1 MFA admin,
400 approved participants with tokens, no email). `scan-load.js` is the k6 script.
`teardown.mjs --verify` checks for duplicates, then `teardown.mjs` deletes everything.

| Metric | Target | Result |
| --- | --- | --- |
| Scan round trip p95 | < 800 ms | **387 ms** (median 180, p99 496, max 685) |
| Dashboard p95 (5 admins polling every 5 s) | | 351 ms |
| 5xx / failed requests | 0 | **0** of 730 |
| Duplicates | 0 | **0**: 440 scans → 400 `checked_in` + 40 `already_checked_in`, 400 rows for 400 participants |
| Unfinished scan claims | 0 | 0 |

10% of passes were scanned twice by different scanners, half of them back to back. The other events
on staging were not touched, and teardown left 0 load-test events, profiles or auth users.

## Security headers

Checked on the staging deployment: CSP `default-src 'self'` with `connect-src` limited to the
Supabase project, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'none'`. Also HSTS (2
years, preload), `nosniff`, `Referrer-Policy: no-referrer`, and `Permissions-Policy` allowing the
camera for this origin only.

## Still open (needs a person)

- **age key:** run `age-keygen -o hncc-backup.key` offline and keep the file in two safe places.
  Send only the `age1…` public key, which becomes the `AGE_RECIPIENT` variable.
- **DB secret:** `gh secret set SUPABASE_DB_URL` with the Session pooler URL. Then run Backup by hand,
  and do the restore drill from S3 into a scratch project (runbook §9).
- **SES production access:** submitted 2026-12-09, pending. Once granted, set sandbox to false
  and do a real-inbox test.
- **Dress rehearsal:** 20 fake participants, 5 volunteers, production config, timed. Then sign-off and
  freeze.
