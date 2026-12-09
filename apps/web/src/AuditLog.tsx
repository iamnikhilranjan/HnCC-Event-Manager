import { useEffect, useState } from "react";
import { copy } from "./copy";
import { eventRequest } from "./eventApi";

const messages = copy.audit;
const PAGE = 50;

type Entry = {
  id: number; at: string; action: string; entity: string; entity_id: string | null;
  before: unknown; after: unknown; reason: string | null; actor: string | null; actor_name: string | null;
};
type Page = { rows: Entry[]; actions: string[]; entities: string[]; actors: { id: string; name: string }[] };
type Filters = { action: string; actor: string; entity: string };

/** Audit log (plan §12.1 screen 12): filter by actor, action and record type; newest first. */
export function AuditLog({ projectUrl, headers }: { projectUrl: string; headers: HeadersInit }) {
  const [filters, setFilters] = useState<Filters>({ action: "", actor: "", entity: "" });
  const [page, setPage] = useState<Page>();
  const [rows, setRows] = useState<Entry[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function fetchPage(before?: number) {
    return eventRequest<Page>(projectUrl, headers, "rpc/admin_audit_log", {
      p_action: filters.action || null, p_actor: filters.actor || null, p_entity: filters.entity || null,
      p_before: before ?? null, p_limit: PAGE,
    });
  }

  useEffect(() => {
    let active = true;
    setBusy(true);
    fetchPage().then((next) => {
      if (!active) return;
      setPage(next);
      setRows(next.rows);
      setMore(next.rows.length === PAGE);
      setFailed(false);
    }).catch(() => { if (active) setFailed(true); }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [filters, headers, projectUrl]);

  async function loadMore() {
    if (busy || !rows.length) return;
    setBusy(true);
    try {
      const next = await fetchPage(rows[rows.length - 1].id);
      setRows((current) => [...current, ...next.rows]);
      setMore(next.rows.length === PAGE);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  const when = (iso: string) => new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "medium" }).format(new Date(iso));
  const json = (value: unknown) => value === null || value === undefined ? "" : JSON.stringify(value, null, 1);

  return (
    <section className="audit-log">
      {page && (
        <div className="participants__filters">
          <label>{messages.action}
            <span className="event-select"><select value={filters.action} onChange={(event) => setFilters({ ...filters, action: event.target.value })}>
              <option value="">{messages.any}</option>
              {page.actions.map((action) => <option key={action} value={action}>{action}</option>)}
            </select></span>
          </label>
          <label>{messages.actor}
            <span className="event-select"><select value={filters.actor} onChange={(event) => setFilters({ ...filters, actor: event.target.value })}>
              <option value="">{messages.any}</option>
              {page.actors.map((actor) => <option key={actor.id} value={actor.id}>{actor.name}</option>)}
            </select></span>
          </label>
          <label>{messages.entity}
            <span className="event-select"><select value={filters.entity} onChange={(event) => setFilters({ ...filters, entity: event.target.value })}>
              <option value="">{messages.any}</option>
              {page.entities.map((entity) => <option key={entity} value={entity}>{entity}</option>)}
            </select></span>
          </label>
        </div>
      )}
      {failed && <p role="alert">{messages.error}</p>}
      {!page && !failed && <p role="status">{messages.loading}</p>}
      {page && !rows.length && !busy && <p>{messages.empty}</p>}
      {!!rows.length && (
        <div className="csv-mapping__table">
          <table>
            <thead><tr>
              <th scope="col">{messages.when}</th><th scope="col">{messages.actor}</th><th scope="col">{messages.action}</th>
              <th scope="col">{messages.entity}</th><th scope="col">{messages.reason}</th><th scope="col">{messages.details}</th>
            </tr></thead>
            <tbody>{rows.map((row) => (
              <tr key={row.id}>
                <td>{when(row.at)}</td>
                <td>{row.actor_name ?? messages.system}</td>
                <td className="mono">{row.action}</td>
                <td>{row.entity}</td>
                <td>{row.reason}</td>
                <td>{(row.entity_id || row.before !== null || row.after !== null) && (
                  <details className="audit-log__details">
                    <summary>{messages.details}</summary>
                    {row.entity_id && <small className="mono">{row.entity_id}</small>}
                    {row.before !== null && <><strong>{messages.before}</strong><pre>{json(row.before)}</pre></>}
                    {row.after !== null && <><strong>{messages.after}</strong><pre>{json(row.after)}</pre></>}
                  </details>
                )}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {more && <div className="invite__form"><button type="button" className="mfa__secondary" disabled={busy} onClick={() => void loadMore()}>{messages.more}</button></div>}
    </section>
  );
}
