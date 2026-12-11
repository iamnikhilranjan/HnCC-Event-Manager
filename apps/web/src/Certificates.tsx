import { useEffect, useState } from "react";
import { copy } from "./copy";
import { eventRequest } from "./eventApi";

const messages = copy.certificates;
type Overview = {
  enabled: boolean; certificate_days: number; total_days: number; days_so_far: number;
  approved: number; eligible: number; can_still: number; cannot: number;
};

/** Phase 2 entry point (plan §14): provisional eligibility now; template, preview, generate and send next. */
export function Certificates({ eventId, projectUrl, headers, onRemind }: {
  eventId: string; projectUrl: string; headers: HeadersInit; onRemind: () => void;
}) {
  const [overview, setOverview] = useState<Overview>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    eventRequest<Overview>(projectUrl, headers, "rpc/admin_certificate_overview", { p_event_id: eventId })
      .then(setOverview).catch(() => setFailed(true));
  }, [eventId, headers, projectUrl]);

  if (failed) return <p role="alert">{messages.loadError}</p>;
  if (!overview) return <p role="status">{messages.loading}</p>;
  if (!overview.enabled) return <p>{messages.disabled}</p>;

  return (
    <section className="certificates" aria-labelledby="certificates-heading">
      <h4 id="certificates-heading" className="visually-hidden">{messages.title}</h4>
      <p>{messages.intro(overview.certificate_days, overview.total_days)}</p>

      <div className="profile-card">
        <h4>{messages.eligibilityTitle}</h4>
        <p className="participant-profile__muted">{messages.provisional(overview.days_so_far, overview.total_days)}</p>
        <dl className="figures">
          <div><dt>{messages.eligible}</dt><dd>{overview.eligible}</dd></div>
          <div><dt>{messages.canStill}</dt><dd className={overview.can_still ? "figures__warn" : undefined}>{overview.can_still}</dd></div>
          <div><dt>{messages.cannot}</dt><dd>{overview.cannot}</dd></div>
          <div><dt>{messages.approved}</dt><dd>{overview.approved}</dd></div>
        </dl>
        {!!overview.can_still && (
          <div className="invite__form">
            <button type="button" className="mfa__secondary" onClick={onRemind}>{messages.remind(overview.certificate_days)}</button>
          </div>
        )}
      </div>

      <div className="profile-card">
        <h4>{messages.stepsTitle}</h4>
        <ol className="certificates__steps">
          {messages.steps.map(([title, detail]) => (
            <li key={title}><strong>{title}</strong><span className="participant-profile__muted">{detail}</span></li>
          ))}
        </ol>
        <div className="invite__form mfa__actions">
          <button type="button" disabled>{messages.upload}</button>
          <button type="button" disabled className="mfa__secondary">{messages.send}</button>
        </div>
        <p className="participant-profile__muted">{messages.notYet}</p>
        <details className="send-qr__breakdown">
          <summary>{messages.briefTitle}</summary>
          <ul>{messages.brief.map((line) => <li key={line}>{line}</li>)}</ul>
        </details>
      </div>
    </section>
  );
}
