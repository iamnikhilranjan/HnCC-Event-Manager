import { useCallback, useEffect, useState } from "react";
import { copy } from "./copy";
import { eventRequest } from "./eventApi";

const messages = copy.overrides;
type Override = "none" | "force_open" | "force_closed";
type Days = { live_day: number | null; timezone: string; days: { day_no: number; opens_at: string; closes_at: string;
  force_open: boolean; force_closed: boolean; in_window: boolean }[] };

/** Plan §8.3 step 5: force open/close per day, with a standing banner while any day is forced open. */
export function DayOverrides({ eventId, projectUrl, headers }: {
  eventId: string; projectUrl: string; headers: HeadersInit;
}) {
  const [state, setState] = useState<Days>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setState(await eventRequest<Days>(projectUrl, headers, "rpc/admin_day_overrides", { p_event_id: eventId }));
  }, [eventId, headers, projectUrl]);
  useEffect(() => { void load().catch(() => setError(messages.error)); }, [load]);

  async function set(day: number, override: Override) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await eventRequest(projectUrl, headers, "rpc/admin_set_day_override", { p_event_id: eventId, p_day_no: day, p_override: override });
      await load();
      setNotice(messages.saved);
    } catch {
      setError(messages.error);
    } finally {
      setBusy(false);
    }
  }

  if (!state) return error ? <p role="alert">{error}</p> : null;
  const when = (value: string) => new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: state.timezone }).format(new Date(value));
  const forced = state.days.filter((day) => day.force_open);
  return (
    <section className="invite__form event-create day-overrides" aria-labelledby="overrides-heading">
      {!!forced.length && (
        <p className="send-qr__banner" role="alert">
          {messages.banner(forced.map(({ day_no }) => day_no).join(", "))}{" "}
          {forced.map(({ day_no }) => (
            <button key={day_no} type="button" className="mfa__secondary" disabled={busy} onClick={() => void set(day_no, "none")}>
              {messages.clear} {day_no}</button>
          ))}
        </p>
      )}
      <h4 id="overrides-heading">{messages.title}</h4>
      <p>{messages.note}</p>
      <ul className="participant-profile__days">
        {state.days.map((day) => {
          const current: Override = day.force_open ? "force_open" : day.force_closed ? "force_closed" : "none";
          return (
            <li key={day.day_no}>
              <strong>{copy.attendance.day(day.day_no)}</strong> · <small>{when(day.opens_at)} – {when(day.closes_at)}</small>
              {state.live_day === day.day_no && <strong className="attendance--present"> · {messages.live}</strong>}
              <div className="mfa__actions">
                {(["none", "force_open", "force_closed"] as Override[]).map((option) => (
                  <button key={option} type="button" aria-pressed={current === option} disabled={busy || current === option}
                    className={current === option ? undefined : "mfa__secondary"} onClick={() => void set(day.day_no, option)}>
                    {messages[option]}
                  </button>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
