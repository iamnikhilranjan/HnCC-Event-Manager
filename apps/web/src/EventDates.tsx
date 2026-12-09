import { useState, type FormEvent } from "react";
import { copy } from "./copy";
import { eventRequest } from "./eventApi";

const messages = copy.schedule;
const eventFields = copy.events;

export function EventDates({ eventId, projectUrl, headers, days, timezone, onSaved }: {
  eventId: string;
  projectUrl: string;
  headers: HeadersInit;
  days: number;
  timezone: string;
  onSaved: () => Promise<void>;
}) {
  const [start, setStart] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const end = start ? new Date(Date.parse(start) + (days - 1) * 86_400_000).toISOString().slice(0, 10) : "";

  async function configure(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !start) return;
    const fields = new FormData(event.currentTarget);
    const opens = fields.get("opens");
    const closes = fields.get("closes");
    if (typeof opens !== "string" || typeof closes !== "string" || opens >= closes) {
      setError(messages.invalid);
      return;
    }
    setError("");
    setBusy(true);
    try {
      await eventRequest<boolean>(projectUrl, headers, "rpc/admin_configure_event_dates", {
        p_event_id: eventId, p_start_date: start, p_opens: opens, p_closes: closes,
      });
      await onSaved();
    } catch (failure) {
      const code = failure instanceof Error ? failure.message : "";
      setError(code === "23514" || code === "23P01" ? messages.scheduleConflict : messages.error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="invite__form event-create" onSubmit={configure}>
      <h4>{messages.configure}</h4>
      <p>{messages.configureHint}</p>
      <small>{messages.timezone} · {timezone} · {eventFields.duration(days)}</small>
      <div className="attendance-windows__times">
        <label>{eventFields.start}<input type="date" required value={start} onChange={(event) => setStart(event.target.value)} disabled={busy} /></label>
        <label>{eventFields.end}<input type="date" value={end} readOnly /></label>
        <label>{eventFields.opens}<input name="opens" type="time" required disabled={busy} /></label>
        <label>{eventFields.closes}<input name="closes" type="time" required disabled={busy} /></label>
      </div>
      <button disabled={busy}>{busy ? messages.saving : messages.configure}</button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
