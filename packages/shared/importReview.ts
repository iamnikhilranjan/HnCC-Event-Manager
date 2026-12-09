export type ColumnMapping = {
  header: string;
  field: string;
  key?: string;
  splitSessions?: boolean;
  dateFormat?: "auto" | "day_first" | "month_first" | "iso";
};

export type ReviewState = "new" | "unchanged" | "changed" | "duplicate" | "possible_duplicate" | "error";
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

/** A registration already stored for the event, with its session keys. */
export type Existing = Participant & { id: string; sessions: string[] };

/** Fields the import may compare and update, keyed as they are stored. */
export type DiffField = Exclude<keyof Participant, "extra"> | "sessions" | `extra.${string}`;
export type Difference = { field: DiffField; before: string | null; after: string | null };

export type ReviewRow = {
  row: number;
  values: Participant;
  sessions: string[];
  state: ReviewState;
  issues: string[];
  /** Existing participant this row matched (changed and unchanged rows). */
  match?: string;
  /** Field-by-field difference against `match` (changed rows). */
  diff?: Difference[];
  /** Rows sharing an email or roll number inside the file share a group number. */
  group?: number;
};

const clean = (value: string) => value.trim().replace(/\s+/g, " ");
/** Normalised session key: lower case with all whitespace removed (plan §9.3). */
export const sessionKey = (name: string) => name.toLowerCase().replace(/\s/g, "");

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
        sessions = [...new Map(items.map((item) => [sessionKey(item), item])).values()];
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

/** Mapping field names → participant columns. Only mapped columns are compared or updated. */
const columnFor: Record<string, Exclude<keyof Participant, "extra">> = {
  name: "name", email: "email", roll_no: "roll_no", branch: "branch", phone: "contact_number",
  whatsapp: "whatsapp_number", feedback: "feedback", registered_at: "registered_at",
};

export function mappedColumns(mapping: ColumnMapping[]) {
  return {
    columns: mapping.map(({ field }) => columnFor[field]).filter(Boolean),
    sessions: mapping.some(({ field }) => field === "sessions"),
  };
}

export type ClassifyOptions = {
  /** Columns the CSV supplies. Defaults to every column, with sessions. */
  mapped?: ReturnType<typeof mappedColumns>;
  /** Session alias key → canonical session key. */
  aliases?: ReadonlyMap<string, string>;
};

function differences(value: ReviewRow, match: Existing, options: Required<ClassifyOptions>): Difference[] {
  const result: Difference[] = [];
  for (const field of options.mapped.columns) {
    const before = match[field];
    const after = value.values[field];
    const same = field === "registered_at" && before && after ? Date.parse(before) === Date.parse(after) : before === after;
    if (!same) result.push({ field, before, after });
  }
  for (const [key, after] of Object.entries(value.values.extra)) {
    const before = match.extra[key] ?? "";
    if (before !== after) result.push({ field: `extra.${key}`, before: before || null, after: after || null });
  }
  if (options.mapped.sessions) {
    const canonical = (key: string) => options.aliases.get(key) ?? key;
    const before = [...new Set(match.sessions.map(canonical))].sort();
    const after = [...new Set(value.sessions.map((name) => canonical(sessionKey(name))))].sort();
    if (before.join("\n") !== after.join("\n")) {
      result.push({ field: "sessions", before: match.sessions.join(", ") || null, after: value.sessions.join(", ") || null });
    }
  }
  return result;
}

export function classifyRows(rows: ReviewRow[], existing: Existing[], identity: Identity, options: ClassifyOptions = {}): ReviewRow[] {
  const settings: Required<ClassifyOptions> = {
    mapped: options.mapped ?? { columns: Object.values(columnFor), sessions: true },
    aliases: options.aliases ?? new Map(),
  };

  // Group in-file duplicates: rows sharing an email or a roll number, transitively.
  const parent = new Map<number, number>();
  const find = (row: number): number => {
    const next = parent.get(row) ?? row;
    if (next === row) return row;
    const root = find(next);
    parent.set(row, root);
    return root;
  };
  const owners = new Map<string, number>();
  for (const { row, values, state } of rows) {
    if (state === "error") continue;
    for (const key of [`email:${values.email}`, values.roll_no && `roll:${values.roll_no}`]) {
      if (!key) continue;
      const owner = owners.get(key);
      if (owner === undefined) owners.set(key, row);
      else parent.set(find(row), find(owner));
    }
  }
  const sizes = new Map<number, number>();
  for (const { row, state } of rows) if (state !== "error") sizes.set(find(row), (sizes.get(find(row)) ?? 0) + 1);
  const groupNumbers = new Map<number, number>();
  for (const { row, state } of rows) {
    const root = find(row);
    if (state !== "error" && (sizes.get(root) ?? 0) > 1 && !groupNumbers.has(root)) groupNumbers.set(root, groupNumbers.size + 1);
  }

  const names = (item: Participant) => item.branch && `${item.name.toLowerCase()}:${item.branch.toLowerCase()}`;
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
    const group = groupNumbers.get(find(row.row));
    // An exact match is unchanged even when another registration shares its email
    // (two people kept apart earlier), so re-uploading the same file changes nothing.
    const exact = matches.find((candidate) => !differences(row, candidate, settings).length);
    if (exact) return { ...row, state: "unchanged", match: exact.id };
    if (matches.length > 1 || conflict) {
      return { ...row, state: "possible_duplicate", issues: [...row.issues, "databaseDuplicate"] };
    }
    if (match) {
      const diff = differences(row, match, settings);
      if (group) return { ...row, state: "possible_duplicate", issues: [...row.issues, "fileDuplicate"] };
      return { ...row, state: "changed", issues: [...row.issues, "changed"], match: match.id, diff };
    }
    if (group) return { ...row, state: "duplicate", issues: [...row.issues, "fileDuplicate"], group };
    return row;
  });
}

/** Counts stored with a staged batch (plan §6.3). */
export function reviewCounts(rows: ReviewRow[]) {
  const count = (state: ReviewState) => rows.filter((row) => row.state === state).length;
  return {
    rows: rows.length,
    valid: rows.length - count("error"),
    warnings: rows.filter((row) => row.state !== "error" && row.issues.some((issue) =>
      ["emailTypo", "phone", "whatsapp", "feedback", "timestamp"].includes(issue))).length,
    errors: count("error"),
    duplicates: count("duplicate"),
    possible_duplicates: count("possible_duplicate"),
    new: count("new"),
    unchanged: count("unchanged"),
    changed: count("changed"),
  };
}
