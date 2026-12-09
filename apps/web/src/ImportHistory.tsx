import { useCallback, useEffect, useState, type FormEvent } from "react";
import { copy } from "./copy";
import { eventRequest } from "./eventApi";

const messages = copy.csv.history;
type Batch = {
  id: string;
  filename: string | null;
  imported_by: string | null;
  committed_at: string;
  added: number;
  updated: number;
  rolled_back_at: string | null;
  can_undo: boolean;
  timezone: string;
};

export function ImportHistory({ eventId, projectUrl, headers, refresh, onUndone }: {
  eventId: string;
  projectUrl: string;
  headers: HeadersInit;
  refresh: number;
  onUndone: () => void;
}) {
  const [batches, setBatches] = useState<Batch[]>();
  const [undoing, setUndoing] = useState<Batch>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    try {
      setBatches(await eventRequest<Batch[]>(projectUrl, headers, "rpc/admin_import_history", { p_event_id: eventId }));
    } catch {
      setError(messages.loadError);
    }
  }, [eventId, projectUrl, headers]);

  useEffect(() => { void load(); }, [load, refresh]);

  const format = new Intl.DateTimeFormat("en-IN", { timeZone: batches?.[0]?.timezone, dateStyle: "medium", timeStyle: "short" });

  async function undo(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!undoing || busy) return;
    const reason = new FormData(event.currentTarget).get("reason");
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await eventRequest<{ removed: number; restored: number }>(projectUrl, headers, "rpc/import_rollback",
        { p_batch_id: undoing.id, p_reason: reason });
      setNotice(messages.undone(result.removed, result.restored));
      setUndoing(undefined);
      onUndone();
      await load();
    } catch (failure) {
      setError(failure instanceof Error && failure.message === "PT409" ? messages.blocked : messages.undoError);
      await load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="csv-mapping__review" aria-labelledby="import-history-heading">
      <h4 id="import-history-heading">{messages.title}</h4>
      {batches && !batches.length && <p>{messages.empty}</p>}
      {!!batches?.length && (
        <div className="csv-mapping__table">
          <table>
            <thead><tr><th scope="col">{messages.when}</th><th scope="col">{messages.file}</th><th scope="col">{messages.by}</th>
              <th scope="col">{messages.added}</th><th scope="col">{messages.updated}</th><th scope="col">{messages.status}</th>
              <th scope="col"><span className="visually-hidden">{messages.actions}</span></th></tr></thead>
            <tbody>
              {batches.map((batch) => (
                <tr key={batch.id}>
                  <td className="mono">{format.format(new Date(batch.committed_at))}</td>
                  <td>{batch.filename ?? messages.unnamed}</td>
                  <td>{batch.imported_by ?? messages.unknown}</td>
                  <td className="mono">{batch.added}</td>
                  <td className="mono">{batch.updated}</td>
                  <td>{batch.rolled_back_at ? messages.rolledBack(format.format(new Date(batch.rolled_back_at))) : messages.committed}</td>
                  <td>{batch.can_undo && (
                    <button type="button" className="button--danger" disabled={busy}
                      onClick={() => { setUndoing(batch); setError(""); setNotice(""); }}>{messages.undo}</button>
                  )}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {undoing && (
        <form className="invite__form event-create" onSubmit={undo}>
          <h4>{messages.confirmTitle(undoing.filename ?? messages.unnamed)}</h4>
          <p>{messages.confirmBody(undoing.added, undoing.updated)}</p>
          <label>{messages.reason}<input name="reason" maxLength={500} disabled={busy} /></label>
          <div className="mfa__actions">
            <button type="submit" className="button--danger" disabled={busy}>{busy ? messages.undoing : messages.confirm}</button>
            <button type="button" className="mfa__secondary" disabled={busy} onClick={() => setUndoing(undefined)}>{messages.cancel}</button>
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
