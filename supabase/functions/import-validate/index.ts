import { classifyRows, validateRows, type ColumnMapping, type Participant } from "../../../packages/shared/importReview.ts";

const projectUrl = Deno.env.get("SUPABASE_URL");
const publicKey = Deno.env.get("SUPABASE_ANON_KEY");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const allowedOrigins = new Set(["https://events.hnccbits.com", "https://hncc-event-manager-staging.vercel.app"]);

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
    const { eventId, headings, rows, stage } = body as Record<string, unknown>;
    if (typeof eventId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(eventId)
      || !Array.isArray(headings) || headings.length < 2 || headings.length > 100
      || !headings.every((header) => typeof header === "string")
      || !Array.isArray(rows) || !rows.length || rows.length > 2_000
      || !rows.every((row) => Array.isArray(row) && row.length === headings.length
        && row.every((cell) => typeof cell === "string" && cell.length <= 20_000))) return reply(400, {});

    const apiHeaders = { apikey: publicKey, Authorization: authorization, "Content-Type": "application/json" };
    const context = await fetch(new URL("/rest/v1/rpc/admin_import_context", projectUrl), {
      method:"POST", headers:apiHeaders, body:JSON.stringify({p_event_id:eventId}),
    });
    if (!context.ok) return reply(context.status === 401 ? 401 : 403, {});
    const [event]: { mapping: ColumnMapping[] | null; timezone: string; identity_field: "roll_no" | "email" }[] = await context.json();
    if (!event?.mapping || event.mapping.length !== headings.length
      || !event.mapping.every((column, index) => column.header === headings[index])) return reply(409, {});

    const existing: Participant[] = [];
    const query = new URL("/rest/v1/participants", projectUrl);
    query.search = new URLSearchParams({event_id:`eq.${eventId}`,
      select:"name,email,roll_no,branch,contact_number,whatsapp_number,feedback,registered_at,extra", order:"id"}).toString();
    const pageSize = 500;
    for (let offset = 0; ; offset += pageSize) {
      const response = await fetch(query, {headers:{...apiHeaders, Range:`${offset}-${offset + pageSize - 1}`}});
      if (!response.ok) return reply(502, {});
      const page: Participant[] = await response.json();
      existing.push(...page);
      if (page.length < pageSize) break;
    }
    const reviewed = classifyRows(validateRows(rows, event.mapping, event.identity_field, event.timezone), existing, event.identity_field);
    if (stage !== true || !reviewed.some(({ state }) => state === "new" || state === "duplicate")) {
      return reply(200, { rows: reviewed });
    }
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
      }),
    });
    if (!staged.ok) return reply(staged.status === 409 ? 409 : 502, {});
    return reply(200, { rows: reviewed, batchId: await staged.json() });
  } catch {
    return reply(502, {});
  }
});
