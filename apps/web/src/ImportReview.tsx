import { useMemo, useState, type FormEvent } from "react";
import type { Difference, ReviewRow, ReviewState } from "../../../packages/shared/importReview";
import { copy } from "./copy";
import { eventRequest } from "./eventApi";

const messages = copy.csv;
type GroupChoice = keyof typeof messages.groupChoices;
export type SessionReview = {
  existing: { id: string; name: string }[];
  detected: { key: string; name: string; rows: number }[];
};
type Resolution = { row: number; action: "import" | "update"; merge?: number[] };
export type CommitResult = { added: number; updated: number };

const shares = (a: ReviewRow, b: ReviewRow) => a.values.email === b.values.email
  || (!!a.values.roll_no && a.values.roll_no === b.values.roll_no);
const sessionKey = (name: string) => name.toLowerCase().replace(/\s/g, "");

function groupDecision(rows: ReviewRow[], choice: GroupChoice): Resolution[] {
  const [first] = rows;
  if (choice === "skip" || !first) return [];
  if (choice === "all") return rows.map(({ row }) => ({ row, action: "import" }));
  if (choice === "merge") {
    const merge = rows.slice(1).filter((row) => shares(first, row)).map(({ row }) => row);
    return [{ row: first.row, action: "import", ...(merge.length ? { merge } : {}) }];
  }
  if (choice === "latest") {
    const latest = rows.reduce((best, row) => (row.values.registered_at ?? "") >= (best.values.registered_at ?? "") ? row : best);
    return [{ row: latest.row, action: "import" }];
  }
  return [{ row: first.row, action: "import" }];
}

function fieldLabel(field: Difference["field"]) {
  if (field.startsWith("extra.")) return field.slice(6).replace(/_/g, " ");
  return messages.diffFields[field as keyof typeof messages.diffFields] ?? field;
}

export function ImportReview({ projectUrl, headers, batchId, rows, sessions, onCommitted }: {
  projectUrl: string;
  headers: HeadersInit;
  batchId?: string;
  rows: ReviewRow[];
  sessions: SessionReview;
  onCommitted: (result: CommitResult) => void;
}) {
  const [filter, setFilter] = useState<ReviewState | "all">("all");
  const [chosen, setChosen] = useState(() => new Set(rows.filter(({ state }) => state === "new").map(({ row }) => row)));
  const [groupChoices, setGroupChoices] = useState<Record<number, GroupChoice>>({});
  const [sessionMap, setSessionMap] = useState<Record<string, string>>({});
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState("");

  const groups = useMemo(() => {
    const result = new Map<number, ReviewRow[]>();
    for (const row of rows) {
      if (row.state === "duplicate" && row.group) result.set(row.group, [...(result.get(row.group) ?? []), row]);
    }
    return [...result.entries()];
  }, [rows]);

  const resolutions = useMemo(() => {
    const list: Resolution[] = rows.filter(({ row, state }) => chosen.has(row)
      && (state === "new" || state === "possible_duplicate" || state === "changed"))
      .map(({ row, state }) => ({ row, action: state === "changed" ? "update" : "import" }));
    for (const [group, members] of groups) list.push(...groupDecision(members, groupChoices[group] ?? "skip"));
    return list.sort((a, b) => a.row - b.row);
  }, [rows, chosen, groups, groupChoices]);

  const outcome = useMemo(() => {
    const result = new Map<number, string>();
    for (const { row, action, merge } of resolutions) {
      result.set(row, action === "update" ? messages.outcomes.update : messages.outcomes.import);
      for (const merged of merge ?? []) result.set(merged, messages.outcomes.merged(row));
    }
    return result;
  }, [resolutions]);

  const adding = resolutions.filter(({ action }) => action === "import").length;
  const updating = resolutions.length - adding;
  const selectedRows = new Set(resolutions.flatMap(({ row, merge }) => [row, ...(merge ?? [])]));
  const usedSessions = new Set(rows.filter(({ row }) => selectedRows.has(row)).flatMap(({ sessions }) => sessions.map(sessionKey)));
  const detected = sessions.detected.filter(({ key }) => usedSessions.has(key));
  const creating = detected.filter(({ key }) => !sessionMap[key]).length;

  function toggle(row: number, checked: boolean) {
    setChosen((current) => {
      const next = new Set(current);
      if (checked) next.add(row); else next.delete(row);
      return next;
    });
  }

  async function commit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!batchId || !resolutions.length || committing) return;
    if (!window.confirm(messages.commitConfirm(adding, updating, creating))) return;
    setCommitting(true);
    setError("");
    try {
      const map = Object.fromEntries(Object.entries(sessionMap).filter(([key, id]) => id && usedSessions.has(key)));
      const result = await eventRequest<CommitResult>(projectUrl, headers, "rpc/import_commit",
        { p_batch_id: batchId, p_resolutions: resolutions, p_session_map: map });
      onCommitted(result);
    } catch (failure) {
      const code = failure instanceof Error ? failure.message : "";
      setError(code === "23505" ? messages.rollConflict : code === "PT409" ? messages.reviewAgain : messages.importError);
    } finally {
      setCommitting(false);
    }
  }

  const visible = rows.filter((row) => filter === "all" || row.state === filter);
  return (
    <section className="csv-mapping__review" aria-labelledby="csv-review-heading">
      <h4 id="csv-review-heading">{messages.review}</h4>
      <p>{batchId ? messages.reviewNote : messages.nothingToImport}</p>
      <div className="invite__form mfa__actions" aria-label={messages.status}>
        <button type="button" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
          {messages.all} ({rows.length})
        </button>
        {Object.entries(messages.states).map(([state, label]) => (
          <button key={state} type="button" className="mfa__secondary" aria-pressed={filter === state}
            onClick={() => setFilter(state as ReviewState)}>
            {label} ({rows.filter((row) => row.state === state).length})
          </button>
        ))}
      </div>

      <form className="invite__form import-review" onSubmit={commit}>
        {batchId && groups.length > 0 && (
          <fieldset className="import-review__groups">
            <legend>{messages.groupsTitle}</legend>
            <p>{messages.groupsNote}</p>
            {groups.map(([group, members]) => {
              const sharedRoll = new Set(members.map(({ values }) => values.roll_no).filter(Boolean)).size
                < members.filter(({ values }) => values.roll_no).length;
              return (
                <div className="import-review__group" key={group}>
                  <label htmlFor={`group-${group}`}>
                    {messages.groupLabel(group, members.map(({ row }) => row))}
                    <small>{[...new Set(members.map(({ values }) => values.email))].join(" · ")}</small>
                  </label>
                  <div className="event-select">
                    <select id={`group-${group}`} value={groupChoices[group] ?? "skip"} disabled={committing}
                      onChange={(event) => setGroupChoices((current) => ({ ...current, [group]: event.target.value as GroupChoice }))}>
                      {Object.entries(messages.groupChoices).filter(([value]) => value !== "all" || !sharedRoll)
                        .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </div>
                </div>
              );
            })}
          </fieldset>
        )}

        {batchId && detected.length > 0 && (
          <fieldset className="import-review__groups">
            <legend>{messages.sessionsTitle}</legend>
            <p>{messages.sessionsNote}</p>
            {detected.map(({ key, name, rows: count }) => (
              <div className="import-review__group" key={key}>
                <label htmlFor={`session-${key}`}>{name}<small>{messages.sessionRows(count)}</small></label>
                <div className="event-select">
                  <select id={`session-${key}`} value={sessionMap[key] ?? ""} disabled={committing}
                    onChange={(event) => setSessionMap((current) => ({ ...current, [key]: event.target.value }))}>
                    <option value="">{messages.createSession}</option>
                    {sessions.existing.map(({ id, name: existing }) => (
                      <option key={id} value={id}>{messages.sameAs(existing)}</option>
                    ))}
                  </select>
                </div>
              </div>
            ))}
          </fieldset>
        )}

        <div className="csv-mapping__table">
          <table>
            <thead><tr>{batchId && <th scope="col">{messages.decision}</th>}<th scope="col">{messages.row}</th>
              <th scope="col">{messages.fields.name}</th><th scope="col">{messages.fields.email}</th>
              <th scope="col">{messages.status}</th><th scope="col">{messages.issues}</th></tr></thead>
            <tbody>
              {visible.map((row) => {
                const checkable = row.state === "new" || row.state === "possible_duplicate" || row.state === "changed";
                return (
                  <tr key={row.row}>
                    {batchId && <td>{checkable ? (
                      <label className="roster-option">
                        <input type="checkbox" checked={chosen.has(row.row)} disabled={committing}
                          aria-label={messages.decisionLabel(row.state, row.row)}
                          onChange={(event) => toggle(row.row, event.target.checked)} />
                        {messages.decisions[row.state as "new" | "possible_duplicate" | "changed"]}
                      </label>
                    ) : row.state === "duplicate" ? (outcome.get(row.row) ?? messages.outcomes.skip) : null}</td>}
                    <td>{row.row}</td>
                    <td>{row.values.name}</td>
                    <td>{row.values.email}</td>
                    <td>{messages.states[row.state]}{row.group ? <small> · {messages.groupShort(row.group)}</small> : null}</td>
                    <td className="csv-mapping__wrap">
                      {row.issues.map((issue) => messages.reasons[issue as keyof typeof messages.reasons]).filter(Boolean).join(" ")}
                      {row.diff && (
                        <ul className="import-review__diff">
                          {row.diff.map(({ field, before, after }) => (
                            <li key={field}><strong>{fieldLabel(field)}</strong> {before ?? messages.empty} → {after ?? messages.empty}</li>
                          ))}
                        </ul>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!visible.length && <p>{messages.noRows}</p>}
        </div>
        {batchId && (
          <div className="mfa__actions">
            <button disabled={!resolutions.length || committing}>
              {committing ? messages.importing : messages.commitAction(adding, updating)}
            </button>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
      </form>
    </section>
  );
}
