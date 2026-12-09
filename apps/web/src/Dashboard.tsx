import { useEffect, useState } from "react";
import { copy } from "./copy";
import { eventRequest } from "./eventApi";

const messages = copy.dashboard;

type Day = {
  day_no: number; opens_at: string; closes_at: string; opened: boolean; live: boolean;
  force_open: boolean; force_closed: boolean; present: number; absent: number | null;
};
type Summary = {
  generated_at: string;
  event: { name: string; status: string; timezone: string; total_days: number; live_day: number | null; days_elapsed: number };
  totals: { registered: number; pending: number; approved: number; rejected: number; withdrawn: number };
  days: Day[];
  sessions: { id: string; name: string; registered: number; approved: number; present_today: number | null; avg_pct: number | null }[];
  qr: { approved: number; issued: number; emailed: number; in_progress: number; failed: number; not_sent: number };
  email: Record<string, number>;
  recent: { at: string; result: string; day_no: number | null; participant_code: string | null; name: string | null; scanner: string | null }[];
};

export function formatIn(timezone: string, iso: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat("en-IN", { timeZone: timezone, ...options }).format(new Date(iso));
}

const pct = (value: number | null) => value === null ? "–" : `${value}%`;

export function Dashboard({ eventId, projectUrl, headers }: { eventId: string; projectUrl: string; headers: HeadersInit }) {
  const [summary, setSummary] = useState<Summary>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    // Plan §13 (A8): refresh every 10 s; skip the request while the tab is hidden.
    async function load() {
      if (document.visibilityState !== "hidden") {
        try {
          const next = await eventRequest<Summary>(projectUrl, headers, "rpc/dashboard_summary", { p_event_id: eventId });
          if (!active) return;
          setSummary(next);
          setFailed(false);
        } catch {
          if (active) setFailed(true);
        }
      }
      if (active) timer = setTimeout(() => void load(), 10_000);
    }
    void load();
    return () => { active = false; clearTimeout(timer); };
  }, [eventId, headers, projectUrl]);

  if (!summary) return <section className="dashboard">{failed ? <p role="alert">{messages.error}</p> : <p role="status">{messages.loading}</p>}</section>;
  const tz = summary.event.timezone;
  const today = summary.days.find((day) => day.live);
  const time = (iso: string) => formatIn(tz, iso, { hour: "numeric", minute: "2-digit" });

  return (
    <section className="dashboard" aria-labelledby="dashboard-heading">
      <h4 id="dashboard-heading" className="visually-hidden">{messages.title}</h4>
      {failed && <p role="alert">{messages.error}</p>}
      <p className="dashboard__updated">{messages.updated(time(summary.generated_at))}</p>

      <div className="dashboard__figures">
        <div className="dashboard__group">
          <h4>{today ? messages.today(today.day_no) : messages.registrations}</h4>
          {today ? (
            <dl className="figures">
              <div><dt>{messages.present}</dt><dd className="figures__big">{today.present}</dd></div>
              <div><dt>{messages.absent}</dt><dd className="figures__big">{today.absent ?? 0}</dd></div>
              <div><dt>{messages.approved}</dt><dd className="figures__big">{summary.totals.approved}</dd></div>
            </dl>
          ) : <p>{messages.noLiveDay}</p>}
        </div>
        <div className="dashboard__group">
          {today && <h4>{messages.registrations}</h4>}
          <dl className="figures">
            <div><dt>{messages.registered}</dt><dd>{summary.totals.registered}</dd></div>
            <div><dt>{messages.approved}</dt><dd>{summary.totals.approved}</dd></div>
            <div><dt>{messages.pending}</dt><dd>{summary.totals.pending}</dd></div>
            <div><dt>{messages.rejected}</dt><dd>{summary.totals.rejected}</dd></div>
            <div><dt>{messages.withdrawn}</dt><dd>{summary.totals.withdrawn}</dd></div>
          </dl>
        </div>
      </div>

      <h4>{messages.days}</h4>
      <div className="csv-mapping__table">
        <table className="dashboard__days">
          <thead><tr><th scope="col"><span className="visually-hidden">{messages.days}</span></th>
            {summary.days.map((day) => (
              <th scope="col" key={day.day_no} className={day.live ? "is-live" : undefined}>
                {messages.day(day.day_no)}
                <small>{formatIn(tz, day.opens_at, { day: "numeric", month: "short" })}
                  {day.live ? ` · ${messages.live}` : day.force_open ? ` · ${messages.forcedOpen}` : day.force_closed ? ` · ${messages.forcedClosed}` : ""}</small>
              </th>
            ))}
          </tr></thead>
          <tbody>
            <tr><th scope="row">{messages.present}</th>
              {summary.days.map((day) => <td key={day.day_no} className="mono">{day.opened || day.present ? day.present : messages.notOpened}</td>)}</tr>
            <tr><th scope="row">{messages.absent}</th>
              {summary.days.map((day) => <td key={day.day_no} className="mono">{day.absent ?? messages.notOpened}</td>)}</tr>
          </tbody>
        </table>
      </div>

      <h4>{messages.sessions}</h4>
      {summary.sessions.length ? (
        <div className="csv-mapping__table">
          <table>
            <thead><tr>
              <th scope="col">{messages.session}</th><th scope="col">{messages.registered}</th>
              <th scope="col">{messages.approved}</th>
              {today && <th scope="col">{messages.presentToday}</th>}
              <th scope="col">{messages.avgAttendance}</th>
            </tr></thead>
            <tbody>{summary.sessions.map((session) => (
              <tr key={session.id}>
                <td>{session.name}</td><td className="mono">{session.registered}</td><td className="mono">{session.approved}</td>
                {today && <td className="mono">{session.present_today ?? 0}</td>}
                <td className="mono">{pct(session.avg_pct)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : <p>{messages.noSessions}</p>}

      <div className="dashboard__figures">
        <div className="dashboard__group">
          <h4>{messages.qr}</h4>
          <dl className="figures">
            <div><dt>{messages.qrIssued}</dt><dd>{summary.qr.issued}</dd></div>
            <div><dt>{messages.qrEmailed}</dt><dd>{summary.qr.emailed}</dd></div>
            <div><dt>{messages.qrInProgress}</dt><dd>{summary.qr.in_progress}</dd></div>
            <div><dt>{messages.qrFailed}</dt><dd className={summary.qr.failed ? "figures__warn" : undefined}>{summary.qr.failed}</dd></div>
            <div><dt>{messages.qrNotSent}</dt><dd>{summary.qr.not_sent}</dd></div>
          </dl>
          <small>{messages.qrNote}</small>
        </div>
        <div className="dashboard__group">
          <h4>{messages.email}</h4>
          {Object.keys(summary.email).length ? (
            <dl className="figures">
              {Object.entries(messages.emailStates).filter(([state]) => summary.email[state]).map(([state, label]) => (
                <div key={state}><dt>{label}</dt><dd>{summary.email[state]}</dd></div>
              ))}
            </dl>
          ) : <p>{messages.noEmail}</p>}
        </div>
      </div>

      <h4>{messages.recent}</h4>
      {summary.recent.length ? (
        <ul className="scanner__recent dashboard__recent">
          {summary.recent.map((scan, index) => (
            <li key={`${scan.at}:${index}`}>
              <span className={`scanner__dot scanner__dot--${scan.result}`} aria-hidden="true" />
              <span className="mono">{time(scan.at)}</span>
              <span>{copy.scanner.verdicts[scan.result] ?? scan.result}</span>
              <span>{scan.name ? `${scan.name} (${scan.participant_code})` : ""}</span>
              <small>{scan.scanner}</small>
            </li>
          ))}
        </ul>
      ) : <p>{messages.noRecent}</p>}
      <p className="dashboard__definitions"><small>{messages.definitions}</small></p>
    </section>
  );
}
