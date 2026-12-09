# M2 CSV import

In a selected event, open **Import CSV**, choose a CSV, and confirm the
column mappings. The file and preview samples stay in the browser until **Review rows** is
selected. Supabase validates and stores the mapping for that event. Name and Email are
required, and Roll number is required for roll-number identity events.

Saved headers are reused on the next upload. New or renamed headers are
highlighted for review. Extra field labels and display/export preferences
are stored with the mapping.

## Review and commit

`import-validate` normalises and classifies every row against the event's stored
participants, sessions and aliases. It compares only the columns the mapping supplies,
plus sessions and extra fields. Review states:

| State | Default | Admin choice |
|---|---|---|
| New | Imported | Untick to skip |
| Unchanged | Skipped | — (re-uploading a committed file changes nothing) |
| Changed | Skipped, field diff shown | Tick **Update** to overwrite the mapped fields |
| Duplicates (in file) | Whole group skipped | Keep first, keep latest, keep first and add all sessions, or different people (not offered when rows share a roll number) |
| Possible duplicates | Skipped | Tick **Import as new** |
| Errors | Never imported | — |

**New sessions detected** lists sessions that match no session or alias in the event.
Each can be created or recorded as another name (alias) for an existing session.

`import_commit(batch_id, resolutions, session_map)` applies the decisions in one
transaction. It assigns sequential participant codes, creates sessions and aliases,
and stores a snapshot of every updated registration. It also writes one
`import.commit` audit entry with the added, updated, skipped, session and alias counts.
Anything registered or edited after the review makes it stale (`PT409`). Retrying the
same request returns the original result.

## Import history and undo

**Import history** lists committed imports. Only the latest import can be undone, and only
while none of its participants has been approved or edited. Undo removes the participants
it added, restores updated registrations and their sessions, and removes the sessions
and aliases it created. Numbering continues from the highest code still in use. It is
audited as `import.rollback` with the optional reason.

## Verified

- `tests/sql/import_commit_rls.sql` and `tests/sql/import_resolution_rls.sql` cover
  update, merge, aliases, possible duplicates, stale reviews, retries, rollback ordering,
  approval blocking, and volunteer and non-MFA denial. All SQL suites pass from a fresh
  database.
- `apps/web/src/importReview.test.ts` checks `tests/fixtures/dirty-import.csv` (bad emails,
  phone formats, in-file and database duplicates, comma-separated sessions, day-first dates)
  for the expected states. It also checks that re-uploading a committed file is all unchanged,
  and that a 400-row export reviews in under a second.
- In Chrome against a local Supabase stack: base import, dirty import with merge, update
  and alias decisions, re-upload, and undo all behaved as above.

## Pending

- A real anonymised 400-row export (plan Q3) to replace the synthetic one.
- Apply `20261209130000_import_resolution.sql` and deploy `import-validate` to staging.
  The migration clears pending (uncommitted) reviews.
