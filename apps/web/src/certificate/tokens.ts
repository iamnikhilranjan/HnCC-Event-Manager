// Certificate placeholders (plan §14.3.3): resolution, modifiers and checks. Pure, no PDF code.

export const CERTIFICATE_TOKENS = [
  "name", "participant_code", "roll_no", "branch", "session", "sessions", "days_attended", "attendance_percent",
  "event_name", "start_date", "end_date", "date_range", "total_days", "venue", "club_name", "institute",
  "ref_no", "issue_date", "qr",
] as const;

export const CLUB_NAME = "Hackathon and Coding Club";
export const INSTITUTE = "BIT Sindri";

export type CertificateData = {
  ref_no: string; name: string; participant_code: string; roll_no: string; branch: string; session: string;
  sessions: string; days_attended: number; total_days: number; event_name: string; start_date: string | null;
  end_date: string | null; venue: string; issue_date: string;
};

export type FontId = "great-vibes" | "playfair" | "overpass" | "overpass-bold" | "times" | "times-bold" | "courier";
export type Align = "left" | "center" | "right";
export type Element = {
  id: string; token: string; box: [number, number, number, number];
  font?: FontId; max_size?: number; min_size?: number; align?: Align; color?: string; wrap?: boolean; line_height?: number;
};
export type Layout = { mode: "A"; elements: Element[] };

const PATTERN = /\{\{\s*([^}|]*?)\s*(?:\|\s*([^}]*?)\s*)?\}\}/g;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DATE_TOKENS = new Set(["start_date", "end_date", "issue_date"]);

/** Tokens in the text that are not on the list (a typo must never reach 400 certificates). */
export function unknownCertificateTokens(text: string) {
  return [...new Set([...text.matchAll(PATTERN)].map(([, token]) => token)
    .filter((token) => !(CERTIFICATE_TOKENS as readonly string[]).includes(token)))];
}

/** `DD MMM YYYY` → 07 Dec 2026. Supports D, DD, MMM, MMMM, YYYY; default `D MMMM YYYY`. */
export function formatDate(iso: string | null, format = "D MMMM YYYY") {
  if (!iso) return "";
  const [year, month, day] = iso.slice(0, 10).split("-").map(Number);
  return format.replace(/YYYY|MMMM|MMM|DD|D/g, (part) => ({
    YYYY: String(year), MMMM: MONTHS[month - 1], MMM: MONTHS[month - 1].slice(0, 3),
    DD: String(day).padStart(2, "0"), D: String(day),
  })[part]!);
}

export function dateRangeLong(start: string | null, end: string | null) {
  if (!start) return "";
  if (!end || end === start) return formatDate(start);
  const [sy, sm] = start.split("-"), [ey, em] = end.split("-");
  if (sy === ey && sm === em) return `${formatDate(start, "D")}–${formatDate(end)}`;
  if (sy === ey) return `${formatDate(start, "D MMMM")} – ${formatDate(end)}`;
  return `${formatDate(start)} – ${formatDate(end)}`;
}

const title = (value: string) => value.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, gap: string, letter: string) => gap + letter.toUpperCase());

function value(token: string, data: CertificateData) {
  switch (token) {
    case "attendance_percent": return data.total_days ? `${Math.round((100 * data.days_attended) / data.total_days)}%` : "";
    case "date_range": return dateRangeLong(data.start_date, data.end_date);
    case "club_name": return CLUB_NAME;
    case "institute": return INSTITUTE;
    case "qr": return "";
    default: {
      const raw = (data as unknown as Record<string, unknown>)[token];
      return raw === null || raw === undefined ? "" : String(raw);
    }
  }
}

export type Resolved = { text: string; empty: string[]; unknown: string[] };

/** Fill the tokens. Empty values are reported, and the spaces and commas around them collapse. */
export function resolveText(template: string, data: CertificateData): Resolved {
  const empty: string[] = [];
  const unknown = unknownCertificateTokens(template);
  const text = template.replace(PATTERN, (_match, token: string, modifier?: string) => {
    if (unknown.includes(token)) return "";
    let result = DATE_TOKENS.has(token) ? formatDate(value(token, data) || null, modifier && /[DMY]/.test(modifier) ? modifier : undefined)
      : value(token, data);
    if (!result.trim()) empty.push(token);
    if (modifier === "upper") result = result.toUpperCase();
    else if (modifier === "lower") result = result.toLowerCase();
    else if (modifier === "title") result = title(result);
    return result;
  }).replace(/\s+([,.;:])/g, "$1").replace(/([,;:])(?=[,;:.])/g, "").replace(/\s{2,}/g, " ").trim();
  return { text, empty, unknown };
}

/** The confirmed element set for Code Camp (plan §14.3.7, D6); the admin only drags. */
export const DEFAULT_LAYOUT: Layout = {
  mode: "A",
  elements: [
    { id: "name", token: "{{name}}", box: [0.15, 0.40, 0.70, 0.11], font: "great-vibes", max_size: 54, min_size: 24, align: "center", color: "#111111" },
    { id: "citation", token: "for attending the {{session}} track at {{event_name}}, {{date_range}}", box: [0.12, 0.53, 0.76, 0.10],
      font: "overpass", max_size: 16, min_size: 10, align: "center", wrap: true, color: "#222222" },
    { id: "issue_date", token: "{{issue_date|DD MMM YYYY}}", box: [0.10, 0.80, 0.25, 0.04], font: "overpass", max_size: 12, min_size: 8, align: "left", color: "#222222" },
    { id: "ref_no", token: "{{ref_no}}", box: [0.50, 0.93, 0.40, 0.03], font: "courier", max_size: 9, min_size: 7, align: "right", color: "#555555" },
    { id: "qr", token: "{{qr}}", box: [0.82, 0.72, 0.10, 0.15] },
  ],
};
