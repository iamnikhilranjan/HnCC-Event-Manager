# M1 Staff sign-in

- The staging Gmail account successfully signed in as an active Volunteer.
- Supabase verifies credentials and row-level security limits staff to their
  own active profile before admin MFA. A verified admin can read staff profiles.
- Admins enroll their authenticator with a setup key or select an existing
  authenticator, then enter a six-digit code. The database checks both the
  active Admin role and the session's second-factor assurance level.
- The profile and MFA migrations were verified on isolated PostgreSQL with
  `tests/sql/staff_profiles_rls.sql` and then applied to staging.

An approved staging admin and volunteer have been provisioned. Staging
contains a draft Code Camp 2K26 event with an initial volunteer assignment.
Verified admins can select multiple existing active volunteers and assign
them in one operation. A volunteer can see their own assigned event names.
Assignments are idempotent and record an audit entry per newly assigned person.
`tests/sql/event_volunteers_rls.sql` exercises roster isolation, retries,
auditing, and the second-factor requirement.

Volunteer sign-in and Admin authenticator enrollment have been confirmed.
Admins can configure one attendance window per event day from the event picker.
The editor uses the event's configured timezone and saves each change to the
audit log. The database rejects overlapping windows and rejects schedule
access by Volunteers. Code Camp's actual dates and hours are left to the
organizer. `tests/sql/attendance_windows_rls.sql` checks date conversion,
overlaps, authorization, and audited writes.

Staff invitations from the app, participant import, and the remaining event
schema are pending.

## CR-01 event setup

Verified admins can create a draft from dates and a daily window, choose the
duplicate detection field, and configure the certificate threshold. Drafts
include per-event email template defaults. The picker keeps the selected
event in `/e/<slug>/settings`; archived events are hidden from it. Opening,
closing, reopening with a reason, and archiving are audited. Event staff
assignments survive the schema migration, and archived assignments and
attendance windows are read-only.

The existing Code Camp draft can be dated using **Attendance windows → Set
event dates**. The action fills only missing windows and preserves the draft's
roster and existing windows. Confirmed event dates still need to be entered.
Verified admins can invite a volunteer from the event roster. Existing
confirmed volunteers are assigned without a new email. Staging SMTP is
limited to approved SES sandbox recipients.
CSV mapping belongs to M2. Individual and bulk QR sending belong to M4.

Draft date setup accepts an explicit end date. Extending a draft fills newly
added days with the selected default hours. Shortening requires confirmation
if saved windows fall outside the new range, and stores their previous values
in the audit log. Attendance settings show how many event days have windows.
