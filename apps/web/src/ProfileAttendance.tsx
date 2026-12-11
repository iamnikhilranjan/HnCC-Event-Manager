import { useCallback, useEffect, useState, type FormEvent } from "react";
import { copy } from "./copy";
import { ApiError, eventRequest } from "./eventApi";

const messages = copy.attendance;
type Day = {
  day_no: number; started: boolean;
  records: { id: string; checked_in_at: string; method: string; by: string; note: string | null;
    voided_at: string | null; void_reason: string | null; voided_by: string | null }[];
};
type Pending = { kind: "mark"; day: number } | { kind: "void"; id: string; day: number };

export function ProfileAttendance({ participantId, approved, editable, timezone, projectUrl, headers }: {
  participantId: string; approved: boolean; editable: boolean; timezone: string;
  projectUrl: string; headers: HeadersInit;
}) {
  const [days, setDays] = useState<Day[]>();
  const [pending, setPending] = useState<Pending>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const when = (value: string) => new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(new Date(value));

  const load = useCallback(async () => {
    setDays(await eventRequest<Day[]>(projectUrl, headers, "rpc/admin_participant_attendance", { p_participant_id: participantId }));
  }, [headers, participantId, projectUrl]);
  useEffect(() => { void load().catch(() => setError(messages.error)); }, [load]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pending || busy) return;
    const text = String(new FormData(event.currentTarget).get("text") ?? "").trim();
    setBusy(true);
    setError("");
    try {
      if (pending.kind === "mark") {
        const result = await eventRequest<{ result: string }>(projectUrl, headers, "rpc/admin_manual_mark", {
          p_participant_id: participantId, p_day_no: pending.day, p_note: text,
        });
        setNotice(result.result === "checked_in" ? messages.marked : messages.alreadyMarked);
      } else {
        await eventRequest(projectUrl, headers, "rpc/admin_void_attendance", { p_attendance_id: pending.id, p_reason: text });
        setNotice(messages.voidedDone);
      }
      setPending(undefined);
      await load();
    } catch (failure) {
      setError(failure instanceof ApiError && failure.message === "PT409" ? messages.locked : messages.error);
    } finally {
      setBusy(false);
    }
  }

  if (!days) return error ? <p role="alert">{error}</p> : null;
  return (
    <section className="participant-profile__attendance" aria-labelledby="attendance-heading">
      <h4 id="attendance-heading">{messages.title}</h4>
      {!!days.length && (() => {
        // Plan §6.4: days attended out of days opened so far, and out of all days; both shown.
        const attended = days.filter((day) => day.records.some((record) => !record.voided_at)).length;
        const elapsed = days.filter((day) => day.started).length;
        return (
          <>
            <p className="participant-profile__totals">{messages.totals(attended, elapsed, days.length)}</p>
            <meter className="participant-profile__meter" min={0} max={days.length} value={attended}
              aria-label={messages.totals(attended, elapsed, days.length)} />
          </>
        );
      })()}
      {!days.length ? <p>{messages.none}</p> : (
        <ul className="participant-profile__days">
          {days.map((day) => {
            const live = day.records.find((record) => !record.voided_at);
            return (
              <li key={day.day_no} className="attendance-day">
                <strong>{messages.day(day.day_no)}</strong>
                <span className={`attendance-pill ${live ? "is-present" : day.started ? "is-absent" : "is-future"}`}>
                  {live ? messages.present : day.started ? messages.absent : messages.notStarted}
                </span>
                {day.records.map((record) => (
                  <div key={record.id} className={record.voided_at ? "attendance__voided" : undefined}>
                    <small>{messages.by(when(record.checked_in_at), messages.via[record.method] ?? record.method, record.by)}
                      {record.note && ` · ${record.note}`}</small>
                    {record.voided_at && <><br /><small>{messages.voided(record.voided_by, record.void_reason ?? "")}</small></>}
                    {editable && !record.voided_at && (
                      <button type="button" className="participants__link" disabled={busy}
                        onClick={() => { setPending({ kind: "void", id: record.id, day: day.day_no }); setNotice(""); }}>{messages.void}</button>
                    )}
                  </div>
                ))}
                {editable && approved && day.started && !live && (
                  <button type="button" className="participants__link" disabled={busy}
                    onClick={() => { setPending({ kind: "mark", day: day.day_no }); setNotice(""); }}>{messages.mark}</button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {pending && (
        <form className="invite__form event-create" onSubmit={save}>
          <h4>{pending.kind === "mark" ? `${messages.mark} · ${messages.day(pending.day)}` : `${messages.void} · ${messages.day(pending.day)}`}</h4>
          <label>{pending.kind === "mark" ? messages.markNote : messages.voidReason}
            <input name="text" required maxLength={500} disabled={busy} autoComplete="off" />
          </label>
          <div className="mfa__actions">
            <button type="submit" className={pending.kind === "void" ? "button--danger" : undefined} disabled={busy}>
              {busy ? messages.saving : pending.kind === "mark" ? messages.markSave : messages.voidSave}
            </button>
            <button type="button" className="mfa__secondary" disabled={busy} onClick={() => setPending(undefined)}>{messages.cancel}</button>
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
