import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { copy } from "./copy";
import { EmailTemplate } from "./EmailTemplate";
import { ApiError, eventRequest } from "./eventApi";

const messages = copy.sendQr;
type Mode = "no_qr" | "failed" | "session" | "everyone";
type Counts = {
  no_qr: number; failed: number; everyone: number; sessions: { id: string; name: string; count: number }[];
  queue: Record<string, number>; sandbox: boolean; event_status: string;
};
type Preview = { count: number; resends: number; skipped: { id: string; participant_code: string; name: string; email: string; reason: string }[] };
const STATE_ORDER = ["queued", "sending", "sent", "delivered", "failed", "bounced", "complained", "cancelled"];

/** Run the email worker until it finds nothing due. Exported for the profile and add flows. */
export async function runEmailWorker(projectUrl: string, headers: HeadersInit, onBatch?: () => void, signal?: AbortSignal) {
  for (let round = 0; round < 200 && !signal?.aborted; round++) {
    const response = await fetch(new URL("/functions/v1/email-worker", projectUrl), {
      method: "POST", headers, body: "{}", cache: "no-store", signal,
    });
    const result: { claimed?: number; error?: string } = await response.json().catch(() => ({}));
    if (!response.ok) throw new ApiError(result.error ?? `worker_${response.status}`);
    onBatch?.();
    if (!result.claimed) return;
  }
}

export function SendQr({ eventId, event, projectUrl, headers }: {
  eventId: string;
  event: { name: string; start_date?: string | null; end_date?: string | null };
  projectUrl: string;
  headers: HeadersInit;
}) {
  const [counts, setCounts] = useState<Counts>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [mode, setMode] = useState<Mode | "">("no_qr");
  const [sessionId, setSessionId] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const abort = useRef<AbortController>(undefined);

  const load = useCallback(async () => {
    try {
      setCounts(await eventRequest<Counts>(projectUrl, headers, "rpc/admin_qr_send_counts", { p_event_id: eventId }));
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, [eventId, headers, projectUrl]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => () => abort.current?.abort(), []);
  // Start on a group that has someone in it: new people first, then failed emails.
  const chosen = useRef(false);
  useEffect(() => {
    if (!counts || chosen.current) return;
    chosen.current = true;
    if (!counts.no_qr && counts.failed) setMode("failed");
    else if (!counts.no_qr) setMode("");
  }, [counts]);

  const run = useCallback(async () => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setRunning(true);
    setError("");
    try {
      await runEmailWorker(projectUrl, headers, () => void load(), controller.signal);
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(failure instanceof ApiError && failure.message === "email_not_configured" ? messages.workerUnconfigured : messages.workerError);
      }
    } finally {
      if (!controller.signal.aborted) { setRunning(false); void load(); }
    }
  }, [headers, load, projectUrl]);

  async function review() {
    if (!mode) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await eventRequest<Preview>(projectUrl, headers, "rpc/admin_qr_send_preview", {
        p_event_id: eventId, p_mode: mode, p_session_id: mode === "session" ? sessionId : null,
      });
      if (!result.count) setNotice(messages.nothing);
      setPreview(result);
    } catch {
      setError(messages.error);
    } finally {
      setBusy(false);
    }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview || busy || !mode) return;
    setBusy(true);
    setError("");
    try {
      const result = await eventRequest<{ queued: number }>(projectUrl, headers, "rpc/admin_send_qr", {
        p_event_id: eventId, p_mode: mode, p_confirm_count: preview.count, p_session_id: mode === "session" ? sessionId : null,
      });
      setNotice(messages.queued(result.queued));
      setPreview(undefined);
      await load();
      void run();
    } catch (failure) {
      setError(failure instanceof ApiError && failure.message === "PT409" ? messages.stale : messages.error);
      setPreview(undefined);
      void load();
    } finally {
      setBusy(false);
    }
  }

  if (loadFailed) return <p role="alert">{messages.loadError}</p>;
  if (!counts) return <p role="status">{messages.loading}</p>;
  const open = counts.event_status === "open";
  const modeCount = (candidate: Mode | "") => !candidate ? 0 : candidate === "session"
    ? counts.sessions.find(({ id }) => id === sessionId)?.count ?? 0 : counts[candidate];
  const total = Object.values(counts.queue).reduce((sum, value) => sum + value, 0);
  const pending = (counts.queue.queued ?? 0) + (counts.queue.sending ?? 0);
  const sent = (counts.queue.sent ?? 0) + (counts.queue.delivered ?? 0);
  const problems = (counts.queue.failed ?? 0) + (counts.queue.bounced ?? 0) + (counts.queue.complained ?? 0);
  const allClear = !counts.no_qr && !counts.failed;
  const modes = (Object.keys(messages.modes) as Mode[]).filter((candidate) => candidate !== "session" || counts.sessions.length);
  const reviewable = !!modeCount(mode) && (mode !== "session" || !!sessionId);

  return (
    <section className="participants send-qr" aria-labelledby="send-qr-heading">
      <h4 id="send-qr-heading" className="visually-hidden">{messages.title}</h4>
      {counts.sandbox && <p className="send-qr__banner" role="note">{messages.sandbox}</p>}
      <p>{messages.intro}</p>

      {!!total && (
        <div className="profile-card send-qr__summary">
          <dl className="figures">
            <div><dt>{messages.figures.sent}</dt><dd>{sent}</dd></div>
            <div><dt>{messages.figures.waiting}</dt><dd>{pending}</dd></div>
            <div><dt>{messages.figures.problems}</dt><dd className={problems ? "figures__warn" : undefined}>{problems}</dd></div>
            <div><dt>{messages.figures.noQr}</dt><dd className={counts.no_qr ? "figures__warn" : undefined}>{counts.no_qr}</dd></div>
          </dl>
          {!!pending && (
            <>
              <progress className="send-qr__progress" max={total} value={total - pending}
                aria-label={messages.progress(total - pending, total)} />
              <p aria-live="polite">{messages.progress(total - pending, total)}</p>
            </>
          )}
          {running ? <p role="status">{messages.running}</p> : !!pending && (
            <div className="invite__form"><button type="button" className="mfa__secondary" onClick={() => void run()}>{messages.run}</button></div>
          )}
          <details className="send-qr__breakdown">
            <summary>{messages.breakdown}</summary>
            <dl className="participant-profile__details send-qr__states">
              {STATE_ORDER.filter((state) => counts.queue[state]).map((state) => (
                <div key={state}><dt>{messages.states[state]}</dt><dd>{counts.queue[state]}</dd></div>
              ))}
            </dl>
          </details>
        </div>
      )}

      {/* Always visible: admins read the text before choosing who gets it. */}
      <div className="send-qr__template">
        <EmailTemplate eventId={eventId} event={event} editable={counts.event_status === "draft" || open} projectUrl={projectUrl} headers={headers} />
      </div>

      {!open ? <p role="status">{messages.notOpen}</p> : (
        <>
          {allClear && <p className="send-qr__clear" role="status">{messages.allClear}</p>}
          <h4>{messages.chooseTitle}</h4>
          <fieldset className="send-qr__modes" disabled={busy || !!preview}>
            <legend className="visually-hidden">{messages.chooseTitle}</legend>
            {modes.map((candidate) => {
              const count = candidate === "session" ? undefined : counts[candidate];
              const empty = count === 0;
              return (
                <label key={candidate} className={`send-qr__mode${mode === candidate ? " is-selected" : ""}${empty ? " is-empty" : ""}${candidate === "everyone" ? " is-risky" : ""}`}>
                  <input type="radio" name="mode" checked={mode === candidate} disabled={empty}
                    onChange={() => { setMode(candidate); setNotice(""); setError(""); }} />
                  <span className="send-qr__mode-text">
                    <strong>{messages.modes[candidate]}</strong>
                    <small>{empty ? messages.nobody : messages.modeNotes[candidate]}</small>
                  </span>
                  {count !== undefined && <span className="send-qr__count mono">{count}</span>}
                </label>
              );
            })}
            {mode === "session" && (
              <label className="send-qr__session">{messages.session}
                <span className="event-select"><select value={sessionId} onChange={(event) => setSessionId(event.target.value)}>
                  <option value="" disabled>{messages.chooseSession}</option>
                  {counts.sessions.map(({ id, name, count }) => <option key={id} value={id}>{name} · {messages.count(count)}</option>)}
                </select></span>
              </label>
            )}
            {!preview && (
              <div className="invite__form">
                <button type="button" onClick={() => void review()} disabled={!reviewable}>
                  {busy ? messages.reviewing : reviewable ? messages.reviewCount(modeCount(mode)) : messages.review}
                </button>
              </div>
            )}
          </fieldset>
        </>
      )}

      {preview && preview.count > 0 && (
        <form className="invite__form event-create send-qr__confirm" onSubmit={send}>
          <h4>{messages.confirmTitle(preview.count)}</h4>
          <p>{messages.confirmNotes(preview.resends)}</p>
          {!!preview.skipped.length && (
            <>
              <p>{messages.skipped(preview.skipped.length)}</p>
              <ul className="send-qr__skipped">
                {preview.skipped.slice(0, 20).map((person) => (
                  <li key={person.id}><span className="mono">{person.participant_code}</span> {person.name} · {messages.reasons[person.reason] ?? person.reason}</li>
                ))}
                {preview.skipped.length > 20 && <li>…</li>}
              </ul>
            </>
          )}
          {preview.count > 50 && (
            <label>{messages.typeCount(preview.count)}
              <input name="count" inputMode="numeric" required pattern={String(preview.count)} autoComplete="off" disabled={busy} />
            </label>
          )}
          <div className="mfa__actions">
            <button type="submit" disabled={busy}>{busy ? messages.sending : messages.send(preview.count)}</button>
            <button type="button" className="mfa__secondary" disabled={busy} onClick={() => setPreview(undefined)}>{messages.cancel}</button>
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!total && <p>{messages.emptyQueue}</p>}

    </section>
  );
}
