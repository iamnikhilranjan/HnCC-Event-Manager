import { lazy, Suspense, useState } from "react";
import { copy } from "./copy";
import { SendQr } from "./SendQr";
import { Announcement } from "./Announcement";
// pdf-lib, fontkit and PDF.js load only when Certificates is opened.
const Certificates = lazy(() => import("./Certificates").then((module) => ({ default: module.Certificates })));

type Kind = "qr" | "announcement" | "certificates";

/** Send email: QR passes, announcements to filtered participants, and certificates (plan §14). */
export function SendEmail({ eventId, event, projectUrl, headers }: {
  eventId: string;
  event: { name: string; start_date?: string | null; end_date?: string | null };
  projectUrl: string;
  headers: HeadersInit;
}) {
  const [kind, setKind] = useState<Kind>("qr");
  const [starter, setStarter] = useState<"lowAttendance">();
  return (
    <section className="participants send-email" aria-labelledby="send-email-heading">
      <h4 id="send-email-heading">{copy.sendEmail.title}</h4>
      <nav className="invite__form mfa__actions event-roster__form event-tabs send-email__kinds" aria-label={copy.sendEmail.title}>
        {(Object.keys(copy.sendEmail.kinds) as Kind[]).map((id) => (
          <button key={id} type="button" aria-current={kind === id ? "page" : undefined}
            className={kind === id ? undefined : "mfa__secondary"}
            onClick={() => { setKind(id); setStarter(undefined); }}>{copy.sendEmail.kinds[id]}</button>
        ))}
      </nav>
      <div>
        {kind === "qr" && <SendQr eventId={eventId} event={event} projectUrl={projectUrl} headers={headers} />}
        {kind === "announcement" && (
          <Announcement key={starter ?? "blank"} eventId={eventId} starter={starter} projectUrl={projectUrl} headers={headers} />
        )}
        {kind === "certificates" && (
          <Suspense fallback={<p role="status">{copy.certificates.loading}</p>}>
            <Certificates eventId={eventId} projectUrl={projectUrl} headers={headers}
              onRemind={() => { setStarter("lowAttendance"); setKind("announcement"); }} />
          </Suspense>
        )}
      </div>
    </section>
  );
}
