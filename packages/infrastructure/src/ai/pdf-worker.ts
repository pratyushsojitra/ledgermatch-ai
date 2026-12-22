import { parentPort, workerData } from 'node:worker_threads';
import { extractText, getDocumentProxy } from 'unpdf';

const { pdfBuffer, maxPages } = workerData as { pdfBuffer: Uint8Array; maxPages: number };

async function run(): Promise<void> {
  const pdf = await getDocumentProxy(pdfBuffer);
  const { totalPages, text } = await extractText(pdf, { mergePages: false });
  if (totalPages > maxPages) {
    throw new Error(`PDF_TOO_MANY_PAGES:${totalPages}`);
  }
  const pageTexts = Array.isArray(text) ? text : [String(text ?? '')];
  parentPort?.postMessage({ totalPages, pageTexts });
}

run().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : 'PDF_WORKER_ERROR';
  parentPort?.postMessage({ error: msg });
});
