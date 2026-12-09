import { useState, type FormEvent } from "react";
import { copy } from "./copy";
import { eventRequest } from "./eventApi";

type Status = "draft" | "open" | "closed" | "archived";
type Target = Exclude<Status, "draft">;
const messages = copy.events;
const targets: Record<Exclude<Status, "archived">, Target[]> = {
  draft: ["open"], open: ["closed"], closed: ["open", "archived"],
};

export function EventLifecycle({ status, eventId, projectUrl, headers, onChanged }: {
  status: Exclude<Status, "archived">;
  eventId: string;
  projectUrl: string;
  headers: HeadersInit;
  onChanged: () => Promise<void>;
}) {
  const [target, setTarget] = useState<Target>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const labels = { open: status === "closed" ? messages.reopenAction : messages.openAction,
    closed: messages.closeAction, archived: messages.archiveAction };
  const reopen = status === "closed" && target === "open";

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!target || busy) return;
    const reason = new FormData(event.currentTarget).get("reason");
    setBusy(true);
    setError("");
    try {
      await eventRequest<boolean>(projectUrl, headers, "rpc/admin_set_event_status", {
        p_event_id: eventId, p_status: target, p_reason: reason,
      });
      await onChanged();
      setTarget(undefined);
    } catch (failure) {
      setError(failure instanceof Error && failure.message === "23514" ? messages.datesRequired : messages.statusError);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="invite__form event-create" onSubmit={save}>
      {target ? (
        <>
          <h4>{labels[target]}</h4>
          {reopen && <label>{messages.reason}<input name="reason" required maxLength={500} disabled={busy} /></label>}
          <div className="mfa__actions">
            <button type="submit" disabled={busy}>{messages.confirmStatus}</button>
            <button type="button" className="mfa__secondary" disabled={busy} onClick={() => {
              setTarget(undefined);
              setError("");
            }}>{messages.cancel}</button>
          </div>
          {error && <p role="alert">{error}</p>}
        </>
      ) : (
        <div className="mfa__actions">
          {targets[status].map((option) => (
            <button key={option} type="button" className="mfa__secondary" onClick={() => setTarget(option)}>
              {labels[option]}
            </button>
          ))}
        </div>
      )}
    </form>
  );
}
