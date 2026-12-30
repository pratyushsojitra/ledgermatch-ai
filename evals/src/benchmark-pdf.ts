export type PdfLayoutStyle =
  | 'classic_corporate'
  | 'modern_banner'
  | 'compact_receipt'
  | 'multi_line_grid'
  | 'two_page_terms'
  | 'remittance_split';

export interface PdfInvoiceRenderInput {
  layout: PdfLayoutStyle;
  documentType?: 'invoice' | 'credit_note';
  vendorName: string;
  vendorAddress: string;
  vendorTaxId?: string;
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
  footerNote?: string;
}

function escapePdfString(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function buildTextPageStream(textLines: Array<{ x: number; y: number; size: number; bold?: boolean; text: string }>): string {
  const cmds: string[] = [];
  for (const line of textLines) {
    const font = line.bold ? '/F2' : '/F1';
    cmds.push(`BT ${font} ${line.size} Tf 1 0 0 1 ${line.x} ${line.y} Tm (${escapePdfString(line.text)}) Tj ET`);
  }
  return cmds.join('\n');
}

function assembleMultiPagePdf(pageStreams: string[]): Buffer {
  // Objects: 1=Catalog, 2=Pages, 3=Helvetica, 4=Helvetica-Bold, then per page: Page obj + Content obj
  const objs: string[] = [];
  const pageObjNums: number[] = [];
  let nextObjNum = 5;

  for (let i = 0; i < pageStreams.length; i++) {
    pageObjNums.push(nextObjNum);
    nextObjNum += 2;
  }

  objs.push(`1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj`);
  objs.push(`2 0 obj << /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageStreams.length} >> endobj`);
  objs.push(`3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj`);
  objs.push(`4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> endobj`);

  for (let i = 0; i < pageStreams.length; i++) {
    const pageObjNum = pageObjNums[i]!;
    const contentObjNum = pageObjNum + 1;
    const stream = pageStreams[i]!;
    objs.push(
      `${pageObjNum} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentObjNum} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >> endobj`,
    );
    objs.push(`${contentObjNum} 0 obj << /Length ${Buffer.byteLength(stream, 'utf8')} >> stream\n${stream}\nendstream endobj`);
  }

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${obj}\n`;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) {
    pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

function renderLinesTable(
  startY: number,
  lines: PdfInvoiceRenderInput['lines'],
  includePoCol: boolean,
): Array<{ x: number; y: number; size: number; bold?: boolean; text: string }> {
  const out: Array<{ x: number; y: number; size: number; bold?: boolean; text: string }> = [];
  out.push({
    x: 44,
    y: startY,
    size: 9,
    bold: true,
    text: includePoCol
      ? 'Line | SKU | Description | PO Ref | Qty | UOM | Unit Price | Line Total'
      : 'Line | SKU | Description | Qty | UOM | Unit Price | Line Total',
  });
  let y = startY - 18;
  for (const l of lines) {
    out.push({
      x: 44,
      y,
      size: 9,
      text: includePoCol
        ? `${l.lineNo} | ${l.itemCode} | ${l.description} | ${l.poNumber} | ${l.qty} | ${l.uom} | ${l.unitPriceFormatted} | ${l.lineTotalFormatted}`
        : `${l.lineNo} | ${l.itemCode} | ${l.description} | ${l.qty} | ${l.uom} | ${l.unitPriceFormatted} | ${l.lineTotalFormatted}`,
    });
    y -= 16;
  }
  return out;
}

export function renderSyntheticInvoicePdf(input: PdfInvoiceRenderInput): Buffer {
  const multiPo = new Set(input.lines.map((l) => l.poNumber)).size > 1;
  const page1: Array<{ x: number; y: number; size: number; bold?: boolean; text: string }> = [];
  const docTitle = input.documentType === 'credit_note' ? 'CREDIT MEMO' : 'TAX INVOICE';

  if (input.layout === 'classic_corporate') {
    page1.push({ x: 44, y: 745, size: 16, bold: true, text: input.vendorName });
    page1.push({ x: 44, y: 727, size: 9, text: input.vendorAddress });
    page1.push({ x: 420, y: 745, size: 16, bold: true, text: docTitle });
    page1.push({ x: 420, y: 724, size: 10, text: `Invoice Number: ${input.invoiceNumber}` });
    page1.push({ x: 420, y: 708, size: 10, text: `Invoice Date: ${input.invoiceDate}` });
    page1.push({ x: 420, y: 692, size: 10, text: `Due Date: ${input.dueDate}` });
    page1.push({ x: 420, y: 676, size: 10, text: `PO Number: ${input.poNumberHeader}` });
    page1.push({ x: 44, y: 676, size: 10, text: `Bill To: Apex Demo Client · Currency: ${input.currency}` });
    page1.push(...renderLinesTable(625, input.lines, multiPo));
    const sumY = 625 - 30 - input.lines.length * 16 - 24;
    page1.push({ x: 380, y: sumY, size: 10, text: `Subtotal: ${input.subtotalFormatted}` });
    page1.push({ x: 380, y: sumY - 18, size: 10, text: `${input.taxLabel}: ${input.taxFormatted}` });
    page1.push({ x: 380, y: sumY - 38, size: 12, bold: true, text: `Total Due (${input.currency}): ${input.totalFormatted}` });
  } else if (input.layout === 'modern_banner') {
    page1.push({ x: 44, y: 750, size: 18, bold: true, text: `${docTitle} #${input.invoiceNumber}` });
    page1.push({ x: 44, y: 728, size: 11, bold: true, text: `From: ${input.vendorName}` });
    page1.push({ x: 44, y: 712, size: 9, text: `${input.vendorAddress} | Tax ID: ${input.vendorTaxId ?? 'US-94-2819102'}` });
    page1.push({ x: 44, y: 684, size: 10, text: `Issued: ${input.invoiceDate} | Due: ${input.dueDate} | PO Ref: ${input.poNumberHeader} | Currency: ${input.currency}` });
    page1.push(...renderLinesTable(640, input.lines, true));
    const sumY = 640 - 30 - input.lines.length * 16 - 20;
    page1.push({ x: 44, y: sumY, size: 10, text: `Net Subtotal: ${input.subtotalFormatted}` });
    page1.push({ x: 44, y: sumY - 18, size: 10, text: `${input.taxLabel}: ${input.taxFormatted}` });
    page1.push({ x: 44, y: sumY - 38, size: 12, bold: true, text: `Amount Due (${input.currency}): ${input.totalFormatted}` });
  } else if (input.layout === 'compact_receipt') {
    page1.push({ x: 44, y: 748, size: 13, bold: true, text: `${input.vendorName} — VENDOR BILL` });
    page1.push({ x: 44, y: 728, size: 9, text: `Ref: ${input.invoiceNumber}   Date: ${input.invoiceDate}   Payment Due: ${input.dueDate}` });
    page1.push({ x: 44, y: 712, size: 9, text: `Order #: ${input.poNumberHeader}   Settlement Currency: ${input.currency}` });
    let y = 678;
    page1.push({ x: 44, y, size: 9, bold: true, text: 'Item / Description | Qty & UOM | Unit Cost | Ext. Price' });
    y -= 18;
    for (const l of input.lines) {
      page1.push({
        x: 44,
        y,
        size: 9,
        text: `${l.lineNo}. [${l.itemCode}] ${l.description} (PO ${l.poNumber}) — ${l.qty} ${l.uom} x ${l.unitPriceFormatted} = ${l.lineTotalFormatted}`,
      });
      y -= 18;
    }
    page1.push({ x: 44, y: y - 14, size: 10, text: `Subtotal (${input.currency}): ${input.subtotalFormatted}` });
    page1.push({ x: 44, y: y - 32, size: 10, text: `${input.taxLabel}: ${input.taxFormatted}` });
    page1.push({ x: 44, y: y - 52, size: 12, bold: true, text: `Grand Total: ${input.totalFormatted} ${input.currency}` });
  } else if (input.layout === 'multi_line_grid') {
    page1.push({ x: 44, y: 750, size: 15, bold: true, text: input.vendorName });
    page1.push({ x: 44, y: 732, size: 9, text: `Commercial ${docTitle} | Invoice No: ${input.invoiceNumber}` });
    page1.push({ x: 44, y: 716, size: 9, text: `Bill Date: ${input.invoiceDate} | Terms Due: ${input.dueDate} | Purchase Order: ${input.poNumberHeader}` });
    page1.push({ x: 44, y: 700, size: 9, text: `Billing Currency: ${input.currency}` });
    page1.push(...renderLinesTable(660, input.lines, true));
    const sumY = 660 - 30 - input.lines.length * 16 - 24;
    page1.push({ x: 340, y: sumY, size: 10, text: `Goods Subtotal: ${input.subtotalFormatted}` });
    page1.push({ x: 340, y: sumY - 18, size: 10, text: `${input.taxLabel}: ${input.taxFormatted}` });
    page1.push({ x: 340, y: sumY - 38, size: 12, bold: true, text: `Total Payable: ${input.totalFormatted} ${input.currency}` });
  } else if (input.layout === 'two_page_terms') {
    page1.push({ x: 44, y: 745, size: 16, bold: true, text: input.vendorName });
    page1.push({ x: 44, y: 724, size: 10, text: `${docTitle}: ${input.invoiceNumber}   Date: ${input.invoiceDate}   Due: ${input.dueDate}` });
    page1.push({ x: 44, y: 708, size: 10, text: `Purchase Order Reference: ${input.poNumberHeader}   Currency: ${input.currency}` });
    page1.push(...renderLinesTable(665, input.lines, multiPo));
    const sumY = 665 - 30 - input.lines.length * 16 - 24;
    page1.push({ x: 370, y: sumY, size: 10, text: `Subtotal: ${input.subtotalFormatted}` });
    page1.push({ x: 370, y: sumY - 18, size: 10, text: `${input.taxLabel}: ${input.taxFormatted}` });
    page1.push({ x: 370, y: sumY - 38, size: 12, bold: true, text: `Total Invoice Amount: ${input.totalFormatted}` });
    page1.push({ x: 44, y: 120, size: 8, text: 'See Page 2 for Standard Vendor Terms and Conditions.' });

    const page2 = [
      { x: 44, y: 745, size: 12, bold: true, text: 'Standard Terms and Conditions' },
      { x: 44, y: 720, size: 9, text: 'These General Terms apply to all commercial deliveries by Seller to Buyer.' },
      { x: 44, y: 702, size: 9, text: 'Limitation of Liability: Seller aggregate liability shall not exceed fees paid.' },
      { x: 44, y: 684, size: 9, text: 'Governing Law and Arbitration: Disputes resolved under Delaware governing law.' },
      { x: 44, y: 666, size: 9, text: 'Force Majeure and Indemnification: Standard commercial force majeure exclusions apply.' },
    ];
    return assembleMultiPagePdf([buildTextPageStream(page1), buildTextPageStream(page2)]);
  } else {
    // remittance_split: summary block at top, itemized PO schedule below
    page1.push({ x: 44, y: 750, size: 15, bold: true, text: `${input.vendorName} — REMITTANCE & INVOICE` });
    page1.push({ x: 44, y: 726, size: 10, text: `Inv #: ${input.invoiceNumber} | Dated: ${input.invoiceDate} | Due: ${input.dueDate}` });
    page1.push({ x: 44, y: 710, size: 10, text: `PO Reference: ${input.poNumberHeader} | Currency: ${input.currency}` });
    page1.push({ x: 44, y: 682, size: 10, text: `Summary -> Subtotal: ${input.subtotalFormatted}   ${input.taxLabel}: ${input.taxFormatted}   Total Due: ${input.totalFormatted}` });
    page1.push(...renderLinesTable(635, input.lines, true));
  }

  if (input.footerNote) {
    page1.push({ x: 44, y: 90, size: 8, text: input.footerNote });
  }

  return assembleMultiPagePdf([buildTextPageStream(page1)]);
}
