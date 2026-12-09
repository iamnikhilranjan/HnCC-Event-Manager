import { useEffect, useState } from "react";
import { copy } from "./copy";
import { eventRequest } from "./eventApi";

const messages = copy.health;

type Health = {
  checked_at: string;
  email: { queued: number; due: number; sending: number; stuck: number; failed_24h: number; oldest_due: string | null };
  sandbox: boolean;
  cron: { at: string | null; status: string } | null;
  backup: { at: string; ok: boolean; size_bytes: number | null; object_key: string | null } | null;
  last_good_backup: string | null;
  scans: { unfinished: number; last_hour: number };
  min_client_version: string | null;
  open_events: number;
  forced_open_days: number;
  active_staff: { admins: number; volunteers: number };
  database_bytes: number;
};

type Level = "ok" | "warn" | "bad";
const HOUR = 3_600_000;

/** Plan §16 Observability: the morning check in the runbook (§23) starts here. Refreshes every 30 s. */
export function SystemHealth({ projectUrl, headers }: { projectUrl: string; headers: HeadersInit }) {
  const [health, setHealth] = useState<Health>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const next = await eventRequest<Health>(projectUrl, headers, "rpc/system_health", {});
        if (active) { setHealth(next); setFailed(false); }
      } catch {
        if (active) setFailed(true);
      }
      if (active) timer = setTimeout(() => void load(), 30_000);
    }
    void load();
    return () => { active = false; clearTimeout(timer); };
  }, [headers, projectUrl]);

  if (!health) return failed ? <p role="alert">{messages.error}</p> : <p role="status">{messages.loading}</p>;

  const when = (iso: string) => new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
  const now = new Date(health.checked_at).getTime();
  const backupAge = health.last_good_backup ? now - new Date(health.last_good_backup).getTime() : null;
  const cronAge = health.cron?.at ? now - new Date(health.cron.at).getTime() : null;

  const rows: [string, string, Level][] = [
    [messages.emailQueue,
      messages.queue(health.email.queued, health.email.due, health.email.sending),
      health.email.stuck ? "bad" : health.email.due > 50 ? "warn" : "ok"],
    [messages.stuck, String(health.email.stuck), health.email.stuck ? "bad" : "ok"],
    [messages.failed, String(health.email.failed_24h), health.email.failed_24h ? "warn" : "ok"],
    [messages.sandbox, health.sandbox ? messages.sandboxOn : messages.sandboxOff, health.sandbox ? "warn" : "ok"],
    [messages.cron, health.cron?.at ? `${when(health.cron.at)} · ${health.cron.status}` : messages.cronNever,
      !health.cron?.at ? "warn" : health.cron.status !== "succeeded" || (cronAge ?? 0) > 10 * 60_000 ? "bad" : "ok"],
    [messages.backup, health.last_good_backup ? when(health.last_good_backup) : messages.backupNever,
      backupAge === null ? "bad" : backupAge > 26 * HOUR ? "bad" : "ok"],
    ...(health.backup && !health.backup.ok ? [[messages.backupFailed, when(health.backup.at), "bad"] as [string, string, Level]] : []),
    [messages.scans, messages.scanCounts(health.scans.last_hour, health.scans.unfinished), health.scans.unfinished ? "warn" : "ok"],
    [messages.forced, String(health.forced_open_days), health.forced_open_days ? "warn" : "ok"],
    [messages.events, String(health.open_events), "ok"],
    [messages.staff, messages.staffCounts(health.active_staff.admins, health.active_staff.volunteers), "ok"],
    [messages.minVersion, `${health.min_client_version ?? "0.0.0"} · ${messages.thisBuild(__APP_VERSION__)}`, "ok"],
    [messages.database, `${(health.database_bytes / 1_048_576).toFixed(1)} MB`, health.database_bytes > 400 * 1_048_576 ? "warn" : "ok"],
  ];
  const problems = rows.filter(([, , level]) => level !== "ok").length;

  return (
    <section className="system-health">
      {failed && <p role="alert">{messages.error}</p>}
      <p role="status">{problems ? messages.problems(problems) : messages.allClear} {messages.checked(when(health.checked_at))}</p>
      <dl className="system-health__list">
        {rows.map(([label, value, level]) => (
          <div key={label} className={`system-health__row is-${level}`}>
            <dt>{label}</dt>
            <dd><span className="visually-hidden">{messages.levels[level]}: </span>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
