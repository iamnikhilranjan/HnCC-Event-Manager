import { useEffect, useState, type FormEvent } from "react";
import { copy } from "./copy";
import { eventRequest } from "./eventApi";
import { EventDates } from "./EventDates";

type EventDay = {
  day_no: number;
  timezone: string;
  opens_local: string | null;
  closes_local: string | null;
};
const messages = copy.schedule;

export function AttendanceWindows({ eventId, projectUrl, headers, canEditDates, startDate, endDate, onDatesConfigured }: {
  eventId: string;
  projectUrl: string;
  headers: HeadersInit;
  canEditDates: boolean;
  startDate: string | null;
  endDate: string | null;
  onDatesConfigured: () => Promise<void>;
}) {
  const [editingDates, setEditingDates] = useState(!startDate);
  const [days, setDays] = useState<EventDay[]>([]);
  const [selected, setSelected] = useState(1);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const day = days.find((item) => item.day_no === selected);
  const configured = days.filter((item) => item.opens_local !== null).length;

  useEffect(() => {
    let active = true;
    void eventRequest<EventDay[]>(projectUrl, headers, "rpc/attendance_schedule", { p_event_id: eventId })
      .then((result) => { if (active) setDays(result); })
      .catch(() => { if (active) setError(messages.error); });
    return () => { active = false; };
  }, [eventId, projectUrl, headers]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!day || busy) return;
    const values = new FormData(event.currentTarget);
    const opens = values.get("opens");
    const closes = values.get("closes");
    setNotice("");
    setError("");
    if (typeof opens !== "string" || typeof closes !== "string" || !opens || closes <= opens) {
      setError(messages.invalid);
      return;
    }
    setBusy(true);
    try {
      await eventRequest<boolean>(projectUrl, headers, "rpc/save_attendance_window", {
        p_event_id: eventId, p_day_no: selected, p_opens_local: opens, p_closes_local: closes,
      });
      setDays((current) => current.map((item) => item.day_no === selected
        ? { ...item, opens_local: opens, closes_local: closes } : item));
      setNotice(messages.saved);
    } catch (failure) {
      setError(failure instanceof Error && failure.message === "23P01" ? messages.overlap : messages.error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="attendance-windows" aria-labelledby="attendance-windows-heading">
      <h3 id="attendance-windows-heading">{messages.title}</h3>
      {day && <p className="attendance-windows__status">
        {messages.timezone} · {day.timezone} · {configured === days.length ? messages.ready : messages.progress(configured, days.length)}
      </p>}
      {day && canEditDates && editingDates && <EventDates eventId={eventId} projectUrl={projectUrl} headers={headers}
        days={days} startDate={startDate} endDate={endDate}
        onCancel={startDate ? () => setEditingDates(false) : undefined}
        onSaved={async () => {
          await onDatesConfigured();
          try {
            const updated = await eventRequest<EventDay[]>(projectUrl, headers, "rpc/attendance_schedule", { p_event_id: eventId });
            setDays(updated);
            if (!updated.some((item) => item.day_no === selected)) setSelected(1);
          } catch {
            setError(messages.error);
          }
          setEditingDates(false);
        }} />}
      {day && (!canEditDates || !editingDates) && (
        <form className="invite__form attendance-windows__form" onSubmit={save}>
          <label htmlFor="attendance-day">{messages.day}</label>
          <div className="event-select">
            <select id="attendance-day" value={selected} disabled={busy} onChange={(event) => {
              setSelected(Number(event.target.value));
              setNotice("");
              setError("");
            }}>
              {days.map((item) => (
                <option key={item.day_no} value={item.day_no}>
                  {messages.dayLabel(item.day_no)}{item.opens_local ? "" : ` · ${messages.unset}`}
                </option>
              ))}
            </select>
          </div>
          <div className="attendance-windows__times" key={day.day_no}>
            <label>{messages.opens}<input name="opens" type="datetime-local" defaultValue={day.opens_local ?? ""} required disabled={busy} /></label>
            <label>{messages.closes}<input name="closes" type="datetime-local" defaultValue={day.closes_local ?? ""} required disabled={busy} /></label>
          </div>
          <div className="mfa__actions attendance-windows__actions">
            <button type="submit" disabled={busy}>{busy ? messages.saving : messages.save}</button>
            {canEditDates && <button type="button" className="mfa__secondary" disabled={busy}
              onClick={() => {
                setNotice("");
                setError("");
                setEditingDates(true);
              }}>{messages.editDates}</button>}
          </div>
          {notice && <p className="attendance-windows__feedback" role="status">{notice}</p>}
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
