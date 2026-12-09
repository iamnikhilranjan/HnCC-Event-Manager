# M4 QR passes and the email queue

Open an event and choose **Send QR**. Sending only works while the event is **open**.

## Sending

- Groups, each with a live count: everyone without a QR yet, failed emails to retry, everyone in a
  session, and everyone. "Everyone" re-sends to people who already have a QR.
- **Review** lists who is skipped and why: rejected, withdrawn, bounced address, spam complaint,
  or an email already in progress. Imported participants in the group are approved as part of the send.
- Above 50 recipients the admin types the count. The server works out the recipients again and
  refuses the send if the count changed (`admin_send_qr`, PT409).
- A single participant: **Send QR / Resend QR** on their profile. When adding a walk-in there is an
  option to send their QR straight away.
- Every send is in the audit log (`email.send_qr`). Approvals made by a send are logged too.

## Tokens (plan §8)

- 128-bit Crockford base32 tokens (26 characters). Only the sha256 is stored.
- The token is issued **when the worker claims the email**, not at queue time. Issuing a token revokes
  the previous one, so each participant has at most one active QR. If the email never goes out, its
  token is revoked (`not_sent`).
- QR payload: `https://<app-domain>/p/<token>`, error correction Q, 600 px PNG.
- Typed fallback code: the same token in groups of four (`7K3M-Q9XD-…`). Input is normalised:
  case, dashes and spaces are ignored, and I/L→1, O→0.

## Queue and worker (plan §10)

- `email_jobs` is the queue. Each job has an idempotency key (`qr_pass:<participant>:<n>`).
- `supabase/functions/email-worker`:
  - Accepts the `X-Cron-Secret` header (for pg_cron) or an admin session with MFA.
  - Claims `EMAIL_BATCH` jobs (default 10) with `for update skip locked`.
  - Builds the MIME message: text and HTML parts, the QR inline (CID) and attached as `pass.png`.
  - Sends through SES v2 with `aws4fetch`, at `SES_RATE` emails per second (default 1).
- While a bulk send runs, the Send QR tab calls the worker until nothing is due, and shows a progress
  bar and a count per state.
- Retries back off 1 min, 5 min, 30 min, then 2 h. The fifth failed attempt is final.
- If SES rejects the address, the participant is marked `email_bad`. A sandbox "not verified" error
  fails the job but does not mark the address as bad.
- Jobs stuck in `sending` for 10 minutes are claimed again.

## Email text

The **QR email text** editor sits below the queue. It shows a live preview and lists the allowed
placeholders: `{{name}} {{event_name}} {{participant_code}} {{sessions}} {{date_range}} {{venue}}
{{daily_time}} {{pass_link}} {{extra.<key>}}`.

Unknown placeholders are blocked in the browser and again by the server. The system footer cannot be
removed. It contains the QR, the typed code, the pass link, and the line that a newer email replaces
the old QR.

## Pass page

`/p/<token>` is public. The `pass` function calls `pass_lookup`, rate limited to 30 per minute per
client. Clients are identified by a hashed IP, not the IP itself.

The page shows the name, participant code, QR, typed code, dates, venue and sessions. It never shows
the email, phone or roll number. A replaced, inactive or unknown token gets a plain message.

`vercel.json` sends `Cache-Control: no-store` on `/p/*`.

## Function secrets

`SES_AWS_ACCESS_KEY_ID`, `SES_AWS_SECRET_ACCESS_KEY`, `SES_REGION`, `SES_FROM`, `SES_CONFIG_SET`,
`SES_RATE`, `EMAIL_BATCH`, `CRON_SECRET`, `APP_ORIGIN`, `ALLOWED_ORIGINS`.

For local use only: `EMAIL_TRANSPORT=smtp`, `SMTP_HOST`, `SMTP_PORT`. These send plain SMTP to the
local Mailpit container.

## Verified locally

- Bulk send of 59 emails: delivered to Mailpit in about 12 s at 5 per second, one email per person.
  The QR in a received email decodes to the matching pass link, and the attachment matches the inline
  image.
- A worker crash in the middle of a batch: the stuck jobs were claimed again, given fresh tokens, and
  each person still got exactly one email.
- Resend from the profile issues QR version 3. The old link then shows "This pass has been replaced";
  an unknown token shows "not valid".
- Checks: 13 SQL suites (`tests/sql/qr_email_rls.sql` covers tokens, scope, confirm counts, backoff,
  feedback and the pass lookup), 17 Vitest tests, typecheck and build.

## SES feedback (`ses-events`)

Public function (`verify_jwt = false`). It accepts a message only if:
- it comes from the topic in `SES_SNS_TOPIC_ARN`;
- its signing certificate is on an `sns.<region>.amazonaws.com` HTTPS URL;
- its SNS signature (version 1 or 2) verifies;
- it is less than a day old.

Subscription confirmations are followed only to SNS URLs. Bounce, Complaint and Delivery events call
`email_record_feedback`; other event types are ignored.

## Scheduled worker

`email-worker` is deployed with `verify_jwt = false`: the pg_cron call has no user JWT, so the gateway
would reject it. The function authenticates every call itself (cron secret, or an admin JWT checked
with `can_access_admin`).

Migration `20261209160000` schedules `private.kick_email_worker()` every minute with pg_cron. It calls
the worker (pg_net, `X-Cron-Secret`) only when an email is due. It needs two Vault secrets:
`email_worker_url` (`https://<ref>.supabase.co/functions/v1/email-worker`) and `cron_secret` (same
value as the function secret `CRON_SECRET`). Without them it does nothing.

## Not done yet

- **"Send a test to me".**
- **No real QR email can go out until SES production access is granted.** `app_config.email.sandbox`
  stays `true` until then, and the Send QR tab shows a test-mode banner.
