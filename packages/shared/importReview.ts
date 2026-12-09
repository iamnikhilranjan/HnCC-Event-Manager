export type ColumnMapping = {
  header: string;
  field: string;
  key?: string;
  splitSessions?: boolean;
  dateFormat?: "auto" | "day_first" | "month_first" | "iso";
};

type Status = "new" | "unchanged" | "changed" | "duplicate" | "possible_duplicate" | "error";
type Identity = "roll_no" | "email";

export type Participant = {
  name: string;
  email: string;
  roll_no: string | null;
  branch: string | null;
  contact_number: string | null;
  whatsapp_number: string | null;
  feedback: string | null;
  registered_at: string | null;
  extra: Record<string, string>;
};

export type ReviewRow = {
  row: number;
  values: Participant;
  sessions: string[];
  state: Status;
  issues: string[];
};

const clean = (value: string) => value.trim().replace(/\s+/g, " ");
function phone(value: string) {
  return value.replace(/\D/g, "").replace(/^(?:0|91)(?=[6-9]\d{9}$)/, "");
}

function timestamp(value: string, format: ColumnMapping["dateFormat"], zone: Intl.DateTimeFormat) {
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(value);
  const local = format !== "iso" && /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(value);
  const date = iso || local;
  if (!date) return null;
  const [, first, second, third, hh = "0", mm = "0", ss = "0"] = date;
  const year = Number(iso ? first : third);
  const day = Number(iso ? third : format === "month_first" ? second : first);
  const month = Number(iso ? second : format === "month_first" ? first : second);
  const wallClock = Date.UTC(year, month - 1, day, Number(hh), Number(mm), Number(ss));
  const parsed = new Date(wallClock);
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() + 1 !== month || parsed.getUTCDate() !== day
    || parsed.getUTCHours() !== Number(hh) || parsed.getUTCMinutes() !== Number(mm) || parsed.getUTCSeconds() !== Number(ss)) return null;
  const localTime = (ms: number) => {
    const parts = Object.fromEntries(zone.formatToParts(ms).map(({type, value}) => [type, Number(value)]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  };
  let candidate = wallClock;
  for (let count = 0; count < 3; count++) {
    const difference = wallClock - localTime(candidate);
    if (!difference) return new Date(candidate).toISOString();
    candidate += difference;
  }
  return null;
}

export function validateRows(rows: string[][], mapping: ColumnMapping[], identity: Identity, timezone: string): ReviewRow[] {
  const timestampIndex = mapping.findIndex(({ field }) => field === "registered_at");
  const configured = mapping[timestampIndex]?.dateFormat;
  const format = configured === "auto" ? (
    rows.some((row) => Number(/^\s*(\d{1,2})\//.exec(row[timestampIndex])?.[1]) > 12)
      ? "day_first"
      : rows.some((row) => Number(/^\s*\d{1,2}\/(\d{1,2})\//.exec(row[timestampIndex])?.[1]) > 12)
      ? "month_first" : "day_first"
  ) : configured;
  const zone = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone, year:"numeric", month:"2-digit", day:"2-digit",
    hour:"2-digit", minute:"2-digit", second:"2-digit", hourCycle:"h23",
  });

  return rows.map((row, index) => {
    const fields = new Map<string, string>();
    const issues: string[] = [];
    const extra: Record<string, string> = Object.create(null);
    let sessions: string[] = [];
    mapping.forEach(({ field, key, splitSessions }, column) => {
      const value = row[column].trim();
      if (field === "ignore") return;
      if (field === "extra" && key) extra[key] = value;
      else if (field === "sessions") {
        const items = (splitSessions ? value.split(",") : [value]).map(clean).filter(Boolean);
        sessions = [...new Map(items.map((item) => [item.toLowerCase().replace(/\s/g, ""), item])).values()];
      } else fields.set(field, value);
    });
    const name = clean(fields.get("name") ?? "");
    const email = (fields.get("email") ?? "").toLowerCase();
    const roll = (fields.get("roll_no") ?? "").toUpperCase().replace(/\s/g, "") || null;
    if (!name || name.length > 160) issues.push("name");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) issues.push("email");
    if (identity === "roll_no" && !roll) issues.push("roll");
    const invalid = issues.length > 0;
    if (/@(?:gmial\.com|gmai\.com|yaho\.com|outlok\.com)$/.test(email)) issues.push("emailTypo");
    const phoneValue = (field: "phone" | "whatsapp") => {
      const raw = fields.get(field);
      const normalized = phone(raw ?? "");
      if (fields.has(field) && !/^[6-9]\d{9}$/.test(normalized)) issues.push(field);
      return /^[6-9]\d{9}$/.test(normalized) ? normalized : null;
    };
    const feedback = fields.get("feedback") || null;
    if (feedback && feedback.length > 2_000) issues.push("feedback");
    const rawTimestamp = fields.get("registered_at");
    const registered = rawTimestamp ? timestamp(rawTimestamp, format, zone) : null;
    if (rawTimestamp && !registered) issues.push("timestamp");
    const values = {
      name, email, roll_no: roll, branch: clean(fields.get("branch") ?? "") || null,
      contact_number: phoneValue("phone"), whatsapp_number: phoneValue("whatsapp"),
      feedback, registered_at: registered, extra,
    };
    return { row: index + 1, values, sessions, state: invalid ? "error" : "new", issues };
  });
}

export function classifyRows(rows: ReviewRow[], existing: Participant[], identity: Identity): ReviewRow[] {
  const counts = new Map<string, number>();
  for (const { values } of rows) {
    for (const key of [values.email && `email:${values.email}`, values.roll_no && `roll:${values.roll_no}`]) {
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const names = (item: Participant) => item.branch && `${item.name.toLowerCase()}:${item.branch.toLowerCase()}`;
  const fields: (keyof Participant)[] = ["name","email","roll_no","branch","contact_number","whatsapp_number","feedback","registered_at"];
  return rows.map((row) => {
    if (row.state === "error") return row;
    const value = row.values;
    const matches = existing.filter((candidate) => identity === "roll_no"
      ? candidate.roll_no === value.roll_no : candidate.email === value.email);
    const match = matches[0];
    const conflict = existing.some((candidate) => candidate !== match && (
      candidate.email === value.email || (value.roll_no && candidate.roll_no === value.roll_no)
      || (value.contact_number && candidate.contact_number === value.contact_number)
      || (names(value) && names(candidate) === names(value))
    ));
    const equal = match && fields.every((field) => field === "registered_at" && match.registered_at && value.registered_at
      ? Date.parse(match.registered_at) === Date.parse(value.registered_at) : match[field] === value[field])
      && Object.keys(match.extra).length === Object.keys(value.extra).length
      && Object.entries(value.extra).every(([key, extra]) => match.extra[key] === extra);
    if (matches.length === 1 && equal) return { ...row, state: "unchanged" };
    if (matches.length > 1 || conflict) return { ...row, state: "possible_duplicate", issues: [...row.issues, "databaseDuplicate"] };
    if (match) return { ...row, state: "changed", issues: [...row.issues, "changed"] };
    if ((counts.get(`email:${value.email}`) ?? 0) > 1 || (counts.get(`roll:${value.roll_no}`) ?? 0) > 1) {
      return { ...row, state: "duplicate", issues: [...row.issues, "fileDuplicate"] };
    }
    return row;
  });
}
