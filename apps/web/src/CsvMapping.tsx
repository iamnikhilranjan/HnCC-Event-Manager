import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import Papa from "papaparse";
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

  function readFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file || !settings) return;
    setColumns([]);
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
    setColumns((current) => current.map((column, position) => position === index
      ? { ...column, mapping: { ...column.mapping, ...values }, source: undefined } : column));
  }

  function selectField(index: number, field: Field) {
    setNotice("");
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
        <input type="file" accept=".csv,text/csv" onChange={readFile} disabled={!settings || busy} />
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
                  <select id={`map-${index}`} value={mapping.field} disabled={busy} onChange={(event) => selectField(index, event.target.value as Field)}>
                    {Object.entries(messages.fields).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </div>
                {mapping.field === "extra" && (
                  <>
                    <label>{messages.extraLabel}<input value={mapping.label ?? ""} maxLength={80}
                      onChange={(event) => patch(index, { label: event.target.value })} disabled={busy} /></label>
                    <label className="roster-option"><input type="checkbox" checked={mapping.showOnScan}
                      onChange={(event) => patch(index, { showOnScan: event.target.checked })} disabled={busy} />{messages.extraScan}</label>
                    <label className="roster-option"><input type="checkbox" checked={mapping.includeInExports}
                      onChange={(event) => patch(index, { includeInExports: event.target.checked })} disabled={busy} />{messages.extraExport}</label>
                  </>
                )}
                {mapping.field === "sessions" && <label className="roster-option"><input type="checkbox" checked={mapping.splitSessions}
                  onChange={(event) => patch(index, { splitSessions: event.target.checked })} disabled={busy} />{messages.split}</label>}
                {mapping.field === "registered_at" && <label>{messages.dateFormat}<select value={mapping.dateFormat}
                  onChange={(event) => patch(index, { dateFormat: event.target.value as DateFormat })} disabled={busy}>
                  {Object.entries(messages.dateFormats).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select></label>}
              </div>
            </div>
          ))}
          {!!missing.length && <p>{messages.missing(missing.map((field) => messages.fields[field]).join(", "))}</p>}
          {invalidExtras && <p>{messages.extrasInvalid}</p>}
          <button disabled={busy || !!missing.length || invalidExtras}>{busy ? messages.saving : messages.save}</button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
