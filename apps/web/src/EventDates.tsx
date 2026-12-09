import { useState, type FormEvent } from "react";
import { copy } from "./copy";
import { eventRequest } from "./eventApi";

const messages = copy.schedule;
const fields = copy.events;
const dayMs = 86_400_000;

export function EventDates({ eventId, projectUrl, headers, days, startDate, endDate, onSaved, onCancel }: {
  eventId: string;
  projectUrl: string;
  headers: HeadersInit;
  days: { day_no: number; opens_local: string | null; closes_local: string | null }[];
  startDate: string | null;
  endDate: string | null;
  onSaved: () => Promise<void>;
  onCancel?: () => void;
}) {
  const [start, setStart] = useState(startDate ?? "");
  const [editedEnd, setEditedEnd] = useState<string>();
  const [removeExtra, setRemoveExtra] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const suggestedEnd = start && Number.isFinite(Date.parse(start))
    ? new Date(Date.parse(start) + (days.length - 1) * dayMs).toISOString().slice(0, 10) : "";
  const end = editedEnd ?? endDate ?? suggestedEnd;
  const duration = start && end ? (Date.parse(end) - Date.parse(start)) / dayMs + 1 : 0;
  const extra = duration > 0 ? days.filter((day) => day.day_no > duration && day.opens_local).length : 0;
  const firstWindow = days.find((day) => day.opens_local && day.closes_local);

  async function configure(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const values = new FormData(event.currentTarget);
    const opens = values.get("opens");
    const closes = values.get("closes");
    if (!Number.isInteger(duration) || duration < 1 || duration > 31) {
      setError(messages.dateRange);
      return;
    }
    if (typeof opens !== "string" || typeof closes !== "string" || opens >= closes) {
      setError(messages.invalid);
      return;
    }
    setError("");
    setBusy(true);
    try {
      await eventRequest<boolean>(projectUrl, headers, "rpc/admin_save_draft_date_range", {
        p_event_id: eventId, p_start_date: start, p_end_date: end, p_opens: opens, p_closes: closes,
        p_remove_extra_windows: extra > 0 && removeExtra,
      });
      await onSaved();
    } catch (failure) {
      const code = failure instanceof Error ? failure.message : "";
      setError(code === "P0001" ? messages.threshold
        : code === "23514" || code === "23P01" ? messages.scheduleConflict : messages.error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="invite__form attendance-windows__form" onSubmit={configure}>
      <h4>{startDate ? messages.editDates : messages.configure}</h4>
      <p>{messages.configureHint}</p>
      <div className="attendance-windows__times">
        <label>{fields.start}<input type="date" required value={start} readOnly={!!startDate}
          onChange={(event) => { setStart(event.target.value); setRemoveExtra(false); }} disabled={busy} /></label>
        <label>{fields.end}<input type="date" required min={start || undefined} value={end}
          onChange={(event) => { setEditedEnd(event.target.value); setRemoveExtra(false); }} disabled={busy} /></label>
        <label>{fields.opens}<input name="opens" type="time" defaultValue={firstWindow?.opens_local?.slice(11)} required disabled={busy} /></label>
        <label>{fields.closes}<input name="closes" type="time" defaultValue={firstWindow?.closes_local?.slice(11)} required disabled={busy} /></label>
      </div>
      {duration > 0 && <small>{fields.duration(duration)}</small>}
      {extra > 0 && <label className="roster-option">
        <input type="checkbox" checked={removeExtra} required onChange={(event) => setRemoveExtra(event.target.checked)} disabled={busy} />
        {messages.removeWindows(extra)}
      </label>}
      <div className="mfa__actions attendance-windows__actions">
        <button type="submit" disabled={busy}>{busy ? messages.saving : messages.saveDates}</button>
        {onCancel && <button type="button" className="mfa__secondary" onClick={onCancel} disabled={busy}>{fields.cancel}</button>}
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
