# M2 CSV field mapping

In a selected event, open **Import CSV**, choose a CSV, and confirm the
column mappings. The file and preview samples stay in the browser until **Review rows** is
selected. Supabase validates and stores the mapping for that event. Name and Email are
required, and Roll number is required for roll-number identity events.

Saved headers are reused on the next upload. New or renamed headers are
highlighted for review. Extra field labels and display/export preferences
are stored with the mapping.

The review sends the raw rows to the authorized validator. It returns row
issues and classifications without creating participants. Review results
remain in the browser for this session.

Persisted import batches, duplicate resolution, session matching, and
participant commit are still pending.
