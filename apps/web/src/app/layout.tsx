import type { Metadata } from 'next';
import './globals.css';

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL?.trim() || 'https://ledgermatch-ai.vercel.app';

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: 'LedgerMatch AI — Automated 3-Way AP Invoice & PO Reconciliation for QuickBooks',
    template: '%s | LedgerMatch AI',
  },
  description:
    'Automate accounts payable 3-way matching. Extract supplier PDF invoices with AI evidence, verify POs & Goods Receipts with zero-float deterministic math, catch duplicate bills, and sync approved bills to QuickBooks Online.',
  keywords: [
    '3-way invoice matching software',
    'AI accounts payable automation',
    'PO and GRN reconciliation',
    'QuickBooks Online bill automation',
    'AP exception queue software',
    'bookkeeping firm AP software',
    'duplicate invoice detection',
    'human in the loop invoice extraction',
  ],
  alternates: {
    canonical: '/',
  },
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: siteUrl,
    siteName: 'LedgerMatch AI',
    title: 'LedgerMatch AI — 3-Way AP Invoice & PO Reconciliation Control Plane',
    description:
      'Match supplier PDF invoices against Purchase Orders and Goods Receipts with exact bigint math, SHA-256 duplicate protection, and 1-click QuickBooks Online sync.',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'LedgerMatch AI — Automated 3-Way AP Invoice Reconciliation',
    description:
      'Catch overbilling, price variances, and duplicate vendor bills before they ever reach QuickBooks Online.',
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-snippet': -1,
      'max-image-preview': 'large',
    },
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
