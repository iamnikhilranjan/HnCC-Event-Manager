import { useCallback, useEffect, useState, type FormEvent } from "react";
import { copy } from "./copy";
import { ApiError, eventRequest } from "./eventApi";
import { ProfileAttendance } from "./ProfileAttendance";
import { ProfileEmail } from "./ProfileEmail";
import { appliesTo, type Action, type Status } from "./Participants";

const messages = copy.profile;
const list = copy.participants;
type Profile = {
  participant: {
    id: string; participant_code: string; name: string; certificate_name: string | null; email: string;
    roll_no: string | null; branch: string | null; contact_number: string | null; whatsapp_number: string | null;
    feedback: string | null; registered_at: string | null; status: Status; source: "csv" | "manual";
    approved_at: string | null; approved_by_name: string | null; import_filename: string | null;
    extra: Record<string, string>; event_id: string;
  };
  sessions: { id: string; name: string }[];
  event: { id: string; name: string; status: "draft" | "open" | "closed" | "archived"; identity_field: "roll_no" | "email"; timezone: string };
  event_sessions: { id: string; name: string }[];
  extra_fields: { key: string; label: string }[];
  history: { at: string; action: string; actor: string | null; before: Record<string, unknown> | null;
    after: Record<string, unknown> | null; reason: string | null }[];
};
const editable = ["name", "certificate_name", "email", "roll_no", "branch", "contact_number", "whatsapp_number", "feedback"] as const;

function show(value: unknown) {
  if (value === null || value === undefined || value === "") return messages.none;
  if (Array.isArray(value)) return value.join(", ") || messages.none;
  if (typeof value === "object") return Object.entries(value).map(([key, item]) => `${key}: ${item}`).join(", ");
  return String(value);
}

export function ParticipantProfile({ participantId, projectUrl, headers, onBack }: {
  participantId: string;
  projectUrl: string;
  headers: HeadersInit;
  onBack: () => void;
}) {
  const [profile, setProfile] = useState<Profile>();
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [action, setAction] = useState<Action>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    try {
      setProfile(await eventRequest<Profile>(projectUrl, headers, "rpc/admin_participant_profile", { p_participant_id: participantId }));
    } catch {
      setFailed(true);
    }
  }, [participantId, projectUrl, headers]);
  useEffect(() => { void load(); }, [load]);

  if (failed) return <section className="participants"><button type="button" className="participants__link" onClick={onBack}>{messages.back}</button><p role="alert">{messages.loadError}</p></section>;
  if (!profile) return <p role="status">{messages.loading}</p>;

  const { participant, event } = profile;
  const format = new Intl.DateTimeFormat("en-IN", { timeZone: event.timezone, dateStyle: "medium", timeStyle: "short" });
  const label = (field: string) => field.startsWith("extra.")
    ? profile.extra_fields.find(({ key }) => key === field.slice(6))?.label ?? field.slice(6)
    : messages.fields[field as keyof typeof messages.fields] ?? field;
  const open = event.status === "draft" || event.status === "open";
  const readOnly = event.status === "archived";

  async function save(form: FormEvent<HTMLFormElement>) {
    form.preventDefault();
    if (busy) return;
    const values = new FormData(form.currentTarget);
    const patch: Record<string, unknown> = Object.fromEntries(editable.map((field) => [field, String(values.get(field) ?? "")]));
    const extra = Object.fromEntries(profile!.extra_fields.map(({ key }) => [key, String(values.get(`extra.${key}`) ?? "").trim()])
      .filter(([key, value]) => value !== (profile!.participant.extra[key] ?? "")));
    if (Object.keys(extra).length) patch.extra = extra;
    patch.session_ids = values.getAll("session");
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const changed = await eventRequest<Record<string, unknown>>(projectUrl, headers, "rpc/admin_update_participant",
        { p_participant_id: participantId, p_patch: patch, p_reason: values.get("reason") || null });
      setNotice(Object.keys(changed).length ? messages.saved : messages.unchanged);
      setEditing(false);
      await load();
    } catch (failure) {
      if (failure instanceof ApiError && failure.message === "23505") setError(messages.rollTaken);
      else if (failure instanceof ApiError && failure.message === "22023" && failure.detail)
        setError(messages.invalid(label(failure.detail).toLowerCase(), failure.detail));
      else setError(messages.saveError);
    } finally {
      setBusy(false);
    }
  }

  async function changeStatus(form: FormEvent<HTMLFormElement>) {
    form.preventDefault();
    if (!action || busy) return;
    const reason = new FormData(form.currentTarget).get("reason");
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await eventRequest<number>(projectUrl, headers, "rpc/admin_set_participant_status", {
        p_event_id: event.id, p_participant_ids: [participantId], p_action: action, p_confirm_count: 1, p_reason: reason || null,
      });
      setNotice(list.changed(list.actions[action], 1));
      setAction(undefined);
      await load();
    } catch (failure) {
      setError(failure instanceof ApiError && failure.message === "PT409" ? list.stale : list.actionError);
      await load();
    } finally {
      setBusy(false);
    }
  }

  const actions = (Object.keys(appliesTo) as Action[]).filter((candidate) => appliesTo[candidate].includes(participant.status)
    && (candidate !== "approve" || event.status === "open"));
  const contact: [string, string][] = [
    [messages.fields.email, participant.email],
    [messages.fields.contact_number, show(participant.contact_number)],
    [messages.fields.whatsapp_number, show(participant.whatsapp_number)],
    [messages.fields.roll_no, show(participant.roll_no)],
    [messages.fields.branch, show(participant.branch)],
    [messages.fields.certificate_name, participant.certificate_name ?? participant.name],
    ...profile.extra_fields.map(({ key, label: extraLabel }) => [extraLabel, show(participant.extra[key])] as [string, string]),
  ];
  const registration: [string, string][] = [
    [messages.fields.sessions, show(profile.sessions.map(({ name }) => name))],
    [messages.fields.registered_at, participant.registered_at ? format.format(new Date(participant.registered_at)) : messages.none],
    [messages.fields.source, participant.source === "manual" ? messages.sources.manual : messages.sources.csv(participant.import_filename)],
    ...(participant.approved_at ? [[messages.fields.approved,
      messages.approvedBy(format.format(new Date(participant.approved_at)), participant.approved_by_name)] as [string, string]] : []),
    [messages.fields.feedback, show(participant.feedback)],
  ];
  const detailList = (rows: [string, string][]) => (
    <dl className="participant-profile__details">
      {rows.map(([term, value]) => <div key={term}><dt>{term}</dt><dd>{value}</dd></div>)}
    </dl>
  );

  return (
    <section className="participants participant-profile" aria-labelledby="profile-heading">
      <button type="button" className="participants__link" onClick={onBack}>{messages.back}</button>
      <header className="participant-profile__head">
        <div>
          <h4 id="profile-heading" className="participant-profile__name">{participant.name}</h4>
          <p className="participant-profile__meta">
            <span className={`status-chip status-chip--${participant.status}`}>{list.statuses[participant.status]}</span>
            <span className="mono">{participant.participant_code}</span>
            {profile.sessions.map(({ id, name }) => <span key={id} className="session-chip">{name}</span>)}
          </p>
        </div>
        {readOnly ? <p>{messages.readOnly}</p> : !editing && (
        <div className="invite__form mfa__actions participant-profile__actions">
          <button type="button" className="mfa__secondary" onClick={() => { setEditing(true); setAction(undefined); setNotice(""); }}>{messages.edit}</button>
          {open && actions.map((candidate) => (
            <button key={candidate} type="button" aria-pressed={action === candidate}
              className={candidate === "reject" || candidate === "withdraw" ? "button--danger" : candidate === "approve" ? undefined : "mfa__secondary"}
              onClick={() => { setAction(candidate); setError(""); setNotice(""); }}>{list.actions[candidate]}</button>
          ))}
        </div>
        )}
      </header>

      {action && (
        <form className="invite__form event-create" onSubmit={changeStatus}>
          <h4>{`${list.actions[action]} ${participant.name}?`}</h4>
          <p>{list.confirmNotes[action]}</p>
          <label>{action === "reject" || action === "withdraw" ? list.reason : list.reasonOptional}
            <input name="reason" maxLength={500} required={action === "reject" || action === "withdraw"} disabled={busy} />
          </label>
          <div className="mfa__actions">
            <button type="submit" className={action === "reject" || action === "withdraw" ? "button--danger" : undefined} disabled={busy}>
              {busy ? list.working : list.actions[action]}</button>
            <button type="button" className="mfa__secondary" disabled={busy} onClick={() => setAction(undefined)}>{list.cancel}</button>
          </div>
        </form>
      )}

      {editing && (
        <form className="invite__form participant-profile__edit" onSubmit={save}>
          <h4>{messages.edit}</h4>
          {editable.map((field) => (
            <label key={field}>{messages.fields[field]}
              {field === "feedback"
                ? <textarea name={field} defaultValue={participant[field] ?? ""} maxLength={2000} rows={3} disabled={busy} />
                : <input name={field} defaultValue={participant[field] ?? ""} disabled={busy}
                    type={field === "email" ? "email" : field.endsWith("number") ? "tel" : "text"}
                    required={field === "name" || field === "email" || (field === "roll_no" && event.identity_field === "roll_no")} />}
            </label>
          ))}
          {profile.extra_fields.map(({ key, label: extraLabel }) => (
            <label key={key}>{extraLabel}<input name={`extra.${key}`} defaultValue={participant.extra[key] ?? ""} maxLength={500} disabled={busy} /></label>
          ))}
          {!!profile.event_sessions.length && (
            <fieldset disabled={busy}>
              <legend>{messages.fields.sessions}</legend>
              {profile.event_sessions.map(({ id, name }) => (
                <label className="roster-option" key={id}>
                  <input type="checkbox" name="session" value={id} defaultChecked={profile.sessions.some((session) => session.id === id)} />{name}
                </label>
              ))}
            </fieldset>
          )}
          <label>{messages.reasonOptional}<input name="reason" maxLength={500} disabled={busy} /></label>
          <div className="mfa__actions">
            <button type="submit" disabled={busy}>{busy ? messages.saving : messages.save}</button>
            <button type="button" className="mfa__secondary" disabled={busy} onClick={() => { setEditing(false); setError(""); }}>{messages.cancel}</button>
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}

      <div className="profile-grid">
        <div className="profile-card">
          <ProfileAttendance key={participant.status} participantId={participant.id} approved={participant.status === "approved"}
            editable={event.status === "open" || event.status === "closed"} timezone={event.timezone}
            projectUrl={projectUrl} headers={headers} />
        </div>
        <div className="profile-card">
          <ProfileEmail key={`${participant.status}:${participant.email}`} participantId={participant.id} eventId={event.id}
            eventOpen={event.status === "open"} email={participant.email} timezone={event.timezone}
            projectUrl={projectUrl} headers={headers} />
        </div>
        {!editing && (
          <>
            <section className="profile-card" aria-labelledby="profile-contact-heading">
              <h4 id="profile-contact-heading">{messages.contact}</h4>
              {detailList(contact)}
            </section>
            <section className="profile-card" aria-labelledby="profile-registration-heading">
              <h4 id="profile-registration-heading">{messages.registration}</h4>
              {detailList(registration)}
            </section>
          </>
        )}
      </div>

      <details className="profile-card participant-profile__history-card">
        <summary><h4>{messages.historyCount(profile.history.length)}</h4></summary>
      {!profile.history.length ? <p>{messages.noHistory}</p> : (
        <ol className="participant-profile__history">
          {profile.history.map((entry, index) => (
            <li key={index}>
              <span className="mono">{format.format(new Date(entry.at))}</span>
              {" · "}{messages.historyActions[entry.action] ?? entry.action}{" · "}{messages.by(entry.actor)}
              {entry.action === "participant.update" && entry.after && (
                <ul>{Object.keys(entry.after).flatMap((field) => {
                  if (field !== "extra") return [[field, entry.before?.[field], entry.after?.[field]] as const];
                  const before = (entry.before?.extra ?? {}) as Record<string, string>;
                  const after = (entry.after?.extra ?? {}) as Record<string, string>;
                  return Object.keys(after).filter((key) => before[key] !== after[key])
                    .map((key) => [`extra.${key}`, before[key], after[key]] as const);
                }).map(([field, before, after]) => (
                  <li key={field}><strong>{label(field)}</strong> {show(before)} → {show(after)}</li>
                ))}</ul>
              )}
              {entry.reason && <div className="participant-profile__muted">{entry.reason}</div>}
            </li>
          ))}
        </ol>
      )}
      </details>
    </section>
  );
}
