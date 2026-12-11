import { useCallback, useEffect, useState, type FormEvent } from "react";
import { copy } from "./copy";
import { ApiError, eventRequest } from "./eventApi";

const messages = copy.users;

type Staff = {
  id: string; full_name: string; role: "admin" | "volunteer"; active: boolean; email: string | null;
  last_sign_in_at: string | null; confirmed: boolean; is_me: boolean; events: string[];
};
type Pending = { kind: "deactivate" | "reactivate" | "role" | "link"; person: Staff };

/** Users screen (plan §12.1 screen 11): invite, deactivate or reactivate, change role, send a password link. */
export function Users({ projectUrl, headers }: { projectUrl: string; headers: HeadersInit }) {
  const [staff, setStaff] = useState<Staff[]>();
  const [failed, setFailed] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [pending, setPending] = useState<Pending>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setStaff(await eventRequest<Staff[]>(projectUrl, headers, "rpc/admin_staff", {}));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [headers, projectUrl]);
  useEffect(() => { void load(); }, [load]);

  async function callFunction(body: object) {
    const response = await fetch(new URL("/functions/v1/admin-users", projectUrl), {
      method: "POST", headers, body: JSON.stringify(body),
    });
    const { result }: { result?: string } = await response.json().catch(() => ({}));
    return result;
  }

  function start() {
    setBusy(true);
    setNotice("");
    setError("");
  }

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    start();
    try {
      const result = await callFunction({
        action: "invite", fullName: String(values.get("fullName")).trim(),
        email: String(values.get("email")).trim(), role: values.get("role"),
      });
      if (result === "invited" || result === "recent" || result === "assigned") {
        setNotice(result === "invited" ? messages.invited : result === "recent" ? messages.inviteRecent : messages.inviteAssigned);
        form.reset();
        setInviting(false);
      } else {
        setError(result === "account_unavailable" ? messages.inviteUnavailable
          : result === "email_failed" ? messages.inviteEmailFailed : messages.inviteFailed);
      }
      await load();
    } catch {
      setError(messages.inviteFailed);
    } finally {
      setBusy(false);
    }
  }

  async function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pending || busy) return;
    const values = new FormData(event.currentTarget);
    const reason = String(values.get("reason") ?? "").trim();
    start();
    try {
      if (pending.kind === "link") {
        const result = await callFunction({ action: "send_link", profileId: pending.person.id });
        if (result === "reset_sent" || result === "invite_sent" || result === "recent") {
          setNotice(result === "recent" ? messages.linkRecent(pending.person.full_name)
            : result === "invite_sent" ? messages.inviteResent(pending.person.email ?? pending.person.full_name)
            : messages.resetSent(pending.person.email ?? pending.person.full_name));
          setPending(undefined);
        } else {
          setError(result === "inactive" ? messages.linkInactive : result === "email_failed" ? messages.linkEmailFailed : messages.linkFailed);
        }
      } else if (pending.kind === "role") {
        await eventRequest<boolean>(projectUrl, headers, "rpc/admin_set_staff_role", {
          p_profile_id: pending.person.id, p_role: values.get("role"), p_reason: reason,
        });
        setNotice(messages.roleChanged);
        setPending(undefined);
      } else {
        const active = pending.kind === "reactivate";
        const result = await callFunction({ action: "set_active", profileId: pending.person.id, active, reason: reason || undefined });
        if (result === "deactivated" || result === "reactivated") {
          setNotice(active ? messages.reactivated : messages.deactivated);
          setPending(undefined);
        } else {
          setError(result === "ban_failed" ? messages.banFailed : result === "not_allowed" ? messages.notAllowed : messages.actionError);
        }
      }
      await load();
    } catch (failure) {
      setError(failure instanceof ApiError && failure.message === "23514" ? messages.notAllowed : messages.actionError);
    } finally {
      setBusy(false);
    }
  }

  if (failed) return <p role="alert">{messages.error}</p>;
  if (!staff) return <p role="status">{messages.loading}</p>;
  const when = (iso: string) => new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

  return (
    <section className="users">
      {!inviting && <div className="invite__form"><button type="button" onClick={() => { setInviting(true); setPending(undefined); }}>{messages.invite}</button></div>}
      {inviting && (
        <form className="invite__form event-create" onSubmit={invite}>
          <h4>{messages.invite}</h4>
          <label>{messages.inviteName}<input name="fullName" required maxLength={120} disabled={busy} /></label>
          <label>{messages.inviteEmail}<input name="email" type="email" required maxLength={254} disabled={busy} /></label>
          <label>{messages.inviteRole}
            <span className="event-select"><select name="role" defaultValue="volunteer" disabled={busy}>
              <option value="volunteer">{messages.roles.volunteer}</option>
              <option value="admin">{messages.roles.admin}</option>
            </select></span>
          </label>
          <small>{messages.inviteAdminNote}</small>
          <div className="mfa__actions">
            <button type="submit" disabled={busy}>{busy ? messages.inviting : messages.inviteSave}</button>
            <button type="button" className="mfa__secondary" disabled={busy} onClick={() => { setInviting(false); setError(""); }}>{messages.cancel}</button>
          </div>
        </form>
      )}

      {pending && (
        <form className="invite__form event-create" onSubmit={apply}>
          <h4>{pending.kind === "link" ? messages.linkTitle(pending.person.full_name, pending.person.confirmed)
            : pending.kind === "deactivate" ? messages.deactivateTitle(pending.person.full_name)
            : pending.kind === "reactivate" ? messages.reactivateTitle(pending.person.full_name)
            : messages.roleTitle(pending.person.full_name)}</h4>
          {pending.kind === "deactivate" && <p>{messages.deactivateNote}</p>}
          {pending.kind === "link" && <p>{messages.linkNote(pending.person.email ?? "", pending.person.confirmed)}</p>}
          {pending.kind === "role" && (
            <>
              <p>{messages.roleNote}</p>
              <label>{messages.newRole}
                <span className="event-select"><select name="role" defaultValue={pending.person.role === "admin" ? "volunteer" : "admin"} disabled={busy}>
                  <option value="volunteer">{messages.roles.volunteer}</option>
                  <option value="admin">{messages.roles.admin}</option>
                </select></span>
              </label>
            </>
          )}
          {pending.kind !== "link" && (
            <label>{pending.kind === "reactivate" ? messages.reasonOptional : messages.reason}
              <input name="reason" maxLength={500} required={pending.kind !== "reactivate"} disabled={busy} /></label>
          )}
          <div className="mfa__actions">
            <button type="submit" className={pending.kind === "deactivate" ? "button--danger" : undefined} disabled={busy}>
              {busy ? (pending.kind === "link" ? messages.linkSending : messages.saving)
                : pending.kind === "link" ? messages.linkSend(pending.person.confirmed) : pending.kind === "deactivate" ? messages.deactivate : pending.kind === "reactivate" ? messages.reactivate : messages.save}
            </button>
            <button type="button" className="mfa__secondary" disabled={busy} onClick={() => { setPending(undefined); setError(""); }}>{messages.cancel}</button>
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}

      <div className="csv-mapping__table">
        <table>
          <thead><tr>
            <th scope="col">{messages.name}</th><th scope="col">{messages.email}</th><th scope="col">{messages.role}</th>
            <th scope="col">{messages.status}</th><th scope="col">{messages.events}</th>
            <th scope="col">{messages.lastSignIn}</th><th scope="col"><span className="visually-hidden">{copy.allEvents.actions}</span></th>
          </tr></thead>
          <tbody>{staff.map((person) => (
            <tr key={person.id} className={person.active ? undefined : "users__inactive"}>
              <td>{person.full_name}{person.is_me && <small> ({messages.you})</small>}</td>
              <td>{person.email}</td>
              <td>{messages.roles[person.role]}</td>
              <td>{person.active ? messages.active : messages.inactive}</td>
              <td>{person.role === "admin" ? "–" : person.events.join(", ") || "–"}</td>
              <td>{person.last_sign_in_at ? when(person.last_sign_in_at) : person.confirmed ? messages.never : messages.invitePending}</td>
              <td className="all-events__actions">
                {!person.is_me && (
                  <>
                    <button type="button" className="participants__link" disabled={busy}
                      onClick={() => { setInviting(false); setError(""); setPending({ kind: person.active ? "deactivate" : "reactivate", person }); }}>
                      {person.active ? messages.deactivate : messages.reactivate}</button>
                    {person.active && <button type="button" className="participants__link" disabled={busy}
                      onClick={() => { setInviting(false); setError(""); setNotice(""); setPending({ kind: "link", person }); }}>
                      {person.confirmed ? messages.resetPassword : messages.resendInvite}</button>}
                    {person.active && <button type="button" className="participants__link" disabled={busy}
                      onClick={() => { setInviting(false); setError(""); setPending({ kind: "role", person }); }}>{messages.changeRole}</button>}
                  </>
                )}
              </td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  );
}
