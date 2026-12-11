// Staff accounts (plan §7.1, §11.3). Every action is authorised by an RPC called with the caller's
// own JWT (admin + MFA + active, audited there); the service role is used only for Auth admin calls.
//   { eventId, email, fullName }              invite a volunteer to an event (M1)
//   { action: "invite", email, fullName, role } invite an admin or volunteer with no event (M6)
//   { action: "set_active", profileId, active, reason } deactivate / reactivate; also bans or unbans
//     the Auth user so refresh tokens stop working, not only the next RPC
//   { action: "send_link", profileId }        email a fresh link to set a password: the invitation
//     again if it was never accepted, otherwise a password reset link (forgotten password)
const projectUrl = Deno.env.get("SUPABASE_URL");
const publicKey = Deno.env.get("SUPABASE_ANON_KEY");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const origins = new Set(["https://events.hnccbits.com", "https://hncc-event-manager-staging.vercel.app"]);
const appOrigin = Deno.env.get("APP_ORIGIN");
if (appOrigin) origins.add(appOrigin);

const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const validEmail = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const validName = (value: unknown): value is string =>
  typeof value === "string" && !!value.trim() && value.length <= 120;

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
  const body = input as Record<string, unknown>;
  const adminHeaders = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" };

  function rpc(name: string, args: Record<string, unknown>) {
    return fetch(new URL(`/rest/v1/rpc/${name}`, projectUrl), {
      method: "POST",
      headers: { apikey: publicKey!, Authorization: authorization!, "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
  }
  const denied = (status: number) => status === 401 ? 401 : status === 403 ? 403 : 400;

  try {
    if (body.action === "set_active") {
      const { profileId, active, reason } = body;
      if (typeof profileId !== "string" || !uuidPattern.test(profileId) || typeof active !== "boolean"
        || (reason !== undefined && (typeof reason !== "string" || reason.length > 500))) return reply(400, "invalid");
      const response = await rpc("admin_set_staff_active", { p_profile_id: profileId, p_active: active, p_reason: reason ?? null });
      if (!response.ok) {
        const failure: { message?: string } = await response.json().catch(() => ({}));
        if (response.status === 400 && /admin must remain|own account/.test(failure.message ?? "")) return reply(409, "not_allowed");
        return reply(denied(response.status), response.status === 400 ? "invalid" : "forbidden");
      }
      // The profile flag already blocks every RPC; the ban also stops token refresh and new sign-ins.
      const banned = await fetch(new URL(`/auth/v1/admin/users/${profileId}`, projectUrl), {
        method: "PUT", headers: adminHeaders, body: JSON.stringify({ ban_duration: active ? "none" : "876000h" }),
      });
      return banned.ok ? reply(200, active ? "reactivated" : "deactivated") : reply(502, "ban_failed");
    }

    if (body.action === "send_link") {
      const { profileId } = body;
      if (typeof profileId !== "string" || !uuidPattern.test(profileId)) return reply(400, "invalid");
      const response = await rpc("admin_staff_access_link", { p_profile_id: profileId });
      if (!response.ok) return reply(denied(response.status), response.status === 400 ? "invalid" : "forbidden");
      const link: { result?: string; email?: string; kind?: string } = await response.json();
      if (link.result === "recent") return reply(200, "recent");
      if (link.result === "inactive" || link.result === "self") return reply(409, link.result);
      if (link.result !== "ok" || !validEmail(link.email)) return reply(502, "unavailable");
      // Invite again for an unaccepted invitation (Auth resends it); otherwise the recovery email.
      const sent = await fetch(new URL(link.kind === "invite" ? "/auth/v1/invite" : "/auth/v1/recover", projectUrl), {
        method: "POST", headers: adminHeaders, body: JSON.stringify({ email: link.email }),
      });
      if (sent.status === 429) return reply(200, "recent");
      return sent.ok ? reply(200, link.kind === "invite" ? "invite_sent" : "reset_sent") : reply(502, "email_failed");
    }

    let provision: () => Promise<Response>;
    let address: string;
    if (body.action === "invite") {
      const { email, fullName, role } = body;
      if (!validEmail(email) || !validName(fullName) || (role !== "admin" && role !== "volunteer")) return reply(400, "invalid");
      address = email.toLowerCase();
      provision = () => rpc("admin_provision_staff", { p_email: address, p_full_name: fullName, p_role: role });
    } else {
      const { eventId, email, fullName } = body;
      if (typeof eventId !== "string" || !uuidPattern.test(eventId) || !validEmail(email) || !validName(fullName)) {
        return reply(400, "invalid");
      }
      address = email.toLowerCase();
      provision = () => rpc("admin_provision_event_volunteer", { p_event_id: eventId, p_email: address, p_full_name: fullName });
    }

    let response = await provision();
    if (!response.ok) return reply(denied(response.status), "forbidden");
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
