import { createCanvas } from '@napi-rs/canvas';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

export interface RasterizeOptions {
  dpi?: number;
  maxPixels?: number;
}

/**
 * Renders a single PDF page to a JPEG base64 string using pdfjs-dist + @napi-rs/canvas.
 * Works natively on Windows and Linux without Docker or external Poppler binaries.
 */
export async function rasterizePdfPageToJpegBase64(
  pdfBuffer: Buffer,
  pageNumber: number,
  opts: RasterizeOptions = {},
): Promise<string> {
  const dpi = opts.dpi ?? 150;
  const maxPixels = opts.maxPixels ?? 2_500_000;
  let scale = dpi / 72;

  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(pdfBuffer),
    useSystemFonts: true,
    isEvalSupported: false,
  });
  const doc = await loadingTask.promise;
  try {
    if (pageNumber < 1 || pageNumber > doc.numPages) {
      throw new Error(`PDF_PAGE_OUT_OF_RANGE:${pageNumber}`);
    }
    const page = await doc.getPage(pageNumber);
    let viewport = page.getViewport({ scale });
    const pixels = viewport.width * viewport.height;
    if (pixels > maxPixels) {
      const factor = Math.sqrt(maxPixels / pixels);
      scale *= factor;
      viewport = page.getViewport({ scale });
    }

    const width = Math.max(1, Math.floor(viewport.width));
    const height = Math.max(1, Math.floor(viewport.height));
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');

    await page.render({
      canvasContext: ctx as unknown as CanvasRenderingContext2D,
      viewport,
    }).promise;

    const jpegBuf = canvas.toBuffer('image/jpeg', 85);
    return jpegBuf.toString('base64');
  } finally {
    await doc.destroy();
  }
}
