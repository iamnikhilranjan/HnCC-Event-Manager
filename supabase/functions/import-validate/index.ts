import {
  classifyRows, mappedColumns, reviewCounts, sessionKey, validateRows,
  type ColumnMapping, type Existing, type Participant,
} from "../../../packages/shared/importReview.ts";

const projectUrl = Deno.env.get("SUPABASE_URL");
const publicKey = Deno.env.get("SUPABASE_ANON_KEY");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
// ALLOWED_ORIGINS adds comma-separated origins, e.g. a local dev server; deployed defaults are fixed.
const allowedOrigins = new Set(["https://events.hnccbits.com", "https://hncc-event-manager-staging.vercel.app",
  ...(Deno.env.get("ALLOWED_ORIGINS")?.split(",").map((origin) => origin.trim()).filter(Boolean) ?? [])]);

Deno.serve(async (request) => {
  const origin = request.headers.get("Origin");
  const headers = new Headers({ "Cache-Control": "no-store", Vary: "Origin" });
  if (origin && allowedOrigins.has(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Headers", "authorization, apikey, content-type");
    headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  }
  const reply = (status: number, body: object) => Response.json(body, { status, headers });
  if (origin && !allowedOrigins.has(origin)) return reply(403, {});
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return reply(405, {});
  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return reply(401, {});
  if (!projectUrl || !publicKey) return reply(503, {});

  try {
    const raw = await request.text();
    if (raw.length > 6_000_000) return reply(413, {});
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return reply(400, {}); }
    if (!body || typeof body !== "object") return reply(400, {});
    const { eventId, headings, rows, stage, filename } = body as Record<string, unknown>;
    if (typeof eventId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(eventId)
      || !Array.isArray(headings) || headings.length < 2 || headings.length > 100
      || !headings.every((header) => typeof header === "string")
      || !Array.isArray(rows) || !rows.length || rows.length > 2_000
      || !rows.every((row) => Array.isArray(row) && row.length === headings.length
        && row.every((cell) => typeof cell === "string" && cell.length <= 20_000))
      || (filename !== undefined && (typeof filename !== "string" || filename.length > 255))) return reply(400, {});

    const apiHeaders = { apikey: publicKey, Authorization: authorization, "Content-Type": "application/json" };
    const context = await fetch(new URL("/rest/v1/rpc/admin_import_context", projectUrl), {
      method:"POST", headers:apiHeaders, body:JSON.stringify({p_event_id:eventId}),
    });
    if (!context.ok) return reply(context.status === 401 ? 401 : 403, {});
    const [event]: { mapping: ColumnMapping[] | null; timezone: string; identity_field: "roll_no" | "email" }[] = await context.json();
    if (!event?.mapping || event.mapping.length !== headings.length
      || !event.mapping.every((column, index) => column.header === headings[index])) return reply(409, {});

    const read = async <T>(table: string, params: Record<string, string>) => {
      const items: T[] = [];
      const query = new URL(`/rest/v1/${table}`, projectUrl);
      query.search = new URLSearchParams({ event_id: `eq.${eventId}`, ...params }).toString();
      const pageSize = 500;
      for (let offset = 0; ; offset += pageSize) {
        const response = await fetch(query, {headers:{...apiHeaders, Range:`${offset}-${offset + pageSize - 1}`}});
        if (!response.ok) throw new Error(`Could not read ${table}`);
        const page: T[] = await response.json();
        items.push(...page);
        if (page.length < pageSize) return items;
      }
    };
    type Stored = Participant & { id: string; participant_sessions: { sessions: { normalized_name: string } | null }[] };
    const [stored, sessions, aliases] = await Promise.all([
      read<Stored>("participants", {
        select:"id,name,email,roll_no,branch,contact_number,whatsapp_number,feedback,registered_at,extra,participant_sessions(sessions(normalized_name))",
        order:"id",
      }),
      read<{ id: string; name: string; normalized_name: string }>("sessions", { select:"id,name,normalized_name", order:"name" }),
      read<{ alias_key: string; session_id: string }>("session_aliases", { select:"alias_key,session_id", order:"alias_key" }),
    ]).catch(() => [null, null, null] as const);
    if (!stored || !sessions || !aliases) return reply(502, {});

    const existing: Existing[] = stored.map(({ participant_sessions, ...participant }) => ({
      ...participant,
      sessions: participant_sessions.flatMap(({ sessions }) => sessions ? [sessions.normalized_name] : []),
    }));
    const keyOf = new Map(sessions.map(({ id, normalized_name }) => [id, normalized_name]));
    const knownKeys = new Set(keyOf.values());
    const aliasMap = new Map(aliases.flatMap(({ alias_key, session_id }) => {
      const key = keyOf.get(session_id);
      return key ? [[alias_key, key] as const] : [];
    }));
    const reviewed = classifyRows(validateRows(rows, event.mapping, event.identity_field, event.timezone), existing,
      event.identity_field, { mapped: mappedColumns(event.mapping), aliases: aliasMap });

    // Sessions in reviewable rows that match neither a session nor an alias of this event.
    const detected = new Map<string, { key: string; name: string; rows: number }>();
    for (const row of reviewed) {
      if (row.state === "error" || row.state === "unchanged") continue;
      for (const name of row.sessions) {
        const key = sessionKey(name);
        if (knownKeys.has(key) || aliasMap.has(key)) continue;
        const entry = detected.get(key) ?? { key, name, rows: 0 };
        entry.rows += 1;
        detected.set(key, entry);
      }
    }
    const sessionReview = {
      existing: sessions.map(({ id, name }) => ({ id, name })),
      detected: [...detected.values()],
    };

    const actionable = reviewed.some(({ state }) => state !== "error" && state !== "unchanged");
    if (stage !== true || !actionable) return reply(200, { rows: reviewed, sessions: sessionReview });
    if (!serviceKey) return reply(503, {});
    const userResponse = await fetch(new URL("/auth/v1/user", projectUrl), { headers: apiHeaders });
    if (!userResponse.ok) return reply(401, {});
    const user: { id: string } = await userResponse.json();
    const staged = await fetch(new URL("/rest/v1/rpc/stage_import", projectUrl), {
      method: "POST",
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        p_event_id: eventId, p_actor: user.id, p_mapping: event.mapping, p_identity: event.identity_field,
        p_timezone: event.timezone, p_rows: reviewed,
        p_filename: typeof filename === "string" ? filename : null, p_counts: reviewCounts(reviewed),
      }),
    });
    if (!staged.ok) return reply(staged.status === 409 ? 409 : 502, {});
    return reply(200, { rows: reviewed, sessions: sessionReview, batchId: await staged.json() });
  } catch {
    return reply(502, {});
  }
});
