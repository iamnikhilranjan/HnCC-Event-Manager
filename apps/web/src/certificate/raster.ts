// Turns a one-page PDF into an image (data URL) with PDF.js, for the layout editor background and
// previews. Data URLs are allowed by the site's CSP; blob frames are not.
import type { PDFDocumentProxy } from "pdfjs-dist";

let library: Promise<typeof import("pdfjs-dist")> | undefined;
function pdfjs() {
  library ??= Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")])
    .then(([module, worker]) => {
      module.GlobalWorkerOptions.workerSrc = worker.default;
      return module;
    });
  return library;
}

export async function pdfPageCount(bytes: ArrayBuffer) {
  const { getDocument } = await pdfjs();
  const task = getDocument({ data: new Uint8Array(bytes.slice(0)) });
  const doc: PDFDocumentProxy = await task.promise;
  const count = doc.numPages;
  await task.destroy();
  return count;
}

export async function rasterisePdf(bytes: ArrayBuffer | Uint8Array, width = 1400) {
  const { getDocument } = await pdfjs();
  const data = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes.slice(0));
  const task = getDocument({ data });
  const doc: PDFDocumentProxy = await task.promise;
  try {
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: width / base.width });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    await page.render({ canvas, canvasContext: canvas.getContext("2d")!, viewport }).promise;
    return canvas.toDataURL("image/png");
  } finally {
    await task.destroy();
  }
}

export function imageDataUrl(bytes: ArrayBuffer, mime: string) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([bytes], { type: mime }));
  });
}
