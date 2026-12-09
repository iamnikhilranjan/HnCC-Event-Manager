import { useEffect, useState, type FormEvent } from "react";
import { copy } from "./copy";
import { eventRequest } from "./eventApi";
import { prefixFor, slugFor } from "./eventCodes";

const messages = copy.events;
const dayMilliseconds = 86_400_000;

export function CreateEvent({ projectUrl, headers, onCancel, onCreated }: {
  projectUrl: string;
  headers: HeadersInit;
  onCancel: () => void;
  onCreated: (id: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [existing, setExisting] = useState<{ slug: string; code_prefix: string }[]>([]);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [certificates, setCertificates] = useState(true);
  const [minimum, setMinimum] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // URL name and short code come from the name and avoid every existing event (archived too).
  useEffect(() => {
    let active = true;
    eventRequest<{ slug: string; code_prefix: string }[]>(projectUrl, headers, "rpc/admin_all_events", {})
      .then((rows) => { if (active) setExisting(rows); }).catch(() => undefined);
    return () => { active = false; };
  }, [headers, projectUrl]);
  const slug = slugFor(name, existing.map((row) => row.slug));
  const prefix = prefixFor(name, existing.map((row) => row.code_prefix));
  const days = start && end ? (Date.parse(end) - Date.parse(start)) / dayMilliseconds + 1 : 0;
  const defaultMinimum = days >= 1 && days <= 31 ? Math.ceil(2 * days / 3) : "";

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const values = new FormData(event.currentTarget);
    const opens = values.get("opens");
    const closes = values.get("closes");
    const threshold = minimum ? Number(minimum) : defaultMinimum;
    if (days < 1 || days > 31 || typeof opens !== "string" || typeof closes !== "string" || opens >= closes
      || (certificates && (typeof threshold !== "number" || threshold < 1 || threshold > days))) {
      setError(messages.invalid);
      return;
    }

    setError("");
    setBusy(true);
    try {
      const id = await eventRequest<string>(projectUrl, headers, "rpc/admin_create_event", {
        payload: {
          name, slug, code_prefix: prefix, start_date: start, end_date: end, opens, closes,
          venue: values.get("venue"), identity_field: values.get("identity"),
          certificates_enabled: certificates, minimum_days: certificates ? threshold : null,
        },
      });
      await onCreated(id);
    } catch (failure) {
      setError(failure instanceof Error && failure.message === "23505" ? messages.duplicate : messages.failed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="invite__form event-create" onSubmit={create}>
      <h3>{messages.newEvent}</h3>
      <label>{messages.name}<input name="name" required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} disabled={busy} /></label>
      {name.trim() && <small>{messages.codePreview(`${prefix}-0001`)}</small>}
      <div className="attendance-windows__times">
        <label>{messages.start}<input name="start" type="date" required value={start} onChange={(event) => setStart(event.target.value)} disabled={busy} /></label>
        <label>{messages.end}<input name="end" type="date" required min={start || undefined} value={end} onChange={(event) => setEnd(event.target.value)} disabled={busy} /></label>
      </div>
      {days > 0 && <small>{messages.duration(days)}</small>}
      <small>{messages.timezone}</small>
      <div className="attendance-windows__times">
        <label>{messages.opens}<input name="opens" type="time" required disabled={busy} /></label>
        <label>{messages.closes}<input name="closes" type="time" required disabled={busy} /></label>
      </div>
      <label>{messages.venue}<input name="venue" maxLength={200} disabled={busy} /></label>
      <label>{messages.identity}<span className="event-select"><select name="identity" disabled={busy}>
        <option value="roll_no">{messages.roll}</option>
        <option value="email">{messages.email}</option>
      </select></span></label>
      <label className="roster-option"><input type="checkbox" checked={certificates} onChange={(event) => setCertificates(event.target.checked)} disabled={busy} />{messages.certificates}</label>
      {certificates && <label>{messages.minimum}<input name="minimum" type="number" min={1} max={days || 31} value={minimum || defaultMinimum} onChange={(event) => setMinimum(event.target.value)} disabled={busy} /></label>}
      {error && <p role="alert">{error}</p>}
      <div className="mfa__actions">
        <button type="submit" disabled={busy}>{busy ? messages.saving : messages.submit}</button>
        <button type="button" className="mfa__secondary" onClick={onCancel} disabled={busy}>{messages.cancel}</button>
      </div>
    </form>
  );
}
