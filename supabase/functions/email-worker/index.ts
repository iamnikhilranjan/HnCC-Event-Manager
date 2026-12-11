// Email queue worker (plan §10.2). Called by pg_cron with X-Cron-Secret, or by the admin UI with an
// admin session while a bulk send runs. Claims a small batch, renders, sends one at a time under the
// SES rate, and records each outcome. Nothing else in the app sends email.
import { AwsClient } from "npm:aws4fetch@1.0.20";
import QRCode from "npm:qrcode@1.5.4";
import {
  DEFAULT_QR_TEMPLATE, announcementFooter, base64, buildPassMessage, buildTextMessage, formatPassCode,
  renderAnnouncement, renderTemplate, type AttendanceSummary,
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
// EMAIL_TRANSPORT: "ses" (default); "smtps" = SMTP over TLS with login, the fallback while SES
// production access is pending (Gmail: smtp.gmail.com:465, SMTP_USER + an app password in
// SMTP_PASSWORD); "smtp" = plain SMTP for a local Mailpit container only.
const transportSetting = env("EMAIL_TRANSPORT");
const transport = transportSetting === "smtps" ? "smtps" : transportSetting === "smtp" ? "smtp" : "ses";
const smtpUser = env("SMTP_USER");
const smtpPassword = env("SMTP_PASSWORD");
// Gmail rewrites any other From to the signed-in account, so the sender is that account.
const sender = transport === "ses" ? from : env("SMTP_FROM") ?? smtpUser ?? from;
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
  attendance: AttendanceSummary | null;
  certificate: { ref_no: string; file_path: string | null; name: string } | null;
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
  if (job.kind === "certificate") {
    if (!job.certificate?.file_path) throw new Error("Certificate file is missing");
    const file = await fetch(new URL(`/storage/v1/object/certificates/${job.certificate.file_path}`, projectUrl), {
      headers: { apikey: serviceKey!, Authorization: `Bearer ${serviceKey}` },
    });
    if (!file.ok) throw new Error(`Certificate download failed with ${file.status}`);
    const verifyLink = `${appOrigin}/verify/${job.certificate.ref_no}`;
    const extra = Object.fromEntries(Object.entries(job.participant.extra ?? {}).map(([key, value]) => [key, String(value ?? "")]));
    const data = {
      name: job.certificate.name, participantCode: job.participant.participant_code, sessions: job.participant.sessions,
      extra, eventName: job.event.name, venue: job.event.venue, startDate: job.event.start_date,
      endDate: job.event.end_date, dailyTime: job.event.daily_time, passLink: verifyLink,
    };
    const template = job.template ?? { subject: "Your certificate for {{event_name}}", body: "Hi {{name}},\n\nYour certificate for {{event_name}} is attached." };
    const safeName = job.certificate.name.replace(/[^A-Za-z0-9 .-]+/g, "").trim().replace(/\s+/g, "-") || "certificate";
    return buildTextMessage({
      from: { name: job.event.sender_name ?? "Hackathon and Coding Club", email: sender! },
      replyTo: job.event.reply_to, to: job.to,
      subject: renderTemplate(template.subject, data),
      body: `${renderTemplate(template.body, data)}\n\nReference number: ${job.certificate.ref_no}\nAnyone can check it is genuine at ${verifyLink}`,
      footer: announcementFooter(appOrigin),
      attachments: [{ filename: `${safeName}-${job.certificate.ref_no}.pdf`, contentType: "application/pdf",
        bytes: new Uint8Array(await file.arrayBuffer()) }],
      headers: configSet && transport === "ses" ? { "X-SES-CONFIGURATION-SET": configSet } : undefined,
    });
  }
  if (job.kind === "other") {
    if (!job.template || !job.attendance) throw new Error("Announcement text is missing");
    const extra = Object.fromEntries(Object.entries(job.participant.extra ?? {}).map(([key, value]) => [key, String(value ?? "")]));
    const data = {
      name: job.participant.name, participantCode: job.participant.participant_code, sessions: job.participant.sessions,
      extra, eventName: job.event.name, venue: job.event.venue, startDate: job.event.start_date,
      endDate: job.event.end_date, dailyTime: job.event.daily_time, attendance: job.attendance,
    };
    return buildTextMessage({
      from: { name: job.event.sender_name ?? "Hackathon and Coding Club", email: sender! },
      replyTo: job.event.reply_to, to: job.to,
      subject: renderAnnouncement(job.template.subject, data), body: renderAnnouncement(job.template.body, data),
      footer: announcementFooter(appOrigin),
      headers: configSet && transport === "ses" ? { "X-SES-CONFIGURATION-SET": configSet } : undefined,
    });
  }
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
    from: { name: job.event.sender_name ?? "Hackathon and Coding Club", email: sender! },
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

class SmtpError extends Error {
  constructor(readonly stage: string, readonly code: string, message: string) { super(message); }
}

// SMTP: implicit TLS + AUTH PLAIN for "smtps" (Gmail), plain and optional auth for local Mailpit.
async function sendSmtp(to: string, raw: string): Promise<Outcome> {
  const secure = transport === "smtps";
  const hostname = env("SMTP_HOST") ?? (secure ? "smtp.gmail.com" : "localhost");
  const port = Number(env("SMTP_PORT") ?? (secure ? 465 : 1025));
  let connection: Deno.Conn;
  try {
    connection = secure ? await Deno.connectTls({ hostname, port }) : await Deno.connect({ hostname, port });
  } catch (error) {
    return { outcome: "retry", error: `SMTP connect: ${error instanceof Error ? error.message : "failed"}`, stop: true };
  }
  const encoder = new TextEncoder(), decoder = new TextDecoder();
  const buffer = new Uint8Array(4096);
  const readReply = async () => {
    let reply = "";
    while (!/(^|\r\n)\d{3} [^\r\n]*\r\n$/.test(reply)) {
      const read = await connection.read(buffer);
      if (read === null) throw new SmtpError("connection", "000", "SMTP connection closed");
      reply += decoder.decode(buffer.subarray(0, read));
    }
    return reply.trim().split("\r\n").at(-1)!;
  };
  // A single write can be partial (large messages with attachments), so write until all bytes are sent.
  const writeAll = async (bytes: Uint8Array) => {
    for (let offset = 0; offset < bytes.length;) offset += await connection.write(bytes.subarray(offset));
  };
  const step = async (stage: string, line: string | null, expected: string) => {
    if (line !== null) await writeAll(encoder.encode(`${line}\r\n`));
    const last = await readReply();
    if (!last.startsWith(expected)) throw new SmtpError(stage, last.slice(0, 3), `SMTP ${stage}: ${last}`);
    return last;
  };
  try {
    await step("greeting", null, "220");
    await step("ehlo", "EHLO hncc-worker", "250");
    if (smtpUser && smtpPassword) {
      await step("auth", `AUTH PLAIN ${base64(encoder.encode(`\0${smtpUser}\0${smtpPassword}`))}`, "235");
    }
    await step("mail", `MAIL FROM:<${sender}>`, "250");
    await step("rcpt", `RCPT TO:<${to}>`, "250");
    await step("data", "DATA", "354");
    await step("message", `${raw.replace(/\r\n\./g, "\r\n..")}\r\n.`, "250");
    await step("quit", "QUIT", "221").catch(() => undefined);
    return { outcome: "sent", messageId: `smtp-${crypto.randomUUID()}` };
  } catch (error) {
    if (!(error instanceof SmtpError)) {
      return { outcome: "retry", error: error instanceof Error ? error.message : "SMTP error", stop: true };
    }
    // Sending limit reached (Gmail: 5.4.5 daily limit) or a temporary problem: retry later, pause the batch.
    if (/5\.4\.5|limit|quota/i.test(error.message) || error.code.startsWith("4") || error.stage === "connection") {
      return { outcome: "retry", error: error.message, stop: true };
    }
    // Wrong user or app password, or the account is blocked: nothing will work until a person fixes it.
    if (error.stage === "auth" || /5\.7\.\d/.test(error.message)) return { outcome: "failed", error: error.message, stop: true };
    if (error.stage === "rcpt") return { outcome: "rejected", error: error.message };
    return { outcome: "failed", error: error.message };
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
  if (!sender || (transport === "ses" && !ses) || (transport === "smtps" && !(smtpUser && smtpPassword))) {
    return reply(503, { error: "email_not_configured" });
  }

  const jobs = await rpc<Job[]>("email_claim_jobs", { p_limit: batchSize });
  const counts = { claimed: jobs.length, sent: 0, retry: 0, failed: 0 };
  const gap = 1000 / perSecond;
  let stopped = false;
  for (const [index, job] of jobs.entries()) {
    let result: Outcome;
    if (stopped) {
      result = { outcome: "retry", error: "Paused after a sending error earlier in this batch" };
    } else {
      const started = Date.now();
      try {
        const raw = await render(job);
        result = transport === "ses" ? await sendSes(job.to, raw) : await sendSmtp(job.to, raw);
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
