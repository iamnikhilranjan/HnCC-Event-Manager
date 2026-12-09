import { useCallback, useEffect, useState, type FormEvent } from "react";
import { copy } from "./copy";
import { ApiError, eventRequest } from "./eventApi";

const messages = copy.allEvents;

export type EventRow = {
  id: string; name: string; slug: string; code_prefix: string; status: "draft" | "open" | "closed" | "archived";
  start_date: string | null; end_date: string | null; cloned_from: string | null;
  participants: number; qr_sent: number; present_today: number | null;
};

function dates(row: EventRow) {
  if (!row.start_date || !row.end_date) return messages.noDates;
  const format = (value: string) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${value}T00:00:00Z`));
  return row.start_date === row.end_date ? format(row.start_date) : `${format(row.start_date)} – ${format(row.end_date)}`;
}

/** CR-01 §4.6: every event, newest first, with Open, Clone, Close and Archive. */
export function AllEvents({ projectUrl, headers, onOpen, onChanged }: {
  projectUrl: string; headers: HeadersInit;
  onOpen: (event: EventRow) => void;
  onChanged: (createdId?: string) => void;
}) {
  const [rows, setRows] = useState<EventRow[]>();
  const [failed, setFailed] = useState(false);
  const [status, setStatus] = useState("");
  const [cloning, setCloning] = useState<EventRow>();
  const [confirming, setConfirming] = useState<{ row: EventRow; to: "closed" | "archived" }>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setRows(await eventRequest<EventRow[]>(projectUrl, headers, "rpc/admin_all_events", {}));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [headers, projectUrl]);
  useEffect(() => { void load(); }, [load]);

  async function clone(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!cloning || busy) return;
    const values = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const name = String(values.get("name")).trim();
      const id = await eventRequest<string>(projectUrl, headers, "rpc/admin_clone_event", {
        p_source_id: cloning.id, p_name: name, p_code_prefix: String(values.get("prefix")).trim(),
        p_start_date: values.get("start"), p_copy_staff: values.get("staff") === "on",
      });
      setCloning(undefined);
      setNotice(messages.cloned(name));
      await load();
      onChanged(id);
    } catch (failure) {
      const code = failure instanceof ApiError ? failure.message : "";
      setError(code === "23505" ? messages.cloneDuplicate : code === "22023" ? messages.cloneInvalid
        : code === "23514" ? messages.cloneNoDates : messages.cloneError);
    } finally {
      setBusy(false);
    }
  }

  async function changeStatus() {
    if (!confirming || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await eventRequest<boolean>(projectUrl, headers, "rpc/admin_set_event_status", {
        p_event_id: confirming.row.id, p_status: confirming.to,
      });
      setConfirming(undefined);
      setNotice(messages.statusChanged);
      await load();
      onChanged();
    } catch {
      setError(messages.statusError);
    } finally {
      setBusy(false);
    }
  }

  if (failed) return <p role="alert">{messages.error}</p>;
  if (!rows) return <p role="status">{messages.loading}</p>;
  const shown = status ? rows.filter((row) => row.status === status) : rows;

  return (
    <section className="all-events">
      <div className="participants__filters">
        <label>{messages.filter}
          <span className="event-select"><select value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">{messages.any}</option>
            {(["draft", "open", "closed", "archived"] as const).map((value) => (
              <option key={value} value={value}>{copy.events.status[value]}</option>
            ))}
          </select></span>
        </label>
      </div>

      {cloning && (
        <form className="invite__form event-create" onSubmit={clone}>
          <h4>{messages.cloneTitle(cloning.name)}</h4>
          <p>{messages.cloneNote}</p>
          <label>{messages.newName}<input name="name" required maxLength={120} disabled={busy} /></label>
          <label>{messages.newPrefix}<input name="prefix" required minLength={2} maxLength={6} pattern="[A-Za-z0-9]{2,6}"
            autoCapitalize="characters" className="mono" disabled={busy} /></label>
          <label>{messages.newStart}<input name="start" type="date" required disabled={busy} /></label>
          <label className="roster-option"><input type="checkbox" name="staff" disabled={busy} />{messages.copyStaff}</label>
          <div className="mfa__actions">
            <button type="submit" disabled={busy}>{busy ? messages.cloning : messages.cloneSave}</button>
            <button type="button" className="mfa__secondary" disabled={busy} onClick={() => { setCloning(undefined); setError(""); }}>{messages.cancel}</button>
          </div>
        </form>
      )}
      {confirming && (
        <div className="invite__form event-create">
          <p>{confirming.to === "closed" ? messages.confirmClose(confirming.row.name) : messages.confirmArchive(confirming.row.name)}</p>
          <div className="mfa__actions">
            <button type="button" className="button--danger" disabled={busy} onClick={() => void changeStatus()}>{messages.confirm}</button>
            <button type="button" className="mfa__secondary" disabled={busy} onClick={() => setConfirming(undefined)}>{messages.cancel}</button>
          </div>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}

      {shown.length ? (
        <div className="csv-mapping__table">
          <table>
            <thead><tr>
              <th scope="col">{messages.name}</th><th scope="col">{messages.dates}</th><th scope="col">{messages.status}</th>
              <th scope="col">{messages.participants}</th><th scope="col">{messages.qrSent}</th>
              <th scope="col">{messages.presentToday}</th><th scope="col">{messages.actions}</th>
            </tr></thead>
            <tbody>{shown.map((row) => (
              <tr key={row.id} className="all-events__row" onClick={(event) => {
                // The whole row opens the event; buttons and links inside it keep their own action.
                if (!(event.target as HTMLElement).closest("a, button, input, select")) onOpen(row);
              }}>
                <td><a className="all-events__name" href={`/e/${row.slug}/${row.status === "archived" ? "reports" : "dashboard"}`}
                  onClick={(event) => { event.preventDefault(); onOpen(row); }}>{row.name}</a> <small className="mono">{row.code_prefix}</small>
                  {row.cloned_from && <><br /><small>{messages.clonedFrom(row.cloned_from)}</small></>}</td>
                <td>{dates(row)}</td>
                <td><span className={`event-status event-status--${row.status}`}>{copy.events.status[row.status]}</span></td>
                <td className="mono">{row.participants}</td>
                <td className="mono">{row.qr_sent}</td>
                <td className="mono">{row.present_today ?? "–"}</td>
                <td className="all-events__actions">
                  <button type="button" className="participants__link" onClick={() => onOpen(row)}>{messages.open}</button>
                  <button type="button" className="participants__link" disabled={busy}
                    onClick={() => { setConfirming(undefined); setError(""); setCloning(row); }}>{messages.clone}</button>
                  {row.status === "open" && <button type="button" className="participants__link" disabled={busy}
                    onClick={() => { setCloning(undefined); setConfirming({ row, to: "closed" }); }}>{messages.close}</button>}
                  {row.status === "closed" && <button type="button" className="participants__link" disabled={busy}
                    onClick={() => { setCloning(undefined); setConfirming({ row, to: "archived" }); }}>{messages.archive}</button>}
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : <p>{messages.empty}</p>}
    </section>
  );
}
