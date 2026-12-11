import { useCallback, useEffect, useRef, useState } from "react";
import { copy } from "./copy";
import { ApiError, eventRequest } from "./eventApi";
import { runEmailWorker } from "./SendQr";
import { Designer } from "./certificate/Designer";
import { pageSize, renderCertificate, type Flag, type Template } from "./certificate/render";
import { imageDataUrl, rasterisePdf } from "./certificate/raster";
import { downloadFile, removeFile, signedUrl, uploadFile } from "./certificate/storage";
import { unknownCertificateTokens, type CertificateData, type Layout } from "./certificate/tokens";

const messages = copy.certificates;
type Overview = {
  enabled: boolean; certificate_days: number; total_days: number; days_so_far: number; approved: number;
  eligible: number; can_still: number; cannot: number; ready: number; event_status: string; finalised_at: string | null;
  statuses: Record<string, number>; generated_bytes: number; emails: Record<string, number>;
  template: { file_path: string; mime: string; size_bytes: number; file_name: string | null; layout: Layout; updated_at: string } | null;
};
type Row = {
  participant_id: string; participant_code: string; name: string; attended: number; eligible: boolean;
  certificate: { id: string; ref_no: string; status: string; file_path: string | null; size_bytes: number | null;
    last_error: string | null; issued_at: string | null; email: string | null } | null;
};
type Preview = { name: string; image: string; flags: Flag[]; pdf: Uint8Array };
type Filter = "all" | "attention" | "issued" | "ineligible";
const PAGE = 50;

const kb = (bytes: number) => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const verifyUrl = (ref: string) => `${window.location.origin}/verify/${ref}`;
const flagText = (flag: Flag) => messages.flags[flag.reason](flag.element, flag.detail);

/** Certificates (plan §14): eligibility, template and layout, preview, finalise, generate, send, manage. */
export function Certificates({ eventId, projectUrl, headers, onRemind }: {
  eventId: string; projectUrl: string; headers: HeadersInit; onRemind: () => void;
}) {
  const [overview, setOverview] = useState<Overview>();
  const [rows, setRows] = useState<Row[]>();
  const [failed, setFailed] = useState("");
  const [template, setTemplate] = useState<Template>();
  const [background, setBackground] = useState("");
  const [aspect, setAspect] = useState(1.414);
  const [layout, setLayout] = useState<Layout>();
  const [previews, setPreviews] = useState<Preview[]>();
  const [previewed, setPreviewed] = useState("");
  const [shown, setShown] = useState(0);
  const [busy, setBusy] = useState("");
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const [confirm, setConfirm] = useState<"finalise" | "reopen" | "generate" | "send">();
  const [action, setAction] = useState<{ row: Row; kind: "redo" | "revoke" | "resend" }>();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const stop = useRef(false);

  const load = useCallback(async () => {
    try {
      const [next, list] = await Promise.all([
        eventRequest<Overview>(projectUrl, headers, "rpc/admin_certificate_overview", { p_event_id: eventId }),
        eventRequest<Row[]>(projectUrl, headers, "rpc/admin_certificate_list", { p_event_id: eventId }),
      ]);
      setOverview(next);
      setRows(list);
      return next;
    } catch (failure) {
      // PGRST202: the certificate functions are not on the server yet (migration not deployed).
      setFailed(failure instanceof ApiError && failure.message === "PGRST202" ? messages.notDeployed : messages.loadError);
    }
  }, [eventId, headers, projectUrl]);

  // Template bytes and editor background, whenever the stored template changes.
  const templatePath = overview?.template?.file_path;
  useEffect(() => {
    if (!templatePath || !overview?.template) return;
    let active = true;
    const { mime, layout: saved } = overview.template;
    (async () => {
      const bytes = await downloadFile(projectUrl, headers, templatePath);
      const size = await pageSize({ bytes, mime });
      const image = mime === "application/pdf" ? await rasterisePdf(bytes) : await imageDataUrl(bytes, mime);
      if (!active) return;
      setTemplate({ bytes, mime });
      setAspect(size.width / size.height);
      setBackground(image);
      setLayout(saved);
    })().catch(() => active && setError(messages.templateLoadError));
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templatePath]);
  useEffect(() => { void load(); return () => { stop.current = true; }; }, [load]);

  const run = useCallback(async (label: string, task: () => Promise<void>) => {
    setBusy(label);
    setError("");
    setNotice("");
    try {
      await task();
    } catch (failure) {
      setError(failure instanceof ApiError && failure.message === "PT409" ? messages.stale
        : failure instanceof ApiError && failure.message === "22023" && failure.detail ? messages.unknownToken(failure.detail)
        : failure instanceof Error && failure.message.startsWith("upload_") ? messages.uploadError : messages.error);
    } finally {
      setBusy("");
      setConfirm(undefined);
      await load();
    }
  }, [load]);

  if (failed) return <p role="alert">{failed}</p>;
  if (!overview || !rows) return <p role="status">{messages.loading}</p>;
  if (!overview.enabled) return <p>{messages.disabled}</p>;

  const finalised = !!overview.finalised_at;
  const savedLayout = JSON.stringify(overview.template?.layout ?? null);
  const dirty = !!layout && JSON.stringify(layout) !== savedLayout;
  const layoutErrors = layout?.elements.flatMap((element) => unknownCertificateTokens(element.token)) ?? [];
  const counts = overview.statuses;
  const pending = (counts.queued ?? 0) + (counts.generating ?? 0);
  const emailsWaiting = (overview.emails.queued ?? 0) + (overview.emails.sending ?? 0);

  async function upload(file: File) {
    const mime = file.type === "image/jpg" ? "image/jpeg" : file.type;
    if (!["application/pdf", "image/png", "image/jpeg"].includes(mime)) return setError(messages.wrongType);
    if (file.size > 1048576) return setError(messages.tooBig(kb(file.size)));
    const bytes = await file.arrayBuffer();
    try { await pageSize({ bytes, mime }); } catch { return setError(messages.onePage); }
    await run("upload", async () => {
      const path = `templates/${eventId}/${crypto.randomUUID()}.${mime === "application/pdf" ? "pdf" : mime === "image/png" ? "png" : "jpg"}`;
      await uploadFile(projectUrl, headers, path, bytes, mime);
      const result = await eventRequest<{ previous_path: string | null }>(projectUrl, headers, "rpc/admin_save_certificate_template", {
        p_event_id: eventId, p_file_path: path, p_mime: mime, p_size: file.size, p_file_name: file.name,
      });
      if (result.previous_path && result.previous_path !== path) void removeFile(projectUrl, headers, result.previous_path);
      setPreviews(undefined);
      setNotice(file.size > 614400 ? messages.uploadedLarge(kb(file.size)) : messages.uploaded);
    });
  }

  async function saveLayout() {
    if (!layout) return;
    await run("layout", async () => {
      await eventRequest(projectUrl, headers, "rpc/admin_save_certificate_layout", { p_event_id: eventId, p_layout: layout });
      setNotice(messages.layoutSaved);
    });
  }

  async function preview() {
    if (!template || !layout) return;
    await run("preview", async () => {
      const samples = await eventRequest<CertificateData[]>(projectUrl, headers, "rpc/admin_certificate_samples", { p_event_id: eventId });
      if (!samples.length) throw new Error("no samples");
      const results: Preview[] = [];
      for (const sample of samples) {
        const { bytes, flags } = await renderCertificate({ template, layout, data: sample, verifyUrl: verifyUrl(sample.ref_no), watermark: "PREVIEW" });
        results.push({ name: sample.name, image: await rasterisePdf(bytes), flags, pdf: bytes });
      }
      setPreviews(results);
      setShown(0);
      setPreviewed(JSON.stringify(layout));
    });
  }

  /** Render queued certificates in this tab: three at a time, upload each, record the result. */
  async function generateQueued() {
    if (!template || !overview?.template) return;
    const saved = overview.template.layout;
    stop.current = false;
    const total = pending + (overview.ready ?? 0);
    let done = 0;
    setProgress({ done, total: Math.max(total, 1) });
    const worker = async () => {
      while (!stop.current) {
        const batch = await eventRequest<(CertificateData & { id: string })[]>(projectUrl, headers, "rpc/admin_cert_claim",
          { p_event_id: eventId, p_limit: 2 });
        if (!batch.length) return;
        for (const data of batch) {
          let failure: string | null = null, path: string | null = null, size: number | null = null;
          try {
            const { bytes, flags } = await renderCertificate({ template, layout: saved, data, verifyUrl: verifyUrl(data.ref_no) });
            const blocking = flags.filter((flag) => flag.reason !== "empty");
            if (blocking.length) failure = blocking.map(flagText).join("; ");
            else {
              path = `issued/${eventId}/${data.id}.pdf`;
              await uploadFile(projectUrl, headers, path, bytes, "application/pdf");
              size = bytes.length;
            }
          } catch (problem) {
            failure = problem instanceof Error ? problem.message : "Could not render";
          }
          await eventRequest(projectUrl, headers, "rpc/admin_cert_finish",
            { p_certificate_id: data.id, p_file_path: path, p_size: size, p_error: failure });
          setProgress({ done: ++done, total: Math.max(total, done) });
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    setProgress(undefined);
  }

  async function generate() {
    await run("generate", async () => {
      if (overview!.ready) {
        await eventRequest(projectUrl, headers, "rpc/admin_cert_start_generation", { p_event_id: eventId, p_confirm_count: overview!.ready });
      }
      await generateQueued();
      setNotice(messages.generated);
    });
  }

  async function send() {
    const count = counts.generated ?? 0;
    await run("send", async () => {
      const issued = await eventRequest<number>(projectUrl, headers, "rpc/admin_cert_issue", { p_event_id: eventId, p_confirm_count: count });
      setNotice(messages.sent(issued));
      await load();
      await runEmailWorker(projectUrl, headers, () => void load()).catch(() => setError(copy.sendQr.workerError));
    });
  }

  async function open(path: string) {
    try { window.open(await signedUrl(projectUrl, headers, path), "_blank", "noopener"); } catch { setError(messages.error); }
  }

  const needle = query.trim().toLowerCase();
  const visible = rows.filter((row) => (filter === "all" ? true
    : filter === "attention" ? row.certificate?.status === "failed"
    : filter === "issued" ? row.certificate?.status === "issued" : !row.eligible)
    && (!needle || [row.name, row.participant_code, row.certificate?.ref_no ?? ""].some((value) => value.toLowerCase().includes(needle))));
  const current = previews?.[shown];

  return (
    <section className="participants certificates" aria-labelledby="certificates-heading">
      <h4 id="certificates-heading">{messages.title}</h4>
      <p>{messages.intro(overview.certificate_days, overview.total_days)}</p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}

      <section>
        <h4>{messages.eligibilityTitle}</h4>
        <p className="participant-profile__muted">{finalised
          ? messages.finalisedOn(new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(overview.finalised_at!)))
          : messages.provisional(overview.days_so_far, overview.total_days)}</p>
        <dl className="figures">
          <div><dt>{messages.eligible}</dt><dd>{overview.eligible}</dd></div>
          {!finalised && <div><dt>{messages.canStill}</dt><dd className={overview.can_still ? "figures__warn" : undefined}>{overview.can_still}</dd></div>}
          <div><dt>{finalised ? messages.notEligible : messages.cannot}</dt><dd>{finalised ? overview.approved - overview.eligible : overview.cannot}</dd></div>
          <div><dt>{messages.approved}</dt><dd>{overview.approved}</dd></div>
        </dl>
        <div className="invite__form mfa__actions">
          {!finalised && !!overview.can_still && (
            <button type="button" className="mfa__secondary" onClick={onRemind}>{messages.remind(overview.certificate_days)}</button>
          )}
          {!finalised && overview.event_status === "closed" && (
            <button type="button" disabled={!!busy} onClick={() => setConfirm("finalise")}>{messages.finalise}</button>
          )}
          {finalised && !(counts.issued) && (
            <button type="button" className="mfa__secondary" disabled={!!busy} onClick={() => setConfirm("reopen")}>{messages.reopen}</button>
          )}
        </div>
        {!finalised && overview.event_status !== "closed" && <p className="participant-profile__muted">{messages.finaliseLater}</p>}
        {confirm === "finalise" && (
          <div className="invite__form event-create">
            <p>{messages.finaliseNote(overview.eligible)}</p>
            <div className="mfa__actions">
              <button type="button" disabled={!!busy} onClick={() => void run("finalise", async () => {
                await eventRequest(projectUrl, headers, "rpc/admin_finalise_attendance", { p_event_id: eventId });
                setNotice(messages.finalised);
              })}>{messages.finalise}</button>
              <button type="button" className="mfa__secondary" onClick={() => setConfirm(undefined)}>{messages.cancel}</button>
            </div>
          </div>
        )}
        {confirm === "reopen" && (
          <form className="invite__form event-create" onSubmit={(event) => {
            event.preventDefault();
            const reason = String(new FormData(event.currentTarget).get("reason") ?? "");
            void run("reopen", async () => {
              await eventRequest(projectUrl, headers, "rpc/admin_reopen_attendance", { p_event_id: eventId, p_reason: reason });
              setNotice(messages.reopened);
            });
          }}>
            <label>{messages.reason}<input name="reason" required maxLength={500} /></label>
            <div className="mfa__actions">
              <button type="submit" disabled={!!busy}>{messages.reopen}</button>
              <button type="button" className="mfa__secondary" onClick={() => setConfirm(undefined)}>{messages.cancel}</button>
            </div>
          </form>
        )}
      </section>

      <section>
        <h4>{messages.templateTitle}</h4>
        <p className="participant-profile__muted">{messages.templateRules}</p>
        {overview.template && (
          <p>{messages.currentTemplate(overview.template.file_name ?? messages.template, kb(overview.template.size_bytes))}</p>
        )}
        <label className={`cert-upload${busy ? " is-disabled" : ""}`}>
          <span className="cert-upload__button">{busy === "upload" ? messages.uploading : overview.template ? messages.replace : messages.upload}</span>
          <input type="file" accept="application/pdf,image/png,image/jpeg" disabled={!!busy || !!counts.issued}
            onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void upload(file); }} />
        </label>
        {!!counts.issued && <p className="participant-profile__muted">{messages.templateLocked}</p>}
        <details className="send-qr__breakdown">
          <summary>{messages.briefTitle}</summary>
          <ul>{messages.brief.map((line) => <li key={line}>{line}</li>)}</ul>
        </details>
      </section>

      {overview.template && (
        <section>
          <h4>{messages.layoutTitle}</h4>
          {!background || !layout ? <p role="status">{messages.loadingTemplate}</p> : (
            <>
              <Designer background={background} aspect={aspect} layout={layout} onChange={setLayout} disabled={!!busy || !!counts.issued} />
              <div className="invite__form mfa__actions">
                <button type="button" disabled={!!busy || !dirty || !!layoutErrors.length} onClick={() => void saveLayout()}>
                  {busy === "layout" ? messages.saving : messages.saveLayout}</button>
                <button type="button" className="mfa__secondary" disabled={!!busy || !!layoutErrors.length} onClick={() => void preview()}>
                  {busy === "preview" ? messages.previewing : messages.preview}</button>
                {dirty && <button type="button" className="mfa__secondary" disabled={!!busy}
                  onClick={() => setLayout(overview.template!.layout)}>{messages.undo}</button>}
              </div>
              {dirty && <p className="participant-profile__muted">{messages.unsaved}</p>}
            </>
          )}
          {current && (
            <div className="cert-preview">
              <div className="invite__form mfa__actions event-roster__form event-tabs">
                {previews!.map((item, index) => (
                  <button key={item.name + index} type="button" className={index === shown ? undefined : "mfa__secondary"}
                    onClick={() => setShown(index)}>{item.name}</button>
                ))}
              </div>
              <p className="participant-profile__muted">{messages.previewNote}</p>
              {current.flags.length ? (
                <ul className="cert-preview__flags">{current.flags.map((flag, index) => <li key={index}>{flagText(flag)}</li>)}</ul>
              ) : <p>{messages.noFlags}</p>}
              <img src={current.image} alt={messages.previewAlt(current.name)} />
              <p><a href={URL.createObjectURL(new Blob([current.pdf as BlobPart], { type: "application/pdf" }))}
                download={`preview-${current.name}.pdf`}>{messages.downloadPreview}</a></p>
            </div>
          )}
        </section>
      )}

      {overview.template && (
        <section>
          <h4>{messages.generateTitle}</h4>
          <dl className="figures">
            <div><dt>{messages.statusLabels.ready}</dt><dd>{overview.ready}</dd></div>
            <div><dt>{messages.statusLabels.generated}</dt><dd>{counts.generated ?? 0}</dd></div>
            <div><dt>{messages.statusLabels.failed}</dt><dd className={counts.failed ? "figures__warn" : undefined}>{counts.failed ?? 0}</dd></div>
            <div><dt>{messages.statusLabels.issued}</dt><dd>{counts.issued ?? 0}</dd></div>
            <div><dt>{messages.storage}</dt><dd>{kb(overview.generated_bytes)}</dd></div>
          </dl>
          {!finalised ? <p className="participant-profile__muted">{messages.finaliseFirst}</p> : (
            <>
              {!!overview.ready && (
                <p>{messages.projected(overview.ready, kb(overview.ready * (overview.template.size_bytes + 40000)))}</p>
              )}
              {previewed !== savedLayout && !!overview.ready && <p className="participant-profile__muted">{messages.previewFirst}</p>}
              <div className="invite__form mfa__actions">
                {(!!overview.ready || !!pending) && (
                  <button type="button" disabled={!!busy || dirty || (!!overview.ready && previewed !== savedLayout)}
                    onClick={() => overview.ready ? setConfirm("generate") : void run("generate", generateQueued)}>
                    {overview.ready ? messages.generate(overview.ready) : messages.continueGenerating(pending)}</button>
                )}
                {!!counts.failed && (
                  <button type="button" className="mfa__secondary" disabled={!!busy} onClick={() => void run("retry", async () => {
                    await eventRequest(projectUrl, headers, "rpc/admin_cert_retry", { p_event_id: eventId });
                    await generateQueued();
                  })}>{messages.retry(counts.failed)}</button>
                )}
                {!!progress && <button type="button" className="mfa__secondary" onClick={() => { stop.current = true; }}>{messages.pause}</button>}
              </div>
              {confirm === "generate" && (
                <div className="invite__form event-create">
                  <p>{messages.generateNote}</p>
                  <div className="mfa__actions">
                    <button type="button" disabled={!!busy} onClick={() => void generate()}>{messages.generate(overview.ready)}</button>
                    <button type="button" className="mfa__secondary" onClick={() => setConfirm(undefined)}>{messages.cancel}</button>
                  </div>
                </div>
              )}
              {progress && (
                <>
                  <progress className="send-qr__progress" max={progress.total} value={progress.done} />
                  <p aria-live="polite">{messages.progress(progress.done, progress.total)}</p>
                </>
              )}
            </>
          )}
        </section>
      )}

      {(!!counts.generated || !!counts.issued) && (
        <section>
          <h4>{messages.sendTitle}</h4>
          <p className="participant-profile__muted">{messages.sendNote}</p>
          {!!overview.emails.sent || !!overview.emails.delivered || emailsWaiting ? (
            <p>{messages.emailProgress((overview.emails.sent ?? 0) + (overview.emails.delivered ?? 0), emailsWaiting,
              (overview.emails.failed ?? 0) + (overview.emails.bounced ?? 0))}</p>
          ) : null}
          {!!counts.generated && (
            <div className="invite__form mfa__actions">
              <button type="button" disabled={!!busy || !!progress} onClick={() => setConfirm("send")}>{messages.send(counts.generated)}</button>
            </div>
          )}
          {!!emailsWaiting && !busy && (
            <div className="invite__form"><button type="button" className="mfa__secondary"
              onClick={() => void runEmailWorker(projectUrl, headers, () => void load())}>{copy.sendQr.run}</button></div>
          )}
          {confirm === "send" && (
            <form className="invite__form event-create" onSubmit={(event) => { event.preventDefault(); void send(); }}>
              <p>{messages.sendConfirm(counts.generated ?? 0)}</p>
              {(counts.generated ?? 0) > 50 && (
                <label>{copy.sendQr.typeCount(counts.generated ?? 0)}
                  <input inputMode="numeric" required pattern={String(counts.generated)} autoComplete="off" />
                </label>
              )}
              <div className="mfa__actions">
                <button type="submit" disabled={!!busy}>{busy === "send" ? copy.sendQr.sending : messages.send(counts.generated ?? 0)}</button>
                <button type="button" className="mfa__secondary" onClick={() => setConfirm(undefined)}>{messages.cancel}</button>
              </div>
            </form>
          )}
        </section>
      )}

      <section>
        <h4>{messages.listTitle}</h4>
        <div className="invite__form mfa__actions event-roster__form event-tabs">
          {(Object.keys(messages.filters) as Filter[]).map((id) => (
            <button key={id} type="button" className={filter === id ? undefined : "mfa__secondary"} onClick={() => { setFilter(id); setLimit(PAGE); }}>
              {messages.filters[id]}</button>
          ))}
        </div>
        <label className="participants__search">
          <span className="visually-hidden">{messages.search}</span>
          <input type="search" value={query} placeholder={messages.search}
            onChange={(event) => { setQuery(event.target.value); setLimit(PAGE); }} />
        </label>
        {action && (
          <form className="invite__form event-create" onSubmit={(event) => {
            event.preventDefault();
            const reason = String(new FormData(event.currentTarget).get("reason") ?? "");
            void run("action", async () => {
              await eventRequest(projectUrl, headers, "rpc/admin_cert_action",
                { p_certificate_id: action.row.certificate!.id, p_action: action.kind, p_reason: reason || null });
              setNotice(messages.actionDone[action.kind]);
              setAction(undefined);
              if (action.kind === "resend") await runEmailWorker(projectUrl, headers).catch(() => undefined);
            });
          }}>
            <h4>{messages.actionTitle[action.kind](action.row.name)}</h4>
            <p>{messages.actionNote[action.kind]}</p>
            {action.kind === "revoke" && <label>{messages.reason}<input name="reason" required maxLength={500} /></label>}
            <div className="mfa__actions">
              <button type="submit" className={action.kind === "revoke" ? "button--danger" : undefined} disabled={!!busy}>
                {messages.actions[action.kind]}</button>
              <button type="button" className="mfa__secondary" onClick={() => setAction(undefined)}>{messages.cancel}</button>
            </div>
          </form>
        )}
        {!visible.length ? <p>{messages.empty}</p> : (
          <div className="csv-mapping__table">
            <table>
              <thead><tr>
                <th scope="col">{messages.columns.code}</th><th scope="col">{messages.columns.name}</th>
                <th scope="col">{messages.columns.days}</th><th scope="col">{messages.columns.ref}</th>
                <th scope="col">{messages.columns.status}</th><th scope="col">{messages.columns.email}</th>
                <th scope="col"><span className="visually-hidden">{copy.allEvents.actions}</span></th>
              </tr></thead>
              <tbody>{visible.slice(0, limit).map((row) => {
                const cert = row.certificate;
                return (
                  <tr key={row.participant_id}>
                    <td className="mono">{row.participant_code}</td>
                    <td>{row.name}{cert?.last_error && <><br /><small className="certificates__error">{cert.last_error}</small></>}</td>
                    <td className="mono">{row.attended}</td>
                    <td className="mono">{cert?.ref_no ?? "–"}</td>
                    <td>{cert ? messages.statusLabels[cert.status] ?? cert.status : row.eligible ? messages.statusLabels.ready : messages.statusLabels.ineligible}</td>
                    <td>{cert?.email ? copy.sendQr.states[cert.email] ?? cert.email : "–"}</td>
                    <td className="all-events__actions">
                      {cert?.file_path && <button type="button" className="participants__link" onClick={() => void open(cert.file_path!)}>{messages.actions.open}</button>}
                      {cert?.status === "issued" && <button type="button" className="participants__link" disabled={!!busy}
                        onClick={() => setAction({ row, kind: "resend" })}>{messages.actions.resend}</button>}
                      {cert && cert.status !== "queued" && cert.status !== "generating" && <button type="button" className="participants__link" disabled={!!busy}
                        onClick={() => setAction({ row, kind: "redo" })}>{messages.actions.redo}</button>}
                      {cert?.status === "issued" && <button type="button" className="participants__link" disabled={!!busy}
                        onClick={() => setAction({ row, kind: "revoke" })}>{messages.actions.revoke}</button>}
                    </td>
                  </tr>
                );
              })}</tbody>
            </table>
            {visible.length > limit && (
              <button type="button" className="mfa__secondary" onClick={() => setLimit(limit + PAGE)}>
                {messages.showMore(visible.length - limit)}</button>
            )}
          </div>
        )}
      </section>
    </section>
  );
}
