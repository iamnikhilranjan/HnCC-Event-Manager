import { useState, type FormEvent } from "react";
import { copy } from "./copy";

const messages = copy.access;

export function InviteVolunteer({ projectUrl, headers, eventId, onAssigned }: {
  projectUrl: string;
  headers: HeadersInit;
  eventId: string;
  onAssigned: () => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const email = values.get("email");
    const fullName = values.get("fullName");
    if (typeof email !== "string" || typeof fullName !== "string" || !fullName.trim()) return;
    setNotice("");
    setError("");
    setBusy(true);
    try {
      const response = await fetch(new URL("/functions/v1/admin-users", projectUrl), {
        method: "POST", headers, body: JSON.stringify({ eventId, email: email.trim(), fullName: fullName.trim() }),
      });
      const { result }: { result?: string } = await response.json();
      if (result === "email_failed") {
        setError(messages.inviteEmailFailed);
        await onAssigned();
      } else if (result === "account_unavailable") {
        setError(messages.inviteUnavailable);
      } else if (result === "invited" || result === "assigned" || result === "recent") {
        setNotice(result === "invited" ? messages.inviteSent
          : result === "recent" ? messages.inviteRecent : messages.inviteAssigned);
        form.reset();
        setExpanded(false);
        await onAssigned();
      } else {
        setError(messages.inviteFailed);
      }
    } catch {
      setError(messages.inviteFailed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="invite__form event-roster__form">
      {!expanded && <button type="button" onClick={() => setExpanded(true)}>{messages.inviteVolunteer}</button>}
      {expanded && (
        <form className="invite__form event-create" onSubmit={invite}>
          <h4>{messages.inviteVolunteer}</h4>
          <label>{messages.volunteerName}<input name="fullName" required maxLength={120} disabled={busy} /></label>
          <label>{messages.email}<input name="email" type="email" required maxLength={254} disabled={busy} /></label>
          <div className="mfa__actions">
            <button type="submit" disabled={busy}>{busy ? messages.sendingInvitation : messages.sendInvitation}</button>
            <button type="button" className="mfa__secondary" disabled={busy} onClick={() => {
              setError("");
              setExpanded(false);
            }}>{copy.events.cancel}</button>
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}
