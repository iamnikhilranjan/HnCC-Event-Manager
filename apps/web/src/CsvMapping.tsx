import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import Papa from "papaparse";
import type { ReviewRow } from "../../../packages/shared/importReview";
import { copy } from "./copy";
import { eventRequest } from "./eventApi";

const messages = copy.csv;
type Field = keyof typeof messages.fields;
type DateFormat = keyof typeof messages.dateFormats;
type Mapping = {
  header: string;
  field: Field;
  label?: string;
  key?: string;
  showOnScan?: boolean;
  includeInExports?: boolean;
  splitSessions?: boolean;
  dateFormat?: DateFormat;
};
type Column = { mapping: Mapping; examples: string[]; source?: "saved" | "guessed" | "changed" };
type EventMapping = { identity_field: "roll_no" | "email"; mapping: Mapping[] | null };

const aliases: Record<string, Field> = {
  name: "name", fullname: "name", participantname: "name", studentname: "name",
  email: "email", emailaddress: "email", emailid: "email", mailid: "email",
  roll: "roll_no", rollno: "roll_no", rollnumber: "roll_no", registrationnumber: "roll_no",
  branch: "branch", department: "branch", phone: "phone", phonenumber: "phone", mobilenumber: "phone",
  whatsapp: "whatsapp", whatsappnumber: "whatsapp", session: "sessions", sessions: "sessions",
  sessionyouwanttoattend: "sessions", timestamp: "registered_at", registeredat: "registered_at",
  feedback: "feedback", suggestionsfeedback: "feedback",
};

function mappingFor(header: string, field: Field): Mapping {
  if (field === "extra") return { header, field, label: header.slice(0, 80), showOnScan: false, includeInExports: true };
  if (field === "sessions") return { header, field, splitSessions: true };
  if (field === "registered_at") return { header, field, dateFormat: "auto" };
  return { header, field };
}

function keyFor(label: string) {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

export function CsvMapping({ eventId, projectUrl, headers }: {
  eventId: string;
  projectUrl: string;
  headers: HeadersInit;
}) {
  const [settings, setSettings] = useState<EventMapping>();
  const [columns, setColumns] = useState<Column[]>([]);
  const [rows, setRows] = useState<string[][]>([]);
  const [review, setReview] = useState<ReviewRow[]>([]);
  const [batchId, setBatchId] = useState<string>();
  const [selected, setSelected] = useState<number[]>([]);
  const [committing, setCommitting] = useState(false);
  const [filter, setFilter] = useState<ReviewRow["state"] | "all">("all");
  const [reviewing, setReviewing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    void eventRequest<EventMapping[]>(projectUrl, headers, "rpc/admin_csv_mapping", { p_event_id: eventId })
      .then(([value]) => {
        if (current && value) setSettings(value);
        else if (current) setError(messages.loadError);
      })
      .catch(() => { if (current) setError(messages.loadError); });
    return () => { current = false; };
  }, [eventId, projectUrl, headers]);

  function clearReview() {
    setReview([]);
    setBatchId(undefined);
    setSelected([]);
  }

  function readFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file || !settings) return;
    setColumns([]);
    setRows([]);
    clearReview();
    setError("");
    setNotice("");
    if (file.size > 5 * 1024 * 1024) {
      setError(messages.badFile);
      return;
    }
    setBusy(true);
    Papa.parse<string[]>(file, {
      skipEmptyLines: "greedy",
      complete(result) {
        const [first, ...data] = result.data;
        const headings = first?.map((value) => value.trim()) ?? [];
        if (result.errors.length || headings.length < 2 || headings.length > 100
          || headings.some((value) => !value || value.length > 240)
          || new Set(headings.map((value) => value.toLowerCase())).size !== headings.length
          || data.some((row) => row.length !== headings.length)) {
          setError(messages.badFile);
          setBusy(false);
          return;
        }

        setRows(data);
        const previous = new Map(settings.mapping?.map((entry) => [entry.header, entry]));
        const used = new Set(headings.map((header) => previous.get(header)?.field).filter(Boolean));
        setColumns(headings.map((header, index) => {
          const saved = previous.get(header);
          const guess = aliases[header.toLowerCase().replace(/[^a-z0-9]/g, "")];
          const field = guess && !used.has(guess) ? guess : "ignore";
          used.add(field);
          return {
            mapping: saved ?? mappingFor(header, field),
            examples: data.slice(0, 3).map((row) => row[index].slice(0, 120)).filter(Boolean),
            source: saved ? "saved" : previous.size ? "changed" : field === "ignore" ? undefined : "guessed",
          };
        }));
        setBusy(false);
      },
      error() {
        setError(messages.badFile);
        setBusy(false);
      },
    });
  }

  function patch(index: number, values: Partial<Mapping>) {
    setNotice("");
    clearReview();
    setColumns((current) => current.map((column, position) => position === index
      ? { ...column, mapping: { ...column.mapping, ...values }, source: undefined } : column));
  }

  function selectField(index: number, field: Field) {
    setNotice("");
    clearReview();
    setColumns((current) => current.map((column, position) => {
      if (position === index) return { ...column, mapping: mappingFor(column.mapping.header, field), source: undefined };
      if (field !== "ignore" && field !== "extra" && column.mapping.field === field) {
        return { ...column, mapping: mappingFor(column.mapping.header, "ignore"), source: undefined };
      }
      return column;
    }));
  }

  const required: Field[] = settings?.identity_field === "roll_no" ? ["name", "email", "roll_no"] : ["name", "email"];
  const missing = required.filter((field) => !columns.some(({ mapping }) => mapping.field === field));
  const keys = columns.filter(({ mapping }) => mapping.field === "extra").map(({ mapping }) => keyFor(mapping.label ?? ""));
  const invalidExtras = keys.some((key) => !key) || new Set(keys).size !== keys.length;

  const mappingSaved = columns.length > 0 && columns.every((column) => column.source === "saved")
    && settings?.mapping?.length === columns.length
    && columns.every((column, index) => column.mapping.header === settings.mapping?.[index].header);

  async function reviewRows() {
    if (!mappingSaved || busy || reviewing || committing) return;
    setError("");
    setNotice("");
    clearReview();
    if (!rows.length || rows.length > 2_000) {
      setError(messages.reviewLimit);
      return;
    }
    setReviewing(true);
    try {
      const response = await fetch(new URL("/functions/v1/import-validate", projectUrl), {
        method: "POST", headers,
        body: JSON.stringify({ eventId, headings: columns.map(({ mapping }) => mapping.header), rows, stage: true }),
        cache: "no-store",
      });
      if (!response.ok) throw new Error("Import review failed");
      const result: { rows: ReviewRow[]; batchId?: string } = await response.json();
      setReview(result.rows);
      setBatchId(result.batchId);
      setSelected(result.rows.filter(({ state }) => state === "new").map(({ row }) => row));
      setFilter("all");
    } catch {
      setError(messages.reviewError);
    } finally {
      setReviewing(false);
    }
  }

  async function commitRows(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!batchId || !selected.length || committing) return;
    const selectedReview = review.filter(({ row }) => selected.includes(row));
    if (!window.confirm(messages.importConfirm(selected.length, selectedReview.some(({ state }) => state === "duplicate"),
      selectedReview.some(({ sessions }) => sessions.length > 0)))) return;
    setCommitting(true);
    setError("");
    setNotice("");
    try {
      const count = await eventRequest<number>(projectUrl, headers, "rpc/import_commit",
        { p_batch_id: batchId, p_rows: selected });
      clearReview();
      setNotice(messages.imported(count));
    } catch (failure) {
      setError(failure instanceof Error && failure.message === "23505" ? messages.rollConflict
        : failure instanceof Error && failure.message === "PT409" ? messages.reviewAgain : messages.importError);
    } finally {
      setCommitting(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!columns.length || missing.length || invalidExtras || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    const mapping = columns.map(({ mapping }) => mapping.field === "extra"
      ? { ...mapping, key: keyFor(mapping.label ?? "") } : mapping);
    try {
      await eventRequest<boolean>(projectUrl, headers, "rpc/admin_save_csv_mapping", { p_event_id: eventId, p_mapping: mapping });
      setSettings((current) => current && { ...current, mapping });
      setColumns((current) => current.map((column) => ({ ...column, source: "saved" })));
      setNotice(messages.confirmed);
    } catch {
      setError(messages.saveError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="csv-mapping" aria-labelledby="csv-heading">
      <h4 id="csv-heading">{messages.title}</h4>
      <label className="invite__form">{messages.file}
        <input type="file" accept=".csv,text/csv" onChange={readFile} disabled={!settings || busy || reviewing || committing} />
      </label>
      {!!columns.length && (
        <form className="invite__form csv-mapping__form" onSubmit={save}>
          <h4>{messages.columns}</h4>
          {columns.map(({ mapping, examples, source }, index) => (
            <div className="csv-mapping__row" key={mapping.header}>
              <div><strong>{mapping.header}</strong>{source && <small>{messages[source]}</small>}</div>
              <div className="csv-mapping__examples">{examples.join(" · ")}</div>
              <div className="csv-mapping__controls">
                <label htmlFor={`map-${index}`}>{messages.useAs}</label>
                <div className="event-select">
                  <select id={`map-${index}`} value={mapping.field} disabled={busy || reviewing || committing} onChange={(event) => selectField(index, event.target.value as Field)}>
                    {Object.entries(messages.fields).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </div>
                {mapping.field === "extra" && (
                  <>
                    <label>{messages.extraLabel}<input value={mapping.label ?? ""} maxLength={80}
                      onChange={(event) => patch(index, { label: event.target.value })} disabled={busy || reviewing || committing} /></label>
                    <label className="roster-option"><input type="checkbox" checked={mapping.showOnScan}
                      onChange={(event) => patch(index, { showOnScan: event.target.checked })} disabled={busy || reviewing || committing} />{messages.extraScan}</label>
                    <label className="roster-option"><input type="checkbox" checked={mapping.includeInExports}
                      onChange={(event) => patch(index, { includeInExports: event.target.checked })} disabled={busy || reviewing || committing} />{messages.extraExport}</label>
                  </>
                )}
                {mapping.field === "sessions" && <label className="roster-option"><input type="checkbox" checked={mapping.splitSessions}
                  onChange={(event) => patch(index, { splitSessions: event.target.checked })} disabled={busy || reviewing || committing} />{messages.split}</label>}
                {mapping.field === "registered_at" && <label>{messages.dateFormat}<select value={mapping.dateFormat}
                  onChange={(event) => patch(index, { dateFormat: event.target.value as DateFormat })} disabled={busy || reviewing || committing}>
                  {Object.entries(messages.dateFormats).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select></label>}
              </div>
            </div>
          ))}
          {!!missing.length && <p>{messages.missing(missing.map((field) => messages.fields[field]).join(", "))}</p>}
          {invalidExtras && <p>{messages.extrasInvalid}</p>}
          <div className="mfa__actions">
            <button disabled={busy || reviewing || committing || !!missing.length || invalidExtras}>{busy ? messages.saving : messages.save}</button>
            <button type="button" className="mfa__secondary" disabled={!mappingSaved || busy || reviewing || committing}
              onClick={() => void reviewRows()}>{reviewing ? messages.reviewing : messages.review}</button>
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!!review.length && (
        <section className="csv-mapping__review" aria-labelledby="csv-review-heading">
          <h4 id="csv-review-heading">{messages.review}</h4>
          <p>{messages.reviewNote}</p>
          <div className="invite__form mfa__actions" aria-label={messages.status}>
            <button type="button" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
              {messages.all} ({review.length})
            </button>
            {Object.entries(messages.states).map(([state, label]) => (
              <button key={state} type="button" className="mfa__secondary" aria-pressed={filter === state}
                onClick={() => setFilter(state as ReviewRow["state"])}>
                {label} ({review.filter((row) => row.state === state).length})
              </button>
            ))}
          </div>
          <form className="invite__form" onSubmit={commitRows}>
          <div className="csv-mapping__table">
            <table>
              <thead><tr>{batchId && <th scope="col">{messages.include}</th>}<th>{messages.row}</th><th>{messages.fields.name}</th><th>{messages.fields.email}</th>
                <th>{messages.status}</th><th>{messages.issues}</th></tr></thead>
              <tbody>
                {review.filter((row) => filter === "all" || row.state === filter).map((row) => (
                  <tr key={row.row}>{batchId && <td>{(row.state === "new" || row.state === "duplicate") && (
                    <input type="checkbox" aria-label={messages.includeRow(row.row)} checked={selected.includes(row.row)}
                      disabled={committing} onChange={(event) => {
                        const checked = event.target.checked;
                        setSelected((current) => checked ? [...current, row.row] : current.filter((number) => number !== row.row));
                      }} />
                  )}</td>}<td>{row.row}</td><td>{row.values.name}</td><td>{row.values.email}</td>
                    <td>{messages.states[row.state]}</td>
                    <td>{row.issues.map((issue) => messages.reasons[issue as keyof typeof messages.reasons]).filter(Boolean).join(" ")}</td></tr>
                ))}
              </tbody>
            </table>
            {!review.some((row) => filter === "all" || row.state === filter) && <p>{messages.noRows}</p>}
          </div>
          {batchId && <div className="mfa__actions">
            <button disabled={!selected.length || committing}>{committing ? messages.importing : messages.importRows(selected.length)}</button>
          </div>}
          </form>
        </section>
      )}
    </section>
  );
}
