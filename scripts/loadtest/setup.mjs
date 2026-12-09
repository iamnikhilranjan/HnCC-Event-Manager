#!/usr/bin/env node
// Plan §17 load test, step 1: seed a throwaway "Load Test" event on the linked Supabase project.
// Creates 20 volunteer accounts and 1 admin (TOTP enrolled, so it reaches aal2) under
// @loadtest.invalid, one event with a live window, 400 approved participants with active tokens.
// Never touches other events, never queues email. Undo with teardown.mjs.
//
// Needs: the Supabase CLI linked to the target project, and in the environment
//   SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, STATE_FILE (where to write state;
//   it holds fake passwords and tokens, keep it out of the repo).
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { SUPABASE_URL: url, SUPABASE_ANON_KEY: anon, SUPABASE_SERVICE_ROLE_KEY: service, STATE_FILE } = process.env;
if (!url || !anon || !service || !STATE_FILE) throw new Error("Set SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, STATE_FILE");

const VOLUNTEERS = 20;
const PARTICIPANTS = 400;
const password = () => randomBytes(18).toString("base64url");

async function call(path, { method = "POST", key = service, token = key, body } = {}) {
  const res = await fetch(url + path, {
    method,
    headers: { apikey: key, authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(json)}`);
  return json;
}

function sql(text) {
  const dir = mkdtempSync(join(tmpdir(), "hncc-lt-"));
  const file = join(dir, "q.sql");
  writeFileSync(file, text, { mode: 0o600 });
  const out = execFileSync("npx", ["supabase", "db", "query", "--remote", "--yes", "--output-format", "json", "--file", file], { encoding: "utf8" });
  return JSON.parse(out.slice(out.indexOf("{")));
}

function totp(secret) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of secret.replace(/=+$/, "")) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0");
}

const signIn = (email, pw) =>
  call("/auth/v1/token?grant_type=password", { key: anon, body: { email, password: pw } });

// 1. Accounts.
const staff = [];
for (let i = 0; i <= VOLUNTEERS; i++) {
  const admin = i === 0;
  const email = admin ? "lt-admin@loadtest.invalid" : `lt-vol-${String(i).padStart(2, "0")}@loadtest.invalid`;
  const pw = password();
  const user = await call("/auth/v1/admin/users", { body: { email, password: pw, email_confirm: true } });
  staff.push({ id: user.id, email, password: pw, role: admin ? "admin" : "volunteer", name: admin ? "LT Admin" : `LT Volunteer ${i}` });
}
console.log(`created ${staff.length} accounts`);

// 2. Event, live window, roster, participants, tokens: one transaction.
const values = staff.map((s) => `('${s.id}'::uuid, '${s.name}', '${s.role}'::public.app_role)`).join(",\n  ");
const result = sql(`
begin;
insert into public.profiles (id, full_name, role) values
  ${values};
with e as (
  insert into public.events (slug, name, code_prefix, total_days, min_days_for_certificate, status, start_date, end_date, certificates_enabled)
  values ('load-test', 'Load Test', 'LT', 1, 1, 'open', current_date, current_date, false)
  returning id
), d as (
  insert into public.event_days (event_id, day_no, opens_at, closes_at)
  select id, 1, now() - interval '30 minutes', now() + interval '3 hours' from e
), s as (
  insert into public.event_staff (event_id, profile_id)
  select e.id, p.id from e, public.profiles p where p.id in (${staff.filter((s) => s.role === "volunteer").map((s) => `'${s.id}'`).join(",")})
)
insert into public.participants (event_id, participant_code, name, email, roll_no, branch, status, approved_at, source)
select e.id, 'LT-' || lpad(n::text, 4, '0'), 'Load Participant ' || n, 'lt-' || n || '@loadtest.invalid',
  'LT' || lpad(n::text, 4, '0'), 'CSE', 'approved', now(), 'manual'
from e, generate_series(1, ${PARTICIPANTS}) n;
update public.events set next_participant_seq = ${PARTICIPANTS + 1} where slug = 'load-test';
commit;
select e.id as event_id, t.token
from public.events e join public.participants p on p.event_id = e.id, lateral private.issue_token(p.id) t
where e.slug = 'load-test';
`);
const rows = result.rows;
if (rows.length !== PARTICIPANTS) throw new Error(`expected ${PARTICIPANTS} tokens, got ${rows.length}`);
const eventId = rows[0].event_id;
console.log(`event ${eventId}, ${rows.length} participants with tokens`);

// 3. Admin to aal2 via TOTP; volunteers sign in.
const admin = staff[0];
let session = await signIn(admin.email, admin.password);
const factor = await call("/auth/v1/factors", { key: anon, token: session.access_token, body: { factor_type: "totp", friendly_name: "lt" } });
const challenge = await call(`/auth/v1/factors/${factor.id}/challenge`, { key: anon, token: session.access_token, body: {} });
session = await call(`/auth/v1/factors/${factor.id}/verify`, {
  key: anon, token: session.access_token, body: { challenge_id: challenge.id, code: totp(factor.totp.secret) },
});
admin.token = session.access_token;
for (const v of staff.slice(1)) v.token = (await signIn(v.email, v.password)).access_token;
console.log("signed in admin (aal2) and volunteers");

writeFileSync(STATE_FILE, JSON.stringify({
  url, anon, eventId,
  adminToken: admin.token,
  volunteerTokens: staff.slice(1).map((v) => v.token),
  passTokens: rows.map((r) => r.token),
  userIds: staff.map((s) => s.id),
}), { mode: 0o600 });
console.log(`state written to ${STATE_FILE}`);
