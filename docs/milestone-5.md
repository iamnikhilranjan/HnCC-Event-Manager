# M5 Scanner and attendance

Volunteers see the scanner as soon as they sign in. Admins open an event and choose **Scan**. The
**Scan** tab appears only while the event is **open**.

## Scanning

- The camera uses `qr-scanner`. It prefers the back camera, offers a torch where the phone has one,
  and holds a wake lock while scanning.
- A QR is accepted only if it is `https://<this app's host>/p/<token>`. Any other QR shows
  "That is not an HnCC pass." without calling the server.
- **Typed code** is the fallback. It accepts the 26-character pass code, with or without dashes.
  The short participant code (`CC26-0001`) is not accepted, because it is printed on the pass and
  is easy to guess.
- The same token within 3 seconds is ignored, so the camera doesn't fire twice.
- A volunteer with more than one event picks one. The phone remembers the choice
  (`hncc.scanEvent`).

## What the volunteer sees (decision D4)

| Screen | When |
| --- | --- |
| Blue **Checked in** | The server recorded attendance. Closes itself after 1.5 s. |
| Yellow **Already checked in** | Already present today; shows the first scan time and who scanned. |
| Red | Not found, Old QR (revoked), Not approved, Event closed, Outside check-in hours, or Wrong event (the screen names the pass's event). |
| Grey **Not recorded** | Network error, offline, or no answer within 6 s. Nothing is assumed. |

Every screen except the blue one stays until tapped. Only an answer from the server shows blue.
There is no offline queue.

## Retries and idempotency (plan §8.3, §24)

- Each attempt has a `client_scan_id`. If a pass came back **Not recorded**, scanning it again
  within 2 minutes reuses the same id. If the first request had in fact committed, the server
  replays the stored answer, so the volunteer sees blue and no second row is written.
- An id is never reused after the server has answered.
- `scan_check_in` steps, in order:
  1. Authorise (`can_scan`).
  2. Claim the `scan_events` key.
  3. Look up the token (found and not revoked).
  4. Check the event matches.
  5. Check the participant is approved and the event is open.
  6. Pick the day.
  7. Insert attendance with `on conflict do nothing`.
  8. Store the answer.

  Replaying an id that belongs to another scanner or event is refused.
- One attendance row per participant per day: a partial unique index on
  `(participant_id, day_no) where voided_at is null`.

## Day selection

`current_day(event)` picks:

1. A day whose window is live now.
2. Otherwise, a day an admin has forced open.

A live window always beats a forced-open day, so an override left on from yesterday cannot record
today's scans against yesterday. A forced-closed day is never chosen.

## Admin tools

- **Profile › Attendance**: each day shows Present, Absent or Not started, with every record (time,
  method, who scanned).
  - **Mark present** needs a note and only works for days that have started.
  - **Void** needs a reason. After a void, the participant can be scanned again.
  - Both are audited: `attendance.manual_mark` and `attendance.void`.
- **Settings › Force open or close a day**: Normal, Force open or Force closed per day.
  - While any day is forced open, a banner with **Clear** buttons stays on the page.
  - Changes are audited as `event.day_override`.
- Scan logs (`scan_events`) and attendance can be read only by admins. Volunteers reach them only
  through the RPCs, which return just the fields the scanner shows. Extra fields appear only when
  the field mapping has `showOnScan`.

## Version gate

`app_config.client.min_version` (starts at `0.0.0`). The scanner compares it with the build's
version (`__APP_VERSION__` from `apps/web/package.json`, now `0.5.0`). If the build is older, the
scanner asks the volunteer to reload. To force an update on the day, raise the value in
`app_config`.

## Tests

- `tests/sql/scanner_attendance_rls.sql` covers:
  - every scan result, and that a replay returns the identical answer;
  - a stale forced-open day, checked 20 times;
  - revoked tokens, the wrong event, an unassigned volunteer, and an admin without MFA;
  - that RLS hides the tables from volunteers;
  - manual mark, void then re-scan, force closed, a closed event, and `admin_day_overrides`.
- `tests/sql/concurrency.sh` (scratch database only, never staging) uses an advisory-lock barrier.
  It checks three cases:
  - 50 different ids for the same person give exactly 1 check-in and 49 duplicates;
  - 8 retries with the same id give identical answers and one log row;
  - 10 clients × 40 people give 400 rows.
- `apps/web/src/scanLogic.test.ts` covers token parsing, QR origin checks, id reuse, the debounce,
  and the version compare.
- Checked by hand in Chrome against the local stack, with a fake camera:
  - **Camera**: a camera scan checked in, and the same QR again showed yellow.
  - **Typed codes**: each wrong code gave its red screen, and the short participant code was
    rejected.
  - **Network**: offline showed "Waiting for connection", and a blocked request showed
    "Not recorded" with no row written.
  - **Lost response**: a response lost after the commit showed "Not recorded". The retry showed
    blue, and only one row was written.
  - **Admin tools**: manual mark, void then re-scan, and the override banner.

## Not done yet

- PWA install on iPhone and decode speed on real Android phones need testing by hand on the devices.
- There are no Playwright end-to-end tests; the browser checks above were scripted over Chrome
  DevTools.

## Deploy

Apply `20261209170000_scanner_attendance.sql` with `supabase db push`. The migration needs no new
secrets or functions.
