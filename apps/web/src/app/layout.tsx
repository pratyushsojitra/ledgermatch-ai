import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  metadataBase: new URL('https://ledgermatch.app'),
  title: {
    default: 'LedgerMatch — AI AP Invoice & PO 3-Way Reconciliation for QuickBooks Online',
    template: '%s | LedgerMatch',
  },
  description:
    'Automate daily accounts-payable triage. Match supplier PDF invoices against Purchase Orders and Goods Receipts with deterministic math, duplicate detection, and a human-in-the-loop QuickBooks Online sync.',
  keywords: [
    'AP invoice reconciliation',
    '3-way PO matching software',
    'QuickBooks Online invoice automation',
    'Parseur alternative for bookkeeping',
    'accounts payable exception queue',
    'human in the loop invoice extraction',
    'bookkeeping firm AP software',
  ],
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: 'https://ledgermatch.app',
    siteName: 'LedgerMatch',
    title: 'LedgerMatch — 3-Way AP Invoice & PO Reconciliation Control Plane',
    description:
      'Every supplier invoice is deterministically matched to a PO & accepted receipt under explicit tolerances, or routed to a human reviewer with exact PDF evidence.',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'LedgerMatch — AI AP Invoice & PO 3-Way Reconciliation',
    description:
      'Stop manual spreadsheet PO checks. Catch overbilling, price variances, and duplicate bills before they hit QuickBooks Online.',
  },
  robots: {
    index: true,
    follow: true,
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
