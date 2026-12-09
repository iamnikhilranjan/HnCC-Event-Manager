#!/usr/bin/env node
// Plan §17 load test, step 3. `--verify` prints the duplicate check; without it, deletes the
// "Load Test" event (cascades participants, tokens, attendance, scans, windows, roster) and every
// @loadtest.invalid account. Same environment as setup.mjs.
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: service } = process.env;
if (!url || !service) throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");

function sql(text) {
  const dir = mkdtempSync(join(tmpdir(), "hncc-lt-"));
  const file = join(dir, "q.sql");
  writeFileSync(file, text, { mode: 0o600 });
  const out = execFileSync("npx", ["supabase", "db", "query", "--remote", "--yes", "--output-format", "json", "--file", file], { encoding: "utf8" });
  return JSON.parse(out.slice(out.indexOf("{"))).rows;
}

if (process.argv.includes("--verify")) {
  console.table(sql(`
    select
      (select count(*) from public.attendance a join public.events e on e.id = a.event_id where e.slug = 'load-test' and a.voided_at is null) as attendance_rows,
      (select count(distinct (a.participant_id, a.day_no)) from public.attendance a join public.events e on e.id = a.event_id where e.slug = 'load-test' and a.voided_at is null) as distinct_participant_days,
      (select count(*) from public.scan_events s join public.events e on e.id = s.event_id where e.slug = 'load-test') as scan_events,
      (select count(*) from public.scan_events s join public.events e on e.id = s.event_id where e.slug = 'load-test' and s.result is null) as unfinished_scans,
      (select jsonb_object_agg(result, n) from (select s.result, count(*) n from public.scan_events s join public.events e on e.id = s.event_id where e.slug = 'load-test' group by 1) r) as results;
  `));
  process.exit(0);
}

const ids = sql(`
  begin;
  delete from public.events where slug = 'load-test';
  commit;
  select id from auth.users where email like '%@loadtest.invalid';
`).map((r) => r.id);
for (const id of ids) {
  const res = await fetch(`${url}/auth/v1/admin/users/${id}`, {
    method: "DELETE", headers: { apikey: service, authorization: `Bearer ${service}` },
  });
  if (!res.ok) throw new Error(`delete ${id} -> ${res.status}`);
}
console.table(sql(`
  select (select count(*) from public.events where slug = 'load-test') as events,
    (select count(*) from auth.users where email like '%@loadtest.invalid') as users,
    (select count(*) from public.profiles where full_name like 'LT %') as profiles;
`));
