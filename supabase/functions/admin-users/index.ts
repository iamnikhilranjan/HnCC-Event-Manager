const projectUrl = Deno.env.get("SUPABASE_URL");
const publicKey = Deno.env.get("SUPABASE_ANON_KEY");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const origins = new Set(["https://events.hnccbits.com", "https://hncc-event-manager-staging.vercel.app"]);

Deno.serve(async (request) => {
  const origin = request.headers.get("Origin");
  const headers = new Headers({ "Cache-Control": "no-store", Vary: "Origin" });
  if (origin && origins.has(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Headers", "authorization, apikey, content-type");
    headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  }
  function reply(status: number, result: string) {
    return Response.json({ result }, { status, headers });
  }

  if (origin && !origins.has(origin)) return reply(403, "forbidden");
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return reply(405, "unsupported");
  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return reply(401, "unauthenticated");
  if (!projectUrl || !publicKey || !serviceKey) return reply(503, "unavailable");

  const input: unknown = await request.json().catch(() => null);
  if (!input || typeof input !== "object") return reply(400, "invalid");
  const { eventId, email, fullName } = input as Record<string, unknown>;
  if (typeof eventId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(eventId)
    || typeof email !== "string" || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    || typeof fullName !== "string" || !fullName.trim() || fullName.length > 120) return reply(400, "invalid");

  const address = email.toLowerCase();
  async function provision() {
    return fetch(new URL("/rest/v1/rpc/admin_provision_event_volunteer", projectUrl), {
      method: "POST",
      headers: { apikey: publicKey!, Authorization: authorization!, "Content-Type": "application/json" },
      body: JSON.stringify({ p_event_id: eventId, p_email: address, p_full_name: fullName }),
    });
  }

  const adminHeaders = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" };
  try {
    let response = await provision();
    if (!response.ok) return reply(response.status === 401 ? 401 : response.status === 403 ? 403 : 400, "forbidden");
    let result = await response.json();

    if (result === "missing") {
      const created = await fetch(new URL("/auth/v1/admin/users", projectUrl), {
        method: "POST", headers: adminHeaders, body: JSON.stringify({ email: address, email_confirm: false }),
      });
      if (!created.ok && created.status !== 422) return reply(502, "unavailable");
      response = await provision();
      if (!response.ok) return reply(response.status === 403 ? 403 : 502, "unavailable");
      result = await response.json();
    }

    if (result === "assigned" || result === "recent") return reply(200, result);
    if (result === "unavailable") return reply(409, "account_unavailable");
    if (result !== "pending") return reply(502, "unavailable");

    const invite = await fetch(new URL("/auth/v1/invite", projectUrl), {
      method: "POST", headers: adminHeaders, body: JSON.stringify({ email: address }),
    });
    return invite.ok ? reply(200, "invited") : reply(502, "email_failed");
  } catch {
    return reply(502, "unavailable");
  }
});
