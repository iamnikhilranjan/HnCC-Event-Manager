import { useEffect, useMemo, useState } from "react";
import { copy } from "./copy";
import { formatIn } from "./Dashboard";
import { eventRequest } from "./eventApi";
import { fetchAll } from "./reports";

const messages = copy.grid;

export type GridDay = { day_no: number; opened: boolean; at: string | null; method: string | null };
export type GridRow = {
  participant_id: string; participant_code: string; name: string; roll_no: string | null; branch: string | null;
  sessions: string | null; days: GridDay[]; days_attended: number; days_elapsed: number; total_days: number;
  pct_elapsed: number | null; pct_total: number;
};

export function fetchGrid(projectUrl: string, headers: HeadersInit, eventId: string) {
  return fetchAll((offset, limit) => eventRequest<GridRow[]>(projectUrl, headers, "rpc/admin_attendance_grid",
    { p_event_id: eventId, p_offset: offset, p_limit: limit }));
}

/** Six-day grid (plan §12.1 screen 7): check-in times per day, days attended and both percentages. */
export function AttendanceGrid({ eventId, timezone, projectUrl, headers, onOpenParticipant }: {
  eventId: string; timezone: string; projectUrl: string; headers: HeadersInit;
  onOpenParticipant: (id: string) => void;
}) {
  const [rows, setRows] = useState<GridRow[]>();
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState("all");

  useEffect(() => {
    let active = true;
    fetchGrid(projectUrl, headers, eventId)
      .then((next) => { if (active) setRows(next); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [eventId, headers, projectUrl]);

  const days = rows?.[0]?.days ?? [];
  const shown = useMemo(() => {
    if (!rows || filter === "all") return rows ?? [];
    const [kind, day] = filter.split(":");
    return rows.filter((row) => {
      const mark = row.days.find((item) => item.day_no === Number(day));
      return kind === "present" ? !!mark?.at : !!mark?.opened && !mark.at;
    });
  }, [rows, filter]);

  if (failed) return <p role="alert">{messages.error}</p>;
  if (!rows) return <p role="status">{messages.loading}</p>;
  if (!rows.length) return <p>{messages.empty}</p>;

  return (
    <section className="attendance-grid">
      <div className="participants__filters">
        <label>{messages.show}
          <span className="event-select"><select value={filter} onChange={(event) => setFilter(event.target.value)}>
            <option value="all">{messages.everyone}</option>
            {days.filter((day) => day.opened).map((day) => (
              <optgroup key={day.day_no} label={messages.day(day.day_no)}>
                <option value={`present:${day.day_no}`}>{messages.presentOn(day.day_no)}</option>
                <option value={`absent:${day.day_no}`}>{messages.absentOn(day.day_no)}</option>
              </optgroup>
            ))}
          </select></span>
        </label>
      </div>
      <p className="participants__summary" role="status">{messages.count(shown.length, rows.length)}</p>
      <div className="csv-mapping__table">
        <table>
          <thead><tr>
            <th scope="col">{messages.code}</th><th scope="col">{messages.name}</th>
            {days.map((day) => <th scope="col" key={day.day_no}>{messages.day(day.day_no)}</th>)}
            <th scope="col">{messages.days}</th><th scope="col">{messages.pctElapsed}</th><th scope="col">{messages.pctTotal}</th>
          </tr></thead>
          <tbody>{shown.map((row) => (
            <tr key={row.participant_id} className="participants__row">
              <td className="mono">{row.participant_code}</td>
              <td><a href={`?p=${row.participant_id}`} onClick={(event) => { event.preventDefault(); onOpenParticipant(row.participant_id); }}>{row.name}</a></td>
              {row.days.map((day) => (
                <td key={day.day_no} className={`mono attendance-grid__cell${day.at ? " is-present" : day.opened ? " is-absent" : ""}`}>
                  {day.at ? (
                    <>{formatIn(timezone, day.at, { hour: "numeric", minute: "2-digit" })}
                      {day.method !== "qr" && <small> {day.method === "manual" ? messages.manual : messages.typed}</small>}</>
                  ) : day.opened ? messages.absentMark : messages.notOpened}
                </td>
              ))}
              <td className="mono">{row.days_attended}/{row.days_elapsed}</td>
              <td className="mono">{row.pct_elapsed === null ? "–" : `${row.pct_elapsed}%`}</td>
              <td className="mono">{row.pct_total}%</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  );
}
