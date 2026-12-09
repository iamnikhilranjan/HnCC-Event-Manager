import QrScanner from "qr-scanner";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { copy } from "./copy";
import { eventRequest } from "./eventApi";
import { Debounce, ScanIds, isFullToken, isOutdated, normaliseToken, tokenFromQr } from "./scanLogic";

const messages = copy.scanner;
const EVENT_KEY = "hncc.scanEvent";
const TIMEOUT_MS = 6000;

type ScanEvent = { id: string; name: string; slug: string; live_day: number | null };
type DayInfo = {
  event: { id: string; name: string; timezone: string };
  day_no: number | null; today_total: number | null; next_opens_at: string | null; force_open_days: number[];
};
type ScanResponse = {
  result: string; message?: string; day_no?: number; next_opens_at?: string | null; today_total?: number;
  participant?: { code: string; name: string; roll_no?: string | null; branch?: string | null; sessions?: string[];
    extra?: { label: string; value: string }[] };
  attendance?: { checked_in_at: string; by: string | null };
};
type Recent = { at: string; result: string; code: string | null; name: string | null };
/** D4: only a server answer can be green. "not_recorded" covers timeouts and network failures. */
type Verdict =
  | { kind: "answer"; response: ScanResponse }
  | { kind: "not_recorded" }
  | { kind: "not_pass" }
  | { kind: "forbidden" };

function tone(verdict: Verdict) {
  if (verdict.kind !== "answer") return "error";
  return verdict.response.result === "checked_in" ? "success"
    : verdict.response.result === "already_checked_in" ? "duplicate" : "error";
}

export function Scanner({ projectUrl, headers, eventId: fixedEventId }: {
  projectUrl: string;
  headers: HeadersInit;
  /** Admins scan for the event they have open; volunteers pick from their assigned events. */
  eventId?: string;
}) {
  const [events, setEvents] = useState<ScanEvent[]>();
  const [outdated, setOutdated] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [eventId, setEventId] = useState<string | undefined>(fixedEventId);
  const [day, setDay] = useState<DayInfo>();
  const [recent, setRecent] = useState<Recent[]>([]);
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine);
  const [camera, setCamera] = useState<"off" | "starting" | "on" | "denied" | "missing">("off");
  const [torch, setTorch] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [verdict, setVerdict] = useState<Verdict>();
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState("");

  const video = useRef<HTMLVideoElement>(null);
  const scanner = useRef<QrScanner>(undefined);
  const ids = useRef(new ScanIds());
  const debounce = useRef(new Debounce());
  const locked = useRef(false);            // true while a request or verdict is on screen
  const wakeLock = useRef<WakeLockSentinel>(undefined);

  const when = useCallback((value: string, withDate = false) => new Intl.DateTimeFormat("en-IN", {
    ...(withDate ? { dateStyle: "medium" } : {}), timeStyle: "short", timeZone: day?.event.timezone ?? "Asia/Kolkata",
  }).format(new Date(value)), [day?.event.timezone]);

  // Volunteers: events they may scan for, plus the minimum client version.
  useEffect(() => {
    if (fixedEventId) return;
    let active = true;
    eventRequest<{ min_client_version: string | null; events: ScanEvent[] }>(projectUrl, headers, "rpc/my_events", {})
      .then((result) => {
        if (!active) return;
        setOutdated(isOutdated(__APP_VERSION__, result.min_client_version));
        setEvents(result.events);
        const remembered = localStorage.getItem(EVENT_KEY);
        const choice = result.events.find(({ id }) => id === remembered) ?? (result.events.length === 1 ? result.events[0] : undefined);
        setEventId(choice?.id);
      })
      .catch(() => { if (active) setLoadFailed(true); });
    return () => { active = false; };
  }, [fixedEventId, headers, projectUrl]);

  const refresh = useCallback(async () => {
    if (!eventId) return;
    const [info, scans] = await Promise.all([
      eventRequest<DayInfo>(projectUrl, headers, "rpc/current_day_info", { p_event_id: eventId }),
      eventRequest<Recent[]>(projectUrl, headers, "rpc/my_recent_scans", { p_event_id: eventId, p_limit: 20 }),
    ]);
    setDay(info);
    setRecent(scans);
  }, [eventId, headers, projectUrl]);

  useEffect(() => {
    if (!eventId) return;
    void refresh().catch(() => undefined);
    const timer = window.setInterval(() => void refresh().catch(() => undefined), 30_000);
    return () => window.clearInterval(timer);
  }, [eventId, refresh]);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);

  const submit = useCallback(async (token: string, method: "qr" | "typed"): Promise<Verdict | undefined> => {
    if (!eventId || locked.current) return undefined;
    locked.current = true;
    setBusy(true);
    const clientScanId = ids.current.idFor(token);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), TIMEOUT_MS);
    let next: Verdict;
    try {
      const response = await fetch(new URL("/rest/v1/rpc/scan_check_in", projectUrl), {
        method: "POST", headers, cache: "no-store", signal: controller.signal,
        body: JSON.stringify({ p_token: token, p_client_scan_id: clientScanId, p_event_id: eventId, p_method: method }),
      });
      if (response.ok) {
        const body = await response.json() as ScanResponse;
        ids.current.settled(clientScanId);
        next = { kind: "answer", response: body };
      } else {
        const failure: { code?: string } = await response.json().catch(() => ({}));
        if (failure.code === "42501") ids.current.settled(clientScanId);
        // A failed transaction wrote nothing, so "Not recorded" is the truth for any other error.
        next = failure.code === "42501" ? { kind: "forbidden" } : { kind: "not_recorded" };
      }
    } catch {
      next = { kind: "not_recorded" };
    } finally {
      window.clearTimeout(timer);
    }
    setBusy(false);
    setVerdict(next);
    navigator.vibrate?.(tone(next) === "success" ? 80 : [60, 60, 60]);
    if (next.kind === "answer") void refresh().catch(() => undefined);
    if (tone(next) === "success") {
      window.setTimeout(() => {
        setVerdict((current) => current === next ? undefined : current);
        locked.current = false;
      }, 1500);
    }
    return next;
  }, [eventId, headers, projectUrl, refresh]);

  const dismiss = useCallback(() => {
    setVerdict(undefined);
    locked.current = false;
  }, []);

  const onDecode = useCallback((text: string) => {
    if (locked.current || !navigator.onLine) return;
    const token = tokenFromQr(text, window.location.origin);
    if (!token) {
      if (!debounce.current.accept(`raw:${text}`)) return;
      locked.current = true;
      setVerdict({ kind: "not_pass" });
      return;
    }
    if (!debounce.current.accept(token)) return;
    void submit(token, "qr");
  }, [submit]);

  async function startCamera() {
    if (!video.current) return;
    setCamera("starting");
    if (!await QrScanner.hasCamera()) {
      setCamera("missing");
      return;
    }
    const instance = new QrScanner(video.current, (result) => onDecode(result.data), {
      preferredCamera: "environment", maxScansPerSecond: 10, highlightScanRegion: true, highlightCodeOutline: true,
      returnDetailedScanResult: true,
    });
    try {
      await instance.start();
      scanner.current = instance;
      setCamera("on");
      setTorch(await instance.hasFlash() ? false : undefined);
      wakeLock.current = await navigator.wakeLock?.request("screen").catch(() => undefined);
    } catch {
      instance.destroy();
      setCamera("denied");
    }
  }

  const stopCamera = useCallback(() => {
    scanner.current?.destroy();
    scanner.current = undefined;
    void wakeLock.current?.release().catch(() => undefined);
    wakeLock.current = undefined;
    setCamera("off");
    setTorch(undefined);
  }, []);

  useEffect(() => stopCamera, [stopCamera, eventId]);
  // The wake lock is dropped when the tab is hidden; take it again on return.
  useEffect(() => {
    const restore = () => {
      if (document.visibilityState === "visible" && scanner.current && (!wakeLock.current || wakeLock.current.released)) {
        void navigator.wakeLock?.request("screen").then((lock) => { wakeLock.current = lock; }).catch(() => undefined);
      }
    };
    document.addEventListener("visibilitychange", restore);
    return () => document.removeEventListener("visibilitychange", restore);
  }, []);

  function typedSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isFullToken(typed)) {
      setTypedError(messages.typedInvalid);
      return;
    }
    setTypedError("");
    void submit(normaliseToken(typed), "typed").then((result) => { if (result?.kind === "answer") setTyped(""); });
  }

  if (loadFailed) return <p role="alert">{messages.loadError}</p>;
  if (!fixedEventId && !events) return <p role="status">{messages.loading}</p>;
  if (outdated) {
    return (
      <div className="scanner__blocked" role="alert">
        <p>{messages.updateRequired}</p>
        <button type="button" onClick={() => window.location.reload()}>{messages.reload}</button>
      </div>
    );
  }
  if (!fixedEventId && events && !events.length) return <p>{messages.noEvents}</p>;
  if (!eventId) {
    return (
      <fieldset className="invite__form scanner__events">
        <legend>{messages.chooseEvent}</legend>
        {events?.map((item) => (
          <button key={item.id} type="button" onClick={() => { localStorage.setItem(EVENT_KEY, item.id); setEventId(item.id); }}>
            {item.name}
          </button>
        ))}
      </fieldset>
    );
  }

  const answer = verdict?.kind === "answer" ? verdict.response : undefined;
  return (
    <section className="scanner" aria-labelledby="scanner-heading">
      <div className="scanner__bar">
        <h3 id="scanner-heading">{day?.event.name ?? messages.title}</h3>
        <span className={online ? "scanner__online" : "scanner__offline"} role="status">
          {online ? messages.online : messages.offline}
        </span>
      </div>
      {!fixedEventId && events && events.length > 1 && (
        <button type="button" className="participants__link" onClick={() => { stopCamera(); localStorage.removeItem(EVENT_KEY); setEventId(undefined); }}>
          {messages.changeEvent}
        </button>
      )}
      {day && (
        day.day_no ? <p className="scanner__day">{messages.day(day.day_no, day.today_total ?? 0)}</p>
          : <p className="scanner__day">{messages.closed} {day.next_opens_at && messages.opensAt(when(day.next_opens_at, true))}</p>
      )}
      {!!day?.force_open_days.length && <p className="send-qr__banner">{messages.forceOpen(day.force_open_days.join(", "))}</p>}

      <div className={`scanner__viewport scanner__viewport--${camera}`}>
        <video ref={video} muted playsInline />
        {!online && <div className="scanner__waiting">{messages.waiting}</div>}
      </div>
      <div className="invite__form mfa__actions">
        {camera === "on" ? (
          <>
            <button type="button" className="mfa__secondary" onClick={stopCamera}>{messages.stopCamera}</button>
            {torch !== undefined && (
              <button type="button" className="mfa__secondary" aria-pressed={torch}
                onClick={() => void scanner.current?.toggleFlash().then(() => setTorch(scanner.current?.isFlashOn() ?? false))}>
                {messages.torch}
              </button>
            )}
          </>
        ) : (
          <button type="button" onClick={() => void startCamera()} disabled={camera === "starting"}>{messages.startCamera}</button>
        )}
      </div>
      {camera === "denied" && <p role="alert">{messages.cameraDenied}</p>}
      {camera === "missing" && <p role="alert">{messages.cameraMissing}</p>}

      <form className="invite__form scanner__typed" onSubmit={typedSubmit}>
        <label>{messages.typedLabel}
          <input value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" autoCapitalize="characters"
            spellCheck={false} maxLength={40} inputMode="text" aria-describedby="typed-hint" />
        </label>
        <small id="typed-hint">{messages.typedHint}</small>
        {typedError && <p role="alert">{typedError}</p>}
        <button type="submit" disabled={busy || !online || !typed.trim()}>
          {busy ? messages.checking : online ? messages.submit : messages.waiting}
        </button>
      </form>

      <h4>{messages.recent}</h4>
      {!recent.length ? <p>{messages.noRecent}</p> : (
        <ol className="scanner__recent">
          {recent.map((scan) => (
            <li key={scan.at}>
              <span className={`scanner__dot scanner__dot--${scan.result}`} aria-hidden="true" />
              <span className="mono">{when(scan.at)}</span> {messages.verdicts[scan.result] ?? scan.result}
              {scan.name && <> · {scan.name} <span className="mono">{scan.code}</span></>}
            </li>
          ))}
        </ol>
      )}

      {busy && <div className="scanner__verdict scanner__verdict--pending" role="status">{messages.checking}</div>}
      {verdict && (
        <div className={`scanner__verdict scanner__verdict--${tone(verdict)}`} role="alert" aria-live="assertive"
          onClick={tone(verdict) === "success" ? undefined : dismiss}>
          <p className="scanner__verdict-title">
            {verdict.kind === "not_recorded" ? messages.notRecorded
              : verdict.kind === "not_pass" ? messages.notPass
              : verdict.kind === "forbidden" ? messages.verdicts.forbidden
              : messages.verdicts[verdict.response.result] ?? verdict.response.result}
          </p>
          {verdict.kind === "not_recorded" && <p>{messages.notRecordedDetail}</p>}
          {verdict.kind === "forbidden" && <p>{messages.forbiddenDetail}</p>}
          {answer?.participant && (
            <div className="scanner__person">
              <p className="scanner__name">{answer.participant.name}</p>
              <p className="mono">{[answer.participant.code, answer.participant.roll_no, answer.participant.branch].filter(Boolean).join(" · ")}</p>
              {!!answer.participant.sessions?.length && <p>{answer.participant.sessions.join(", ")}</p>}
              {answer.participant.extra?.map(({ label, value }) => <p key={label}>{label}: <strong>{value}</strong></p>)}
            </div>
          )}
          {answer?.result === "already_checked_in" && answer.attendance && (
            <p>{messages.alreadyAt(when(answer.attendance.checked_in_at), answer.attendance.by ?? "")}</p>
          )}
          {answer && answer.result !== "checked_in" && answer.result !== "already_checked_in" && answer.message && <p>{answer.message}</p>}
          {answer?.result === "outside_window" && answer.next_opens_at && <p>{messages.opensAt(when(answer.next_opens_at, true))}</p>}
          {answer?.today_total !== undefined && <p>{messages.total(answer.today_total)}</p>}
          {tone(verdict) !== "success" && (
            <div className="invite__form scanner__continue">
              <button type="button" onClick={dismiss}>{messages.tapToContinue}</button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
