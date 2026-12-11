import { useCallback, useEffect, useState } from "react";
import { copy } from "./copy";
import { eventRequest } from "./eventApi";
import { runEmailWorker } from "./SendQr";

const messages = copy.profileEmail;
type EmailState = {
  qr: { version: number; issued_at: string } | null;
  jobs: { kind: string; to: string; state: string; attempts: number; created_at: string; last_error: string | null; is_resend: boolean }[];
};
type Preview = { count: number; skipped: { reason: string }[] };

export function ProfileEmail({ participantId, eventId, eventOpen, email, timezone, projectUrl, headers }: {
  participantId: string; eventId: string; eventOpen: boolean; email: string; timezone: string;
  projectUrl: string; headers: HeadersInit;
}) {
  const [state, setState] = useState<EmailState>();
  const [preview, setPreview] = useState<Preview>();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const when = (value: string) => new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(new Date(value));

  const load = useCallback(async () => {
    const [details, scope] = await Promise.all([
      eventRequest<EmailState>(projectUrl, headers, "rpc/admin_participant_email", { p_participant_id: participantId }),
      eventOpen ? eventRequest<Preview>(projectUrl, headers, "rpc/admin_qr_send_preview", {
        p_event_id: eventId, p_mode: "ids", p_ids: [participantId],
      }) : Promise.resolve(undefined),
    ]);
    setState(details);
    setPreview(scope);
  }, [eventId, eventOpen, headers, participantId, projectUrl]);
  useEffect(() => { void load().catch(() => setError(messages.error)); }, [load]);

  async function send() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await eventRequest(projectUrl, headers, "rpc/admin_send_qr", {
        p_event_id: eventId, p_mode: "ids", p_ids: [participantId], p_confirm_count: 1,
      });
      setConfirming(false);
      setNotice(messages.queued);
      await load();
      await runEmailWorker(projectUrl, headers).catch(() => undefined);
      await load();
    } catch {
      setError(messages.error);
    } finally {
      setBusy(false);
    }
  }

  if (!state) return error ? <p role="alert">{error}</p> : null;
  const blocked = preview?.skipped[0]?.reason;
  const latest = state.jobs[0];
  const hasQr = !!state.qr || state.jobs.some((job) => job.kind === "qr_pass" && ["sent", "delivered", "queued", "sending"].includes(job.state));
  return (
    <section className="participant-profile__email" aria-labelledby="profile-email-heading">
      <h4 id="profile-email-heading">{messages.title}</h4>
      <p className={`participant-profile__qr ${state.qr ? "has-qr" : ""}`}>
        {state.qr ? messages.qr(state.qr.version, when(state.qr.issued_at)) : messages.noQr}</p>
      {latest && <p className="participant-profile__muted">{messages.latest(copy.sendQr.states[latest.state] ?? latest.state, latest.to, when(latest.created_at))}</p>}
      {!eventOpen ? <p className="participant-profile__muted">{messages.notOpen}</p>
        : blocked ? <p>{messages.blocked[blocked] ?? blocked}</p>
        : !confirming && (
          <div className="invite__form"><button type="button" className={hasQr ? "mfa__secondary" : undefined}
            onClick={() => { setConfirming(true); setNotice(""); }}>{hasQr ? messages.resend : messages.send}</button></div>
        )}
      {confirming && (
        <div className="invite__form event-create">
          <h4>{messages.confirm(email)}</h4>
          {hasQr && <p>{messages.resendNote}</p>}
          <div className="mfa__actions">
            <button type="button" disabled={busy} onClick={() => void send()}>{busy ? copy.sendQr.sending : hasQr ? messages.resend : messages.send}</button>
            <button type="button" className="mfa__secondary" disabled={busy} onClick={() => setConfirming(false)}>{copy.sendQr.cancel}</button>
          </div>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!!state.jobs.length && (
        <details className="participant-profile__email-log">
          <summary>{messages.historyCount(state.jobs.length)}</summary>
          <ul className="participant-profile__history">
            {state.jobs.map((job) => (
              <li key={job.created_at}>
                <strong>{copy.sendQr.states[job.state] ?? job.state}</strong> · {job.to} · {when(job.created_at)}
                {job.is_resend && ` · ${messages.resent}`} · {messages.attempts(job.attempts)}
                {job.last_error && <><br /><small>{job.last_error}</small></>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
