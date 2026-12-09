# M1 Staff sign-in

The staging home page accepts a staff email and password. Supabase Auth
verifies the credentials and row-level security limits signed-in users to
their own active profile. Roles are managed server-side. The current
staging account still needs a profile assignment.

The migration is applied to staging. The rollback-only test
`tests/sql/staff_profiles_rls.sql` passed on isolated PostgreSQL. A read-only
staging query verified the deployed policy and SQL grants.

Admin MFA enrollment, staff provisioning, audit logging, and the remaining
event schema and role tests are pending.
