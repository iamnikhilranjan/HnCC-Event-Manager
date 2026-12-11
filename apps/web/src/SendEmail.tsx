import { useState } from "react";
import { copy } from "./copy";
import { SendQr } from "./SendQr";
import { Announcement } from "./Announcement";

type Kind = "qr" | "announcement";

/** Send email: QR passes and announcements to filtered participants. Certificates have their own tab. */
export function SendEmail({ eventId, event, starter, projectUrl, headers }: {
  eventId: string;
  event: { name: string; start_date?: string | null; end_date?: string | null };
  projectUrl: string;
  headers: HeadersInit;
  /** Opens the announcement with a ready text (from Certificates: "email everyone with fewer than N days"). */
  starter?: "lowAttendance";
}) {
  const [kind, setKind] = useState<Kind>(starter ? "announcement" : "qr");
  return (
    <section className="participants send-email" aria-labelledby="send-email-heading">
      <h4 id="send-email-heading">{copy.sendEmail.title}</h4>
      <nav className="invite__form mfa__actions event-roster__form event-tabs send-email__kinds" aria-label={copy.sendEmail.title}>
        {(Object.keys(copy.sendEmail.kinds) as Kind[]).map((id) => (
          <button key={id} type="button" aria-current={kind === id ? "page" : undefined}
            className={kind === id ? undefined : "mfa__secondary"}
            onClick={() => setKind(id)}>{copy.sendEmail.kinds[id]}</button>
        ))}
      </nav>
      <div>
        {kind === "qr" && <SendQr eventId={eventId} event={event} projectUrl={projectUrl} headers={headers} />}
        {kind === "announcement" && (
          <Announcement key={starter ?? "blank"} eventId={eventId} starter={starter} projectUrl={projectUrl} headers={headers} />
        )}
      </div>
    </section>
  );
}
