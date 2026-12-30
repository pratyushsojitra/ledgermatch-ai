import type { PdfLayoutStyle } from './benchmark-pdf.js';

export type BenchmarkCategory =
  | 'correct'
  | 'duplicate_charge'
  | 'price_variance'
  | 'tax_mismatch';

export interface BenchmarkPoSeedLine {
  poNumber: string;
  vendorName: string;
  currency: string;
  lineNo: number;
  itemCode: string;
  description: string;
  orderedQty: string;
  acceptedQty: string;
  uom: string;
  unitPriceMinor: number;
}

export interface BenchmarkCase {
  id: string;
  category: BenchmarkCategory;
  description: string;
  layout: PdfLayoutStyle;
  /** Optional reference to an earlier case whose exact PDF bytes are reused (exact sha256 duplicate) */
  reusePdfFromCaseId?: string;
  /** Pre-seed these POs + posted GRNs before processing this case */
  seedPos: BenchmarkPoSeedLine[];
  invoice: {
    vendorName: string;
    vendorAddress: string;
    invoiceNumber: string;
    invoiceDate: string;
    dueDate: string;
    currency: string;
    poNumberHeader: string;
    subtotalMinor: number;
    taxMinor: number;
    totalMinor: number;
    taxLabel: string;
    lines: Array<{
      lineNo: number;
      itemCode: string;
      description: string;
      qty: string;
      uom: string;
      unitPriceMinor: number;
      lineTotalMinor: number;
      poNumber: string;
    }>;
  };
  /** Written down BEFORE running the benchmark */
  expected: {
    status: 'ready_to_approve' | 'needs_review' | 'duplicate';
    matchStatus: 'matched' | 'exception';
    exceptionCodes: string[];
  };
}

function fmtMoney(minor: number, currency: string, useComma = true): string {
  const sym =
    currency === 'EUR'
      ? 'EUR '
      : currency === 'GBP'
        ? 'GBP '
        : '$';
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / 100);
  const cents = String(abs % 100).padStart(2, '0');
  const wholeStr = useComma ? whole.toLocaleString('en-US') : String(whole);
  return `${sign}${sym}${wholeStr}.${cents}`;
}

export function formatCaseMoney(minor: number, currency: string): string {
  return fmtMoney(minor, currency, true);
}

const LAYOUTS: readonly PdfLayoutStyle[] = [
  'classic_corporate',
  'modern_banner',
  'compact_receipt',
  'multi_line_grid',
  'two_page_terms',
  'remittance_split',
];

function layoutAt(index: number): PdfLayoutStyle {
  return LAYOUTS[index % LAYOUTS.length]!;
}

/**
 * 54 synthetic 3-way matching benchmark cases (27 correct + 9 duplicate charges + 9 price variances + 9 tax mismatches).
 * Client policy used by all cases:
 * - tax_mode = 'rate', expected_tax_rate_bps = 800 (8.00%), tax_tolerance_minor = 2
 * - max_price_variance_bps = 50 (0.50%), max_rounding_delta_minor = 2
 * - allow_overbill_qty = false
 * Expected outputs were recorded BEFORE running the pipeline.
 */
export const BENCHMARK_CASES: readonly BenchmarkCase[] = [
  // =========================================================================
  // PART 1: 27 CORRECT INVOICES (BM-01 .. BM-27) -> ready_to_approve / matched
  // =========================================================================
  {
    id: 'BM-01',
    category: 'correct',
    description: 'Clean single-line match (classic corporate layout)',
    layout: 'classic_corporate',
    seedPos: [
      {
        poNumber: 'PO-BM-01',
        vendorName: 'Acme Industrial Supply',
        currency: 'USD',
        lineNo: 1,
        itemCode: 'VLV-100',
        description: 'Brass Check Valve',
        orderedQty: '10',
        acceptedQty: '10',
        uom: 'EA',
        unitPriceMinor: 5000,
      },
    ],
    invoice: {
      vendorName: 'Acme Industrial Supply',
      vendorAddress: '410 Commerce St, Chicago, IL 60601',
      invoiceNumber: 'INV-BM-001',
      invoiceDate: '2026-11-01',
      dueDate: '2026-12-01',
      currency: 'USD',
      poNumberHeader: 'PO-BM-01',
      subtotalMinor: 50000,
      taxMinor: 4000,
      totalMinor: 54000,
      taxLabel: 'Sales Tax (8%)',
      lines: [
        {
          lineNo: 1,
          itemCode: 'VLV-100',
          description: 'Brass Check Valve',
          qty: '10',
          uom: 'EA',
          unitPriceMinor: 5000,
          lineTotalMinor: 50000,
          poNumber: 'PO-BM-01',
        },
      ],
    },
    expected: { status: 'ready_to_approve', matchStatus: 'matched', exceptionCodes: [] },
  },
  {
    id: 'BM-02',
    category: 'correct',
    description: 'Clean match with UOM alias each -> EA (modern banner layout)',
    layout: 'modern_banner',
    seedPos: [
      {
        poNumber: 'PO-BM-02',
        vendorName: 'Northstar Fasteners Inc',
        currency: 'USD',
        lineNo: 1,
        itemCode: 'BLT-202',
        description: 'Stainless Hex Bolt Pack',
        orderedQty: '25',
        acceptedQty: '25',
        uom: 'EA',
        unitPriceMinor: 1200,
      },
    ],
    invoice: {
      vendorName: 'Northstar Fasteners Inc',
      vendorAddress: '88 Harbor Ave, Seattle, WA 98101',
      invoiceNumber: 'INV-BM-002',
      invoiceDate: '2026-11-02',
      dueDate: '2026-12-02',
      currency: 'USD',
      poNumberHeader: 'PO-BM-02',
      subtotalMinor: 30000,
      taxMinor: 2400,
      totalMinor: 32400,
      taxLabel: 'Sales Tax (8%)',
      lines: [
        {
          lineNo: 1,
          itemCode: 'BLT-202',
          description: 'Stainless Hex Bolt Pack',
          qty: '25',
          uom: 'each',
          unitPriceMinor: 1200,
          lineTotalMinor: 30000,
          poNumber: 'PO-BM-02',
        },
      ],
    },
    expected: { status: 'ready_to_approve', matchStatus: 'matched', exceptionCodes: [] },
  },
  {
    id: 'BM-03',
    category: 'correct',
    description: 'Partial billing on larger PO/GRN (first 10 of 20 received; later over-billed by BM-34)',
    layout: 'compact_receipt',
    seedPos: [
      {
        poNumber: 'PO-BM-03',
        vendorName: 'Summit Packaging Co',
        currency: 'USD',
        lineNo: 1,
        itemCode: 'CTN-50',
        description: 'Corrugated Shipping Carton',
        orderedQty: '20',
        acceptedQty: '20',
        uom: 'BOX',
        unitPriceMinor: 2500,
      },
    ],
    invoice: {
      vendorName: 'Summit Packaging Co',
      vendorAddress: '19 Freight Way, Dallas, TX 75201',
      invoiceNumber: 'INV-BM-003',
      invoiceDate: '2026-11-03',
      dueDate: '2026-12-03',
      currency: 'USD',
      poNumberHeader: 'PO-BM-03',
      subtotalMinor: 25000,
      taxMinor: 2000,
      totalMinor: 27000,
      taxLabel: 'Tax (8.0%)',
      lines: [
        {
          lineNo: 1,
          itemCode: 'CTN-50',
          description: 'Corrugated Shipping Carton',
          qty: '10',
          uom: 'boxes',
          unitPriceMinor: 2500,
          lineTotalMinor: 25000,
          poNumber: 'PO-BM-03',
        },
      ],
    },
    expected: { status: 'ready_to_approve', matchStatus: 'matched', exceptionCodes: [] },
  },
  {
    id: 'BM-04',
    category: 'correct',
    description: 'Two-line single-PO invoice with comma-formatted totals',
    layout: 'multi_line_grid',
    seedPos: [
      {
        poNumber: 'PO-BM-04',
        vendorName: 'Cascade Hydraulics Ltd',
        currency: 'USD',
        lineNo: 1,
        itemCode: 'PMP-10',
        description: 'Gear Pump Assembly',
        orderedQty: '2',
        acceptedQty: '2',
        uom: 'EA',
        unitPriceMinor: 45000,
      },
      {
        poNumber: 'PO-BM-04',
        vendorName: 'Cascade Hydraulics Ltd',
        currency: 'USD',
        lineNo: 2,
        itemCode: 'HOSE-4',
        description: 'Hydraulic Pressure Hose',
        orderedQty: '5',
        acceptedQty: '5',
        uom: 'EA',
        unitPriceMinor: 6000,
      },
    ],
    invoice: {
      vendorName: 'Cascade Hydraulics Ltd',
      vendorAddress: '702 River Rd, Portland, OR 97204',
      invoiceNumber: 'INV-BM-004',
      invoiceDate: '2026-11-04',
      dueDate: '2026-12-04',
      currency: 'USD',
      poNumberHeader: 'PO-BM-04',
      subtotalMinor: 120000,
      taxMinor: 9600,
      totalMinor: 129600,
      taxLabel: 'Sales Tax (8%)',
      lines: [
        {
          lineNo: 1,
          itemCode: 'PMP-10',
          description: 'Gear Pump Assembly',
          qty: '2',
          uom: 'pcs',
          unitPriceMinor: 45000,
          lineTotalMinor: 90000,
          poNumber: 'PO-BM-04',
        },
        {
          lineNo: 2,
          itemCode: 'HOSE-4',
          description: 'Hydraulic Pressure Hose',
          qty: '5',
          uom: 'unit',
          unitPriceMinor: 6000,
          lineTotalMinor: 30000,
          poNumber: 'PO-BM-04',
        },
      ],
    },
    expected: { status: 'ready_to_approve', matchStatus: 'matched', exceptionCodes: [] },
  },
  {
    id: 'BM-05',
    category: 'correct',
    description: 'Two-page PDF with boilerplate Terms page skipped pre-LLM',
    layout: 'two_page_terms',
    seedPos: [
      {
        poNumber: 'PO-BM-05',
        vendorName: 'MetroLab Reagents LLC',
        currency: 'USD',
        lineNo: 1,
        itemCode: 'RGT-88',
        description: 'Calibration Buffer 1L',
        orderedQty: '8',
        acceptedQty: '8',
        uom: 'EA',
        unitPriceMinor: 7500,
      },
    ],
    invoice: {
      vendorName: 'MetroLab Reagents LLC',
      vendorAddress: '310 Science Pkwy, Boston, MA 02110',
      invoiceNumber: 'INV-BM-005',
      invoiceDate: '2026-11-05',
      dueDate: '2026-12-05',
      currency: 'USD',
      poNumberHeader: 'PO-BM-05',
      subtotalMinor: 60000,
      taxMinor: 4800,
      totalMinor: 64800,
      taxLabel: 'Sales Tax (8%)',
      lines: [
        {
          lineNo: 1,
          itemCode: 'RGT-88',
          description: 'Calibration Buffer 1L',
          qty: '8',
          uom: 'EA',
          unitPriceMinor: 7500,
          lineTotalMinor: 60000,
          poNumber: 'PO-BM-05',
        },
      ],
    },
    expected: { status: 'ready_to_approve', matchStatus: 'matched', exceptionCodes: [] },
  },
  {
    id: 'BM-06',
    category: 'correct',
    description: 'Partial billing on 20-unit PO (bills 10 of 20; later over-billed by BM-35)',
    layout: 'remittance_split',
    seedPos: [
      {
        poNumber: 'PO-BM-06',
        vendorName: 'Pacific Office Systems',
        currency: 'USD',
        lineNo: 1,
        itemCode: 'TNR-99',
        description: 'Laser Toner Cartridge',
        orderedQty: '20',
        acceptedQty: '20',
        uom: 'EA',
        unitPriceMinor: 8000,
      },
    ],
    invoice: {
      vendorName: 'Pacific Office Systems',
      vendorAddress: '55 Market St, San Francisco, CA 94105',
      invoiceNumber: 'INV-BM-006',
      invoiceDate: '2026-11-06',
      dueDate: '2026-12-06',
      currency: 'USD',
      poNumberHeader: 'PO-BM-06',
      subtotalMinor: 80000,
      taxMinor: 6400,
      totalMinor: 86400,
      taxLabel: 'Tax (8%)',
      lines: [
        {
          lineNo: 1,
          itemCode: 'TNR-99',
          description: 'Laser Toner Cartridge',
          qty: '10',
          uom: 'EA',
          unitPriceMinor: 8000,
          lineTotalMinor: 80000,
          poNumber: 'PO-BM-06',
        },
      ],
    },
    expected: { status: 'ready_to_approve', matchStatus: 'matched', exceptionCodes: [] },
  },
  // BM-07 .. BM-27 generated cleanly with varied layouts, UOMs, currencies, multi-PO, and edge tolerances
  ...Array.from({ length: 21 }, (_, idx): BenchmarkCase => {
    const num = idx + 7;
    const id = `BM-${String(num).padStart(2, '0')}`;
    const layout = layoutAt(num);
    const vendors = [
      'Atlas Steelworks Corp',
      'Keystone Electrical Supply',
      'Harbor Cold Chain LLC',
      'Beacon Safety Gear Co',
      'Redwood Timber & Mill',
      'Vanguard Thermal Tech',
      'Crescent Bearings Inc',
    ];
    const vendorName = vendors[idx % vendors.length]!;
    const currency = num === 18 || num === 25 ? 'EUR' : num === 26 ? 'GBP' : 'USD';

    // BM-09: partial 8 of 15 for later duplicate-PO overbill test (BM-36)
    if (num === 9) {
      return {
        id,
        category: 'correct',
        description: 'Partial delivery/bill 8 of 15 (used by BM-36 overbill test)',
        layout,
        seedPos: [
          {
            poNumber: 'PO-BM-09',
            vendorName,
            currency: 'USD',
            lineNo: 1,
            itemCode: 'BRG-09',
            description: 'Precision Roller Bearing',
            orderedQty: '15',
            acceptedQty: '15',
            uom: 'EA',
            unitPriceMinor: 4000,
          },
        ],
        invoice: {
          vendorName,
          vendorAddress: '900 Industrial Blvd, Cleveland, OH 44114',
          invoiceNumber: 'INV-BM-009',
          invoiceDate: '2026-11-09',
          dueDate: '2026-12-09',
          currency: 'USD',
          poNumberHeader: 'PO-BM-09',
          subtotalMinor: 32000,
          taxMinor: 2560,
          totalMinor: 34560,
          taxLabel: 'Sales Tax (8%)',
          lines: [
            {
              lineNo: 1,
              itemCode: 'BRG-09',
              description: 'Precision Roller Bearing',
              qty: '8',
              uom: 'EA',
              unitPriceMinor: 4000,
              lineTotalMinor: 32000,
              poNumber: 'PO-BM-09',
            },
          ],
        },
        expected: { status: 'ready_to_approve', matchStatus: 'matched', exceptionCodes: [] },
      };
    }

    // BM-10: sub-tolerance price variance (PO $100.00, Invoice $100.40 = 40 bps <= 50 bps) -> MUST PASS
    if (num === 10) {
      return {
        id,
        category: 'correct',
        description: 'Within price tolerance (+0.40% <= 0.50% policy threshold)',
        layout,
        seedPos: [
          {
            poNumber: 'PO-BM-10',
            vendorName,
            currency: 'USD',
            lineNo: 1,
            itemCode: 'MTR-10',
            description: 'Servo Actuator Unit',
            orderedQty: '4',
            acceptedQty: '4',
            uom: 'EA',
            unitPriceMinor: 10000,
          },
        ],
        invoice: {
          vendorName,
          vendorAddress: '200 Foundry Rd, Detroit, MI 48201',
          invoiceNumber: 'INV-BM-010',
          invoiceDate: '2026-11-10',
          dueDate: '2026-12-10',
          currency: 'USD',
          poNumberHeader: 'PO-BM-10',
          subtotalMinor: 40160,
          taxMinor: 3213,
          totalMinor: 43373,
          taxLabel: 'Sales Tax (8%)',
          lines: [
            {
              lineNo: 1,
              itemCode: 'MTR-10',
              description: 'Servo Actuator Unit',
              qty: '4',
              uom: 'EA',
              unitPriceMinor: 10040,
              lineTotalMinor: 40160,
              poNumber: 'PO-BM-10',
            },
          ],
        },
        expected: { status: 'ready_to_approve', matchStatus: 'matched', exceptionCodes: [] },
      };
    }

    // BM-15 & BM-21: Multi-PO invoice matching 2 POs deterministically
    if (num === 15 || num === 21) {
      const poA = `PO-BM-${num}A`;
      const poB = `PO-BM-${num}B`;
      return {
        id,
        category: 'correct',
        description: `Multi-PO invoice (${poA} + ${poB})`,
        layout: 'multi_line_grid',
        seedPos: [
          {
            poNumber: poA,
            vendorName,
            currency: 'USD',
            lineNo: 1,
            itemCode: `SKU-${num}A`,
            description: 'Thermal Sensor Module',
            orderedQty: '5',
            acceptedQty: '5',
            uom: 'EA',
            unitPriceMinor: 3000,
          },
          {
            poNumber: poB,
            vendorName,
            currency: 'USD',
            lineNo: 1,
            itemCode: `SKU-${num}B`,
            description: 'Armored Cable Reel',
            orderedQty: '2',
            acceptedQty: '2',
            uom: 'BOX',
            unitPriceMinor: 15000,
          },
        ],
        invoice: {
          vendorName,
          vendorAddress: '515 Grid Way, Austin, TX 78701',
          invoiceNumber: `INV-BM-0${num}`,
          invoiceDate: `2026-11-${String(num).padStart(2, '0')}`,
          dueDate: `2026-12-${String(num).padStart(2, '0')}`,
          currency: 'USD',
          poNumberHeader: `${poA}, ${poB}`,
          subtotalMinor: 45000,
          taxMinor: 3600,
          totalMinor: 48600,
          taxLabel: 'Sales Tax (8%)',
          lines: [
            {
              lineNo: 1,
              itemCode: `SKU-${num}A`,
              description: 'Thermal Sensor Module',
              qty: '5',
              uom: 'each',
              unitPriceMinor: 3000,
              lineTotalMinor: 15000,
              poNumber: poA,
            },
            {
              lineNo: 2,
              itemCode: `SKU-${num}B`,
              description: 'Armored Cable Reel',
              qty: '2',
              uom: 'box',
              unitPriceMinor: 15000,
              lineTotalMinor: 30000,
              poNumber: poB,
            },
          ],
        },
        expected: { status: 'ready_to_approve', matchStatus: 'matched', exceptionCodes: [] },
      };
    }

    const qty = (num % 5) + 3;
    const unitPriceMinor = 1500 + num * 250; // multiples of 250 cents -> exact integer 8% tax
    const subtotalMinor = qty * unitPriceMinor;
    const taxMinor = Math.round((subtotalMinor * 800) / 10000);
    const totalMinor = subtotalMinor + taxMinor;
    const uomPool = ['EA', 'each', 'pcs', 'KG', 'kgs', 'BOX', 'unit'];
    const poUom = num % 3 === 0 ? 'KG' : 'EA';
    const invUom = num % 3 === 0 ? 'kgs' : uomPool[idx % 3] === 'KG' ? 'EA' : uomPool[idx % 3]!;

    return {
      id,
      category: 'correct',
      description: `Clean ${currency} invoice (${layout})`,
      layout,
      seedPos: [
        {
          poNumber: `PO-BM-${num}`,
          vendorName,
          currency,
          lineNo: 1,
          itemCode: `ITM-${num}01`,
          description: `Industrial Component Set ${num}`,
          orderedQty: String(qty + 2),
          acceptedQty: String(qty),
          uom: poUom,
          unitPriceMinor,
        },
      ],
      invoice: {
        vendorName,
        vendorAddress: `${100 + num} Mill Lane, Newark, NJ 07102`,
        invoiceNumber: `INV-BM-${String(num).padStart(3, '0')}`,
        invoiceDate: `2026-11-${String(Math.min(28, num)).padStart(2, '0')}`,
        dueDate: `2026-12-${String(Math.min(28, num)).padStart(2, '0')}`,
        currency,
        poNumberHeader: `PO-BM-${num}`,
        subtotalMinor,
        taxMinor,
        totalMinor,
        taxLabel: 'Tax (8%)',
        lines: [
          {
            lineNo: 1,
            itemCode: `ITM-${num}01`,
            description: `Industrial Component Set ${num}`,
            qty: String(qty),
            uom: poUom === 'KG' ? 'kgs' : invUom,
            unitPriceMinor,
            lineTotalMinor: subtotalMinor,
            poNumber: `PO-BM-${num}`,
          },
        ],
      },
      expected: { status: 'ready_to_approve', matchStatus: 'matched', exceptionCodes: [] },
    };
  }),

  // =========================================================================
  // PART 2: 9 DUPLICATE CHARGE CASES (BM-28 .. BM-36)
  // 3 exact SHA-256 PDF duplicates, 3 canonical fingerprint duplicates, 3 PO over-billing double charges
  // =========================================================================
  {
    id: 'BM-28',
    category: 'duplicate_charge',
    description: 'Exact SHA-256 PDF re-upload of BM-01',
    layout: 'classic_corporate',
    reusePdfFromCaseId: 'BM-01',
    seedPos: [],
    invoice: {
      vendorName: 'Acme Industrial Supply',
      vendorAddress: '410 Commerce St, Chicago, IL 60601',
      invoiceNumber: 'INV-BM-001',
      invoiceDate: '2026-11-01',
      dueDate: '2026-12-01',
      currency: 'USD',
      poNumberHeader: 'PO-BM-01',
      subtotalMinor: 50000,
      taxMinor: 4000,
      totalMinor: 54000,
      taxLabel: 'Sales Tax (8%)',
      lines: [
        {
          lineNo: 1,
          itemCode: 'VLV-100',
          description: 'Brass Check Valve',
          qty: '10',
          uom: 'EA',
          unitPriceMinor: 5000,
          lineTotalMinor: 50000,
          poNumber: 'PO-BM-01',
        },
      ],
    },
    expected: { status: 'duplicate', matchStatus: 'exception', exceptionCodes: ['DUPLICATE_EXACT_SHA256'] },
  },
  {
    id: 'BM-29',
    category: 'duplicate_charge',
    description: 'Exact SHA-256 PDF re-upload of BM-04',
    layout: 'multi_line_grid',
    reusePdfFromCaseId: 'BM-04',
    seedPos: [],
    invoice: {
      vendorName: 'Cascade Hydraulics Ltd',
      vendorAddress: '702 River Rd, Portland, OR 97204',
      invoiceNumber: 'INV-BM-004',
      invoiceDate: '2026-11-04',
      dueDate: '2026-12-04',
      currency: 'USD',
      poNumberHeader: 'PO-BM-04',
      subtotalMinor: 120000,
      taxMinor: 9600,
      totalMinor: 129600,
      taxLabel: 'Sales Tax (8%)',
      lines: [
        {
          lineNo: 1,
          itemCode: 'PMP-10',
          description: 'Gear Pump Assembly',
          qty: '2',
          uom: 'pcs',
          unitPriceMinor: 45000,
          lineTotalMinor: 90000,
          poNumber: 'PO-BM-04',
        },
        {
          lineNo: 2,
          itemCode: 'HOSE-4',
          description: 'Hydraulic Pressure Hose',
          qty: '5',
          uom: 'unit',
          unitPriceMinor: 6000,
          lineTotalMinor: 30000,
          poNumber: 'PO-BM-04',
        },
      ],
    },
    expected: { status: 'duplicate', matchStatus: 'exception', exceptionCodes: ['DUPLICATE_EXACT_SHA256'] },
  },
  {
    id: 'BM-30',
    category: 'duplicate_charge',
    description: 'Exact SHA-256 PDF re-upload of BM-05 (two-page PDF)',
    layout: 'two_page_terms',
    reusePdfFromCaseId: 'BM-05',
    seedPos: [],
    invoice: {
      vendorName: 'MetroLab Reagents LLC',
      vendorAddress: '310 Science Pkwy, Boston, MA 02110',
      invoiceNumber: 'INV-BM-005',
      invoiceDate: '2026-11-05',
      dueDate: '2026-12-05',
      currency: 'USD',
      poNumberHeader: 'PO-BM-05',
      subtotalMinor: 60000,
      taxMinor: 4800,
      totalMinor: 64800,
      taxLabel: 'Sales Tax (8%)',
      lines: [
        {
          lineNo: 1,
          itemCode: 'RGT-88',
          description: 'Calibration Buffer 1L',
          qty: '8',
          uom: 'EA',
          unitPriceMinor: 7500,
          lineTotalMinor: 60000,
          poNumber: 'PO-BM-05',
        },
      ],
    },
    expected: { status: 'duplicate', matchStatus: 'exception', exceptionCodes: ['DUPLICATE_EXACT_SHA256'] },
  },
  {
    id: 'BM-31',
    category: 'duplicate_charge',
    description: 'Canonical fingerprint duplicate of BM-02 (re-rendered in compact_receipt layout + punctuation shift)',
    layout: 'compact_receipt',
    seedPos: [],
    invoice: {
      vendorName: 'Northstar Fasteners Inc',
      vendorAddress: '88 Harbor Ave, Seattle, WA 98101',
      invoiceNumber: 'INV BM 002',
      invoiceDate: '2026-11-02',
      dueDate: '2026-12-02',
      currency: 'USD',
      poNumberHeader: 'PO-BM-02',
      subtotalMinor: 30000,
      taxMinor: 2400,
      totalMinor: 32400,
      taxLabel: 'Sales Tax (8%)',
      lines: [
        {
          lineNo: 1,
          itemCode: 'BLT-202',
          description: 'Stainless Hex Bolt Pack',
          qty: '25',
          uom: 'EA',
          unitPriceMinor: 1200,
          lineTotalMinor: 30000,
          poNumber: 'PO-BM-02',
        },
      ],
    },
    expected: { status: 'duplicate', matchStatus: 'exception', exceptionCodes: ['DUPLICATE_CANONICAL_FINGERPRINT'] },
  },
  {
    id: 'BM-32',
    category: 'duplicate_charge',
    description: 'Canonical fingerprint duplicate of BM-07 (re-rendered in remittance_split layout)',
    layout: 'remittance_split',
    seedPos: [],
    invoice: {
      vendorName: 'Atlas Steelworks Corp',
      vendorAddress: '107 Mill Lane, Newark, NJ 07102',
      invoiceNumber: 'INV-BM-007',
      invoiceDate: '2026-11-07',
      dueDate: '2026-12-07',
      currency: 'USD',
      poNumberHeader: 'PO-BM-7',
      subtotalMinor: 16250,
      taxMinor: 1300,
      totalMinor: 17550,
      taxLabel: 'Tax (8%)',
      lines: [
        {
          lineNo: 1,
          itemCode: 'ITM-701',
          description: 'Industrial Component Set 7',
          qty: '5',
          uom: 'EA',
          unitPriceMinor: 3250,
          lineTotalMinor: 16250,
          poNumber: 'PO-BM-7',
        },
      ],
    },
    expected: { status: 'duplicate', matchStatus: 'exception', exceptionCodes: ['DUPLICATE_CANONICAL_FINGERPRINT'] },
  },
  {
    id: 'BM-33',
    category: 'duplicate_charge',
    description: 'Canonical fingerprint duplicate of BM-11 (re-rendered in classic_corporate layout)',
    layout: 'classic_corporate',
    seedPos: [],
    invoice: {
      vendorName: 'Redwood Timber & Mill',
      vendorAddress: '111 Mill Lane, Newark, NJ 07102',
      invoiceNumber: 'INVBM011',
      invoiceDate: '2026-11-11',
      dueDate: '2026-12-11',
      currency: 'USD',
      poNumberHeader: 'PO-BM-11',
      subtotalMinor: 17000,
      taxMinor: 1360,
      totalMinor: 18360,
      taxLabel: 'Tax (8%)',
      lines: [
        {
          lineNo: 1,
          itemCode: 'ITM-1101',
          description: 'Industrial Component Set 11',
          qty: '4',
          uom: 'EA',
          unitPriceMinor: 4250,
          lineTotalMinor: 17000,
          poNumber: 'PO-BM-11',
        },
      ],
    },
    expected: { status: 'duplicate', matchStatus: 'exception', exceptionCodes: ['DUPLICATE_CANONICAL_FINGERPRINT'] },
  },
  {
    id: 'BM-34',
    category: 'duplicate_charge',
    description: 'Double-billing same PO-BM-03 (already billed 10 of 20 by BM-03; tries to bill 15 more)',
    layout: 'modern_banner',
    seedPos: [],
    invoice: {
      vendorName: 'Summit Packaging Co',
      vendorAddress: '19 Freight Way, Dallas, TX 75201',
      invoiceNumber: 'INV-BM-034-DUPPO',
      invoiceDate: '2026-11-14',
      dueDate: '2026-12-14',
      currency: 'USD',
      poNumberHeader: 'PO-BM-03',
      subtotalMinor: 37500,
      taxMinor: 3000,
      totalMinor: 40500,
      taxLabel: 'Tax (8%)',
      lines: [
        {
          lineNo: 1,
          itemCode: 'CTN-50',
          description: 'Corrugated Shipping Carton',
          qty: '15',
          uom: 'BOX',
          unitPriceMinor: 2500,
          lineTotalMinor: 37500,
          poNumber: 'PO-BM-03',
        },
      ],
    },
    expected: { status: 'needs_review', matchStatus: 'exception', exceptionCodes: ['QTY_OVER_ORDER', 'QTY_OVERBILL'] },
  },
  {
    id: 'BM-35',
    category: 'duplicate_charge',
    description: 'Double-billing same PO-BM-06 (already billed 10 of 20 by BM-06; tries to bill 12 more)',
    layout: 'two_page_terms',
    seedPos: [],
    invoice: {
      vendorName: 'Pacific Office Systems',
      vendorAddress: '55 Market St, San Francisco, CA 94105',
      invoiceNumber: 'INV-BM-035-DUPPO',
      invoiceDate: '2026-11-15',
      dueDate: '2026-12-15',
      currency: 'USD',
      poNumberHeader: 'PO-BM-06',
      subtotalMinor: 96000,
      taxMinor: 7680,
      totalMinor: 103680,
      taxLabel: 'Sales Tax (8%)',
      lines: [
        {
          lineNo: 1,
          itemCode: 'TNR-99',
          description: 'Laser Toner Cartridge',
          qty: '12',
          uom: 'EA',
          unitPriceMinor: 8000,
          lineTotalMinor: 96000,
          poNumber: 'PO-BM-06',
        },
      ],
    },
    expected: { status: 'needs_review', matchStatus: 'exception', exceptionCodes: ['QTY_OVER_ORDER', 'QTY_OVERBILL'] },
  },
  {
    id: 'BM-36',
    category: 'duplicate_charge',
    description: 'Double-billing same PO-BM-09 (already billed 8 of 15 by BM-09; tries to bill 10 more)',
    layout: 'compact_receipt',
    seedPos: [],
    invoice: {
      vendorName: 'Harbor Cold Chain LLC',
      vendorAddress: '900 Industrial Blvd, Cleveland, OH 44114',
      invoiceNumber: 'INV-BM-036-DUPPO',
      invoiceDate: '2026-11-16',
      dueDate: '2026-12-16',
      currency: 'USD',
      poNumberHeader: 'PO-BM-09',
      subtotalMinor: 40000,
      taxMinor: 3200,
      totalMinor: 43200,
      taxLabel: 'Sales Tax (8%)',
      lines: [
        {
          lineNo: 1,
          itemCode: 'BRG-09',
          description: 'Precision Roller Bearing',
          qty: '10',
          uom: 'EA',
          unitPriceMinor: 4000,
          lineTotalMinor: 40000,
          poNumber: 'PO-BM-09',
        },
      ],
    },
    expected: { status: 'needs_review', matchStatus: 'exception', exceptionCodes: ['QTY_OVER_ORDER', 'QTY_OVERBILL'] },
  },

  // =========================================================================
  // PART 3: 9 PRICE VARIANCE CASES (BM-37 .. BM-45) -> needs_review / PRICE_VARIANCE
  // =========================================================================
  ...([
    { num: 37, poPrice: 10000, invPrice: 10100, qty: 4, currency: 'USD', desc: '+1.00% over 0.50% limit' },
    { num: 38, poPrice: 5000, invPrice: 5250, qty: 10, currency: 'USD', desc: '+5.00% price hike' },
    { num: 39, poPrice: 8000, invPrice: 9000, qty: 5, currency: 'USD', desc: '+12.50% price hike' },
    { num: 40, poPrice: 2000, invPrice: 2500, qty: 10, currency: 'USD', desc: '+25.00% price hike' },
    { num: 41, poPrice: 25000, invPrice: 26500, qty: 4, currency: 'USD', desc: '+6.00% on high-ticket item' },
    { num: 42, poPrice: 50000, invPrice: 51000, qty: 2, currency: 'USD', desc: '+2.00% comma-formatted total' },
    { num: 43, poPrice: 20000, invPrice: 20600, qty: 5, currency: 'EUR', desc: '+3.00% EUR price variance' },
    { num: 44, poPrice: 12000, invPrice: 12500, qty: 4, currency: 'USD', desc: '+4.17% price variance (2-page terms PDF)' },
    { num: 45, poPrice: 4000, invPrice: 4350, qty: 10, currency: 'USD', desc: '+8.75% price variance' },
  ] as const).map((cfg): BenchmarkCase => {
    const id = `BM-${cfg.num}`;
    const poNum = `PO-BM-${cfg.num}`;
    const vendorName = `PriceTest Vendor ${cfg.num} LLC`;
    const subtotalMinor = cfg.qty * cfg.invPrice;
    const taxMinor = Math.round((subtotalMinor * 800) / 10000);
    const totalMinor = subtotalMinor + taxMinor;
    return {
      id,
      category: 'price_variance',
      description: `Price variance (${cfg.desc})`,
      layout: cfg.num === 44 ? 'two_page_terms' : layoutAt(cfg.num),
      seedPos: [
        {
          poNumber: poNum,
          vendorName,
          currency: cfg.currency,
          lineNo: 1,
          itemCode: `PV-${cfg.num}`,
          description: `Precision Component ${cfg.num}`,
          orderedQty: String(cfg.qty),
          acceptedQty: String(cfg.qty),
          uom: 'EA',
          unitPriceMinor: cfg.poPrice,
        },
      ],
      invoice: {
        vendorName,
        vendorAddress: `${cfg.num}00 Market Plaza, Austin, TX 78701`,
        invoiceNumber: `INV-BM-0${cfg.num}`,
        invoiceDate: `2026-11-${cfg.num - 20}`,
        dueDate: `2026-12-${cfg.num - 20}`,
        currency: cfg.currency,
        poNumberHeader: poNum,
        subtotalMinor,
        taxMinor,
        totalMinor,
        taxLabel: 'Sales Tax (8%)',
        lines: [
          {
            lineNo: 1,
            itemCode: `PV-${cfg.num}`,
            description: `Precision Component ${cfg.num}`,
            qty: String(cfg.qty),
            uom: 'EA',
            unitPriceMinor: cfg.invPrice,
            lineTotalMinor: subtotalMinor,
            poNumber: poNum,
          },
        ],
      },
      expected: { status: 'needs_review', matchStatus: 'exception', exceptionCodes: ['PRICE_VARIANCE'] },
    };
  }),

  // =========================================================================
  // PART 4: 9 TAX MISMATCH CASES (BM-46 .. BM-54) -> needs_review / TAX_MISMATCH
  // Expected tax is 8.00% (+/- 2 cents); all PO prices & qtys match cleanly
  // =========================================================================
  ...([
    { num: 46, unitPrice: 10000, qty: 8, billedTaxMinor: 8000, taxLabel: 'Sales Tax (10%)', currency: 'USD', desc: 'Billed 10% instead of 8%' },
    { num: 47, unitPrice: 10000, qty: 5, billedTaxMinor: 0, taxLabel: 'Sales Tax (0%)', currency: 'USD', desc: 'Omitted 8% tax ($0.00 billed)' },
    { num: 48, unitPrice: 25000, qty: 4, billedTaxMinor: 15000, taxLabel: 'Sales Tax (15%)', currency: 'USD', desc: 'Billed 15% instead of 8%' },
    { num: 49, unitPrice: 5000, qty: 10, billedTaxMinor: 2500, taxLabel: 'Sales Tax (5%)', currency: 'USD', desc: 'Billed 5% instead of 8%' },
    { num: 50, unitPrice: 20000, qty: 5, billedTaxMinor: 8100, taxLabel: 'Sales Tax', currency: 'USD', desc: 'Tax overcharged by $1.00 ($81 vs $80)' },
    { num: 51, unitPrice: 4000, qty: 5, billedTaxMinor: 1625, taxLabel: 'Sales Tax', currency: 'USD', desc: 'Tax overcharged by $0.25 ($16.25 vs $16.00)' },
    { num: 52, unitPrice: 12500, qty: 8, billedTaxMinor: 18000, taxLabel: 'VAT (18%)', currency: 'USD', desc: '18% VAT billed instead of 8%' },
    { num: 53, unitPrice: 15000, qty: 4, billedTaxMinor: 12000, taxLabel: 'VAT (20%)', currency: 'EUR', desc: 'EUR 20% VAT billed instead of 8%' },
    { num: 54, unitPrice: 2500, qty: 2, billedTaxMinor: 600, taxLabel: 'Tax Surcharge (12%)', currency: 'USD', desc: '12% tax billed instead of 8%' },
  ] as const).map((cfg): BenchmarkCase => {
    const id = `BM-${cfg.num}`;
    const poNum = `PO-BM-${cfg.num}`;
    const vendorName = `TaxTest Supplier ${cfg.num} Co`;
    const subtotalMinor = cfg.qty * cfg.unitPrice;
    const taxMinor = cfg.billedTaxMinor;
    const totalMinor = subtotalMinor + taxMinor;
    return {
      id,
      category: 'tax_mismatch',
      description: `Tax mismatch (${cfg.desc})`,
      layout: layoutAt(cfg.num),
      seedPos: [
        {
          poNumber: poNum,
          vendorName,
          currency: cfg.currency,
          lineNo: 1,
          itemCode: `TX-${cfg.num}`,
          description: `Standard Hardware Kit ${cfg.num}`,
          orderedQty: String(cfg.qty),
          acceptedQty: String(cfg.qty),
          uom: 'EA',
          unitPriceMinor: cfg.unitPrice,
        },
      ],
      invoice: {
        vendorName,
        vendorAddress: `${cfg.num}00 Tax Ave, New York, NY 10001`,
        invoiceNumber: `INV-BM-0${cfg.num}`,
        invoiceDate: `2026-11-${cfg.num - 30}`,
        dueDate: `2026-12-${cfg.num - 30}`,
        currency: cfg.currency,
        poNumberHeader: poNum,
        subtotalMinor,
        taxMinor,
        totalMinor,
        taxLabel: cfg.taxLabel,
        lines: [
          {
            lineNo: 1,
            itemCode: `TX-${cfg.num}`,
            description: `Standard Hardware Kit ${cfg.num}`,
            qty: String(cfg.qty),
            uom: 'EA',
            unitPriceMinor: cfg.unitPrice,
            lineTotalMinor: subtotalMinor,
            poNumber: poNum,
          },
        ],
      },
      expected: { status: 'needs_review', matchStatus: 'exception', exceptionCodes: ['TAX_MISMATCH'] },
    };
  }),
];
