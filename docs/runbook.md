# Event-day runbook

For the organizers running an event on HnCC Event Manager. Sections 1–7 are for event days.
Sections 8–11 are for whoever looks after the system.

**Who has admin:** see **Users** (link above the event picker). Every admin needs an authenticator app;
an admin without MFA cannot open admin screens. Keep at least two active admins: the app refuses to
deactivate or demote the last one.

## 1. Morning, before the gate opens

1. Sign in as an admin and open **System health**. Everything should be plain (no amber or red):
   - **Email queue**: nothing stuck, no failures in the last 24 hours.
   - **Email worker**: last run a few minutes ago, succeeded.
   - **Last backup**: within the last 26 hours and successful. During event week it should be within
     the last 2 hours (see §10).
   - **Unfinished scans**: 0.
2. Open the event's **Dashboard** and check that today is the live day. If not, open **Event settings**
   and check the attendance window (times are in the event's time zone).
3. Go to **Reports**, download **Participants** (CSV or Excel) and print it, or keep it on a laptop.
   This is the paper fallback for §5.
4. Each volunteer signs in on their phone, opens the **Scanner**, picks the event and scans the
   team's test pass. It shows **Checked in**, then **Already checked in** on a second scan.
   Then void the test check-in from the test participant's profile (reason "test scan"), so the
   day's numbers start at zero.
   - If a phone shows "This app is out of date", tap **Reload**.

## 2. At the gate (volunteers)

| Screen says | Do this |
| --- | --- |
| **Checked in** (green) | Let them in. Read the name aloud if you are unsure it is their pass. |
| **Already checked in** | Shows when and by whom. Let them in if it is the same person. |
| **Not recorded** (no connection) | Nothing was saved. Scan again. Never wave someone in on this screen. |
| **Not found** | Not an HnCC pass, or a mistyped code. Send them to the admin desk. |
| **Old QR** | They have a newer email. Ask for the latest one, or send them to the admin desk. |
| **Not approved** / **Wrong event** | Send them to the admin desk. |
| **Outside check-in hours** | The window is closed. Tell an admin if it should be open. |
| **Not allowed** | This volunteer is not assigned to the event. Ask an admin. |

If the camera fails, type the 26-character code printed under the QR (not the participant code).

## 3. Admin desk

1. **Participants** → search by name, roll number, email or code → open the profile.
2. Confirm identity (college ID).
3. Problems:
   - **Not approved**: approve them if they should be in, and email the pass.
   - **No pass, or an old QR**: **Send QR** → this one person. Sending a pass replaces the old QR.
   - **Anything else, or the line is long**: **Mark present** with a reason. The reason is
     required and goes into the audit log.
4. **Wrong check-in** (wrong person, test scan): **Void** it with a reason. The participant can be
   scanned again afterwards.

Need a day open outside its window (e.g. the session overran)? Use **Event settings → Force open
or close a day**, and clear it when that day is over. A banner reminds you while it is forced
open. A live window always wins over a forced day.

## 4. Lost or stolen phone

**Users** → find the volunteer → **Deactivate** with a reason. It takes effect at once: the phone
can no longer scan or open admin screens, even if it is still signed in, and the account cannot
sign in again. Their earlier check-ins stay valid. To re-enable them on a new phone, use
**Reactivate**.

If an admin's phone is lost, the authenticator is lost with it. Deactivate the admin. Then whoever
looks after the system removes the old factor (Supabase dashboard → Authentication → the user →
MFA factors → delete) and reactivates the admin. The admin enrols a new authenticator at their
next sign-in.

## 5. Wi-Fi down

1. Volunteers switch to mobile data. The scanner shows **Offline** when it has no connection, and
   it never records a check-in it could not confirm with the server.
2. If the system is unreachable for everyone, tick names on the printed list from §1, with the
   time.
3. When it is back, an admin enters each ticked name with **Mark present**, reason
   **"paper list"**. Someone already scanned shows "Already present for that day", which is fine.

## 6. End of each day

1. **Attendance** → **Show: absent** for today. Spot-check against the paper list or the room.
2. **Audit log** → filter today's manual marks and voids. Check that each has a sensible reason.
3. **System health**: no stuck emails; a backup in the last 26 hours.
4. If you forced a day open, clear it in **Event settings**.

## 7. After the final day

1. Download the **Attendance** reports (one row per participant, and one row per check-in) and
   keep them safely.
2. Close the event in **Event settings**. Finalising attendance and certificates are Phase 2
   (M8 onwards).

---

## 8. Backups

- **What:** GitHub Actions workflow **Backup** (`.github/workflows/backup.yml`). It dumps the app
  data (`public`, `private` schemas) and the auth tables (users, identities, MFA factors). It
  encrypts them with **age** to the public key in the `AGE_RECIPIENT` repo variable, and uploads
  to `s3://hncc-event-manager-backups-757627337263/<label>/` (ap-south-1, expires after 30 days).
  The schema itself comes from `supabase/migrations`.
- **When:** nightly at 02:00 IST. Set repo variable `BACKUP_EVERY_2H=true` for event week to also run
  every 2 hours. Set it back to `false` afterwards. You can also run it by hand: Actions → Backup →
  Run workflow.
- **Recorded in:** `private.backup_runs`, shown on **System health**. A failed run is recorded as
  failed and the workflow goes red.
- **Needs:** secret `SUPABASE_DB_URL` (the Session pooler connection string). Variables:
  `AGE_RECIPIENT`, `BACKUP_BUCKET`, `BACKUP_ROLE_ARN`, `AWS_REGION`, `BACKUP_LABEL`. GitHub
  signs in to AWS through OIDC (role `hncc-backup-writer`, write-only to the bucket). No AWS keys
  are stored.
- **The age private key is the only way to read a backup.** Two organizers keep it offline. It is
  never stored in GitHub, Supabase or the repo.
- **Keep-alive:** `.github/workflows/keepalive.yml` runs `select 1` every two days, so a free-tier
  project is not paused between events.

## 9. Restore (disaster recovery or drill)

Restore into an **empty** project only. The script refuses a database that already has events,
staff or auth users.

1. Create a new Supabase project, link it (`npx supabase link --project-ref <ref>`), and push the
   schema (`npx supabase db push`).
2. Download the backup: `aws s3 cp s3://hncc-event-manager-backups-757627337263/<label>/<file>.tar.age .`
   (with credentials that can read the bucket).
3. Restore:
   ```sh
   TARGET_DB_URL='postgresql://…' AGE_IDENTITY=/path/to/age-key.txt scripts/backup/restore.sh <file>.tar.age
   ```
   This runs in one transaction and prints row counts. Compare them with the dashboard you
   expect.
4. Re-create the secrets, which backups do not contain:
   - **Vault** (SQL editor): `select vault.create_secret('<worker url>', 'email_worker_url');` and
     `select vault.create_secret('<random>', 'cron_secret');`
   - **Function secrets** (`npx supabase secrets set …`): `CRON_SECRET` (same value as the vault
     one), `SES_AWS_ACCESS_KEY_ID`, `SES_AWS_SECRET_ACCESS_KEY`, `SES_REGION`, `SES_FROM`,
     `SES_CONFIG_SET`, `SES_RATE`, `SES_SNS_TOPIC_ARN`, `ALLOWED_ORIGINS`, `APP_ORIGIN`.
   - Deploy the functions: `npx supabase functions deploy`.
   - Auth settings: enable TOTP MFA, set the site URL and redirect URLs, and SMTP for invites.
5. Point the web app at the new project (Vercel env `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`),
   redeploy, sign in as an admin (existing MFA keeps working), and check the dashboard.

Restored users keep their passwords and authenticator codes. Sign-in sessions from before the
restore are not valid.

## 10. Event week checklist (system)

- `BACKUP_EVERY_2H=true`; run Backup once by hand and check that **System health** shows it.
- `app_config.email.sandbox` is `false` only once SES production access is granted
  (`update public.app_config set value = '{"sandbox": false}' where key = 'email';`).
- After deploying a frontend change that scanners must have, raise the minimum client version so
  old installs are asked to reload:
  `update public.app_config set value = '{"min_version": "0.7.0"}' where key = 'client';`
  (use the version in `apps/web/package.json`).
- Code freeze: no deploys during event days except fixes agreed by two organizers.

## 11. Load test (repeat before a big event)

Plan §17: 20 scanners, 400 scans in 5 minutes, 5 dashboards polling. It runs on its own "Load Test"
event with `@loadtest.invalid` accounts and does not send email.

```sh
export SUPABASE_URL=https://<ref>.supabase.co SUPABASE_ANON_KEY=… SUPABASE_SERVICE_ROLE_KEY=… STATE_FILE=/private/dir/state.json
node scripts/loadtest/setup.mjs                    # needs the CLI linked to the same project
docker run --rm -i --user "$(id -u)" -v /private/dir:/state:ro grafana/k6 run - < scripts/loadtest/scan-load.js
node scripts/loadtest/teardown.mjs --verify        # attendance_rows must equal distinct_participant_days
node scripts/loadtest/teardown.mjs                 # deletes the event and accounts
shred -u /private/dir/state.json
```

Result on staging, 2026-12-10: scan p95 387 ms (target < 800 ms), dashboard p95 351 ms, 0 errors,
440 scans → 400 check-ins and 40 "already checked in", 0 duplicates.

## 12. Email fallback: Gmail while SES is not approved

The email worker can send through Gmail (SMTP over TLS, port 465) instead of Amazon SES. The
email is the same pass email; only the sender changes to `hnccbits@gmail.com`. Limits: about
500 emails a day. Bounces arrive as emails in the Gmail inbox, not in the app, so check the
inbox after a send.

One-time setup (the app password never goes in the repo or in chat):
1. On hnccbits@gmail.com: turn on 2-Step Verification, then Google Account → Security →
   App passwords → create one for "HnCC Event Manager".
2. Store it as a function secret:
   ```sh
   read -rs P && npx supabase secrets set --project-ref <ref> SMTP_PASSWORD="$P"; unset P
   npx supabase secrets set --project-ref <ref> SMTP_USER=hnccbits@gmail.com
   ```

Switch to Gmail: `npx supabase secrets set --project-ref <ref> EMAIL_TRANSPORT=smtps SES_RATE=0.5`.
Also set `app_config.email.sandbox` to `false`, so the Send QR page stops warning about SES.
Then send from **Send QR** as usual.

Switch back to SES once production access is granted:
`npx supabase secrets set --project-ref <ref> EMAIL_TRANSPORT=ses SES_RATE=1`.

If Gmail refuses because of its daily limit or a temporary block, the jobs go back to the queue
and are retried later. A wrong app password marks the job failed and pauses the batch. Fix the
secret, then use **Send QR → Retry failed emails**.
