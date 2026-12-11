// Draws one certificate: the club's template (never modified) with the details on top (plan §14.3).
// Runs in the admin's browser with pdf-lib, so there is no server CPU limit per PDF.
import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import QRCode from "qrcode";
import greatVibesUrl from "@fontsource/great-vibes/files/great-vibes-latin-400-normal.woff?url";
import playfairUrl from "@fontsource/playfair-display/files/playfair-display-latin-700-normal.woff?url";
import overpassUrl from "@fontsource/overpass/files/overpass-latin-400-normal.woff?url";
import overpassBoldUrl from "@fontsource/overpass/files/overpass-latin-800-normal.woff?url";
import { resolveText, type CertificateData, type Element, type FontId, type Layout } from "./tokens";

export const FONT_LABELS: Record<FontId, string> = {
  "great-vibes": "Great Vibes (script)", playfair: "Playfair Display (bold serif)", overpass: "Overpass",
  "overpass-bold": "Overpass Bold", times: "Times", "times-bold": "Times Bold", courier: "Courier (mono)",
};
const FILES: Partial<Record<FontId, string>> = {
  "great-vibes": greatVibesUrl, playfair: playfairUrl, overpass: overpassUrl, "overpass-bold": overpassBoldUrl,
};
const STANDARD: Partial<Record<FontId, StandardFonts>> = {
  times: StandardFonts.TimesRoman, "times-bold": StandardFonts.TimesRomanBold, courier: StandardFonts.Courier,
};
const fontBytes = new Map<string, Promise<ArrayBuffer>>();
const loadFont = (url: string) => {
  if (!fontBytes.has(url)) fontBytes.set(url, fetch(url).then((response) => response.arrayBuffer()));
  return fontBytes.get(url)!;
};

export type Template = { bytes: ArrayBuffer; mime: string };
export type Flag = { element: string; reason: "overflow" | "glyph" | "empty" | "unknown"; detail: string };
export const A4_LANDSCAPE_WIDTH = 841.89;

function hex(color = "#111111") {
  const value = /^#([0-9a-f]{6})$/i.exec(color)?.[1] ?? "111111";
  return rgb(parseInt(value.slice(0, 2), 16) / 255, parseInt(value.slice(2, 4), 16) / 255, parseInt(value.slice(4), 16) / 255);
}

/** Characters the font cannot draw (printed as empty boxes otherwise). */
function missingGlyphs(font: PDFFont, text: string) {
  const custom = (font as unknown as { embedder?: { font?: { hasGlyphForCodePoint?: (point: number) => boolean } } }).embedder?.font;
  const missing = new Set<string>();
  for (const character of text) {
    if (/\s/.test(character)) continue;
    if (custom?.hasGlyphForCodePoint) {
      if (!custom.hasGlyphForCodePoint(character.codePointAt(0)!)) missing.add(character);
    } else {
      try { font.encodeText(character); } catch { missing.add(character); }
    }
  }
  return [...missing];
}

function wrapLines(font: PDFFont, text: string, size: number, width: number) {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && font.widthOfTextAtSize(next, size) > width) { lines.push(line); line = word; } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

function drawQr(page: PDFPage, url: string, x: number, y: number, size: number) {
  const qr = QRCode.create(url, { errorCorrectionLevel: "M" });
  const count = qr.modules.size, quiet = 2, cell = size / (count + quiet * 2);
  page.drawRectangle({ x, y, width: size, height: size, color: rgb(1, 1, 1) });
  for (let row = 0; row < count; row++) {
    for (let column = 0; column < count; column++) {
      if (qr.modules.data[row * count + column]) {
        page.drawRectangle({ x: x + (column + quiet) * cell, y: y + size - (row + quiet + 1) * cell,
          width: cell + 0.05, height: cell + 0.05, color: rgb(0, 0, 0) });
      }
    }
  }
}

/** Page size in points: a PDF keeps its own; an image is placed on an A4-landscape-wide page. */
export async function pageSize(template: Template) {
  if (template.mime === "application/pdf") {
    const source = await PDFDocument.load(template.bytes);
    if (source.getPageCount() !== 1) throw new Error("pages");
    const { width, height } = source.getPage(0).getSize();
    return { width, height };
  }
  const doc = await PDFDocument.create();
  const image = template.mime === "image/png" ? await doc.embedPng(template.bytes) : await doc.embedJpg(template.bytes);
  return { width: A4_LANDSCAPE_WIDTH, height: (A4_LANDSCAPE_WIDTH * image.height) / image.width };
}

export async function renderCertificate({ template, layout, data, verifyUrl, watermark }: {
  template: Template; layout: Layout; data: CertificateData; verifyUrl: string; watermark?: string;
}) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(`Certificate ${data.ref_no}`);
  doc.setSubject(`${data.event_name} — ${data.name}`);
  doc.setCreator("HnCC Event Manager");
  let page: PDFPage;
  if (template.mime === "application/pdf") {
    const [embedded] = await doc.embedPdf(template.bytes, [0]);
    page = doc.addPage([embedded.width, embedded.height]);
    page.drawPage(embedded);
  } else {
    const image = template.mime === "image/png" ? await doc.embedPng(template.bytes) : await doc.embedJpg(template.bytes);
    const height = (A4_LANDSCAPE_WIDTH * image.height) / image.width;
    page = doc.addPage([A4_LANDSCAPE_WIDTH, height]);
    page.drawImage(image, { x: 0, y: 0, width: A4_LANDSCAPE_WIDTH, height });
  }
  const { width: W, height: H } = page.getSize();
  const fonts = new Map<FontId, PDFFont>();
  const font = async (id: FontId = "overpass") => {
    if (!fonts.has(id)) {
      fonts.set(id, STANDARD[id] ? await doc.embedFont(STANDARD[id]!)
        : await doc.embedFont(await loadFont(FILES[id]!), { subset: true }));
    }
    return fonts.get(id)!;
  };
  const flags: Flag[] = [];

  for (const element of layout.elements as Element[]) {
    const [bx, by, bw, bh] = element.box;
    const x = bx * W, width = bw * W, top = H - by * H, height = bh * H;
    if (element.token.trim() === "{{qr}}") {
      const size = Math.min(width, height);
      drawQr(page, verifyUrl, x + (width - size) / 2, top - height + (height - size) / 2, size);
      continue;
    }
    const { text, empty, unknown } = resolveText(element.token, data);
    unknown.forEach((token) => flags.push({ element: element.id, reason: "unknown", detail: token }));
    empty.forEach((token) => flags.push({ element: element.id, reason: "empty", detail: token }));
    if (!text) continue;
    const face = await font(element.font);
    const missing = missingGlyphs(face, text);
    if (missing.length) {
      flags.push({ element: element.id, reason: "glyph", detail: missing.join(" ") });
      continue;
    }
    const max = element.max_size ?? 16, min = Math.min(element.min_size ?? max, max), lineHeight = element.line_height ?? 1.3;
    let size = max, lines = [text];
    for (; size >= min; size -= 0.5) {
      lines = element.wrap ? wrapLines(face, text, size, width) : [text];
      const widest = Math.max(...lines.map((line) => face.widthOfTextAtSize(line, size)));
      if (widest <= width && lines.length * size * lineHeight <= Math.max(height, size * lineHeight)) break;
    }
    if (size < min) {
      size = min;
      lines = element.wrap ? wrapLines(face, text, size, width) : [text];
      flags.push({ element: element.id, reason: "overflow", detail: text });
    }
    // Centre the block in the box; centre each line in its slot using the font's ascent and descent.
    const slot = size * lineHeight, blockHeight = lines.length * slot;
    const ascent = face.heightAtSize(size, { descender: false }), descent = face.heightAtSize(size) - ascent;
    let baseline = top - (height - blockHeight) / 2 - slot / 2 - (ascent - descent) / 2;
    for (const line of lines) {
      const lineWidth = face.widthOfTextAtSize(line, size);
      const lineX = element.align === "left" ? x : element.align === "right" ? x + width - lineWidth : x + (width - lineWidth) / 2;
      page.drawText(line, { x: lineX, y: baseline, size, font: face, color: hex(element.color) });
      baseline -= slot;
    }
  }

  if (watermark) {
    const face = await font("overpass-bold");
    const size = Math.min(W, H) / 5;
    const textWidth = face.widthOfTextAtSize(watermark, size);
    page.drawText(watermark, {
      x: W / 2 - (textWidth / 2) * Math.cos(Math.PI / 6), y: H / 2 - (textWidth / 2) * Math.sin(Math.PI / 6),
      size, font: face, color: rgb(0.85, 0.1, 0.1), opacity: 0.18, rotate: degrees(30),
    });
  }
  return { bytes: await doc.save(), flags };
}
