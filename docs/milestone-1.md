# M1 Staff sign-in

- The staging Gmail account successfully signed in as an active Volunteer.
- Supabase verifies credentials and row-level security limits staff to their
  own active profile before admin MFA. A verified admin can read staff profiles.
- Admins enroll their authenticator with a setup key or select an existing
  authenticator, then enter a six-digit code. The database checks both the
  active Admin role and the session's second-factor assurance level.
- The profile and MFA migrations were verified on isolated PostgreSQL with
  `tests/sql/staff_profiles_rls.sql` and then applied to staging.

An individual staging admin account is needed to test authenticator
enrollment end to end. Staff provisioning, audit logging, and the remaining
event schema and role tests are pending.
