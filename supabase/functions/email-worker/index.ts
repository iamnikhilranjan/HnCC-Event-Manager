// Email queue worker (plan §10.2). Called by pg_cron with X-Cron-Secret, or by the admin UI with an
// admin session while a bulk send runs. Claims a small batch, renders, sends one at a time under the
// SES rate, and records each outcome. Nothing else in the app sends email.
import { AwsClient } from "npm:aws4fetch@1.0.20";
import QRCode from "npm:qrcode@1.5.4";
import {
  DEFAULT_QR_TEMPLATE, base64, buildPassMessage, formatPassCode, renderTemplate,
} from "../../../packages/shared/passEmail.ts";
import { qrMatrixPng } from "../../../packages/shared/qrPng.ts";

const env = (name: string) => Deno.env.get(name)?.trim() || undefined;
const projectUrl = env("SUPABASE_URL");
const publicKey = env("SUPABASE_ANON_KEY");
const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
const cronSecret = env("CRON_SECRET");
const appOrigin = env("APP_ORIGIN") ?? "https://events.hnccbits.com";
const from = env("SES_FROM"); // e.g. events@hnccbits.com
const region = env("SES_REGION");
const configSet = env("SES_CONFIG_SET");
const batchSize = Math.min(Number(env("EMAIL_BATCH") ?? 10) || 10, 50);
const perSecond = Math.max(Number(env("SES_RATE") ?? 1) || 1, 0.2);
// Local development only: "smtp" sends to Mailpit (SMTP_HOST/SMTP_PORT) instead of SES.
const transport = env("EMAIL_TRANSPORT") === "smtp" ? "smtp" : "ses";
const allowedOrigins = new Set(["https://events.hnccbits.com", "https://hncc-event-manager-staging.vercel.app",
  ...(env("ALLOWED_ORIGINS")?.split(",").map((origin) => origin.trim()).filter(Boolean) ?? [])]);

const ses = transport === "ses" && region && env("SES_AWS_ACCESS_KEY_ID") && env("SES_AWS_SECRET_ACCESS_KEY")
  ? new AwsClient({
    accessKeyId: env("SES_AWS_ACCESS_KEY_ID")!, secretAccessKey: env("SES_AWS_SECRET_ACCESS_KEY")!,
    region, service: "ses",
  })
  : null;

type Job = {
  job_id: string; kind: "qr_pass" | "certificate" | "other"; to: string; attempt: number; token: string | null;
  participant: { name: string; participant_code: string; extra: Record<string, unknown> | null; sessions: string[] };
  event: {
    name: string; venue: string | null; start_date: string | null; end_date: string | null;
    reply_to: string | null; sender_name: string | null; daily_time: string | null;
  };
  template: { subject: string; body: string } | null;
};
type Outcome = { outcome: "sent" | "retry" | "rejected" | "failed"; messageId?: string; error?: string; stop?: boolean };

const timingSafeEqual = (a: string, b: string) => {
  const left = new TextEncoder().encode(a), right = new TextEncoder().encode(b);
  let difference = left.length ^ right.length;
  for (let index = 0; index < Math.max(left.length, right.length); index++) difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  return difference === 0;
};

async function rpc<T>(name: string, body: object, authorization = `Bearer ${serviceKey}`, key = serviceKey!) {
  const response = await fetch(new URL(`/rest/v1/rpc/${name}`, projectUrl), {
    method: "POST", headers: { apikey: key, Authorization: authorization, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${name} failed with ${response.status}`);
  const text = await response.text();
  return (text ? JSON.parse(text) : null) as T;
}

async function render(job: Job) {
  if (job.kind !== "qr_pass" || !job.token) throw new Error(`Unsupported email kind ${job.kind}`);
  const passLink = `${appOrigin}/p/${job.token}`;
  const extra = Object.fromEntries(Object.entries(job.participant.extra ?? {}).map(([key, value]) => [key, String(value ?? "")]));
  const data = {
    name: job.participant.name, participantCode: job.participant.participant_code, sessions: job.participant.sessions,
    extra, eventName: job.event.name, venue: job.event.venue, startDate: job.event.start_date,
    endDate: job.event.end_date, dailyTime: job.event.daily_time, passLink,
  };
  const template = job.template ?? DEFAULT_QR_TEMPLATE;
  const qr = QRCode.create(passLink, { errorCorrectionLevel: "Q" });
  const qrPng = await qrMatrixPng(qr.modules.data, qr.modules.size, 600);
  return buildPassMessage({
    from: { name: job.event.sender_name ?? "Hackathon and Coding Club", email: from! },
    replyTo: job.event.reply_to, to: job.to,
    subject: renderTemplate(template.subject, data), body: renderTemplate(template.body, data),
    code: formatPassCode(job.token), passLink, qrPng,
    headers: configSet && transport === "ses" ? { "X-SES-CONFIGURATION-SET": configSet } : undefined,
  });
}

async function sendSes(to: string, raw: string): Promise<Outcome> {
  let response: Response;
  try {
    response = await ses!.fetch(`https://email.${region}.amazonaws.com/v2/email/outbound-emails`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        FromEmailAddress: from, Destination: { ToAddresses: [to] },
        Content: { Raw: { Data: base64(new TextEncoder().encode(raw)) } },
        ...(configSet ? { ConfigurationSetName: configSet } : {}),
      }),
    });
  } catch (error) {
    return { outcome: "retry", error: `Network error: ${error instanceof Error ? error.message : "unknown"}` };
  }
  const body = await response.json().catch(() => ({})) as { MessageId?: string; message?: string };
  if (response.ok && body.MessageId) return { outcome: "sent", messageId: body.MessageId };
  const type = response.headers.get("x-amzn-ErrorType")?.split(":")[0] ?? "";
  const error = `${response.status} ${type} ${body.message ?? ""}`.trim();
  if (response.status === 429 || response.status >= 500 || /TooManyRequests|LimitExceeded|Throttl/.test(type)) {
    return { outcome: "retry", error, stop: true };
  }
  // Sandbox: the recipient is not a verified identity. The address may be fine; do not mark it bad.
  if (/not verified/i.test(body.message ?? "")) return { outcome: "failed", error };
  if (/AccountSuspended|SendingPaused|MailFromDomainNotVerified|NotFound/.test(type) || response.status === 403) {
    return { outcome: "failed", error, stop: true };
  }
  if (/BadRequest|MessageRejected/.test(type) && /address|recipient|domain/i.test(body.message ?? "")) {
    return { outcome: "rejected", error };
  }
  return { outcome: "failed", error };
}

// Plain SMTP without TLS or auth, for a local Mailpit container only.
async function sendSmtp(to: string, raw: string): Promise<Outcome> {
  const connection = await Deno.connect({ hostname: env("SMTP_HOST") ?? "localhost", port: Number(env("SMTP_PORT") ?? 1025) });
  const encoder = new TextEncoder(), decoder = new TextDecoder();
  const buffer = new Uint8Array(4096);
  const expect = async (code: string) => {
    let reply = "";
    while (!/^\d{3} [^\r\n]*\r\n$/m.test(reply.split("\r\n").slice(-2).join("\r\n"))) {
      const read = await connection.read(buffer);
      if (read === null) throw new Error("SMTP connection closed");
      reply += decoder.decode(buffer.subarray(0, read));
    }
    if (!reply.split("\r\n").filter(Boolean).at(-1)!.startsWith(code)) throw new Error(`SMTP: ${reply.trim()}`);
  };
  const say = async (line: string, code: string) => { await connection.write(encoder.encode(`${line}\r\n`)); await expect(code); };
  try {
    await expect("220");
    await say("HELO hncc-worker", "250");
    await say(`MAIL FROM:<${from}>`, "250");
    await say(`RCPT TO:<${to}>`, "250");
    await say("DATA", "354");
    await say(`${raw.replace(/\r\n\./g, "\r\n..")}\r\n.`, "250");
    await say("QUIT", "221");
    return { outcome: "sent", messageId: `local-${crypto.randomUUID()}` };
  } catch (error) {
    return { outcome: "retry", error: error instanceof Error ? error.message : "SMTP error" };
  } finally {
    connection.close();
  }
}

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
  if (!projectUrl || !publicKey || !serviceKey) return reply(503, { error: "unavailable" });

  const secret = request.headers.get("X-Cron-Secret");
  if (secret) {
    if (!cronSecret || !timingSafeEqual(secret, cronSecret)) return reply(401, {});
  } else {
    const authorization = request.headers.get("Authorization");
    if (!authorization?.startsWith("Bearer ")) return reply(401, {});
    const allowed = await rpc<boolean>("can_access_admin", {}, authorization, publicKey).catch(() => false);
    if (allowed !== true) return reply(403, {});
  }
  if (!from || (transport === "ses" && !ses)) return reply(503, { error: "email_not_configured" });

  const jobs = await rpc<Job[]>("email_claim_jobs", { p_limit: batchSize });
  const counts = { claimed: jobs.length, sent: 0, retry: 0, failed: 0 };
  const gap = 1000 / perSecond;
  let stopped = false;
  for (const [index, job] of jobs.entries()) {
    let result: Outcome;
    if (stopped) {
      result = { outcome: "retry", error: "Paused after an SES error earlier in this batch" };
    } else {
      const started = Date.now();
      try {
        const raw = await render(job);
        result = transport === "smtp" ? await sendSmtp(job.to, raw) : await sendSes(job.to, raw);
      } catch (error) {
        result = { outcome: "failed", error: error instanceof Error ? error.message : "Could not build the email" };
      }
      stopped = Boolean(result.stop);
      if (index < jobs.length - 1 && !stopped) await new Promise((resolve) => setTimeout(resolve, Math.max(0, gap - (Date.now() - started))));
    }
    try {
      await rpc("email_finish_job", {
        p_job_id: job.job_id, p_outcome: result.outcome, p_message_id: result.messageId ?? null, p_error: result.error ?? null,
      });
    } catch (error) {
      // The job stays "sending" and is reclaimed after 10 minutes. Log only ids, never addresses.
      console.error("email_finish_job failed", job.job_id, result.outcome, error instanceof Error ? error.message : error);
    }
    counts[result.outcome === "sent" ? "sent" : result.outcome === "retry" ? "retry" : "failed"]++;
  }
  return reply(200, counts);
});
