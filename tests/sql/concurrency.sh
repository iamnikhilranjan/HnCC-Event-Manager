#!/usr/bin/env bash
# Scan concurrency harness (plan §17 and §24; port of hncc-agent-handoff/reference/concurrency-harness.sh).
#
# Needs a scratch database with every migration applied. Connection comes from the usual PG*
# environment variables (PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE). NEVER point it at staging
# or production: it inserts fixtures and truncates attendance.
#
# WHY THE BARRIER MATTERS: separately launched clients otherwise connect and commit one after another,
# every case passes, and the idempotency race (§24 V1) stays invisible. Each client takes a SHARED
# advisory lock that the controller holds EXCLUSIVELY, so all of them enter scan_check_in together.
set -uo pipefail

PSQL="psql -X -q -tA -v ON_ERROR_STOP=1"
LOCK=4242
EVENT=96000000-0000-4000-8000-0000000000e1
VOLUNTEER=96000000-0000-4000-8000-000000000002
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT
failures=0

$PSQL <<'SQL' >/dev/null
delete from public.events where id = '96000000-0000-4000-8000-0000000000e1';
insert into auth.users (id) values ('96000000-0000-4000-8000-000000000002') on conflict do nothing;
insert into public.profiles (id, full_name, role) values ('96000000-0000-4000-8000-000000000002', 'Harness Volunteer', 'volunteer')
  on conflict do nothing;
insert into public.events (id, name, slug, code_prefix, total_days, min_days_for_certificate, status)
  values ('96000000-0000-4000-8000-0000000000e1', 'Harness', 'harness', 'HX', 1, 1, 'open');
insert into public.event_staff (event_id, profile_id) values ('96000000-0000-4000-8000-0000000000e1', '96000000-0000-4000-8000-000000000002');
insert into public.event_days (event_id, day_no, opens_at, closes_at)
  values ('96000000-0000-4000-8000-0000000000e1', 1, now() - interval '1 hour', now() + interval '2 hours');
insert into public.participants (event_id, participant_code, name, email, status)
  select '96000000-0000-4000-8000-0000000000e1', 'HX-' || lpad(i::text, 4, '0'), 'Person ' || i, 'p' || i || '@example.invalid', 'approved'
  from generate_series(1, 400) i;
drop table if exists public.harness_tokens;
create table public.harness_tokens (n integer primary key, token text);
grant select on public.harness_tokens to authenticated;
insert into public.harness_tokens
  select row_number() over (order by p.participant_code), t.token
  from public.participants p, lateral private.issue_token(p.id) t
  where p.event_id = '96000000-0000-4000-8000-0000000000e1';
SQL

reset_scans() { $PSQL -c "delete from public.attendance where event_id = '$EVENT'; delete from public.scan_events where event_id = '$EVENT';" >/dev/null; }

# Runs N clients released together. Each line of $2 is "<token number> <client_scan_id>"; one client per line.
run_barrier() {
  local name=$1 plan=$2
  ( $PSQL -c "select pg_advisory_lock($LOCK); select pg_sleep(3); select pg_advisory_unlock($LOCK);" >/dev/null 2>&1 ) &
  local controller=$!
  sleep 1
  local i=0
  while read -r n id; do
    i=$((i + 1))
    (
      $PSQL -c "select pg_advisory_lock_shared($LOCK)" \
        -c "set role authenticated" \
        -c "set request.jwt.claim.sub = '$VOLUNTEER'" \
        -c "set request.jwt.claims = '{\"aal\":\"aal1\"}'" \
        -c "select public.scan_check_in((select token from public.harness_tokens where n = $n), '$id'::uuid, '$EVENT')" \
        > "$OUT/$name.$i.out" 2> "$OUT/$name.$i.err"
      echo $? > "$OUT/$name.$i.code"
    ) &
  done <<< "$plan"
  wait
  wait $controller 2>/dev/null
}

check() {
  local label=$1 expected=$2 actual=$3
  if [ "$expected" = "$actual" ]; then echo "  ok   $label: $actual"; else echo "  FAIL $label: expected $expected, got $actual"; failures=$((failures + 1)); fi
}
results() { grep -h '^{' "$OUT"/$1.*.out | sed -E 's/.*"result": "([a-z_]+)".*/\1/' | sort | uniq -c | awk '{print $2"="$1}' | paste -sd, -; }
errors() { cat "$OUT"/$1.*.code | grep -vc '^0$'; }
count() { $PSQL -c "$1"; }
uuid() { cat /proc/sys/kernel/random/uuid; }

echo "(a) 50 parallel scans of the same pass, distinct client_scan_id"
reset_scans
plan=$(for _ in $(seq 1 50); do echo "1 $(uuid)"; done)
run_barrier a "$plan"
check "results" "already_checked_in=49,checked_in=1" "$(results a)"
check "errors" 0 "$(errors a)"
check "attendance rows" 1 "$(count "select count(*) from public.attendance where event_id = '$EVENT'")"

echo "(b) 8 parallel retries with the SAME client_scan_id"
reset_scans
same=$(uuid)
plan=$(for _ in $(seq 1 8); do echo "2 $same"; done)
run_barrier b "$plan"
check "identical responses" 1 "$(grep -h '^{' "$OUT"/b.*.out | sort -u | wc -l)"
check "responses" 8 "$(cat "$OUT"/b.*.out | grep -c '^{')"
check "errors" 0 "$(errors b)"
check "scan_events rows" 1 "$(count "select count(*) from public.scan_events where client_scan_id = '$same'")"
check "attendance rows" 1 "$(count "select count(*) from public.attendance where event_id = '$EVENT'")"

echo "(c) 10 clients released together, each scanning 40 different people"
reset_scans
( $PSQL -c "select pg_advisory_lock($LOCK); select pg_sleep(3); select pg_advisory_unlock($LOCK);" >/dev/null 2>&1 ) &
controller=$!
sleep 1
for client in $(seq 0 9); do
  (
    args=(-c "select pg_advisory_lock_shared($LOCK)" -c "set role authenticated"
      -c "set request.jwt.claim.sub = '$VOLUNTEER'" -c "set request.jwt.claims = '{\"aal\":\"aal1\"}'")
    for k in $(seq 1 40); do
      args+=(-c "select public.scan_check_in((select token from public.harness_tokens where n = $((client * 40 + k))), gen_random_uuid(), '$EVENT')")
    done
    $PSQL "${args[@]}" > "$OUT/c.$client.out" 2> "$OUT/c.$client.err"
    echo $? > "$OUT/c.$client.code"
  ) &
done
wait
wait $controller 2>/dev/null
check "results" "checked_in=400" "$(results c)"
check "errors" 0 "$(errors c)"
check "attendance rows" 400 "$(count "select count(*) from public.attendance where event_id = '$EVENT'")"

$PSQL -c "drop table public.harness_tokens; delete from public.events where id = '$EVENT';" >/dev/null
if [ "$failures" -gt 0 ]; then echo "FAILED: $failures check(s)"; exit 1; fi
echo "All concurrency checks passed"
