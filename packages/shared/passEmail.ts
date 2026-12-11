// QR pass email: template tokens, rendering, and the MIME message (plan §10.4, CR-01 §6.5).
// Pure TypeScript with no runtime dependencies, so it runs in the browser, Vitest and Deno.

export const TEMPLATE_TOKENS = [
  "name", "event_name", "participant_code", "sessions", "date_range", "venue", "daily_time", "pass_link",
] as const;

/** Used when the event has no saved template. The system footer (QR, typed code, link) is always added. */
export const DEFAULT_QR_TEMPLATE = {
  subject: "Your pass for {{event_name}}",
  body: [
    "Hi {{name}},",
    "You are registered for {{event_name}}.",
    "Participant code: {{participant_code}}\nSessions: {{sessions}}\nDates: {{date_range}}\nVenue: {{venue}}",
    "Reply to this email if anything here is wrong.",
  ].join("\n\n"),
};

const TOKEN_PATTERN = /\{\{\s*([^}]*?)\s*\}\}/g;

/** Tokens in the text that are neither standard nor one of the event's extra fields. */
export function unknownTokens(text: string, extraKeys: readonly string[], tokens: readonly string[] = TEMPLATE_TOKENS) {
  const unknown = new Set<string>();
  for (const [, token] of text.matchAll(TOKEN_PATTERN)) {
    const known = tokens.includes(token)
      || (token.startsWith("extra.") && extraKeys.includes(token.slice(6)));
    if (!known) unknown.add(token);
  }
  return [...unknown];
}

export type PassEmailData = {
  name: string;
  participantCode: string;
  sessions: string[];
  extra: Record<string, string>;
  eventName: string;
  venue: string | null;
  startDate: string | null;
  endDate: string | null;
  dailyTime: string | null;
  passLink: string;
};

export function dateRange(start: string | null, end: string | null) {
  if (!start) return "";
  const format = (value: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-IN", { ...options, timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));
  if (!end || end === start) return format(start, { day: "numeric", month: "long", year: "numeric" });
  const sameMonth = start.slice(0, 7) === end.slice(0, 7);
  return `${format(start, sameMonth ? { day: "numeric" } : { day: "numeric", month: "long" })}–${format(end, { day: "numeric", month: "long", year: "numeric" })}`;
}

export function renderTemplate(text: string, data: PassEmailData) {
  return fillTokens(text, {
    name: data.name, event_name: data.eventName, participant_code: data.participantCode,
    sessions: data.sessions.join(", "), date_range: dateRange(data.startDate, data.endDate),
    venue: data.venue ?? "", daily_time: data.dailyTime ?? "", pass_link: data.passLink,
  }, data.extra);
}

function fillTokens(text: string, values: Record<string, string>, extra: Record<string, string>) {
  const value = (match: string, token: string) =>
    token.startsWith("extra.") ? extra[token.slice(6)] ?? "" : values[token] ?? match;
  // A line whose placeholders are all empty ("Venue: {{venue}}" with no venue) is left out entirely.
  return text.split("\n").flatMap((line) => {
    const tokens = [...line.matchAll(TOKEN_PATTERN)];
    if (tokens.length && tokens.every(([match, token]) => !value(match, token).trim())) return [];
    return [line.replace(TOKEN_PATTERN, value)];
  }).join("\n");
}

/** `7K3M-Q9XD-4HTR-2WZP-8N…` — groups of four for typing (plan §8.1). */
export const formatPassCode = (token: string) => token.match(/.{1,4}/g)?.join("-") ?? token;

const CLUB = "Hackathon and Coding Club, BIT Sindri";
const CLUB_EMAIL = "hnccbits@gmail.com";

/** The lines the system adds under every QR email; the admin cannot remove them (CR-01 §6.5). */
export function systemFooter(code: string, passLink: string) {
  return [
    "Show the QR code below to a volunteer when your attendance is taken. No app is needed: bring this email on your phone.",
    `If the QR does not scan, the volunteer can type this code: ${code}`,
    `Your pass is also at ${passLink}`,
    "A newer email replaces this pass. If you received more than one, use the latest; earlier QR codes stop working.",
    `You received this because you registered for this event with the ${CLUB}. We only email you about events you register for. `
      + `Questions, or to stop these emails: ${CLUB_EMAIL}. About and privacy: ${new URL("/about", passLink).href}`,
  ];
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);

export function base64(bytes: Uint8Array) {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}
const wrap = (value: string) => value.match(/.{1,76}/g)?.join("\r\n") ?? "";
const utf8Base64 = (value: string) => base64(new TextEncoder().encode(value));
/** RFC 2047 encoded-word when the header is not plain ASCII. */
const header = (value: string) => /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${utf8Base64(value)}?=`;
function address(name: string | null, email: string) {
  if (/[\r\n<>]/.test(email) || (name && /[\r\n]/.test(name))) throw new Error("Invalid address");
  return name ? `${/^[\w .'-]*$/.test(name) ? `"${name}"` : header(name)} <${email}>` : email;
}

export type PassMessage = {
  from: { name: string | null; email: string };
  replyTo?: string | null;
  to: string;
  subject: string;
  body: string;
  code: string;
  passLink: string;
  qrPng: Uint8Array;
  /** Extra headers, e.g. X-SES-CONFIGURATION-SET. */
  headers?: Record<string, string>;
  boundary?: string;
};

/** multipart/mixed[ multipart/related[ multipart/alternative[text, html], qr.png (inline) ], pass.png ]. */
export function buildPassMessage(message: PassMessage) {
  const seed = message.boundary ?? crypto.randomUUID().replace(/-/g, "");
  const [mixed, related, alternative] = ["m", "r", "a"].map((part) => `=_${part}${seed}`);
  const cid = `qr-${seed}@hncc`;
  const footer = systemFooter(message.code, message.passLink);
  const text = `${message.body}\n\n${footer.join("\n\n")}\n`;
  const paragraphs = (value: string) => value.split(/\n{2,}/).map((paragraph) =>
    `<p style="margin:0 0 16px">${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`).join("");
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#ffffff;color:#000000;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5">`
    + paragraphs(message.body)
    + `<p style="margin:0 0 16px">${escapeHtml(footer[0])}</p>`
    + `<p style="margin:0 0 16px"><img src="cid:${cid}" width="300" height="300" alt="QR code for ${escapeHtml(message.code)}" style="display:block;border:0"></p>`
    + `<p style="margin:0 0 16px">If the QR does not scan, the volunteer can type this code:<br><strong style="font-family:Courier,monospace;font-size:20px;letter-spacing:1px">${escapeHtml(message.code)}</strong></p>`
    + `<p style="margin:0 0 16px">Your pass is also at <a href="${escapeHtml(message.passLink)}" style="color:#000000">${escapeHtml(message.passLink)}</a></p>`
    + `<p style="margin:0 0 16px">${escapeHtml(footer[3])}</p>`
    + `<p style="margin:0;font-size:13px;color:#444444">${escapeHtml(footer[4])}</p></body></html>`;
  const png = wrap(base64(message.qrPng));
  const extra = Object.entries(message.headers ?? {}).map(([key, value]) => {
    if (/[\r\n:]/.test(key) || /[\r\n]/.test(value)) throw new Error("Invalid header");
    return `${key}: ${value}`;
  });
  const lines = [
    `From: ${address(message.from.name, message.from.email)}`,
    `To: ${address(null, message.to)}`,
    ...(message.replyTo ? [`Reply-To: ${address(null, message.replyTo)}`] : []),
    `Subject: ${header(message.subject.replace(/[\r\n]+/g, " "))}`,
    "MIME-Version: 1.0",
    ...extra,
    `Content-Type: multipart/mixed; boundary="${mixed}"`,
    "",
    `--${mixed}`,
    `Content-Type: multipart/related; boundary="${related}"`,
    "",
    `--${related}`,
    `Content-Type: multipart/alternative; boundary="${alternative}"`,
    "",
    `--${alternative}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrap(utf8Base64(text)),
    `--${alternative}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrap(utf8Base64(html)),
    `--${alternative}--`,
    `--${related}`,
    "Content-Type: image/png; name=\"qr.png\"",
    "Content-Transfer-Encoding: base64",
    `Content-ID: <${cid}>`,
    "Content-Disposition: inline; filename=\"qr.png\"",
    "",
    png,
    `--${related}--`,
    `--${mixed}`,
    "Content-Type: image/png; name=\"pass.png\"",
    "Content-Transfer-Encoding: base64",
    "Content-Disposition: attachment; filename=\"pass.png\"",
    "",
    png,
    `--${mixed}--`,
    "",
  ];
  return lines.join("\r\n");
}

// Announcements (Send email → Announcement): admin-written text to filtered participants, with
// optional attendance tokens. No QR and no pass link: those only travel in QR pass emails.

export const ANNOUNCEMENT_TOKENS = [
  "name", "event_name", "participant_code", "sessions", "date_range", "venue", "daily_time",
  "days_attended", "days_so_far", "total_days", "attendance_percent", "attendance_days", "certificate_days",
] as const;

export type AttendanceSummary = {
  days_attended: number; days_so_far: number; total_days: number; certificate_days: number;
  days: { day_no: number; present: boolean }[];
};

export type AnnouncementData = Omit<PassEmailData, "passLink"> & { attendance: AttendanceSummary };

export function renderAnnouncement(text: string, data: AnnouncementData) {
  const { attendance } = data;
  return fillTokens(text, {
    name: data.name, event_name: data.eventName, participant_code: data.participantCode,
    sessions: data.sessions.join(", "), date_range: dateRange(data.startDate, data.endDate),
    venue: data.venue ?? "", daily_time: data.dailyTime ?? "",
    days_attended: String(attendance.days_attended), days_so_far: String(attendance.days_so_far),
    total_days: String(attendance.total_days), certificate_days: String(attendance.certificate_days),
    attendance_percent: attendance.days_so_far
      ? `${Math.round((100 * attendance.days_attended) / attendance.days_so_far)}%` : "",
    attendance_days: attendance.days.map(({ day_no, present }) => `Day ${day_no}: ${present ? "Present" : "Absent"}`).join("\n"),
  }, data.extra);
}

/** The line the system adds under every announcement; the admin cannot remove it. */
export function announcementFooter(appOrigin: string) {
  return `You received this because you registered for this event with the ${CLUB}. `
    + `Questions, or to stop these emails: ${CLUB_EMAIL}. About and privacy: ${new URL("/about", appOrigin).href}`;
}

export type TextMessage = {
  from: { name: string | null; email: string };
  replyTo?: string | null;
  to: string;
  subject: string;
  body: string;
  footer: string;
  headers?: Record<string, string>;
  boundary?: string;
  attachments?: { filename: string; contentType: string; bytes: Uint8Array }[];
};

/** multipart/alternative[text, html] with the footer under the text; wrapped in multipart/mixed with attachments. */
export function buildTextMessage(message: TextMessage) {
  const seed = message.boundary ?? crypto.randomUUID().replace(/-/g, "");
  const alternative = `=_a${seed}`, mixed = `=_m${seed}`;
  const attachments = message.attachments ?? [];
  const text = `${message.body}\n\n${message.footer}\n`;
  const paragraphs = message.body.split(/\n{2,}/).map((paragraph) =>
    `<p style="margin:0 0 16px">${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`).join("");
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#ffffff;color:#000000;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5">`
    + paragraphs + `<p style="margin:24px 0 0;font-size:13px;color:#444444">${escapeHtml(message.footer)}</p></body></html>`;
  const extra = Object.entries(message.headers ?? {}).map(([key, value]) => {
    if (/[\r\n:]/.test(key) || /[\r\n]/.test(value)) throw new Error("Invalid header");
    return `${key}: ${value}`;
  });
  return [
    `From: ${address(message.from.name, message.from.email)}`,
    `To: ${address(null, message.to)}`,
    ...(message.replyTo ? [`Reply-To: ${address(null, message.replyTo)}`] : []),
    `Subject: ${header(message.subject.replace(/[\r\n]+/g, " "))}`,
    "MIME-Version: 1.0",
    ...extra,
    ...(attachments.length ? [`Content-Type: multipart/mixed; boundary="${mixed}"`, "", `--${mixed}`] : []),
    `Content-Type: multipart/alternative; boundary="${alternative}"`,
    "",
    `--${alternative}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrap(utf8Base64(text)),
    `--${alternative}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrap(utf8Base64(html)),
    `--${alternative}--`,
    ...attachments.flatMap((file) => {
      if (/["\r\n]/.test(file.filename) || /[\r\n]/.test(file.contentType)) throw new Error("Invalid attachment");
      return [`--${mixed}`, `Content-Type: ${file.contentType}; name="${file.filename}"`, "Content-Transfer-Encoding: base64",
        `Content-Disposition: attachment; filename="${file.filename}"`, "", wrap(base64(file.bytes))];
    }),
    ...(attachments.length ? [`--${mixed}--`] : []),
    "",
  ].join("\r\n");
}
