import type { Metadata } from 'next';
import { Inter, JetBrains_Mono, Plus_Jakarta_Sans } from 'next/font/google';
import './globals.css';

const jakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['500', '600', '700', '800'],
  variable: '--font-display',
  display: 'swap',
});

const inter = Inter({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-sans',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-mono',
  display: 'swap',
});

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
    <html
      lang="en"
      className={`${jakarta.variable} ${inter.variable} ${jetbrainsMono.variable}`}
    >
      <body>{children}</body>
    </html>
  );
}
