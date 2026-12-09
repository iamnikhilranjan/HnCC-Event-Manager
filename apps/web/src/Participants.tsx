import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { copy } from "./copy";
import { AddParticipant } from "./AddParticipant";
import { ApiError, eventRequest } from "./eventApi";
import { ParticipantProfile } from "./ParticipantProfile";

const messages = copy.participants;
export type Status = keyof typeof messages.statuses;
export type Action = keyof typeof messages.actions;
type Row = {
  id: string; participant_code: string; name: string; email: string; roll_no: string | null;
  branch: string | null; status: Status; source: "csv" | "manual"; sessions: string[];
};
export type ParticipantList = {
  total: number;
  event_total: number;
  rows: Row[];
  status_counts: Partial<Record<Status, number>>;
  sessions: { id: string; name: string }[];
  branches: string[];
  identity_field: "roll_no" | "email";
  extra_fields: { key: string; label: string }[];
};
type Filters = { q: string; status: string; session: string; branch: string; page: number };
type View = { participant?: string; add?: boolean };

const PAGE_SIZE = 50;
/** Which statuses each action applies to (mirrors admin_set_participant_status). */
export const appliesTo: Record<Action, Status[]> = {
  approve: ["imported"], reject: ["imported", "approved"], withdraw: ["imported", "approved"], reinstate: ["rejected", "withdrawn"],
};

function readFilters(): Filters {
  const params = new URLSearchParams(window.location.search);
  return {
    q: params.get("q") ?? "", status: params.get("status") ?? "", session: params.get("session") ?? "",
    branch: params.get("branch") ?? "", page: Math.max(1, Number(params.get("page")) || 1),
  };
}

function writeUrl(filters: Filters, view: View, push = false) {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.status) params.set("status", filters.status);
  if (filters.session) params.set("session", filters.session);
  if (filters.branch) params.set("branch", filters.branch);
  if (filters.page > 1) params.set("page", String(filters.page));
  if (view.participant) params.set("p", view.participant);
  if (view.add) params.set("add", "1");
  const query = params.toString();
  const url = `${window.location.pathname}${query ? `?${query}` : ""}`;
  if (url === `${window.location.pathname}${window.location.search}`) return;
  if (push) window.history.pushState(null, "", url); else window.history.replaceState(null, "", url);
}

export function Participants({ eventId, eventStatus, projectUrl, headers }: {
  eventId: string;
  eventStatus: "draft" | "open" | "closed" | "archived";
  projectUrl: string;
  headers: HeadersInit;
}) {
  const [filters, setFilters] = useState(readFilters);
  const [search, setSearch] = useState(filters.q);
  const [view, setView] = useState<View>(() => {
    const params = new URLSearchParams(window.location.search);
    return { participant: params.get("p") ?? undefined, add: params.get("add") === "1" };
  });
  const [list, setList] = useState<ParticipantList>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [selection, setSelection] = useState<Map<string, Status>>(new Map());
  const [action, setAction] = useState<Action>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [version, setVersion] = useState(0);

  useEffect(() => {
    function restore() {
      const next = readFilters();
      const params = new URLSearchParams(window.location.search);
      setFilters(next);
      setSearch(next.q);
      setView({ participant: params.get("p") ?? undefined, add: params.get("add") === "1" });
    }
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  // Debounce typing; every other filter applies immediately.
  useEffect(() => {
    if (search === filters.q) return;
    const timer = setTimeout(() => setFilters((current) => ({ ...current, q: search, page: 1 })), 250);
    return () => clearTimeout(timer);
  }, [search, filters.q]);

  useEffect(() => { writeUrl(filters, view); }, [filters, view]);

  const query = useMemo(() => ({
    p_event_id: eventId, p_search: filters.q || null, p_statuses: filters.status ? [filters.status] : null,
    p_session_id: filters.session || null, p_branch: filters.branch || null,
  }), [eventId, filters.q, filters.status, filters.session, filters.branch]);

  useEffect(() => {
    let active = true;
    setLoadFailed(false);
    eventRequest<ParticipantList>(projectUrl, headers, "rpc/admin_participants",
      { ...query, p_limit: PAGE_SIZE, p_offset: (filters.page - 1) * PAGE_SIZE })
      .then((result) => { if (active) setList(result); })
      .catch(() => { if (active) setLoadFailed(true); });
    return () => { active = false; };
  }, [projectUrl, headers, query, filters.page, version]);

  const reload = useCallback(() => setVersion((current) => current + 1), []);

  function update(values: Partial<Filters>) {
    setFilters((current) => ({ ...current, ...values, page: values.page ?? 1 }));
    if (values.page === undefined) {
      setSelection(new Map());
      setAction(undefined);
    }
  }

  function openView(next: View) {
    setView(next);
    writeUrl(filters, next, true);
    setNotice("");
  }

  async function selectAll() {
    setError("");
    try {
      const all = await eventRequest<{ id: string; status: Status }[]>(projectUrl, headers, "rpc/admin_participant_ids", query);
      setSelection(new Map(all.map(({ id, status }) => [id, status])));
    } catch {
      setError(messages.loadError);
    }
  }

  const eligible = (candidate: Action) => [...selection.entries()]
    .filter(([, status]) => appliesTo[candidate].includes(status)).map(([id]) => id);

  async function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || busy) return;
    const ids = eligible(action);
    const reason = new FormData(event.currentTarget).get("reason");
    setBusy(true);
    setError("");
    try {
      const changed = await eventRequest<number>(projectUrl, headers, "rpc/admin_set_participant_status", {
        p_event_id: eventId, p_participant_ids: ids, p_action: action, p_confirm_count: ids.length, p_reason: reason || null,
      });
      setNotice(messages.changed(messages.actions[action], changed));
      setSelection(new Map());
      setAction(undefined);
      reload();
    } catch (failure) {
      setError(failure instanceof ApiError && failure.message === "PT409" ? messages.stale : messages.actionError);
      reload();
    } finally {
      setBusy(false);
    }
  }

  if (view.participant) {
    return <ParticipantProfile key={view.participant} participantId={view.participant} projectUrl={projectUrl} headers={headers}
      onBack={() => { openView({}); reload(); }} />;
  }

  const rows = list?.rows ?? [];
  const pages = Math.max(1, Math.ceil((list?.total ?? 0) / PAGE_SIZE));
  const pageSelected = rows.length > 0 && rows.every(({ id }) => selection.has(id));
  const editable = eventStatus === "draft" || eventStatus === "open";
  const actionIds = action ? eligible(action) : [];
  const mustType = actionIds.length > 50;

  return (
    <section className="participants" aria-labelledby="participants-heading">
      <h4 id="participants-heading">{messages.title}</h4>
      {list && (
        <p className="participants__summary">
          {messages.showing(rows.length, list.total, list.event_total)}
          {!!list.event_total && <small>{messages.countsLine(Object.fromEntries(Object.entries(list.status_counts)
            .map(([key, value]) => [messages.statuses[key as Status].toLowerCase(), value ?? 0])))}</small>}
        </p>
      )}

      <div className="participants__filters">
        <label className="participants__search">
          <span className="visually-hidden">{messages.search}</span>
          <input type="search" value={search} placeholder={messages.searchHint} autoFocus
            onChange={(event) => setSearch(event.target.value)} />
        </label>
        <label>{messages.status}
          <span className="event-select"><select value={filters.status} onChange={(event) => update({ status: event.target.value })}>
            <option value="">{messages.any}</option>
            {Object.entries(messages.statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></span>
        </label>
        {!!list?.sessions.length && (
          <label>{messages.session}
            <span className="event-select"><select value={filters.session} onChange={(event) => update({ session: event.target.value })}>
              <option value="">{messages.any}</option>
              {list.sessions.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select></span>
          </label>
        )}
        {!!list?.branches.length && (
          <label>{messages.branch}
            <span className="event-select"><select value={filters.branch} onChange={(event) => update({ branch: event.target.value })}>
              <option value="">{messages.any}</option>
              {list.branches.map((branch) => <option key={branch} value={branch}>{branch}</option>)}
            </select></span>
          </label>
        )}
        {(filters.q || filters.status || filters.session || filters.branch) && (
          <button type="button" className="participants__link" onClick={() => { setSearch(""); update({ q: "", status: "", session: "", branch: "" }); }}>
            {messages.clear}
          </button>
        )}
      </div>

      {editable && !view.add && (
        <div className="invite__form"><button type="button" className="mfa__secondary" onClick={() => openView({ add: true })}>
          {messages.add}</button></div>
      )}
      {view.add && list && (
        <AddParticipant eventId={eventId} eventOpen={eventStatus === "open"} projectUrl={projectUrl} headers={headers} list={list}
          onCancel={() => openView({})} onOpen={(id) => openView({ participant: id })}
          onAdded={(id, code, queued) => {
            setNotice(queued === undefined ? copy.addParticipant.added(code)
              : queued ? copy.addParticipant.addedAndQueued(code) : copy.addParticipant.addedNotQueued(code));
            reload(); openView({ participant: id });
          }} />
      )}

      {selection.size > 0 && (
        <div className="participants__bulk" role="region" aria-label={messages.selected(selection.size)}>
          <strong>{messages.selected(selection.size)}</strong>
          {list && selection.size < list.total && (
            <button type="button" className="participants__link" onClick={() => void selectAll()}>{messages.selectAll(list.total)}</button>
          )}
          <button type="button" className="participants__link" onClick={() => { setSelection(new Map()); setAction(undefined); }}>
            {messages.clearSelection}</button>
          <div className="invite__form mfa__actions">
            {(Object.keys(messages.actions) as Action[]).map((candidate) => {
              const count = eligible(candidate).length;
              const blocked = !editable || (candidate === "approve" && eventStatus !== "open");
              return (
                <button key={candidate} type="button" disabled={!count || blocked || busy}
                  className={candidate === "reject" || candidate === "withdraw" ? "button--danger" : candidate === "approve" ? undefined : "mfa__secondary"}
                  aria-pressed={action === candidate}
                  onClick={() => { setAction(candidate); setError(""); setNotice(""); }}>
                  {messages.actionCount(messages.actions[candidate], count)}
                </button>
              );
            })}
          </div>
          {eventStatus !== "open" && eligible("approve").length > 0 && <p>{messages.approveClosed}</p>}
        </div>
      )}

      {action && actionIds.length > 0 && (
        <form className="invite__form event-create" onSubmit={apply}>
          <h4>{messages.confirmTitle(messages.actions[action], actionIds.length)}</h4>
          <p>{messages.confirmNotes[action]}</p>
          {selection.size > actionIds.length && <p>{messages.skipped(selection.size - actionIds.length)}</p>}
          <label>{action === "reject" || action === "withdraw" ? messages.reason : messages.reasonOptional}
            <input name="reason" maxLength={500} required={action === "reject" || action === "withdraw"} disabled={busy} />
          </label>
          {mustType && (
            <label>{messages.typeCount(actionIds.length)}
              <input name="count" inputMode="numeric" required pattern={String(actionIds.length)} autoComplete="off" disabled={busy} />
            </label>
          )}
          <div className="mfa__actions">
            <button type="submit" className={action === "reject" || action === "withdraw" ? "button--danger" : undefined} disabled={busy}>
              {busy ? messages.working : messages.confirmTitle(messages.actions[action], actionIds.length).replace("?", "")}
            </button>
            <button type="button" className="mfa__secondary" disabled={busy} onClick={() => setAction(undefined)}>{messages.cancel}</button>
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}

      {loadFailed && <p role="alert">{messages.loadError}</p>}
      {!list && !loadFailed && <p role="status">{messages.loading}</p>}
      {list && !list.event_total && <p>{messages.empty}</p>}
      {list && !!list.event_total && !list.total && <p>{messages.noMatches}</p>}
      {list && rows.length > 0 && (
        <div className="csv-mapping__table">
          <table>
            <thead><tr>
              <th scope="col"><input type="checkbox" aria-label={messages.selectPage} checked={pageSelected} onChange={(event) => {
                const checked = event.target.checked;
                setSelection((current) => {
                  const next = new Map(current);
                  rows.forEach(({ id, status }) => checked ? next.set(id, status) : next.delete(id));
                  return next;
                });
              }} /></th>
              <th scope="col">{messages.columns.code}</th><th scope="col">{messages.columns.name}</th>
              <th scope="col">{messages.columns.email}</th>
              {list.identity_field === "roll_no" && <th scope="col">{messages.columns.roll}</th>}
              <th scope="col">{messages.columns.branch}</th><th scope="col">{messages.columns.sessions}</th>
              <th scope="col">{messages.columns.status}</th>
            </tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="participants__row">
                  <td><input type="checkbox" aria-label={messages.selectRow(row.name)} checked={selection.has(row.id)} onChange={(event) => {
                    const checked = event.target.checked;
                    setSelection((current) => {
                      const next = new Map(current);
                      if (checked) next.set(row.id, row.status); else next.delete(row.id);
                      return next;
                    });
                  }} /></td>
                  <td className="mono">{row.participant_code}</td>
                  <td><a href={`?p=${row.id}`} onClick={(event) => { event.preventDefault(); openView({ participant: row.id }); }}>{row.name}</a></td>
                  <td>{row.email}</td>
                  {list.identity_field === "roll_no" && <td className="mono">{row.roll_no}</td>}
                  <td>{row.branch}</td>
                  <td>{row.sessions.join(", ")}</td>
                  <td><span className={`status status--${row.status}`}>{messages.statuses[row.status]}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list && pages > 1 && (
        <div className="invite__form mfa__actions participants__pages">
          <button type="button" className="mfa__secondary" disabled={filters.page <= 1}
            onClick={() => update({ page: filters.page - 1 })}>{messages.previous}</button>
          <span>{messages.page(filters.page, pages)}</span>
          <button type="button" className="mfa__secondary" disabled={filters.page >= pages}
            onClick={() => update({ page: filters.page + 1 })}>{messages.next}</button>
        </div>
      )}
    </section>
  );
}
