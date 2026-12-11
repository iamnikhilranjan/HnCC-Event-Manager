import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { copy } from "../copy";
import { FONT_LABELS } from "./render";
import { CERTIFICATE_TOKENS, unknownCertificateTokens, type Align, type Element, type FontId, type Layout } from "./tokens";

const messages = copy.certificates.designer;
type Drag = { id: string; mode: "move" | "resize"; startX: number; startY: number; box: Element["box"] };
const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const round = (value: number) => Math.round(value * 1000) / 1000;

/** Placement mode A (plan §14.3.2): drag a labelled box onto each blank area of the design. */
export function Designer({ background, aspect, layout, onChange, disabled }: {
  background: string; aspect: number; layout: Layout; onChange: (layout: Layout) => void; disabled?: boolean;
}) {
  const [selected, setSelected] = useState(layout.elements[0]?.id);
  const page = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag>(undefined);
  const element = layout.elements.find(({ id }) => id === selected);

  function update(id: string, patch: Partial<Element>) {
    onChange({ ...layout, elements: layout.elements.map((item) => item.id === id ? { ...item, ...patch } : item) });
  }

  function start(event: ReactPointerEvent, id: string, mode: Drag["mode"]) {
    if (disabled) return;
    event.preventDefault();
    event.stopPropagation();
    setSelected(id);
    (event.target as HTMLElement).setPointerCapture(event.pointerId);
    drag.current = { id, mode, startX: event.clientX, startY: event.clientY, box: layout.elements.find((item) => item.id === id)!.box };
  }

  function move(event: ReactPointerEvent) {
    const current = drag.current, rect = page.current?.getBoundingClientRect();
    if (!current || !rect) return;
    const dx = (event.clientX - current.startX) / rect.width, dy = (event.clientY - current.startY) / rect.height;
    const [x, y, w, h] = current.box;
    update(current.id, {
      box: current.mode === "move"
        ? [round(clamp(x + dx, 0, 1 - w)), round(clamp(y + dy, 0, 1 - h)), w, h]
        : [x, y, round(clamp(w + dx, 0.02, 1 - x)), round(clamp(h + dy, 0.015, 1 - y))],
    });
  }

  function add(kind: "text" | "qr") {
    const id = kind === "qr" ? "qr" : `text-${Date.now().toString(36)}`;
    onChange({ ...layout, elements: [...layout.elements, kind === "qr"
      ? { id, token: "{{qr}}", box: [0.82, 0.72, 0.1, 0.15] }
      : { id, token: messages.newText, box: [0.3, 0.3, 0.4, 0.06], font: "overpass", max_size: 14, min_size: 9, align: "center", color: "#222222" }] });
    setSelected(id);
  }

  const isQr = element?.token.trim() === "{{qr}}";
  const unknown = element ? unknownCertificateTokens(element.token) : [];

  return (
    <div className="cert-designer">
      <div className="cert-designer__page" ref={page} style={{ aspectRatio: String(aspect) }}
        onPointerMove={move} onPointerUp={() => { drag.current = undefined; }} onPointerCancel={() => { drag.current = undefined; }}>
        <img src={background} alt={messages.templateAlt} draggable={false} />
        {layout.elements.map((item) => (
          <div key={item.id} role="button" tabIndex={0} aria-label={item.token}
            className={`cert-designer__box${item.id === selected ? " is-selected" : ""}${item.token.trim() === "{{qr}}" ? " is-qr" : ""}`}
            style={{ left: `${item.box[0] * 100}%`, top: `${item.box[1] * 100}%`, width: `${item.box[2] * 100}%`, height: `${item.box[3] * 100}%` }}
            onPointerDown={(event) => start(event, item.id, "move")} onFocus={() => setSelected(item.id)}>
            <span>{item.token.trim() === "{{qr}}" ? "QR" : item.token}</span>
            <i className="cert-designer__handle" onPointerDown={(event) => start(event, item.id, "resize")} />
          </div>
        ))}
      </div>

      <div className="cert-designer__panel">
        <p className="participant-profile__muted">{messages.help}</p>
        <div className="invite__form mfa__actions">
          <button type="button" className="mfa__secondary" disabled={disabled} onClick={() => add("text")}>{messages.addText}</button>
          {!layout.elements.some((item) => item.token.trim() === "{{qr}}") && (
            <button type="button" className="mfa__secondary" disabled={disabled} onClick={() => add("qr")}>{messages.addQr}</button>
          )}
        </div>
        {element && (
          <fieldset className="cert-designer__fields" disabled={disabled}>
            <legend><h4>{isQr ? messages.qrTitle : messages.textTitle}</h4></legend>
            {isQr ? <p className="participant-profile__muted">{messages.qrNote}</p> : (
              <>
                <label>{messages.text}
                  <textarea rows={3} value={element.token} onChange={(event) => update(element.id, { token: event.target.value })} />
                </label>
                {!!unknown.length && <p role="alert">{messages.unknown(unknown)}</p>}
                <div className="announcement__tokens">
                  <span>{messages.insert}</span>
                  {CERTIFICATE_TOKENS.filter((token) => token !== "qr").map((token) => (
                    <button key={token} type="button" className="mono"
                      onClick={() => update(element.id, { token: `${element.token}${element.token.endsWith(" ") || !element.token ? "" : " "}{{${token}}}` })}>
                      {`{{${token}}}`}
                    </button>
                  ))}
                </div>
                <div className="cert-designer__row">
                  <label>{messages.font}
                    <span className="event-select"><select value={element.font ?? "overpass"}
                      onChange={(event) => update(element.id, { font: event.target.value as FontId })}>
                      {(Object.keys(FONT_LABELS) as FontId[]).map((id) => <option key={id} value={id}>{FONT_LABELS[id]}</option>)}
                    </select></span>
                  </label>
                  <label>{messages.align}
                    <span className="event-select"><select value={element.align ?? "center"}
                      onChange={(event) => update(element.id, { align: event.target.value as Align })}>
                      {(["left", "center", "right"] as Align[]).map((align) => <option key={align} value={align}>{messages.aligns[align]}</option>)}
                    </select></span>
                  </label>
                </div>
                <div className="cert-designer__row">
                  <label>{messages.maxSize}
                    <input type="number" min={4} max={120} value={element.max_size ?? 16}
                      onChange={(event) => update(element.id, { max_size: clamp(Number(event.target.value) || 16, 4, 120) })} />
                  </label>
                  <label>{messages.minSize}
                    <input type="number" min={4} max={120} value={element.min_size ?? element.max_size ?? 16}
                      onChange={(event) => update(element.id, { min_size: clamp(Number(event.target.value) || 8, 4, 120) })} />
                  </label>
                  <label>{messages.color}
                    <input type="color" value={element.color ?? "#111111"} onChange={(event) => update(element.id, { color: event.target.value })} />
                  </label>
                </div>
                <label className="roster-option">
                  <input type="checkbox" checked={!!element.wrap} onChange={(event) => update(element.id, { wrap: event.target.checked })} />
                  {messages.wrap}
                </label>
              </>
            )}
            <div className="invite__form">
              <button type="button" className="button--danger"
                onClick={() => { onChange({ ...layout, elements: layout.elements.filter((item) => item.id !== element.id) }); setSelected(layout.elements[0]?.id); }}>
                {messages.remove}</button>
            </div>
          </fieldset>
        )}
      </div>
    </div>
  );
}
