import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { copy } from "./copy";
import { ApiError, eventRequest } from "./eventApi";
import { runEmailWorker } from "./SendQr";
import {
  ANNOUNCEMENT_TOKENS, announcementFooter, renderAnnouncement, unknownTokens, type AttendanceSummary,
} from "../../../packages/shared/passEmail";

const messages = copy.announcement;
type Rule = "any" | "present_on" | "absent_on" | "at_least" | "fewer_than";
type Audience = { sessions: string[]; attendance: Rule; day?: number; days?: number };
type Context = {
  status: string; total_days: number; certificate_days: number; days_so_far: number;
  sessions: { id: string; name: string }[];
  items: { id: string; subject: string; created_at: string; by: string | null; recipients: number; states: Record<string, number> }[];
};
type Preview = { count: number; sample: string | null; skipped: { id: string; participant_code: string; name: string; reason: string }[] };
type ScheduleDay = { day_no: number; timezone: string; opens_local: string | null; closes_local: string | null };
type Sample = {
  name: string; participant_code: string; sessions: string[]; attendance: AttendanceSummary;
  event: { name: string; venue: string | null; start_date: string | null; end_date: string | null };
};

/** "YYYY-MM-DDTHH:MM" for now in the event's timezone, comparable with attendance_schedule's local times. */
function localNow(timezone: string) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date()).replace(" ", "T");
}

/** The email as the participant sees it: subject, their text with details filled in, and the fixed footer. */
function EmailPreview({ sample, subject, body }: { sample: Sample; subject: string; body: string }) {
  const data = {
    name: sample.name, participantCode: sample.participant_code, sessions: sample.sessions, extra: {},
    eventName: sample.event.name, venue: sample.event.venue, startDate: sample.event.start_date,
    endDate: sample.event.end_date, dailyTime: null, attendance: sample.attendance,
  };
  const paragraphs = renderAnnouncement(body, data).split(/\n{2,}/);
  return (
    <div className="email-template__preview announcement__email">
      <p className="announcement__email-meta">
        <span>{messages.previewTo(sample.name)}</span>
        <strong>{renderAnnouncement(subject, data) || messages.noSubject}</strong>
      </p>
      {paragraphs.map((paragraph, index) => <p key={index} className="email-template__text">{paragraph}</p>)}
      <p className="announcement__email-footer">{announcementFooter(window.location.origin)}</p>
    </div>
  );
}

export function Announcement({ eventId, starter, projectUrl, headers }: {
  eventId: string; starter?: "lowAttendance"; projectUrl: string; headers: HeadersInit;
}) {
  const [context, setContext] = useState<Context>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [audience, setAudience] = useState<Audience>({ sessions: [], attendance: "any" });
  const [preview, setPreview] = useState<Preview>();
  const [sample, setSample] = useState<Sample>();
  const [showPreview, setShowPreview] = useState(false);
  const [previewNote, setPreviewNote] = useState("");
  const [schedule, setSchedule] = useState<ScheduleDay[]>([]);
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  const load = useCallback(async () => {
    try {
      setContext(await eventRequest<Context>(projectUrl, headers, "rpc/admin_announcements", { p_event_id: eventId }));
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, [eventId, headers, projectUrl]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    void eventRequest<ScheduleDay[]>(projectUrl, headers, "rpc/attendance_schedule", { p_event_id: eventId })
      .then(setSchedule).catch(() => setSchedule([]));
  }, [eventId, headers, projectUrl]);
  // Opened from Certificates → "Remind": prefill the low-attendance message and filter once.
  const prefilled = useRef(false);
  useEffect(() => {
    if (!starter || !context || prefilled.current) return;
    prefilled.current = true;
    setSubject(messages.starters[starter].subject);
    setBody(messages.starters[starter].body);
    setAudience({ sessions: [], attendance: "fewer_than", days: context.certificate_days });
  }, [context, starter]);

  if (loadFailed) return <p role="alert">{messages.loadError}</p>;
  if (!context) return <p role="status">{messages.loading}</p>;
  const canSend = context.status === "open" || context.status === "closed";
  const daysOpen = Math.max(context.days_so_far, 1);
  const unknown = unknownTokens(`${subject}\n${body}`, [], ANNOUNCEMENT_TOKENS);
  // A day counts as held from the moment its window opens, so anyone not scanned yet today reads "Absent".
  const openDay = schedule.find((day) => day.opens_local && day.closes_local
    && day.opens_local <= localNow(day.timezone) && localNow(day.timezone) < day.closes_local);
  const usesAttendance = /\{\{\s*(days_attended|days_so_far|attendance_percent|attendance_days)\s*\}\}/.test(`${subject}\n${body}`)
    || audience.attendance !== "any";

  function change(next: Partial<Audience>) {
    setAudience((current) => ({ ...current, ...next }));
    setPreview(undefined);
    setNotice("");
    setShowPreview(false);
  }

  // Loads one person who matches the filters; the preview then follows the text as it is typed.
  async function openPreview() {
    setPreviewNote("");
    try {
      const result = await eventRequest<Preview>(projectUrl, headers, "rpc/admin_announcement_preview",
        { p_event_id: eventId, p_audience: payload() });
      if (!result.sample) {
        setPreviewNote(messages.nobody);
        return;
      }
      setSample(await eventRequest<Sample>(projectUrl, headers, "rpc/admin_announcement_sample", { p_participant_id: result.sample }));
      setShowPreview(true);
    } catch {
      setPreviewNote(messages.previewError);
    }
  }

  function applyStarter(kind: keyof typeof messages.starters) {
    setSubject(messages.starters[kind].subject);
    setBody(messages.starters[kind].body);
    if (kind === "attendance") change({ attendance: "any" });
    if (kind === "lowAttendance") change({ attendance: "fewer_than", days: context!.certificate_days });
    setPreview(undefined);
  }

  function insertToken(token: string) {
    const field = bodyRef.current;
    const text = `{{${token}}}`;
    if (!field) return setBody((current) => current + text);
    const start = field.selectionStart ?? body.length, end = field.selectionEnd ?? body.length;
    setBody(body.slice(0, start) + text + body.slice(end));
    requestAnimationFrame(() => { field.focus(); field.setSelectionRange(start + text.length, start + text.length); });
    setPreview(undefined);
  }

  function payload(): Audience {
    const { sessions, attendance } = audience;
    if (attendance === "present_on" || attendance === "absent_on") return { sessions, attendance, day: audience.day ?? daysOpen };
    if (attendance === "at_least" || attendance === "fewer_than") return { sessions, attendance, days: audience.days ?? context!.certificate_days };
    return { sessions, attendance };
  }

  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || unknown.length) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await eventRequest<Preview>(projectUrl, headers, "rpc/admin_announcement_preview",
        { p_event_id: eventId, p_audience: payload() });
      setPreview(result);
      setSample(result.sample ? await eventRequest<Sample>(projectUrl, headers, "rpc/admin_announcement_sample",
        { p_participant_id: result.sample }) : undefined);
      if (!result.count) setNotice(messages.nobody);
    } catch {
      setError(messages.error);
    } finally {
      setBusy(false);
    }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await eventRequest<{ queued: number }>(projectUrl, headers, "rpc/admin_send_announcement", {
        p_event_id: eventId, p_subject: subject, p_body: body, p_audience: payload(), p_confirm_count: preview.count,
      });
      setNotice(messages.queued(result.queued));
      setPreview(undefined);
      setSubject("");
      setBody("");
      await load();
      setRunning(true);
      await runEmailWorker(projectUrl, headers, () => void load()).catch(() => setError(copy.sendQr.workerError));
      setRunning(false);
      await load();
    } catch (failure) {
      setError(failure instanceof ApiError && failure.message === "PT409" ? messages.stale : messages.error);
      setPreview(undefined);
    } finally {
      setBusy(false);
    }
  }

  const when = (iso: string) => new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

  return (
    <section className="announcement" aria-labelledby="announcement-heading">
      <h4 id="announcement-heading" className="visually-hidden">{messages.title}</h4>
      <p>{messages.intro}</p>
      {!canSend && <p role="status">{messages.notOpen}</p>}

      {canSend && (
        <form className="announcement__compose" onSubmit={review}>
          <div className="profile-card">
            <h4>{messages.writeTitle}</h4>
            <div className="announcement__starters">
              <span>{messages.startWith}</span>
              {(Object.keys(messages.starters) as (keyof typeof messages.starters)[]).map((kind) => (
                <button key={kind} type="button" className="session-chip announcement__starter" disabled={busy || !!preview}
                  onClick={() => applyStarter(kind)}>{messages.starters[kind].label}</button>
              ))}
            </div>
            <label>{messages.subject}
              <input value={subject} maxLength={200} required disabled={busy || !!preview}
                onChange={(event) => { setSubject(event.target.value); setPreview(undefined); }} />
            </label>
            <label>{messages.body}
              <textarea ref={bodyRef} value={body} rows={9} maxLength={10000} required disabled={busy || !!preview}
                onChange={(event) => { setBody(event.target.value); setPreview(undefined); }} />
            </label>
            <div className="announcement__tokens">
              <span>{messages.tokens}</span>
              {ANNOUNCEMENT_TOKENS.map((token) => (
                <button key={token} type="button" className="session-chip mono" title={messages.tokenHelp[token]}
                  disabled={busy || !!preview} onClick={() => insertToken(token)}>{`{{${token}}}`}</button>
              ))}
            </div>
            {!!unknown.length && <p role="alert">{copy.emailTemplate.unknown(unknown)}</p>}
            <small className="participant-profile__muted">{messages.footerNote}</small>
            <div className="announcement__preview">
              {showPreview && sample ? (
                <>
                  <div className="announcement__preview-head">
                    <strong>{messages.previewTitle}</strong>
                    <button type="button" className="participants__link" onClick={() => void openPreview()}>{messages.previewRefresh}</button>
                    <button type="button" className="participants__link" onClick={() => setShowPreview(false)}>{messages.previewHide}</button>
                  </div>
                  <p className="participant-profile__muted">{messages.previewNote}</p>
                  <EmailPreview sample={sample} subject={subject} body={body} />
                </>
              ) : (
                <button type="button" className="mfa__secondary" disabled={busy || !body.trim() || !!unknown.length}
                  onClick={() => void openPreview()}>{messages.previewButton}</button>
              )}
              {previewNote && <p role="status">{previewNote}</p>}
            </div>
          </div>

          <fieldset className="profile-card announcement__audience" disabled={busy || !!preview}>
            <legend><h4>{messages.audienceTitle}</h4></legend>
            <p className="participant-profile__muted">{messages.audienceNote}</p>
            {!!context.sessions.length && (
              <div className="announcement__group">
                <strong>{messages.sessions}</strong>
                <label className="roster-option">
                  <input type="checkbox" checked={!audience.sessions.length} onChange={() => change({ sessions: [] })} />
                  {messages.allSessions}
                </label>
                {context.sessions.map(({ id, name }) => (
                  <label key={id} className="roster-option">
                    <input type="checkbox" checked={audience.sessions.includes(id)}
                      onChange={(event) => change({ sessions: event.target.checked
                        ? [...audience.sessions, id] : audience.sessions.filter((value) => value !== id) })} />
                    {name}
                  </label>
                ))}
              </div>
            )}
            <div className="announcement__group">
              <strong>{messages.attendance}</strong>
              <span className="event-select"><select value={audience.attendance}
                onChange={(event) => change({ attendance: event.target.value as Rule })}>
                {(Object.keys(messages.rules) as Rule[]).map((rule) => <option key={rule} value={rule}>{messages.rules[rule]}</option>)}
              </select></span>
              {(audience.attendance === "present_on" || audience.attendance === "absent_on") && (
                <label>{messages.day}
                  <span className="event-select"><select value={audience.day ?? daysOpen}
                    onChange={(event) => change({ day: Number(event.target.value) })}>
                    {Array.from({ length: context.total_days }, (_, index) => index + 1).map((day) => (
                      <option key={day} value={day}>{messages.dayOption(day, day <= context.days_so_far)}</option>
                    ))}
                  </select></span>
                </label>
              )}
              {(audience.attendance === "at_least" || audience.attendance === "fewer_than") && (
                <label>{messages.days}
                  <input type="number" min={0} max={context.total_days} value={audience.days ?? context.certificate_days}
                    onChange={(event) => change({ days: Math.max(0, Number(event.target.value) || 0) })} />
                  <small className="participant-profile__muted">{messages.certificateHint(context.certificate_days, context.total_days)}</small>
                </label>
              )}
            </div>
          </fieldset>

          {openDay && usesAttendance && (
            <p className="announcement__warning" role="note">
              {messages.dayOpen(openDay.day_no, openDay.closes_local!.slice(11), openDay.closes_local!.slice(0, 10) !== localNow(openDay.timezone).slice(0, 10))}
            </p>
          )}
          {!preview && (
            <div className="invite__form">
              <button type="submit" disabled={busy || !subject.trim() || !body.trim() || !!unknown.length}>
                {busy ? messages.checking : messages.review}</button>
            </div>
          )}
        </form>
      )}

      {preview && preview.count > 0 && (
        <form className="invite__form event-create profile-card announcement__confirm" onSubmit={send}>
          <h4>{messages.confirmTitle(preview.count)}</h4>
          {!!preview.skipped.length && (
            <details>
              <summary>{messages.skipped(preview.skipped.length)}</summary>
              <ul className="send-qr__skipped">
                {preview.skipped.slice(0, 50).map((person) => (
                  <li key={person.id}><span className="mono">{person.participant_code}</span> {person.name} · {copy.sendQr.reasons[person.reason] ?? person.reason}</li>
                ))}
              </ul>
            </details>
          )}
          {sample && (
            <>
              <p className="participant-profile__muted">{messages.previewFor(sample.name)}</p>
              <EmailPreview sample={sample} subject={subject} body={body} />
            </>
          )}
          {preview.count > 50 && (
            <label>{copy.sendQr.typeCount(preview.count)}
              <input name="count" inputMode="numeric" required pattern={String(preview.count)} autoComplete="off" disabled={busy} />
            </label>
          )}
          <div className="mfa__actions">
            <button type="submit" disabled={busy}>{busy ? copy.sendQr.sending : copy.sendQr.send(preview.count)}</button>
            <button type="button" className="mfa__secondary" disabled={busy} onClick={() => setPreview(undefined)}>{messages.edit}</button>
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {running && <p role="status">{copy.sendQr.running}</p>}

      <h4>{messages.sentTitle}</h4>
      {!context.items.length ? <p>{messages.noneSent}</p> : (
        <ul className="announcement__sent">
          {context.items.map((item) => {
            const sent = (item.states.sent ?? 0) + (item.states.delivered ?? 0);
            const failed = (item.states.failed ?? 0) + (item.states.bounced ?? 0);
            const waiting = (item.states.queued ?? 0) + (item.states.sending ?? 0);
            return (
              <li key={item.id}>
                <strong>{item.subject}</strong>
                <span className="participant-profile__muted">{when(item.created_at)} · {copy.profile.by(item.by)}</span>
                <span>{messages.progress(sent, item.recipients, waiting, failed)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
