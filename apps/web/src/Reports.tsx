import { useState } from "react";
import { copy } from "./copy";
import { fetchGrid } from "./AttendanceGrid";
import { formatIn } from "./Dashboard";
import { eventRequest } from "./eventApi";
import { download, fetchAll, reportFilename, toCsv, toXlsx, type Cell, type Table } from "./reports";

const messages = copy.reports;
const columns = messages.columns;

type Row = Record<string, Cell> & { extra?: { label: string; value: string | null }[] };
type ReportKind = "participants" | "attendance_matrix" | "attendance_log" | "email_log";

export function Reports({ eventId, eventSlug, timezone, projectUrl, headers }: {
  eventId: string; eventSlug: string; timezone: string; projectUrl: string; headers: HeadersInit;
}) {
  const [busy, setBusy] = useState<string>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState(false);

  const page = (rpc: string) => (offset: number, limit: number) =>
    eventRequest<Row[]>(projectUrl, headers, `rpc/${rpc}`, { p_event_id: eventId, p_offset: offset, p_limit: limit });

  async function build(kind: ReportKind): Promise<Table> {
    if (kind === "participants") {
      const rows = await fetchAll(page("report_participants"));
      const extras = rows[0]?.extra?.map((item) => item.label) ?? [];
      return {
        headers: [columns.code, columns.name, columns.certificateName, columns.email, columns.roll, columns.branch,
          columns.contact, columns.whatsapp, columns.sessions, columns.status, columns.qr, columns.emailStatus,
          columns.emailBad, columns.registeredAt, ...extras],
        rows: rows.map((row) => [row.participant_code, row.name, row.certificate_name, row.email, row.roll_no, row.branch,
          row.contact_number, row.whatsapp_number, row.sessions, row.status, row.qr, row.email_status, row.email_bad,
          row.registered_at, ...(row.extra ?? []).map((item) => item.value)]),
      };
    }
    if (kind === "attendance_matrix") {
      const rows = await fetchGrid(projectUrl, headers, eventId);
      const days = rows[0]?.days ?? [];
      const stamp = (iso: string) => formatIn(timezone, iso, {
        year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
      });
      return {
        headers: [columns.code, columns.name, columns.roll, columns.branch, columns.sessions,
          ...days.map((day) => columns.day(day.day_no)), columns.daysAttended, columns.pctElapsed, columns.pctTotal],
        rows: rows.map((row) => [row.participant_code, row.name, row.roll_no, row.branch, row.sessions,
          ...row.days.map((day) => day.at ? stamp(day.at) : day.opened ? copy.grid.absentMark : ""),
          row.days_attended, row.pct_elapsed, row.pct_total]),
      };
    }
    if (kind === "attendance_log") {
      const rows = await fetchAll(page("report_attendance_long"));
      return {
        headers: [columns.code, columns.name, columns.dayNo, columns.checkedInAt, columns.method, columns.scannedBy,
          columns.note, columns.voided, columns.voidedAt, columns.voidedBy, columns.voidReason],
        rows: rows.map((row) => [row.participant_code, row.name, row.day_no, row.checked_in_at, row.method, row.scanned_by,
          row.note, row.voided, row.voided_at, row.voided_by, row.void_reason]),
      };
    }
    const rows = await fetchAll(page("report_email_log"));
    return {
      headers: [columns.queuedAt, columns.code, columns.name, columns.toEmail, columns.kind, columns.state, columns.attempts,
        columns.resend, columns.sentAt, columns.deliveredAt, columns.bounceType, columns.lastError],
      rows: rows.map((row) => [row.queued_at, row.participant_code, row.name, row.to_email, row.kind, row.state, row.attempts,
        row.is_resend, row.sent_at, row.delivered_at, row.bounce_type, row.last_error]),
    };
  }

  async function run(kind: ReportKind, format: "csv" | "xlsx") {
    if (busy) return;
    setBusy(`${kind}:${format}`);
    setNotice("");
    setError(false);
    try {
      const table = await build(kind);
      const name = reportFilename(eventSlug, kind, format);
      if (format === "csv") download(name, toCsv(table), "text/csv;charset=utf-8");
      else download(name, toXlsx(table, kind), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      setNotice(messages.done(table.rows.length));
    } catch {
      setError(true);
    } finally {
      setBusy(undefined);
    }
  }

  const reports: [ReportKind, string, string][] = [
    ["participants", messages.participants, messages.participantsNote],
    ["attendance_matrix", messages.matrix, messages.matrixNote],
    ["attendance_log", messages.long, messages.longNote],
    ["email_log", messages.emailLog, messages.emailLogNote],
  ];
  return (
    <section className="reports">
      <p>{messages.note}</p>
      <ul className="reports__list">
        {reports.map(([kind, title, note]) => (
          <li key={kind}>
            <div><strong>{title}</strong><small>{note}</small></div>
            <div className="invite__form mfa__actions">
              {(["csv", "xlsx"] as const).map((format) => (
                <button key={format} type="button" className="mfa__secondary" disabled={!!busy} onClick={() => void run(kind, format)}>
                  {busy === `${kind}:${format}` ? messages.working : format === "csv" ? messages.csv : messages.xlsx}
                </button>
              ))}
            </div>
          </li>
        ))}
      </ul>
      {error && <p role="alert">{messages.error}</p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
