import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  DEFAULT_QR_TEMPLATE, TEMPLATE_TOKENS, formatPassCode, renderTemplate, systemFooter, unknownTokens,
} from "../../../packages/shared/passEmail";
import { copy } from "./copy";
import { ApiError, eventRequest } from "./eventApi";

const messages = copy.emailTemplate;
const SAMPLE_TOKEN = "7K3MQ9XD4HTR2WZP8N5BCDEFGH";

export function EmailTemplate({ eventId, event, editable, projectUrl, headers }: {
  eventId: string;
  event: { name: string; start_date?: string | null; end_date?: string | null };
  editable: boolean;
  projectUrl: string;
  headers: HeadersInit;
}) {
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [extraKeys, setExtraKeys] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void Promise.all([
      eventRequest<{ subject: string; body: string }[]>(projectUrl, headers,
        `email_templates?select=subject,body&event_id=eq.${eventId}&kind=eq.qr_pass`),
      eventRequest<{ mapping: { field: string; key?: string }[] | null }[]>(projectUrl, headers, "rpc/admin_import_context", { p_event_id: eventId })
        .catch(() => []),
    ]).then(([templates, context]) => {
      if (!active) return;
      const saved = templates[0] ?? DEFAULT_QR_TEMPLATE;
      setSubject(saved.subject);
      setBody(saved.body);
      setExtraKeys((context[0]?.mapping ?? []).filter(({ field, key }) => field === "extra" && key).map(({ key }) => key!));
      setLoaded(true);
    }).catch(() => { if (active) setError(messages.error); });
    return () => { active = false; };
  }, [eventId, headers, projectUrl]);

  const unknown = useMemo(() => unknownTokens(`${subject} ${body}`, extraKeys), [subject, body, extraKeys]);
  const passLink = `${window.location.origin}/p/${SAMPLE_TOKEN}`;
  const sample = {
    name: messages.sample.name, participantCode: messages.sample.code, sessions: [...messages.sample.sessions],
    extra: Object.fromEntries(extraKeys.map((key) => [key, key])), eventName: event.name, venue: null,
    startDate: event.start_date ?? null, endDate: event.end_date ?? null, dailyTime: null, passLink,
  };

  async function save(submit: FormEvent<HTMLFormElement>) {
    submit.preventDefault();
    if (busy || unknown.length) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      await eventRequest<boolean>(projectUrl, headers, "rpc/admin_save_email_template", {
        p_event_id: eventId, p_kind: "qr_pass", p_subject: subject.trim(), p_body: body.trim(),
      });
      setNotice(messages.saved);
    } catch (failure) {
      setError(failure instanceof ApiError && failure.message === "22023" && failure.detail
        ? messages.unknown([failure.detail]) : messages.error);
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) return error ? <p role="alert">{error}</p> : null;
  return (
    <form className="invite__form event-create email-template" onSubmit={save}>
      <h4>{messages.title}</h4>
      <p>{messages.note}</p>
      {!editable && <p>{messages.locked}</p>}
      <fieldset disabled={!editable || busy}>
        <label>{messages.subject}
          <input value={subject} maxLength={200} required onChange={(event) => setSubject(event.target.value.replace(/[\r\n]/g, ""))} />
        </label>
        <label>{messages.body}
          <textarea value={body} rows={9} maxLength={10000} required onChange={(event) => setBody(event.target.value)} />
        </label>
        <p className="participant-profile__muted">{messages.tokens}{" "}
          <span className="mono">{[...TEMPLATE_TOKENS, ...extraKeys.map((key) => `extra.${key}`)].map((token) => `{{${token}}}`).join(" ")}</span>
        </p>
        {!!unknown.length && <p role="alert">{messages.unknown(unknown)}</p>}
        <div className="mfa__actions">
          <button type="submit" disabled={!!unknown.length}>{busy ? messages.saving : messages.save}</button>
          <button type="button" className="mfa__secondary" onClick={() => { setSubject(DEFAULT_QR_TEMPLATE.subject); setBody(DEFAULT_QR_TEMPLATE.body); }}>
            {messages.reset}</button>
        </div>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <h4>{messages.preview}</h4>
      <div className="email-template__preview">
        <p><strong>{renderTemplate(subject, sample)}</strong></p>
        <p className="email-template__text">{renderTemplate(body, sample)}</p>
        <p className="email-template__text participant-profile__muted">
          {systemFooter(formatPassCode(SAMPLE_TOKEN), passLink).join("\n\n")}
        </p>
      </div>
    </form>
  );
}
