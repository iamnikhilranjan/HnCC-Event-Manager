# HnCC Event Manager

A web app for running college events end to end: registrations, QR passes, attendance and certificates.
It was built for the Hackathon and Coding Club (HnCC), BIT Sindri, and is used for **CodeCamp 5.0**, a
six-day event with about 300 participants.

**Live:** [events.hnccbits.com](https://events.hnccbits.com). Staff pages need an account. Anyone can
check a certificate at [`/verify`](https://events.hnccbits.com/verify).

## What it does

- **Import participants** from a registration CSV. Columns are mapped once per event, and duplicates and bad rows are flagged before anything is saved.
- **Send QR passes** by email. Each participant gets a personal QR code and a typed backup code. Admins see progress in real time, and bounces are tracked.
- **Scan attendance** on volunteers' phones. Each person is checked in once per day, even when several volunteers scan at the same moment. Attendance windows can be set per day, and corrections are kept in the audit log.
- **Send announcements** filtered by session or by attendance (for example "fewer than 4 days"). Each email is filled in with that person's own attendance, and admins see a live preview before sending.
- **Issue certificates.** Admins upload the club's design and drag the name, event line, date, reference number and QR onto it. They preview it with the longest real names, then generate and email PDFs. Anyone can verify a certificate by its reference number.
- **Dashboard and reports**: live check-in figures, per-day attendance, and CSV exports.
- **Staff accounts with roles.** Admins must use two-factor sign-in (TOTP), volunteers can only scan, and every admin action is audit-logged.

## Tech stack

| Layer | Used |
| --- | --- |
| Front end | React 19, TypeScript, Vite, installable PWA |
| Back end | Supabase: Postgres, Auth, Storage, Edge Functions (Deno) |
| Data access | Postgres functions (RPC) for all writes; row-level security on every table |
| Email | Queue in Postgres, sent by an Edge Function worker on a schedule (`pg_cron`), via Amazon SES or SMTP |
| PDFs and QR | pdf-lib, PDF.js, qrcode, qr-scanner |
| Hosting and ops | Vercel; GitHub Actions for CI, encrypted nightly database backups to S3 and a keep-alive job |

## Engineering highlights

- **Security in the database.** Every write goes through a `security definer` function that checks the caller's role. Admin functions also require a two-factor session. The SQL test suite checks these rules for every role.
- **Concurrency.** A load test fires 440 simultaneous scans for 400 people and gets exactly 400 check-ins with no duplicates. The email queue uses `FOR UPDATE SKIP LOCKED`, so workers never send the same email twice.
- **Safe bulk actions.** Sending to many people means confirming the exact count, and the server rejects the request if the count has changed in the meantime.
- **Privacy.** The public certificate check shows only the status, name, event and issue date, and it is rate limited.
- **Strict CSP.** No inline scripts, no third-party origins, and certificate previews are drawn to images in the browser.

## Repository layout

```
apps/web/            React app (screens, certificate designer, scanner)
packages/shared/     Email rendering shared by the app and the email worker
supabase/migrations/ Database schema, functions and access rules
supabase/functions/  Edge Functions: email worker, QR pass page, certificate check, staff admin, SES events
tests/sql/           SQL tests for access rules and business logic (run in CI)
scripts/             Database backup and the scan load test
docs/                Event-day runbook and milestone notes
```

## Running locally

Requires Node 24, Docker and the Supabase CLI.

```bash
npm install
npx supabase start                      # local Postgres, Auth, Storage, Edge Functions
# copy the printed API URL and anon key into apps/web/.env.local as
# VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
npm run dev                             # http://localhost:5173

npm test                                # web unit tests
npm run typecheck
tests/sql/run.sh                        # SQL tests (against an empty Postgres; see the script header)
```

See [`docs/runbook.md`](docs/runbook.md) for running an event and looking after the system.
