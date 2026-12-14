// Reads the text out of a PDF (e.g. a listing page saved with Print > Save as PDF).
// Runs in the browser; pdf.js is loaded only when a PDF is actually dropped.
export async function pdfToText(data, lib) {
  if (!lib) {
    lib = await import('/vendor/pdfjs/pdf.min.mjs');
    lib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
  }
  const doc = await lib.getDocument({ data, isEvalSupported: false }).promise;
  const pages = [];
  for (let i = 1; i <= Math.min(doc.numPages, 20); i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    let s = '';
    for (const it of content.items) s += (it.str || '') + (it.hasEOL ? '\n' : '');
    pages.push(s);
  }
  return pages.join('\n\f\n').slice(0, 60000);
}
