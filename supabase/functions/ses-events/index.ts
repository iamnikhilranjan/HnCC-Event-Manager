// SES feedback from SNS (plan §10.3). Public (verify_jwt = false), so every message must carry a
// valid SNS signature from an SNS-hosted certificate and come from the configured topic.
import {
  isSnsUrl, parseSnsMessage, sesFeedback, verifySnsSignature,
} from "../../../packages/shared/snsVerify.ts";

const projectUrl = Deno.env.get("SUPABASE_URL");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const topicArn = Deno.env.get("SES_SNS_TOPIC_ARN");
const certificates = new Map<string, string>();

async function certificate(url: string) {
  const cached = certificates.get(url);
  if (cached) return cached;
  const response = await fetch(url, { redirect: "error" });
  if (!response.ok) throw new Error("Certificate fetch failed");
  const pem = await response.text();
  if (pem.length > 20_000) throw new Error("Certificate too large");
  certificates.set(url, pem);
  return pem;
}

Deno.serve(async (request) => {
  const reply = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
  if (request.method !== "POST") return reply(405);
  if (!projectUrl || !serviceKey || !topicArn) return reply(503);
  const raw = await request.text();
  if (raw.length > 256_000) return reply(413);
  let message;
  try { message = parseSnsMessage(JSON.parse(raw)); } catch { return reply(400); }
  if (!message || message.TopicArn !== topicArn || !isSnsUrl(message.SigningCertURL, ".pem")) return reply(403);
  // Refuse replays of old messages; SNS retries within its own window, well under a day.
  const age = Date.now() - Date.parse(message.Timestamp);
  if (!(age < 24 * 3600_000 && age > -300_000)) return reply(403);
  try {
    if (!await verifySnsSignature(message, await certificate(message.SigningCertURL))) return reply(403);
  } catch {
    return reply(403);
  }

  if (message.Type === "SubscriptionConfirmation") {
    if (!isSnsUrl(message.SubscribeURL!)) return reply(403);
    const confirmed = await fetch(message.SubscribeURL!, { redirect: "error" });
    return reply(confirmed.ok ? 200 : 502);
  }
  if (message.Type === "UnsubscribeConfirmation") return reply(200);

  let feedback;
  try { feedback = sesFeedback(message.Message); } catch { return reply(200); }
  if (!feedback) return reply(200); // Send, Open and other event types are ignored.
  const response = await fetch(new URL("/rest/v1/rpc/email_record_feedback", projectUrl), {
    method: "POST",
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ p_message_id: feedback.messageId, p_type: feedback.type, p_bounce_type: feedback.bounceType }),
  });
  // A 5xx makes SNS retry the delivery later.
  return reply(response.ok ? 200 : 500);
});
