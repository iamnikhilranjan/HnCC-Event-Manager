import { useState } from "react";
import { copy } from "./copy";
import { SendQr } from "./SendQr";
import { Announcement } from "./Announcement";
import { Certificates } from "./Certificates";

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
      <div className="send-email__kinds" role="tablist" aria-label={copy.sendEmail.title}>
        {(Object.keys(copy.sendEmail.kinds) as Kind[]).map((id) => (
          <button key={id} type="button" role="tab" aria-selected={kind === id}
            className={`send-email__kind${kind === id ? " is-selected" : ""}`}
            onClick={() => { setKind(id); setStarter(undefined); }}>
            <strong>{copy.sendEmail.kinds[id]}</strong>
            <small>{copy.sendEmail.kindNotes[id]}</small>
          </button>
        ))}
      </div>
      <div role="tabpanel">
        {kind === "qr" && <SendQr eventId={eventId} event={event} projectUrl={projectUrl} headers={headers} />}
        {kind === "announcement" && (
          <Announcement key={starter ?? "blank"} eventId={eventId} starter={starter} projectUrl={projectUrl} headers={headers} />
        )}
        {kind === "certificates" && (
          <Certificates eventId={eventId} projectUrl={projectUrl} headers={headers}
            onRemind={() => { setStarter("lowAttendance"); setKind("announcement"); }} />
        )}
      </div>
    </section>
  );
}
