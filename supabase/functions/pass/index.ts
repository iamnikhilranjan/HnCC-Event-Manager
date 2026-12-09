// Public pass page lookup (plan §12.1). No login; rate limited per client in pass_lookup.
// Returns only what the pass page shows: never email, phone or roll number.
const projectUrl = Deno.env.get("SUPABASE_URL");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const allowedOrigins = new Set(["https://events.hnccbits.com", "https://hncc-event-manager-staging.vercel.app",
  ...(Deno.env.get("ALLOWED_ORIGINS")?.split(",").map((origin) => origin.trim()).filter(Boolean) ?? [])]);

async function clientKey(request: Request) {
  const address = request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() || "unknown";
  // Store a short hash, not the IP address itself.
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(address)));
  return [...digest.subarray(0, 12)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (request) => {
  const origin = request.headers.get("Origin");
  const headers = new Headers({ "Cache-Control": "no-store", Vary: "Origin", "Referrer-Policy": "no-referrer" });
  if (origin && allowedOrigins.has(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Headers", "authorization, apikey, content-type");
    headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  }
  const reply = (status: number, body: object) => Response.json(body, { status, headers });
  if (origin && !allowedOrigins.has(origin)) return reply(403, {});
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return reply(405, {});
  if (!projectUrl || !serviceKey) return reply(503, {});

  const body: unknown = await request.json().catch(() => null);
  const token = body && typeof body === "object" ? (body as Record<string, unknown>).token : undefined;
  if (typeof token !== "string" || token.length > 64) return reply(400, { status: "invalid" });

  const response = await fetch(new URL("/rest/v1/rpc/pass_lookup", projectUrl), {
    method: "POST",
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ p_token: token, p_client: await clientKey(request) }),
  });
  if (!response.ok) return reply(502, {});
  const result = await response.json() as { status: string };
  return reply(result.status === "rate_limited" ? 429 : 200, result);
});
