import { createRequire } from 'node:module';
import { resolve } from 'node:path';

interface MinimalCanvasMod {
  createCanvas: (w: number, h: number) => {
    getContext: (kind: '2d') => {
      fillStyle: string;
      font: string;
      fillRect: (x: number, y: number, w: number, h: number) => void;
      fillText: (text: string, x: number, y: number) => void;
    };
    toBuffer: (mime: 'image/jpeg', quality: number) => Buffer;
  };
}

const require = createRequire(import.meta.url);
const { createCanvas } = require(
  resolve(import.meta.dirname, '../../packages/infrastructure/node_modules/@napi-rs/canvas'),
) as MinimalCanvasMod;

export type HoldoutPdfLayout =
  | 'landscape_wide'
  | 'letterhead_narrative'
  | 'scanned_raster_pdf'
  | 'multi_page_invoice_split';

export interface HoldoutPdfRenderInput {
  layout: HoldoutPdfLayout;
  vendorName: string;
  vendorAddress: string;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  currency: string;
  poNumberHeader: string;
  subtotalFormatted: string;
  taxLabel: string;
  taxFormatted: string;
  totalFormatted: string;
  lines: Array<{
    lineNo: number;
    itemCode: string;
    description: string;
    qty: string;
    uom: string;
    unitPriceFormatted: string;
    lineTotalFormatted: string;
    poNumber: string;
  }>;
}

function escapePdfString(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function buildTextStream(
  items: Array<{ x: number; y: number; size: number; bold?: boolean; text: string }>,
): string {
  return items
    .map(
      (i) =>
        `BT ${i.bold ? '/F2' : '/F1'} ${i.size} Tf 1 0 0 1 ${i.x} ${i.y} Tm (${escapePdfString(i.text)}) Tj ET`,
    )
    .join('\n');
}

function assemblePdfPages(
  pageStreams: string[],
  mediaBox: string = '0 0 612 792',
): Buffer {
  const objs: string[] = [];
  const pageObjNums: number[] = [];
  let nextObj = 5;
  for (let i = 0; i < pageStreams.length; i++) {
    pageObjNums.push(nextObj);
    nextObj += 2;
  }

  objs.push(`1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj`);
  objs.push(
    `2 0 obj << /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageStreams.length} >> endobj`,
  );
  objs.push(`3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj`);
  objs.push(`4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> endobj`);

  for (let i = 0; i < pageStreams.length; i++) {
    const pObj = pageObjNums[i]!;
    const cObj = pObj + 1;
    const stream = pageStreams[i]!;
    objs.push(
      `${pObj} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [${mediaBox}] /Contents ${cObj} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >> endobj`,
    );
    objs.push(
      `${cObj} 0 obj << /Length ${Buffer.byteLength(stream, 'utf8')} >> stream\n${stream}\nendstream endobj`,
    );
  }

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${o}\n`;
  }
  const xref = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) {
    pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

function renderScannedImagePdf(input: HoldoutPdfRenderInput): Buffer {
  const width = 900;
  const height = 1100;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#09090b';

  ctx.font = 'bold 28px sans-serif';
  ctx.fillText(input.vendorName, 50, 75);
  ctx.font = '18px sans-serif';
  ctx.fillText(input.vendorAddress, 50, 108);

  ctx.font = 'bold 26px sans-serif';
  ctx.fillText(`INVOICE ${input.invoiceNumber}`, 50, 165);
  ctx.font = '20px sans-serif';
  ctx.fillText(`Invoice Date: ${input.invoiceDate}`, 50, 202);
  ctx.fillText(`Due Date: ${input.dueDate}`, 50, 232);
  ctx.fillText(`Purchase Order: ${input.poNumberHeader}`, 50, 262);
  ctx.fillText(`Currency: ${input.currency}`, 50, 292);

  ctx.font = 'bold 19px sans-serif';
  ctx.fillText('LINE ITEMS', 50, 352);
  ctx.font = '18px sans-serif';
  let y = 390;
  for (const l of input.lines) {
    ctx.fillText(
      `${l.lineNo}. ${l.itemCode} - ${l.description} (PO: ${l.poNumber})`,
      50,
      y,
    );
    y += 28;
    ctx.fillText(
      `   Qty: ${l.qty} ${l.uom} | Unit Price: ${l.unitPriceFormatted} | Line Total: ${l.lineTotalFormatted}`,
      50,
      y,
    );
    y += 42;
  }

  ctx.font = 'bold 22px sans-serif';
  ctx.fillText(`Subtotal (${input.currency}): ${input.subtotalFormatted}`, 50, y + 30);
  ctx.fillText(`${input.taxLabel}: ${input.taxFormatted}`, 50, y + 66);
  ctx.font = 'bold 26px sans-serif';
  ctx.fillText(`TOTAL DUE (${input.currency}): ${input.totalFormatted}`, 50, y + 112);

  const jpeg = canvas.toBuffer('image/jpeg', 92);
  const imgObjHeader = `4 0 obj << /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >> stream\n`;
  const contentStream = 'q 540 0 0 660 36 66 cm /Im0 Do Q';

  const parts: Buffer[] = [];
  const offsets: number[] = [];
  let len = 0;
  const push = (b: Buffer | string) => {
    const buf = typeof b === 'string' ? Buffer.from(b, 'latin1') : b;
    parts.push(buf);
    len += buf.length;
  };
  const pushObj = (idx: number, body: Buffer | string) => {
    offsets[idx] = len;
    push(body);
    push('\n');
  };

  push('%PDF-1.4\n');
  pushObj(1, '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj');
  pushObj(2, '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj');
  pushObj(
    3,
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >> endobj',
  );
  pushObj(
    4,
    Buffer.concat([
      Buffer.from(imgObjHeader, 'latin1'),
      jpeg,
      Buffer.from('\nendstream endobj', 'latin1'),
    ]),
  );
  pushObj(
    5,
    `5 0 obj << /Length ${contentStream.length} >> stream\n${contentStream}\nendstream endobj`,
  );

  const xrefPos = len;
  push('xref\n0 6\n0000000000 65535 f \n');
  for (let i = 1; i <= 5; i++) {
    push(`${String(offsets[i]!).padStart(10, '0')} 00000 n \n`);
  }
  push(`trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  return Buffer.concat(parts);
}

export function renderHoldoutInvoicePdf(input: HoldoutPdfRenderInput): Buffer {
  if (input.layout === 'scanned_raster_pdf') {
    return renderScannedImagePdf(input);
  }

  if (input.layout === 'landscape_wide') {
    // Landscape US Letter (792 x 612)
    const items: Array<{ x: number; y: number; size: number; bold?: boolean; text: string }> = [
      { x: 40, y: 565, size: 17, bold: true, text: input.vendorName },
      { x: 40, y: 545, size: 9, text: input.vendorAddress },
      { x: 520, y: 565, size: 16, bold: true, text: `BILLING STATEMENT / INVOICE` },
      { x: 520, y: 545, size: 10, text: `Document #: ${input.invoiceNumber}` },
      { x: 520, y: 529, size: 10, text: `Issued: ${input.invoiceDate}   Terms Due: ${input.dueDate}` },
      { x: 40, y: 510, size: 10, text: `Customer: Apex Demo Client` },
      { x: 520, y: 510, size: 10, text: `Order Reference: ${input.poNumberHeader}   Currency: ${input.currency}` },
      {
        x: 40,
        y: 470,
        size: 9,
        bold: true,
        text: 'NO.   ITEM CODE     DESCRIPTION                     PO NUMBER      QTY     UOM     RATE           LINE AMOUNT',
      },
    ];

    let y = 448;
    for (const l of input.lines) {
      items.push({
        x: 40,
        y,
        size: 9,
        text: `${l.lineNo}     ${l.itemCode}       ${l.description}       ${l.poNumber}      ${l.qty}     ${l.uom}     ${l.unitPriceFormatted}     ${l.lineTotalFormatted}`,
      });
      y -= 20;
    }

    items.push({ x: 520, y: y - 24, size: 10, text: `Net Goods Subtotal (${input.currency}): ${input.subtotalFormatted}` });
    items.push({ x: 520, y: y - 42, size: 10, text: `${input.taxLabel}: ${input.taxFormatted}` });
    items.push({ x: 520, y: y - 64, size: 13, bold: true, text: `Total Payable (${input.currency}): ${input.totalFormatted}` });

    return assemblePdfPages([buildTextStream(items)], '0 0 792 612');
  }

  if (input.layout === 'letterhead_narrative') {
    // Narrative letter invoice without tabular columns
    const items: Array<{ x: number; y: number; size: number; bold?: boolean; text: string }> = [
      { x: 54, y: 740, size: 15, bold: true, text: input.vendorName },
      { x: 54, y: 722, size: 9, text: `${input.vendorAddress}` },
      { x: 54, y: 686, size: 12, bold: true, text: `Subject: Payment Request for Invoice ${input.invoiceNumber}` },
      { x: 54, y: 662, size: 10, text: `Date of Issue: ${input.invoiceDate} | Payment Due By: ${input.dueDate} | Currency: ${input.currency}` },
      {
        x: 54,
        y: 632,
        size: 10,
        text: `Dear Accounts Payable Team at Apex Demo Client,`,
      },
      {
        x: 54,
        y: 612,
        size: 10,
        text: `Pursuant to Purchase Order ${input.poNumberHeader}, we are billing for the delivered items listed below:`,
      },
    ];

    let y = 580;
    for (const l of input.lines) {
      items.push({
        x: 68,
        y,
        size: 10,
        text: `- Line ${l.lineNo} (SKU ${l.itemCode}, PO ${l.poNumber}): ${l.description} — quantity supplied ${l.qty} ${l.uom} at ${l.unitPriceFormatted} per ${l.uom}, totaling ${l.lineTotalFormatted}.`,
      });
      y -= 24;
    }

    items.push({
      x: 54,
      y: y - 16,
      size: 10,
      text: `The goods subtotal is ${input.subtotalFormatted}, plus ${input.taxLabel} of ${input.taxFormatted}, bringing the final total due to ${input.totalFormatted} (${input.currency}).`,
    });
    items.push({ x: 54, y: y - 50, size: 10, text: `Thank you for your prompt remittance.` });

    return assemblePdfPages([buildTextStream(items)]);
  }

  // multi_page_invoice_split: Page 1 has header + first line; Page 2 has remaining lines + totals
  const firstLine = input.lines[0]!;
  const restLines = input.lines.slice(1);
  const page1 = [
    { x: 48, y: 744, size: 16, bold: true, text: input.vendorName },
    { x: 48, y: 726, size: 9, text: input.vendorAddress },
    { x: 48, y: 696, size: 13, bold: true, text: `COMMERCIAL INVOICE ${input.invoiceNumber} (Page 1 of 2)` },
    { x: 48, y: 676, size: 10, text: `Invoice Date: ${input.invoiceDate}   Due Date: ${input.dueDate}` },
    { x: 48, y: 660, size: 10, text: `PO Reference: ${input.poNumberHeader}   Currency: ${input.currency}` },
    { x: 48, y: 620, size: 10, bold: true, text: 'Itemized Schedule — Part 1' },
    {
      x: 48,
      y: 598,
      size: 10,
      text: `Line ${firstLine.lineNo} | SKU ${firstLine.itemCode} | ${firstLine.description} | PO ${firstLine.poNumber} | ${firstLine.qty} ${firstLine.uom} x ${firstLine.unitPriceFormatted} = ${firstLine.lineTotalFormatted}`,
    },
    { x: 48, y: 120, size: 9, text: 'Continued on Page 2 — see final line items and Invoice Total.' },
  ];

  const page2: Array<{ x: number; y: number; size: number; bold?: boolean; text: string }> = [
    { x: 48, y: 744, size: 13, bold: true, text: `COMMERCIAL INVOICE ${input.invoiceNumber} (Page 2 of 2)` },
    { x: 48, y: 722, size: 10, text: `Vendor: ${input.vendorName}   PO Reference: ${input.poNumberHeader}   Currency: ${input.currency}` },
    { x: 48, y: 686, size: 10, bold: true, text: 'Itemized Schedule — Part 2 & Summary' },
  ];

  let y2 = 662;
  for (const l of restLines) {
    page2.push({
      x: 48,
      y: y2,
      size: 10,
      text: `Line ${l.lineNo} | SKU ${l.itemCode} | ${l.description} | PO ${l.poNumber} | ${l.qty} ${l.uom} x ${l.unitPriceFormatted} = ${l.lineTotalFormatted}`,
    });
    y2 -= 20;
  }

  page2.push({ x: 48, y: y2 - 22, size: 10, text: `Invoice Subtotal (${input.currency}): ${input.subtotalFormatted}` });
  page2.push({ x: 48, y: y2 - 42, size: 10, text: `${input.taxLabel}: ${input.taxFormatted}` });
  page2.push({ x: 48, y: y2 - 66, size: 13, bold: true, text: `Total Amount Due (${input.currency}): ${input.totalFormatted}` });

  return assemblePdfPages([buildTextStream(page1), buildTextStream(page2)]);
}
