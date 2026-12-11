import { useRef, useState, type FormEvent } from "react";
import { copy } from "./copy";
import { ApiError, eventRequest } from "./eventApi";
import type { ParticipantList, Status } from "./Participants";
import { runEmailWorker } from "./SendQr";

const messages = copy.addParticipant;
const fields = copy.profile.fields;
type Match = { id: string; participant_code: string; name: string; email: string; roll_no: string | null; status: Status };
type Result = { code: "added"; id: string; participant_code: string } | { code: "duplicate" | "shared_email"; matches: Match[] };

export function AddParticipant({ eventId, eventOpen, projectUrl, headers, list, onCancel, onOpen, onAdded }: {
  eventId: string;
  eventOpen: boolean;
  projectUrl: string;
  headers: HeadersInit;
  list: ParticipantList;
  onCancel: () => void;
  onOpen: (id: string) => void;
  /** `queued` is undefined when no email was requested. */
  onAdded: (id: string, code: string, queued?: boolean) => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<Extract<Result, { matches: Match[] }>>();

  async function add(allowSharedEmail: boolean) {
    if (!form.current || busy || !form.current.reportValidity()) return;
    const values = new FormData(form.current);
    const text = (name: string) => String(values.get(name) ?? "").trim();
    const participant: Record<string, unknown> = { name: text("name"), email: text("email") };
    for (const name of ["roll_no", "branch", "contact_number", "whatsapp_number"]) if (text(name)) participant[name] = text(name);
    if (list.identity_field === "roll_no") participant.roll_no = text("roll_no");
    const extra = Object.fromEntries(list.extra_fields.map(({ key }) => [key, text(`extra.${key}`)]).filter(([, value]) => value));
    if (Object.keys(extra).length) participant.extra = extra;
    setBusy(true);
    setError("");
    setConflict(undefined);
    try {
      const result = await eventRequest<Result>(projectUrl, headers, "rpc/admin_add_participant", {
        p_event_id: eventId, p_fields: participant, p_session_ids: values.getAll("session"), p_allow_shared_email: allowSharedEmail,
      });
      if (result.code !== "added") {
        setConflict(result);
        return;
      }
      if (values.get("send") !== "on") {
        onAdded(result.id, result.participant_code);
        return;
      }
      const queued = await eventRequest(projectUrl, headers, "rpc/admin_send_qr", {
        p_event_id: eventId, p_mode: "ids", p_ids: [result.id], p_confirm_count: 1,
      }).then(() => true, () => false);
      if (queued) void runEmailWorker(projectUrl, headers).catch(() => undefined);
      onAdded(result.id, result.participant_code, queued);
    } catch (failure) {
      const field = failure instanceof ApiError && failure.message === "22023" ? failure.detail : undefined;
      setError(field && field in fields ? copy.profile.invalid(fields[field as keyof typeof fields].toLowerCase(), field)
        : failure instanceof ApiError && failure.message === "PT409" ? messages.closed : messages.error);
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void add(false);
  }

  return (
    <form ref={form} className="invite__form participant-profile__edit" onSubmit={submit} onChange={() => setConflict(undefined)}>
      <h4>{messages.title}</h4>
      <p>{messages.note}</p>
      <label>{fields.name}<input name="name" required maxLength={160} disabled={busy} autoComplete="off" /></label>
      <label>{fields.email}<input name="email" type="email" required maxLength={254} disabled={busy} autoComplete="off" /></label>
      <label>{fields.roll_no}<input name="roll_no" required={list.identity_field === "roll_no"} maxLength={64} disabled={busy} /></label>
      <label>{fields.branch}<input name="branch" maxLength={80} disabled={busy} list="add-branches" /></label>
      <datalist id="add-branches">{list.branches.map((branch) => <option key={branch} value={branch} />)}</datalist>
      <label>{fields.contact_number}<input name="contact_number" type="tel" disabled={busy} /></label>
      <label>{fields.whatsapp_number}<input name="whatsapp_number" type="tel" disabled={busy} /></label>
      {list.extra_fields.map(({ key, label }) => (
        <label key={key}>{label}<input name={`extra.${key}`} maxLength={500} disabled={busy} /></label>
      ))}
      {!!list.sessions.length && (
        <fieldset disabled={busy}>
          <legend>{messages.sessions}</legend>
          {list.sessions.map(({ id, name }) => (
            <label className="roster-option" key={id}><input type="checkbox" name="session" value={id} />{name}</label>
          ))}
        </fieldset>
      )}
      {eventOpen && (
        <label className="roster-option"><input type="checkbox" name="send" disabled={busy} />{messages.sendNow}</label>
      )}
      {conflict && (
        <div role="alert" className="add-participant__conflict">
          <p>{conflict.code === "duplicate" ? messages.duplicate : messages.sharedEmail}</p>
          <ul>{conflict.matches.map((match) => (
            <li key={match.id}>
              <span className="mono">{match.participant_code}</span> {match.name} · {match.email}
              {match.roll_no ? ` · ${match.roll_no}` : ""} · {copy.participants.statuses[match.status]}{" "}
              <button type="button" className="participants__link" onClick={() => onOpen(match.id)}>{messages.open}</button>
            </li>
          ))}</ul>
          {conflict.code === "shared_email" && (
            <button type="button" className="mfa__secondary" disabled={busy} onClick={() => void add(true)}>{messages.sharedEmailConfirm}</button>
          )}
        </div>
      )}
      <div className="mfa__actions">
        <button type="submit" disabled={busy}>{busy ? messages.adding : messages.submit}</button>
        <button type="button" className="mfa__secondary" disabled={busy} onClick={onCancel}>{messages.cancel}</button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
