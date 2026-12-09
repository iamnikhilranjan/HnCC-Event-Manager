# M6 Dashboard, analytics and reports

Admins now land on **Dashboard** when they open an event. The event tabs are Dashboard,
Participants, Send QR, Scanner (open events), Attendance, Reports, Import CSV and Event settings.
Three links above the event picker are not tied to one event: **All events**, **Users**,
**Audit log** (CR-01 §3). Their URLs are `/events`, `/users` and `/audit`.

## Definitions (plan §6.4, used exactly)

- **Present on day N**: a check-in for that participant and day that has not been voided.
- **Absent on day N**: approved, the day's window has opened, and no such check-in. Days that
  have not opened show "n/a", never absent.
- **Days elapsed**: days whose opening time is in the past.
- **Attendance %**: days attended ÷ days elapsed ("% so far"), and days attended ÷ total days
  ("% of event"). Both appear on the grid, in exports and on the participant profile.

Dashboard counts are over participants who are **currently approved**, so present + absent =
approved on every opened day. A participant withdrawn after checking in no longer counts.

## Dashboard (`dashboard_summary`)

- Refreshes every 10 seconds, and skips the request while the tab is hidden.
- **Today**: present, absent and approved for the live day.
- **Registrations**: registered, approved, pending, rejected, withdrawn.
- **Days**: a strip with present and absent per day; it also shows which day is live, forced
  open or forced closed.
- **Sessions**: registered, approved, present today and average attendance %.
- **QR passes** (approved participants): active QR, emailed, sending, failed or bounced, not sent.
- **QR emails**: a count per state.
- **Recent scans**: the last 10, with the result, the participant and who scanned.

## Attendance grid (`admin_attendance_grid`)

- One row per approved participant, with the check-in time per day. Manual and typed check-ins
  are labelled.
- Shows days attended (for example `2/3`), "% so far" and "% of event".
- **Show** filters to present or absent on any opened day.
- Names link to the participant profile, which also shows both percentages.

## Reports (plan §13)

All four exports are available as **CSV** and **Excel (.xlsx)**:

- **Participants**: code, names, email, roll number, branch, phones, sessions, status, QR version,
  latest email state, bad-address flag, registration time. Extra CSV fields are included only if
  the mapping has **Include in exports** ticked, and appear under their labels.
- **Attendance, one row per participant**: the check-in time for each day, days attended, both
  percentages.
- **Attendance, one row per check-in**: method, who scanned, note, and voided entries with who
  voided them and why.
- **Email log**: every email with its delivery state, attempts and last error.

How the files are built:

- Data comes from paginated RPCs (1000 rows per call). Times are in the event's time zone.
- **Injection guard**: any cell starting with `=`, `+`, `-`, `@`, tab or carriage return gets a `'`
  prefix, in both CSV and XLSX. XLSX cells are also written as inline strings, so Excel never
  treats them as formulas. Checked by opening the files in LibreOffice: a participant named
  `=HYPERLINK(...)` shows as text.
- Filenames follow `code-camp-2k26_attendance_matrix_2026-12-14.xlsx`, with no personal data.
- XLSX is written by `apps/web/src/reports.ts` with no dependency (an uncompressed zip of six XML
  parts). The plan listed ExcelJS or SheetJS:
  - ExcelJS 4.4.0 brings in `unzipper`, which has a high-severity advisory, and adds about 1 MB.
  - SheetJS on npm is outdated.

## All events and Clone (CR-01 §4.5, §4.6)

- A table, newest first, with a status filter and archived events included. Columns: name, dates,
  status, participants, QR sent and present today. Actions: Open, Clone, Close (open events),
  Archive (closed events).
- Close and archive ask for confirmation.
- An archived event leaves the event picker. Opening it from this table shows only Dashboard,
  Attendance and Reports.
- **Clone** asks for a new name, short code and start date, with an option to copy volunteers.
  - It copies the settings, attendance windows (moved to the new dates at the same local
    times), duplicate detection, CSV mapping and email text.
  - It never copies participants, attendance, sessions, QR passes, emails or certificates.
  - The new event is a draft. Its URL name comes from its name, with `-2`, `-3` added if
    already taken.
  - A short code already in use is refused, and the action is audited as `event.clone`.

## Users (plan §12.1 screen 11)

- The list shows name, email, role, status, assigned events and last sign-in, or "Invite not
  accepted".
- **Invite staff**: name, email, role. Admins invited here must set up an authenticator app at
  first sign-in.
- **Deactivate** needs a reason. It works in two steps:
  - The profile is marked inactive, so the next request is refused (every RPC checks this).
  - The `admin-users` function bans the Auth user, so tokens cannot be refreshed and sign-in is
    refused.

  **Reactivate** undoes both.
- **Change role** needs a reason.
- You cannot deactivate yourself or change your own role, and the last active admin cannot be
  removed.
- Every change is audited: `staff.provision`, `staff.deactivate`, `staff.reactivate`,
  `staff.role_change`.
- A deactivated person sees the same "check your email and password" message as a wrong password.
  Auth reports a ban even when the password is wrong, so a specific message would reveal which
  staff emails exist.

## Audit log (plan §12.1 screen 12)

- Newest first, 50 at a time, with **Load older entries**.
- Filters: action, who, record type.
- **Details** shows the record ID and the before and after values.
- The log stays append-only: admins can read it but not update it (tested).

## Tests

- `tests/sql/dashboard_reports_rls.sql`:
  - Dashboard totals, per-day present and absent, sessions, QR and email counts are compared
    with independent SQL. It also checks that present + absent = approved on each opened day,
    and that a day not yet opened has no absent count.
  - Grid percentages and paging; a voided check-in is not counted.
  - Report rows, export extras, and that the server does not change a hostile name.
  - Clone: windows moved by exactly the date difference at the same local time; mapping and
    email text copied; no data copied; volunteers copied only when asked; URL-name suffix;
    duplicate and invalid short codes refused; audited.
  - Users: self-change guards, reason required, the last-admin guard, deactivate and reactivate,
    role changes, provisioning, audit rows.
  - Audit log filters and paging.
  - Every new RPC is denied to volunteers, to admins without MFA, and to anonymous callers.
- `apps/web/src/reports.test.ts`:
  - The injection guard and CSV quoting.
  - CRC-32, and that the zip reads back with every part.
  - Hostile text in XLSX stays inert.
  - Filename format and pagination.
- Checked by hand in Chrome against the local stack:
  - Dashboard numbers match the grid.
  - The absent filter.
  - All eight downloads, opened in LibreOffice.
  - Clone with volunteers, and the duplicate short-code message.
  - Close, archive, then open read-only.
  - Invite (the email arrived in Mailpit).
  - Deactivate: sign-in refused. Reactivate: lands on the scanner again.
  - Role change and the audit log filters.

## Deploy

- Apply `20261209180000_dashboard_reports.sql`. It also recreates `admin_events()` so it returns
  each event's time zone.
- Redeploy the `admin-users` function. It now also handles `invite` and `set_active`, and allows
  `APP_ORIGIN` as a CORS origin.
- No new secrets.
