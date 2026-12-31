'use client';

import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { API_URL, apiFetch, extractApiError, getCsrfToken } from '../../lib/api';
import {
  BrandMarkSvg,
  BuildingIcon,
  CheckIcon,
  CreditCardIcon,
  LayersIcon,
  ListChecksIcon,
  LogOutIcon,
  SlidersIcon,
  UploadIcon,
} from '../../components/Icons';
import { PdfPreviewBox } from '../../components/PdfPreviewBox';
import { Spinner } from '../../components/Spinner';

interface MeResponse {
  user: {
    id: string;
    email: string;
    role: string;
    emailVerified?: boolean;
    totpEnabled?: boolean;
  };
  tenant: { id: string; name: string; slug: string; plan_code: string } | null;
  clients: Array<{
    id: string;
    display_name: string;
    ingestion_alias: string;
    default_currency: string;
  }>;
}

interface BillingUsageResponse {
  plan_code: string;
  subscription_status: string;
  pilot_docs_used: number;
  pilot_docs_limit: number;
  entitlements: { docs_per_month: number; max_clients: number; max_users: number; extractions_per_month: number };
  usage: { docs_this_month: number; clients: number; users: number; extractions_this_month: number };
}

interface TeamMember {
  id: string;
  user_id: string;
  email: string;
  full_name: string;
  role: string;
  status: string;
  email_verified_at: string | null;
  created_at: string;
}

interface PolicyResponse {
  policy: {
    max_price_variance_bps: number;
    max_rounding_delta_minor: number;
    allow_overbill_qty: boolean;
    allow_shipping_without_po: boolean;
    max_shipping_pct_of_subtotal: number;
    tax_mode: string;
    expected_tax_rate_bps: number | null;
    tax_tolerance_minor: number;
  } | null;
  tenantSettings: {
    auto_approve_matched: boolean;
    require_second_approver: boolean;
  };
  uomAliases: Array<{ id: string; alias: string; canonical_uom: string }>;
}

interface InvoiceSummary {
  id: string;
  invoiceNumber: string | null;
  vendorName: string | null;
  currency: string | null;
  totalMinor: number | null;
  status: string;
  matchStatus: string;
  rowVersion: number;
  createdAt: string;
}

interface PoSummary {
  id: string;
  poNumber: string;
  vendorName: string;
  currency: string;
  status: string;
  lineCount: number;
  totalMinor: number;
  acceptedQtySum: string;
}

interface VendorSummary {
  id: string;
  name: string;
  currency: string | null;
  status: string;
  createdAt: string;
}

interface InvoiceDetail extends InvoiceSummary {
  poNumberCandidates: string[];
  lines: Array<{
    id: string;
    lineNo: number;
    itemCode: string | null;
    description: string;
    quantity: string | null;
    uom: string | null;
    unitPriceMinor: number | null;
    lineTotalMinor: number | null;
    evidencePage: number | null;
  }>;
  exceptions: Array<{
    id: string;
    exceptionCode: string;
    severity: string;
    status: string;
  }>;
  auditLogs: Array<{
    id: number;
    action: string;
    actorType: string;
    reason: string | null;
    occurredAt: string;
  }>;
  disputeEmailDraft: string | null;
}

type TabKey = 'queue' | 'pos' | 'vendors' | 'settings' | 'billing';

const ZERO_DECIMAL_CURRENCIES = new Set([
  'BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG',
  'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF',
]);
const THREE_DECIMAL_CURRENCIES = new Set(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND']);
const FOUR_DECIMAL_CURRENCIES = new Set(['CLF', 'UYW']);

function formatMinor(minor: number | bigint | null, currency: string | null): string {
  if (minor === null) return '-';
  const cur = (currency ?? 'USD').toUpperCase();
  const exp = ZERO_DECIMAL_CURRENCIES.has(cur)
    ? 0
    : THREE_DECIMAL_CURRENCIES.has(cur)
      ? 3
      : FOUR_DECIMAL_CURRENCIES.has(cur)
        ? 4
        : 2;
  const val = typeof minor === 'bigint' ? minor : BigInt(Math.trunc(minor));
  const sign = val < 0n ? '-' : '';
  const abs = val < 0n ? -val : val;
  let scale = 1n;
  for (let i = 0; i < exp; i++) scale *= 10n;
  const whole = abs / scale;
  if (exp === 0) return `${cur} ${sign}${whole.toString()}`;
  const frac = (abs % scale).toString().padStart(exp, '0');
  return `${cur} ${sign}${whole.toString()}.${frac}`;
}

function formatInvoiceStatus(status: string): string {
  switch (status) {
    case 'all':
      return 'All';
    case 'ready_to_approve':
      return 'Ready';
    case 'needs_review':
      return 'Needs Review';
    case 'waiting_for_receipt':
      return 'Waiting Receipt';
    case 'approved':
      return 'Approved';
    case 'synced':
      return 'Synced';
    case 'rejected':
      return 'Rejected';
    case 'on_hold':
      return 'On Hold';
    case 'duplicate':
      return 'Duplicate';
    case 'quota_exceeded':
      return 'Limit Reached';
    default:
      return status.replaceAll('_', ' ');
  }
}

function downloadSampleCsv(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function DashboardPage() {
  const router = useRouter();
  const [me, setMe] = useState<MeResponse | null>(null);
  const [tab, setTab] = useState<TabKey>('queue');
  const [filterStatus, setFilterStatus] = useState<
    | 'all'
    | 'ready_to_approve'
    | 'needs_review'
    | 'waiting_for_receipt'
    | 'approved'
    | 'synced'
    | 'rejected'
    | 'on_hold'
    | 'duplicate'
    | 'quota_exceeded'
  >('all');
  const [search, setSearch] = useState('');
  const [selectedBulkIds, setSelectedBulkIds] = useState<string[]>([]);

  const [invoices, setInvoices] = useState<InvoiceSummary[]>([]);
  const [pos, setPos] = useState<PoSummary[]>([]);
  const [vendors, setVendors] = useState<VendorSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<InvoiceDetail | null>(null);

  const [overrideReason, setOverrideReason] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [totpVerifyCode, setTotpVerifyCode] = useState('');
  const [totpEnrollData, setTotpEnrollData] = useState<{
    secret: string;
    otpauthUri: string;
    recoveryCodes: string[];
  } | null>(null);
  const [qboConnected, setQboConnected] = useState(false);
  const [billingPlan, setBillingPlan] = useState('pilot');
  const [billingUsage, setBillingUsage] = useState<BillingUsageResponse | null>(null);
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null);
  const [newClientName, setNewClientName] = useState('');
  const [newClientCurrency, setNewClientCurrency] = useState('USD');
  const [priceTolBps, setPriceTolBps] = useState(100);
  const [allowShippingWithoutPo, setAllowShippingWithoutPo] = useState(false);
  const [maxShippingPctBps, setMaxShippingPctBps] = useState(1000);
  const [autoApproveMatched, setAutoApproveMatched] = useState(false);
  const [requireSecondApprover, setRequireSecondApprover] = useState(false);
  const [uomAliasesText, setUomAliasesText] = useState('');
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteRole, setInviteRole] = useState<'bookkeeper' | 'reviewer' | 'read_only' | 'admin' | 'owner'>(
    'bookkeeper',
  );
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const clientId = selectedClientId ?? me?.clients[0]?.id ?? null;

  const refreshAll = useCallback(async (cid: string, selectId?: string) => {
    const [invRes, poRes, venRes] = await Promise.all([
      apiFetch<{ items: InvoiceSummary[] }>(`/v1/invoices?clientId=${cid}`),
      apiFetch<{ items: PoSummary[] }>(`/v1/purchase-orders?clientId=${cid}`),
      apiFetch<{ items: VendorSummary[] }>(`/v1/vendors?clientId=${cid}`),
    ]);
    setInvoices(invRes.items);
    setPos(poRes.items);
    setVendors(venRes.items);

    const targetId = selectId ?? invRes.items[0]?.id ?? null;
    setSelectedId(targetId);
    if (targetId) {
      const det = await apiFetch<InvoiceDetail>(`/v1/invoices/${targetId}`);
      setDetail(det);
    } else {
      setDetail(null);
    }
  }, []);

  const refreshClientMeta = useCallback(async (cid: string, role?: string) => {
    apiFetch<{ connected: boolean }>(`/v1/qbo/status?clientId=${cid}`)
      .then((q) => setQboConnected(q.connected))
      .catch(() => setQboConnected(false));

    apiFetch<PolicyResponse>(`/v1/policies?clientId=${cid}`)
      .then((p) => {
        if (p.policy) {
          setPriceTolBps(p.policy.max_price_variance_bps ?? 100);
          setAllowShippingWithoutPo(Boolean(p.policy.allow_shipping_without_po));
          setMaxShippingPctBps(p.policy.max_shipping_pct_of_subtotal ?? 1000);
        }
        setAutoApproveMatched(Boolean(p.tenantSettings?.auto_approve_matched));
        setRequireSecondApprover(Boolean(p.tenantSettings?.require_second_approver));
        setUomAliasesText((p.uomAliases ?? []).map((u) => `${u.alias}=${u.canonical_uom}`).join('\n'));
      })
      .catch(() => {});

    if (role === 'owner' || role === 'admin') {
      apiFetch<{ members: TeamMember[] }>('/v1/team')
        .then((t) => setTeamMembers(t.members ?? []))
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    apiFetch<MeResponse>('/v1/auth/me')
      .then(async (userRes) => {
        if (userRes.user.emailVerified === false) {
          router.replace(`/verify-email?email=${encodeURIComponent(userRes.user.email)}`);
          return;
        }
        setMe(userRes);
        const cid = userRes.clients[0]?.id;
        if (cid) {
          setSelectedClientId(cid);
          await refreshAll(cid);
          await refreshClientMeta(cid, userRes.user.role);
        }
        apiFetch<BillingUsageResponse>('/v1/billing/usage')
          .then((b) => {
            if (b.plan_code) setBillingPlan(b.plan_code);
            setBillingUsage(b);
          })
          .catch(() => {});
      })
      .catch(() => router.replace('/login'))
      .finally(() => setLoading(false));
  }, [router, refreshAll, refreshClientMeta]);

  const filteredInvoices = useMemo(() => {
    return invoices.filter((inv) => {
      if (filterStatus !== 'all' && inv.status !== filterStatus) return false;
      if (!search.trim()) return true;
      const q = search.toLowerCase();
      return (
        (inv.invoiceNumber ?? '').toLowerCase().includes(q) ||
        (inv.vendorName ?? '').toLowerCase().includes(q)
      );
    });
  }, [invoices, filterStatus, search]);

  async function selectInvoice(id: string) {
    setSelectedId(id);
    setErrorMsg(null);
    const det = await apiFetch<InvoiceDetail>(`/v1/invoices/${id}`);
    setDetail(det);
  }

  async function runSampleDemo() {
    if (!clientId) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await apiFetch('/v1/imports/purchase-orders', {
        method: 'POST',
        body: JSON.stringify({
          clientId,
          rows: [
            {
              poNumber: 'PO-1049',
              vendorName: 'Acme Industrial Supply',
              currency: 'USD',
              lineNo: 1,
              itemCode: 'VALVE-90',
              description: 'Brass Check Valve 2-inch',
              orderedQty: '120',
              uom: 'each',
              unitPriceMinor: 4200,
            },
          ],
        }),
      });

      await apiFetch('/v1/imports/receipts', {
        method: 'POST',
        body: JSON.stringify({
          clientId,
          rows: [
            {
              receiptNumber: `GRN-${Math.floor(100 + Math.random() * 899)}`,
              poNumber: 'PO-1049',
              vendorName: 'Acme Industrial Supply',
              lineNo: 1,
              receivedQty: '100',
              acceptedQty: '100',
              uom: 'each',
            },
          ],
        }),
      });

      const invNum = `INV-2026-${Math.floor(1000 + Math.random() * 8999)}`;
      const rec = await apiFetch<{ invoiceId: string }>('/v1/invoices/reconcile', {
        method: 'POST',
        body: JSON.stringify({
          clientId,
          filename: `${invNum}.pdf`,
          vendorName: 'Acme Industrial Supply',
          invoiceNumber: invNum,
          invoiceDate: '2026-12-16',
          currency: 'USD',
          poNumber: 'PO-1049',
          subtotalMinor: 520200,
          taxMinor: 0,
          shippingMinor: 0,
          discountMinor: 0,
          totalMinor: 520200,
          lines: [
            {
              lineNo: 1,
              itemCode: 'VALVE-90',
              description: 'Brass Check Valve 2-inch',
              quantity: '120',
              uom: 'each',
              unitPriceMinor: 4335,
              lineTotalMinor: 520200,
              evidencePage: 1,
            },
          ],
        }),
      });

      setStatusMsg(`Sample invoice ${invNum} matched against PO-1049 & Receipt.`);
      setTab('queue');
      await refreshAll(clientId, rec.invoiceId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Demo run failed');
    } finally {
      setBusy(false);
    }
  }

  async function handlePdfUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !clientId) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const csrf = getCsrfToken();
      const res = await fetch(`${API_URL}/v1/invoices/upload-pdf?clientId=${clientId}`, {
        method: 'POST',
        credentials: 'include',
        headers: csrf ? { 'X-CSRF-Token': csrf } : {},
        body: formData,
      });
      if (!res.ok) {
        throw new Error(await extractApiError(res));
      }
      const data = (await res.json()) as { invoiceId?: string; status?: string };

      if (res.status === 202 && data.invoiceId) {
        setStatusMsg(`Queued ${file.name} for extraction & 3-way match...`);
        for (let attempt = 0; attempt < 20; attempt++) {
          await new Promise((r) => setTimeout(r, 1500));
          const poll = await apiFetch<{ status: string }>(`/v1/invoices/${data.invoiceId}/status`).catch(
            () => null,
          );
          if (poll && poll.status !== 'queued' && poll.status !== 'extracting') {
            break;
          }
        }
      }

      setStatusMsg(`Processed ${file.name}.`);
      setTab('queue');
      await refreshAll(clientId, data.invoiceId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'PDF upload failed');
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  }

  async function handleCsvUpload(
    e: ChangeEvent<HTMLInputElement>,
    kind: 'purchase-orders-csv' | 'receipts-csv',
  ) {
    const file = e.target.files?.[0];
    if (!file || !clientId) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const csvText = await file.text();
      const res = await apiFetch<{ imported: number; rejected: Array<{ row: number; reason: string }> }>(
        `/v1/imports/${kind}`,
        {
          method: 'POST',
          body: JSON.stringify({ clientId, csvText }),
        },
      );
      const rejMsg =
        res.rejected && res.rejected.length > 0
          ? ` (${res.rejected.length} rejected: row ${res.rejected[0]!.row} - ${res.rejected[0]!.reason})`
          : '';
      setStatusMsg(`Imported ${res.imported} rows from ${file.name}${rejMsg}.`);
      await refreshAll(clientId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'CSV import failed');
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  }

  async function handleDecision(decision: 'approve' | 'override' | 'reject' | 'hold') {
    if (!detail || !clientId) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await apiFetch(`/v1/invoices/${detail.id}/decision`, {
        method: 'POST',
        headers: totpCode.trim() ? { 'X-TOTP-Code': totpCode.trim() } : {},
        body: JSON.stringify({
          decision,
          reason: overrideReason || undefined,
          expectedVersion: detail.rowVersion,
        }),
      });
      setOverrideReason('');
      setStatusMsg(`Invoice ${detail.invoiceNumber} marked as ${decision}.`);
      await refreshAll(clientId, detail.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Decision failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleQboSync() {
    if (!detail || !clientId) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ requestId: string }>(`/v1/invoices/${detail.id}/qbo-sync`, {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: `ui-${detail.id}-v${detail.rowVersion}` }),
      });
      setStatusMsg(`Synced to QuickBooks (requestid: ${res.requestId}).`);
      await refreshAll(clientId, detail.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'QBO sync failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    await apiFetch('/v1/auth/logout', { method: 'POST' }).catch(() => {});
    router.replace('/login');
  }

  if (loading || !me) {
    return (
      <main className="page-loader-shell">
        <div className="page-loader-box">
          <Spinner size={24} />
          <p style={{ color: 'var(--muted)', fontSize: '0.92rem', fontWeight: 500 }}>
            Loading LedgerMatch workspace…
          </p>
        </div>
      </main>
    );
  }

  const activeClient = me.clients.find((c) => c.id === clientId) ?? me.clients[0];
  const pendingCount = invoices.filter(
    (i) => i.status === 'needs_review' || i.status === 'ready_to_approve',
  ).length;
  const distinctCurrencies = new Set(invoices.map((i) => i.currency).filter(Boolean));
  const totalMinorSum = invoices.reduce((acc, inv) => acc + BigInt(inv.totalMinor ?? 0), 0n);
  const kpiTotalDisplay =
    distinctCurrencies.size > 1
      ? 'Mixed currencies'
      : formatMinor(totalMinorSum, [...distinctCurrencies][0] ?? 'USD');

  const pageTitle =
    tab === 'queue'
      ? 'Reconciliation'
      : tab === 'pos'
        ? 'POs & Receipts'
        : tab === 'vendors'
          ? 'Vendors'
          : tab === 'billing'
            ? 'Billing & Plan'
            : 'Workspace & QuickBooks';

  return (
    <div className="apple-shell">
      {/* APPLE-STYLE STICKY SIDEBAR — Strictly Workspace Operations (No Billing Mixed In) */}
      <aside className="apple-sidebar">
        <div>
          <Link href="/" className="brand" style={{ padding: '2px 6px' }}>
            <span className="brand-mark">
              <BrandMarkSvg />
            </span>
            <span>LedgerMatch</span>
          </Link>

          <div className="apple-client-box">
            <label
              htmlFor="client-selector"
              style={{ display: 'block', fontSize: '0.72rem', fontWeight: 600, color: '#6e6e73' }}
            >
              {me.tenant?.name ?? 'Firm Workspace'}
            </label>
            <select
              id="client-selector"
              name="clientId"
              className="apple-client-select"
              value={clientId ?? ''}
              onChange={(e) => {
                const cid = e.target.value;
                setSelectedClientId(cid);
                setSelectedBulkIds([]);
                void refreshAll(cid);
                void refreshClientMeta(cid, me?.user.role);
              }}
            >
              {me.clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.display_name} ({c.default_currency})
                </option>
              ))}
            </select>
          </div>

          <nav className="apple-nav" aria-label="Workspace Sections">
            <button
              type="button"
              className={`apple-nav-item ${tab === 'queue' ? 'active' : ''}`}
              onClick={() => setTab('queue')}
            >
              <span className="apple-nav-label">
                <ListChecksIcon />
                <span>Reconciliation</span>
              </span>
              {pendingCount > 0 && <span className="apple-nav-count">{pendingCount}</span>}
            </button>

            <button
              type="button"
              className={`apple-nav-item ${tab === 'pos' ? 'active' : ''}`}
              onClick={() => setTab('pos')}
            >
              <span className="apple-nav-label">
                <LayersIcon />
                <span>POs &amp; Receipts</span>
              </span>
              <span className="apple-nav-count">{pos.length}</span>
            </button>

            <button
              type="button"
              className={`apple-nav-item ${tab === 'vendors' ? 'active' : ''}`}
              onClick={() => setTab('vendors')}
            >
              <span className="apple-nav-label">
                <BuildingIcon />
                <span>Vendors</span>
              </span>
              <span className="apple-nav-count">{vendors.length}</span>
            </button>

            <button
              type="button"
              className={`apple-nav-item ${tab === 'settings' ? 'active' : ''}`}
              onClick={() => setTab('settings')}
            >
              <span className="apple-nav-label">
                <SlidersIcon />
                <span>Workspace &amp; QBO</span>
              </span>
            </button>
          </nav>
        </div>

        <div style={{ borderTop: '1px solid rgba(0,0,0,0.07)', paddingTop: 14 }}>
          <div style={{ fontSize: '0.8rem', fontWeight: 600, color: '#1d1d1f' }}>{me.user.email}</div>
          <div style={{ fontSize: '0.73rem', color: '#6e6e73', marginBottom: 10 }}>
            Role: {me.user.role}
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="apple-btn-secondary"
            style={{ width: '100%' }}
          >
            <LogOutIcon />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* MAIN CONTENT WITH APPLE FROSTED TOPBAR + DEDICATED BILLING SECTION */}
      <div className="apple-main-col">
        <header className="apple-topbar">
          <h1 className="apple-topbar-title">{pageTitle}</h1>

          <div className="apple-topbar-actions">
            <button
              type="button"
              className={`apple-billing-pill ${tab === 'billing' ? 'active' : ''}`}
              onClick={() => setTab('billing')}
            >
              <CreditCardIcon />
              <span>Billing &amp; Plan · {billingPlan.toUpperCase()}</span>
            </button>

            <button
              type="button"
              onClick={runSampleDemo}
              disabled={busy || !clientId}
              className="apple-btn-secondary"
            >
              {busy ? <Spinner size={14} label="Running…" /> : 'Try Sample'}
            </button>

            <label htmlFor="topbar-pdf-upload" className="apple-btn-primary" style={{ cursor: 'pointer' }}>
              <UploadIcon />
              <span>Upload Invoice PDF</span>
              <input
                id="topbar-pdf-upload"
                name="invoicePdf"
                type="file"
                accept="application/pdf,.pdf"
                hidden
                disabled={busy || !clientId}
                onChange={handlePdfUpload}
              />
            </label>
          </div>
        </header>

        <main className="apple-content">
          {statusMsg && (
            <div
              className="badge pill-ok"
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                padding: '10px 14px',
                borderRadius: 12,
                marginBottom: 16,
              }}
            >
              <span>{statusMsg}</span>
              <button
                type="button"
                onClick={() => setStatusMsg(null)}
                style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontWeight: 700 }}
              >
                ×
              </button>
            </div>
          )}

          {errorMsg && (
            <div
              className="error-box"
              style={{
                borderRadius: 12,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 10,
              }}
            >
              <span>{errorMsg}</span>
              {(errorMsg.includes('QUOTA') || errorMsg.includes('LIMIT') || errorMsg.includes('PILOT')) && (
                <button
                  type="button"
                  className="apple-btn-primary"
                  onClick={() => setTab('billing')}
                >
                  Upgrade Plan →
                </button>
              )}
            </div>
          )}

          {me.user.emailVerified === false && (
            <div
              className="apple-card"
              style={{
                marginBottom: 18,
                borderColor: 'rgba(217, 119, 6, 0.4)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 10,
              }}
            >
              <span style={{ fontSize: '0.88rem' }}>
                Verify your email address to unlock PDF uploads and QuickBooks sync.
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="apple-btn-secondary"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setErrorMsg(null);
                    try {
                      await apiFetch('/v1/auth/resend-verification', { method: 'POST' });
                      setStatusMsg('Verification email resent.');
                    } catch (err) {
                      setErrorMsg(err instanceof Error ? err.message : 'Resend failed');
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Resend Email
                </button>
                <Link href="/verify-email" className="apple-btn-primary">
                  Enter Token
                </Link>
              </div>
            </div>
          )}

          {/* TAB 1: SIMPLE 3-STEP RECONCILIATION WORKFLOW */}
          {tab === 'queue' && (
            <>
              {/* Clean 3-Step Apple Guided Progress */}
              <div className="apple-stepper">
                <div className={`apple-step-tile ${pos.length > 0 ? 'done' : ''}`}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span className="apple-step-num">{pos.length > 0 ? <CheckIcon /> : '1'}</span>
                    <div>
                      <div style={{ fontSize: '0.84rem', fontWeight: 600 }}>POs &amp; Receipts</div>
                      <div style={{ fontSize: '0.75rem', color: '#6e6e73' }}>
                        {pos.length > 0 ? `${pos.length} POs ready` : 'Import CSV or sample'}
                      </div>
                    </div>
                  </div>
                  <button type="button" className="apple-btn-secondary" onClick={() => setTab('pos')}>
                    Manage
                  </button>
                </div>

                <div className={`apple-step-tile ${invoices.length > 0 ? 'done' : ''}`}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span className="apple-step-num">{invoices.length > 0 ? <CheckIcon /> : '2'}</span>
                    <div>
                      <div style={{ fontSize: '0.84rem', fontWeight: 600 }}>Supplier PDF</div>
                      <div style={{ fontSize: '0.75rem', color: '#6e6e73' }}>
                        {invoices.length > 0 ? `${invoices.length} matched` : 'Upload or forward'}
                      </div>
                    </div>
                  </div>
                  <label htmlFor="step-pdf-upload" className="apple-btn-secondary" style={{ cursor: 'pointer' }}>
                    Upload
                    <input
                      id="step-pdf-upload"
                      name="stepPdf"
                      type="file"
                      accept="application/pdf,.pdf"
                      hidden
                      disabled={busy || !clientId}
                      onChange={handlePdfUpload}
                    />
                  </label>
                </div>

                <div className={`apple-step-tile ${pendingCount === 0 && invoices.length > 0 ? 'done' : ''}`}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span className="apple-step-num">
                      {pendingCount === 0 && invoices.length > 0 ? <CheckIcon /> : '3'}
                    </span>
                    <div>
                      <div style={{ fontSize: '0.84rem', fontWeight: 600 }}>Review &amp; Sync</div>
                      <div style={{ fontSize: '0.75rem', color: '#6e6e73' }}>
                        {pendingCount > 0 ? `${pendingCount} need decision` : 'Ready for QuickBooks'}
                      </div>
                    </div>
                  </div>
                  {!qboConnected && (
                    <button type="button" className="apple-btn-secondary" onClick={() => setTab('settings')}>
                      Connect QBO
                    </button>
                  )}
                </div>
              </div>

              {/* Clean Apple KPI Cards */}
              <div className="apple-kpi-grid">
                <div className="apple-kpi">
                  <div className="apple-kpi-label">Invoices</div>
                  <div className="apple-kpi-val">{invoices.length}</div>
                </div>
                <div className="apple-kpi">
                  <div className="apple-kpi-label">Needs Review</div>
                  <div
                    className="apple-kpi-val"
                    style={{ color: pendingCount > 0 ? '#d97706' : '#10b981' }}
                  >
                    {pendingCount}
                  </div>
                </div>
                <div className="apple-kpi">
                  <div className="apple-kpi-label">Payables Tracked</div>
                  <div className="apple-kpi-val">{kpiTotalDisplay}</div>
                </div>
                <div className="apple-kpi">
                  <div className="apple-kpi-label">Open POs / Vendors</div>
                  <div className="apple-kpi-val">
                    {pos.length} / {vendors.length}
                  </div>
                </div>
              </div>

              {/* Master-Detail Reconciliation Split */}
              <div className="grid-2" style={{ alignItems: 'start', gridTemplateColumns: '0.88fr 1.12fr' }}>
                <section className="apple-card">
                  <div className="apple-segmented">
                    {(['all', 'ready_to_approve', 'needs_review', 'approved', 'synced'] as const).map(
                      (s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => setFilterStatus(s)}
                          className={`apple-seg-btn ${filterStatus === s ? 'active' : ''}`}
                        >
                          {formatInvoiceStatus(s)}
                        </button>
                      ),
                    )}
                  </div>

                  <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                    <input
                      id="queue-search"
                      name="queueSearch"
                      type="text"
                      className="apple-input"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search invoice # or supplier…"
                    />
                    <button
                      type="button"
                      className="apple-btn-secondary"
                      disabled={busy || !clientId}
                      onClick={async () => {
                        if (!clientId) return;
                        try {
                          const res = await fetch(`${API_URL}/v1/invoices/export-csv?clientId=${clientId}`, {
                            credentials: 'include',
                          });
                          if (!res.ok) throw new Error(`Export failed (${res.status})`);
                          const csvText = await res.text();
                          downloadSampleCsv('ledgermatch-approved-bills.csv', csvText);
                          setStatusMsg('Exported approved bills CSV.');
                        } catch (err) {
                          setErrorMsg(err instanceof Error ? err.message : 'CSV export failed');
                        }
                      }}
                    >
                      Export CSV
                    </button>
                  </div>

                  {selectedBulkIds.length > 0 && (
                    <div style={{ marginBottom: 12 }}>
                      <button
                        type="button"
                        className="apple-btn-primary"
                        disabled={busy || !clientId}
                        onClick={async () => {
                          if (!clientId) return;
                          setBusy(true);
                          setErrorMsg(null);
                          try {
                            const res = await apiFetch<{ approvedIds: string[]; skippedIds: string[] }>(
                              '/v1/invoices/bulk-approve',
                              {
                                method: 'POST',
                                headers: totpCode.trim() ? { 'X-TOTP-Code': totpCode.trim() } : {},
                                body: JSON.stringify({ invoiceIds: selectedBulkIds }),
                              },
                            );
                            setSelectedBulkIds([]);
                            setStatusMsg(`Approved ${res.approvedIds.length} invoice(s).`);
                            await refreshAll(clientId);
                          } catch (err) {
                            setErrorMsg(err instanceof Error ? err.message : 'Bulk approve failed');
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        Approve Selected ({selectedBulkIds.length})
                      </button>
                    </div>
                  )}

                  {filteredInvoices.length === 0 ? (
                    <div style={{ padding: '28px 12px', textAlign: 'center', color: '#6e6e73', fontSize: '0.88rem' }}>
                      No invoices here yet. Click <strong>Try Sample</strong> or upload a PDF.
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {filteredInvoices.map((inv) => (
                        <div
                          key={inv.id}
                          className={`apple-queue-item ${selectedId === inv.id ? 'selected' : ''}`}
                        >
                          {inv.status === 'ready_to_approve' && (
                            <input
                              type="checkbox"
                              aria-label={`Select ${inv.invoiceNumber ?? inv.id}`}
                              checked={selectedBulkIds.includes(inv.id)}
                              onChange={(e) => {
                                setSelectedBulkIds((prev) =>
                                  e.target.checked
                                    ? [...prev, inv.id]
                                    : prev.filter((id) => id !== inv.id),
                                );
                              }}
                            />
                          )}
                          <button
                            type="button"
                            onClick={() => selectInvoice(inv.id)}
                            style={{
                              flex: 1,
                              textAlign: 'left',
                              background: 'transparent',
                              border: 'none',
                              color: '#1d1d1f',
                              cursor: 'pointer',
                              padding: 0,
                            }}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
                              <strong style={{ fontSize: '0.9rem' }}>
                                {inv.invoiceNumber ?? 'Unnumbered'}
                              </strong>
                              <span
                                className={`badge ${
                                  inv.status === 'approved' || inv.status === 'synced'
                                    ? 'pill-ok'
                                    : inv.status === 'rejected' || inv.status === 'quota_exceeded'
                                      ? 'pill-danger'
                                      : 'pill-warn'
                                }`}
                              >
                                {formatInvoiceStatus(inv.status)}
                              </span>
                            </div>
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                color: '#6e6e73',
                                fontSize: '0.82rem',
                              }}
                            >
                              <span>{inv.vendorName ?? 'Unknown Vendor'}</span>
                              <strong style={{ color: '#1d1d1f' }}>
                                {formatMinor(inv.totalMinor, inv.currency)}
                              </strong>
                            </div>
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* Right Pane: Focused Apple Invoice Inspector */}
                <section className="apple-card">
                  {!detail ? (
                    <p style={{ color: '#6e6e73', fontSize: '0.9rem' }}>
                      Select an invoice on the left to inspect matched PO &amp; Receipt lines.
                    </p>
                  ) : (
                    <div>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'flex-start',
                          gap: 12,
                          marginBottom: 14,
                        }}
                      >
                        <div>
                          <h2 style={{ fontSize: '1.18rem', fontWeight: 700, letterSpacing: '-0.02em' }}>
                            {detail.invoiceNumber}
                          </h2>
                          <span style={{ color: '#6e6e73', fontSize: '0.84rem' }}>
                            {detail.vendorName} · PO: {detail.poNumberCandidates.join(', ') || 'None'}
                          </span>
                        </div>
                        <span className="badge pill-warn">{detail.matchStatus}</span>
                      </div>

                      {detail.exceptions.length > 0 && (
                        <div
                          style={{
                            padding: '10px 14px',
                            borderRadius: 12,
                            background: '#fff7ed',
                            border: '1px solid #fed7aa',
                            marginBottom: 14,
                            display: 'flex',
                            flexWrap: 'wrap',
                            alignItems: 'center',
                            gap: 8,
                          }}
                        >
                          <strong style={{ fontSize: '0.8rem', color: '#9a3412' }}>Exceptions:</strong>
                          {detail.exceptions.map((ex) => (
                            <span key={ex.id} className="badge pill-danger">
                              {ex.exceptionCode} ({ex.status})
                            </span>
                          ))}
                        </div>
                      )}

                      <div
                        style={{
                          border: '1px solid rgba(0,0,0,0.08)',
                          borderRadius: 12,
                          overflowX: 'auto',
                          marginBottom: 16,
                        }}
                      >
                        <table className="data-table">
                          <thead>
                            <tr>
                              <th>#</th>
                              <th>Item</th>
                              <th>Qty</th>
                              <th>Unit Price (Minor)</th>
                              <th>Total</th>
                            </tr>
                          </thead>
                          <tbody>
                            {detail.lines.map((line) => (
                              <tr key={line.id}>
                                <td>{line.lineNo}</td>
                                <td>
                                  <strong>{line.description}</strong>
                                  <div style={{ fontSize: '0.75rem', color: '#6e6e73' }}>
                                    SKU: {line.itemCode ?? '-'} · p.{line.evidencePage ?? 1}
                                  </div>
                                </td>
                                <td>
                                  <input
                                    id={`line-qty-${line.id}`}
                                    name={`lineQty-${line.lineNo}`}
                                    type="text"
                                    className="apple-input"
                                    defaultValue={(line.quantity ?? '0').replace(
                                      /(\.\d*?[1-9])0+$|\.0+$/,
                                      '$1',
                                    )}
                                    style={{ width: 76, padding: '6px 8px', fontSize: '0.82rem' }}
                                    onBlur={async (e) => {
                                      const nextQty = e.target.value.trim();
                                      if (!nextQty || nextQty === (line.quantity ?? '0') || !clientId)
                                        return;
                                      try {
                                        await apiFetch(`/v1/invoices/${detail.id}/lines`, {
                                          method: 'PATCH',
                                          body: JSON.stringify({
                                            lines: [{ id: line.id, quantity: nextQty }],
                                          }),
                                        });
                                        setStatusMsg(`Updated line #${line.lineNo} quantity.`);
                                        await refreshAll(clientId, detail.id);
                                      } catch (err) {
                                        setErrorMsg(
                                          err instanceof Error ? err.message : 'Line update failed',
                                        );
                                      }
                                    }}
                                  />{' '}
                                  <span style={{ fontSize: '0.76rem', color: '#6e6e73' }}>
                                    {line.uom}
                                  </span>
                                </td>
                                <td>
                                  <input
                                    id={`line-price-${line.id}`}
                                    name={`linePrice-${line.lineNo}`}
                                    type="number"
                                    min={0}
                                    className="apple-input"
                                    title="Unit price in minor units"
                                    defaultValue={line.unitPriceMinor ?? 0}
                                    style={{ width: 88, padding: '6px 8px', fontSize: '0.82rem' }}
                                    onBlur={async (e) => {
                                      const nextPrice = Number(e.target.value);
                                      if (
                                        !Number.isInteger(nextPrice) ||
                                        nextPrice < 0 ||
                                        nextPrice === line.unitPriceMinor ||
                                        !clientId
                                      ) {
                                        return;
                                      }
                                      try {
                                        await apiFetch(`/v1/invoices/${detail.id}/lines`, {
                                          method: 'PATCH',
                                          body: JSON.stringify({
                                            lines: [{ id: line.id, unitPriceMinor: nextPrice }],
                                          }),
                                        });
                                        setStatusMsg(`Updated line #${line.lineNo} unit price.`);
                                        await refreshAll(clientId, detail.id);
                                      } catch (err) {
                                        setErrorMsg(
                                          err instanceof Error ? err.message : 'Price update failed',
                                        );
                                      }
                                    }}
                                  />
                                  <div style={{ fontSize: '0.73rem', color: '#6e6e73', marginTop: 2 }}>
                                    {formatMinor(line.unitPriceMinor, detail.currency)}
                                  </div>
                                </td>
                                <td>
                                  <strong>{formatMinor(line.lineTotalMinor, detail.currency)}</strong>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <div style={{ marginBottom: 12 }}>
                        <label
                          htmlFor="overrideReason"
                          style={{
                            display: 'block',
                            fontSize: '0.78rem',
                            fontWeight: 600,
                            color: '#515154',
                            marginBottom: 5,
                          }}
                        >
                          Reviewer Note (required for Override)
                        </label>
                        <input
                          id="overrideReason"
                          name="overrideReason"
                          type="text"
                          className="apple-input"
                          value={overrideReason}
                          onChange={(e) => setOverrideReason(e.target.value)}
                          placeholder="e.g. Buyer approved 3.2% price hike per quote Q-883"
                        />
                      </div>

                      {me.user.totpEnabled && (
                        <div style={{ marginBottom: 12 }}>
                          <label
                            htmlFor="totpCode"
                            style={{
                              display: 'block',
                              fontSize: '0.78rem',
                              fontWeight: 600,
                              color: '#515154',
                              marginBottom: 5,
                            }}
                          >
                            2FA Code (TOTP)
                          </label>
                          <input
                            id="totpCode"
                            name="totpCode"
                            type="text"
                            className="apple-input"
                            value={totpCode}
                            onChange={(e) => setTotpCode(e.target.value)}
                            placeholder="6-digit authenticator code"
                            maxLength={8}
                          />
                        </div>
                      )}

                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
                        {detail.status === 'ready_to_approve' && (
                          <button
                            type="button"
                            disabled={busy}
                            className="apple-btn-primary"
                            onClick={() => handleDecision('approve')}
                          >
                            Approve Matched
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          className={
                            detail.status === 'ready_to_approve'
                              ? 'apple-btn-secondary'
                              : 'apple-btn-primary'
                          }
                          onClick={() => handleDecision('override')}
                        >
                          Override &amp; Approve
                        </button>
                        <button
                          type="button"
                          disabled={busy || !clientId}
                          className="apple-btn-secondary"
                          onClick={async () => {
                            if (!clientId) return;
                            setBusy(true);
                            setErrorMsg(null);
                            try {
                              const r = await apiFetch<{ status: string; matchStatus: string }>(
                                `/v1/invoices/${detail.id}/reconcile`,
                                { method: 'POST' },
                              );
                              setStatusMsg(`Re-reconciled: ${r.status} (${r.matchStatus}).`);
                              await refreshAll(clientId, detail.id);
                            } catch (err) {
                              setErrorMsg(err instanceof Error ? err.message : 'Re-reconcile failed');
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          Re-Check
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          className="apple-btn-secondary"
                          onClick={() => handleDecision('hold')}
                        >
                          Hold
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          className="apple-btn-danger"
                          onClick={() => handleDecision('reject')}
                        >
                          Reject
                        </button>
                        {detail.status === 'approved' && (
                          <button
                            type="button"
                            disabled={busy}
                            className="apple-btn-primary"
                            onClick={handleQboSync}
                          >
                            Sync to QuickBooks
                          </button>
                        )}
                      </div>

                      {detail.disputeEmailDraft && (
                        <details className="apple-disclosure">
                          <summary>1-Click Vendor Dispute Draft</summary>
                          <div style={{ marginTop: 10 }}>
                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                              <button
                                type="button"
                                className="apple-btn-secondary"
                                onClick={() =>
                                  navigator.clipboard.writeText(detail.disputeEmailDraft ?? '')
                                }
                              >
                                Copy Email
                              </button>
                              <a
                                className="apple-btn-secondary"
                                href={`mailto:?subject=${encodeURIComponent(
                                  `Invoice ${detail.invoiceNumber ?? detail.id} Discrepancy`,
                                )}&body=${encodeURIComponent(detail.disputeEmailDraft ?? '')}`}
                              >
                                Open Mail App
                              </a>
                              <button
                                type="button"
                                className="apple-btn-secondary"
                                disabled={busy || !clientId}
                                onClick={async () => {
                                  if (!clientId) return;
                                  setBusy(true);
                                  setErrorMsg(null);
                                  try {
                                    await apiFetch(`/v1/invoices/${detail.id}/dispute-sent`, {
                                      method: 'POST',
                                      body: JSON.stringify({ note: 'Dispute logged from dashboard' }),
                                    });
                                    setStatusMsg('Dispute marked sent in audit log.');
                                    await refreshAll(clientId, detail.id);
                                  } catch (err) {
                                    setErrorMsg(
                                      err instanceof Error ? err.message : 'Dispute log failed',
                                    );
                                  } finally {
                                    setBusy(false);
                                  }
                                }}
                              >
                                Mark Sent
                              </button>
                            </div>
                            <pre
                              style={{
                                background: '#ffffff',
                                border: '1px solid rgba(0,0,0,0.08)',
                                borderRadius: 10,
                                padding: 12,
                                fontSize: '0.78rem',
                                color: '#515154',
                                whiteSpace: 'pre-wrap',
                              }}
                            >
                              {detail.disputeEmailDraft}
                            </pre>
                          </div>
                        </details>
                      )}

                      <details className="apple-disclosure">
                        <summary>Source Invoice PDF Preview</summary>
                        <div style={{ marginTop: 10 }}>
                          <PdfPreviewBox
                            invoiceId={detail.id}
                            invoiceNumber={detail.invoiceNumber}
                          />
                        </div>
                      </details>

                      <details className="apple-disclosure">
                        <summary>Audit History ({detail.auditLogs.length})</summary>
                        <div style={{ marginTop: 8, fontSize: '0.8rem', color: '#6e6e73' }}>
                          {detail.auditLogs.map((a) => (
                            <div key={a.id} style={{ padding: '4px 0' }}>
                              • <strong style={{ color: '#1d1d1f' }}>{a.action}</strong> ({a.actorType})
                              {a.reason ? ` — "${a.reason}"` : ''}
                            </div>
                          ))}
                        </div>
                      </details>
                    </div>
                  )}
                </section>
              </div>
            </>
          )}

          {/* TAB 2: PURCHASE ORDERS & RECEIPTS */}
          {tab === 'pos' && (
            <section className="apple-card">
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 12,
                  marginBottom: 18,
                }}
              >
                <div>
                  <h2 style={{ fontSize: '1.15rem', fontWeight: 700 }}>
                    Purchase Orders &amp; Goods Receipts
                  </h2>
                  <p style={{ fontSize: '0.86rem', color: '#6e6e73' }}>
                    Upload your PO and GRN CSV exports, or download sample templates.
                  </p>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <label htmlFor="po-csv-upload" className="apple-btn-primary" style={{ cursor: 'pointer' }}>
                    <UploadIcon />
                    <span>Upload PO CSV</span>
                    <input
                      id="po-csv-upload"
                      name="poCsv"
                      type="file"
                      accept=".csv,text/csv"
                      hidden
                      disabled={busy || !clientId}
                      onChange={(e) => handleCsvUpload(e, 'purchase-orders-csv')}
                    />
                  </label>
                  <label htmlFor="grn-csv-upload" className="apple-btn-secondary" style={{ cursor: 'pointer' }}>
                    <UploadIcon />
                    <span>Upload Receipt CSV</span>
                    <input
                      id="grn-csv-upload"
                      name="grnCsv"
                      type="file"
                      accept=".csv,text/csv"
                      hidden
                      disabled={busy || !clientId}
                      onChange={(e) => handleCsvUpload(e, 'receipts-csv')}
                    />
                  </label>
                  <button
                    type="button"
                    className="apple-btn-secondary"
                    onClick={() =>
                      downloadSampleCsv(
                        'sample_pos.csv',
                        'po_number,vendor_name,currency,line_no,item_code,description,ordered_qty,uom,unit_price\nPO-2001,Global Fasteners,USD,1,BOLT-8,Stainless Steel Bolt M8,500,each,1.25\n',
                      )
                    }
                  >
                    Sample PO CSV
                  </button>
                  <button
                    type="button"
                    className="apple-btn-secondary"
                    onClick={() =>
                      downloadSampleCsv(
                        'sample_receipts.csv',
                        'receipt_number,po_number,vendor_name,line_no,received_qty,accepted_qty,uom\nGRN-901,PO-2001,Global Fasteners,1,500,480,each\n',
                      )
                    }
                  >
                    Sample Receipt CSV
                  </button>
                </div>
              </div>

              {pos.length === 0 ? (
                <p style={{ color: '#6e6e73', fontSize: '0.9rem' }}>No Purchase Orders imported yet.</p>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>PO Number</th>
                        <th>Vendor</th>
                        <th>Lines</th>
                        <th>Accepted Receipt Qty</th>
                        <th>Total Value</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pos.map((po) => (
                        <tr key={po.id}>
                          <td>
                            <strong>{po.poNumber}</strong>
                          </td>
                          <td>{po.vendorName}</td>
                          <td>{po.lineCount}</td>
                          <td>{po.acceptedQtySum}</td>
                          <td>{formatMinor(po.totalMinor, po.currency)}</td>
                          <td>
                            <span className="badge pill-ok">{po.status}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {/* TAB 3: VENDORS */}
          {tab === 'vendors' && (
            <section className="apple-card">
              <h2 style={{ fontSize: '1.15rem', fontWeight: 700, marginBottom: 14 }}>Supplier Master</h2>
              {vendors.length === 0 ? (
                <p style={{ color: '#6e6e73', fontSize: '0.9rem' }}>
                  No vendors yet. Import a PO or run the sample demo to create suppliers.
                </p>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Vendor Name</th>
                      <th>Currency</th>
                      <th>Status</th>
                      <th>Added</th>
                    </tr>
                  </thead>
                  <tbody>
                    {vendors.map((v) => (
                      <tr key={v.id}>
                        <td>
                          <strong>{v.name}</strong>
                        </td>
                        <td>{v.currency ?? 'USD'}</td>
                        <td>
                          <span className="badge pill-ok">{v.status}</span>
                        </td>
                        <td style={{ color: '#6e6e73' }}>
                          {new Date(v.createdAt).toLocaleDateString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          )}

          {/* TAB 4: DEDICATED BILLING & PLAN SECTION (Separate from Sidebar) */}
          {tab === 'billing' && (
            <div style={{ display: 'grid', gap: 18 }}>
              <section className="apple-card">
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 12,
                  }}
                >
                  <div>
                    <div style={{ fontSize: '0.78rem', fontWeight: 600, color: '#6e6e73' }}>
                      SUBSCRIPTION &amp; USAGE
                    </div>
                    <h2 style={{ fontSize: '1.35rem', fontWeight: 700, marginTop: 2 }}>
                      Current Plan:{' '}
                      <span style={{ textTransform: 'uppercase', color: '#0071e3' }}>{billingPlan}</span>
                    </h2>
                    {billingUsage && (
                      <p style={{ fontSize: '0.86rem', color: '#515154', marginTop: 4 }}>
                        Status: <strong>{billingUsage.subscription_status}</strong> · Docs:{' '}
                        <strong>
                          {billingUsage.usage.docs_this_month} / {billingUsage.entitlements.docs_per_month}
                        </strong>{' '}
                        · Clients:{' '}
                        <strong>
                          {billingUsage.usage.clients} / {billingUsage.entitlements.max_clients}
                        </strong>{' '}
                        · Seats:{' '}
                        <strong>
                          {billingUsage.usage.users} / {billingUsage.entitlements.max_users}
                        </strong>
                        {billingPlan === 'pilot' &&
                          ` (Pilot: ${billingUsage.pilot_docs_used}/${billingUsage.pilot_docs_limit})`}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    className="apple-btn-secondary"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setErrorMsg(null);
                      try {
                        const res = await apiFetch<{ link: string }>('/v1/billing/portal', {
                          method: 'POST',
                          headers: totpCode.trim() ? { 'X-TOTP-Code': totpCode.trim() } : {},
                        });
                        window.location.href = res.link;
                      } catch (err) {
                        setErrorMsg(err instanceof Error ? err.message : 'Portal failed');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Manage Billing Portal
                  </button>
                </div>
              </section>

              <div className="grid-3">
                {(
                  [
                    {
                      key: 'starter' as const,
                      title: 'Starter',
                      price: '$49',
                      desc: '5 QuickBooks entities · 100 docs/mo · 5 seats',
                    },
                    {
                      key: 'pro' as const,
                      title: 'Pro',
                      price: '$129',
                      desc: '25 QuickBooks entities · 1,000 docs/mo · 20 seats + 2FA',
                      popular: true,
                    },
                    {
                      key: 'enterprise' as const,
                      title: 'Enterprise',
                      price: '$299',
                      desc: '500 entities · 10,000 docs/mo · 200 seats + audit exports',
                    },
                  ] as const
                ).map((tier) => {
                  const isCurrent = billingPlan === tier.key;
                  const isPopular = 'popular' in tier && tier.popular;
                  return (
                    <article
                      key={tier.key}
                      className="apple-card"
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'space-between',
                        gap: 16,
                        border: isPopular ? '1.5px solid #0071e3' : undefined,
                      }}
                    >
                      <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <strong style={{ fontSize: '1.05rem' }}>{tier.title}</strong>
                          {isPopular && <span className="badge pill-ok">Popular</span>}
                        </div>
                        <div style={{ fontSize: '2rem', fontWeight: 700, margin: '8px 0 4px' }}>
                          {tier.price}
                          <span style={{ fontSize: '0.88rem', fontWeight: 500, color: '#6e6e73' }}>
                            /mo
                          </span>
                        </div>
                        <p style={{ fontSize: '0.86rem', color: '#515154' }}>{tier.desc}</p>
                      </div>
                      <button
                        type="button"
                        className={isPopular ? 'apple-btn-primary' : 'apple-btn-secondary'}
                        style={{ width: '100%' }}
                        disabled={busy || isCurrent}
                        onClick={async () => {
                          setBusy(true);
                          setErrorMsg(null);
                          try {
                            const res = await apiFetch<{ checkoutUrl: string }>('/v1/billing/checkout', {
                              method: 'POST',
                              headers: totpCode.trim() ? { 'X-TOTP-Code': totpCode.trim() } : {},
                              body: JSON.stringify({ planCode: tier.key }),
                            });
                            window.location.href = res.checkoutUrl;
                          } catch (err) {
                            setErrorMsg(err instanceof Error ? err.message : 'Checkout failed');
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        {isCurrent ? 'Current Plan' : `Upgrade to ${tier.title}`}
                      </button>
                    </article>
                  );
                })}
              </div>
            </div>
          )}

          {/* TAB 5: WORKSPACE, QUICKBOOKS & POLICIES (Cleanly Separated from Billing) */}
          {tab === 'settings' && (
            <div className="grid-2" style={{ alignItems: 'start' }}>
              <article className="apple-card">
                <h3 style={{ fontSize: '1.05rem', fontWeight: 700, marginBottom: 10 }}>
                  QuickBooks Online &amp; Ingestion Alias
                </h3>
                <p style={{ fontSize: '0.84rem', color: '#515154', marginBottom: 10 }}>
                  Forward supplier PDFs to this client&apos;s dedicated inbox alias:
                </p>
                <code
                  style={{
                    display: 'block',
                    padding: 10,
                    background: '#f5f5f7',
                    borderRadius: 10,
                    fontSize: '0.8rem',
                    wordBreak: 'break-all',
                    marginBottom: 10,
                  }}
                >
                  {activeClient?.ingestion_alias}
                </code>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
                  <button
                    type="button"
                    className="apple-btn-secondary"
                    onClick={() => navigator.clipboard.writeText(activeClient?.ingestion_alias ?? '')}
                  >
                    Copy Email Alias
                  </button>
                  {!qboConnected ? (
                    <button
                      type="button"
                      className="apple-btn-primary"
                      disabled={busy || !clientId}
                      onClick={async () => {
                        if (!clientId) return;
                        setBusy(true);
                        setErrorMsg(null);
                        try {
                          const res = await apiFetch<{ url: string }>(
                            `/v1/qbo/connect-url?clientId=${clientId}`,
                          );
                          window.location.href = res.url;
                        } catch (err) {
                          setErrorMsg(err instanceof Error ? err.message : 'QBO connect failed');
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Connect QuickBooks Online
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="apple-btn-secondary"
                      disabled={busy || !clientId}
                      onClick={async () => {
                        if (!clientId) return;
                        setBusy(true);
                        setErrorMsg(null);
                        try {
                          await apiFetch('/v1/qbo/disconnect', {
                            method: 'POST',
                            body: JSON.stringify({ clientId }),
                          });
                          setQboConnected(false);
                          setStatusMsg('QuickBooks disconnected.');
                        } catch (err) {
                          setErrorMsg(err instanceof Error ? err.message : 'QBO disconnect failed');
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Disconnect QuickBooks
                    </button>
                  )}
                </div>

                <hr style={{ margin: '16px 0', borderColor: 'rgba(0,0,0,0.08)' }} />
                <h4 style={{ fontSize: '0.94rem', fontWeight: 700, marginBottom: 8 }}>
                  Add Client Workspace
                </h4>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <input
                    id="new-client-name"
                    name="newClientName"
                    type="text"
                    className="apple-input"
                    style={{ flex: '1 1 180px' }}
                    placeholder="Client Name (e.g. Acme Corp)"
                    value={newClientName}
                    onChange={(e) => setNewClientName(e.target.value)}
                  />
                  <input
                    id="new-client-currency"
                    name="newClientCurrency"
                    type="text"
                    className="apple-input"
                    value={newClientCurrency}
                    onChange={(e) => setNewClientCurrency(e.target.value.toUpperCase())}
                    maxLength={3}
                    style={{ width: 76 }}
                  />
                  <button
                    type="button"
                    className="apple-btn-primary"
                    disabled={busy || !newClientName.trim()}
                    onClick={async () => {
                      setBusy(true);
                      setErrorMsg(null);
                      try {
                        const created = await apiFetch<{ id: string }>('/v1/clients', {
                          method: 'POST',
                          body: JSON.stringify({
                            displayName: newClientName.trim(),
                            defaultCurrency: newClientCurrency || 'USD',
                          }),
                        });
                        setNewClientName('');
                        const freshMe = await apiFetch<MeResponse>('/v1/auth/me');
                        setMe(freshMe);
                        setSelectedClientId(created.id);
                        await refreshAll(created.id);
                        setStatusMsg('Client created.');
                      } catch (err) {
                        setErrorMsg(err instanceof Error ? err.message : 'Create client failed');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Create
                  </button>
                </div>

                <hr style={{ margin: '16px 0', borderColor: 'rgba(0,0,0,0.08)' }} />
                <h4 style={{ fontSize: '0.94rem', fontWeight: 700, marginBottom: 8 }}>
                  Two-Factor Security (TOTP)
                </h4>
                <button
                  type="button"
                  className="apple-btn-secondary"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setErrorMsg(null);
                    try {
                      const res = await apiFetch<{
                        secret: string;
                        otpauthUri: string;
                        recoveryCodes: string[];
                      }>('/v1/auth/totp/enroll', { method: 'POST' });
                      setTotpEnrollData(res);
                      setStatusMsg('TOTP secret generated. Verify code below.');
                    } catch (err) {
                      setErrorMsg(err instanceof Error ? err.message : 'TOTP enroll failed');
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  {me.user.totpEnabled ? 'Re-enroll TOTP 2FA' : 'Enable TOTP 2FA'}
                </button>
                {totpEnrollData && (
                  <div style={{ marginTop: 10, fontSize: '0.78rem', wordBreak: 'break-all' }}>
                    <div>
                      Secret: <code>{totpEnrollData.secret}</code>
                    </div>
                    <div style={{ marginBottom: 8 }}>
                      Recovery: {totpEnrollData.recoveryCodes.join(', ')}
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        id="totp-verify-code"
                        name="totpVerifyCode"
                        type="text"
                        className="apple-input"
                        placeholder="6-digit code"
                        maxLength={8}
                        value={totpVerifyCode}
                        onChange={(e) => setTotpVerifyCode(e.target.value)}
                        style={{ width: 130 }}
                      />
                      <button
                        type="button"
                        className="apple-btn-primary"
                        disabled={busy || !totpVerifyCode.trim()}
                        onClick={async () => {
                          setBusy(true);
                          setErrorMsg(null);
                          try {
                            await apiFetch('/v1/auth/totp/verify', {
                              method: 'POST',
                              body: JSON.stringify({ code: totpVerifyCode.trim() }),
                            });
                            setTotpEnrollData(null);
                            setTotpVerifyCode('');
                            setMe((prev) =>
                              prev ? { ...prev, user: { ...prev.user, totpEnabled: true } } : prev,
                            );
                            setStatusMsg('TOTP 2FA verified and activated.');
                          } catch (err) {
                            setErrorMsg(
                              err instanceof Error ? err.message : 'TOTP verification failed',
                            );
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        Activate
                      </button>
                    </div>
                  </div>
                )}
              </article>

              <article className="apple-card">
                <h3 style={{ fontSize: '1.05rem', fontWeight: 700, marginBottom: 10 }}>
                  Tolerance Policy &amp; UOM Rules
                </h3>
                <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
                  <label htmlFor="price-tol-bps" style={{ fontSize: '0.78rem', fontWeight: 600 }}>
                    Price Tolerance (bps)
                    <input
                      id="price-tol-bps"
                      name="priceTolBps"
                      type="number"
                      min={0}
                      max={5000}
                      className="apple-input"
                      value={priceTolBps}
                      onChange={(e) => setPriceTolBps(Number(e.target.value))}
                      style={{ width: 110, marginTop: 4 }}
                    />
                  </label>
                  <label htmlFor="max-ship-bps" style={{ fontSize: '0.78rem', fontWeight: 600 }}>
                    Max Shipping (bps)
                    <input
                      id="max-ship-bps"
                      name="maxShippingPctBps"
                      type="number"
                      min={0}
                      max={10000}
                      className="apple-input"
                      value={maxShippingPctBps}
                      onChange={(e) => setMaxShippingPctBps(Number(e.target.value))}
                      style={{ width: 110, marginTop: 4 }}
                    />
                  </label>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12, fontSize: '0.82rem' }}>
                  <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input
                      type="checkbox"
                      checked={allowShippingWithoutPo}
                      onChange={(e) => setAllowShippingWithoutPo(e.target.checked)}
                    />
                    Allow shipping charges without PO line
                  </label>
                  <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input
                      type="checkbox"
                      checked={autoApproveMatched}
                      onChange={(e) => setAutoApproveMatched(e.target.checked)}
                    />
                    Auto-approve clean 3-way matches
                  </label>
                  <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input
                      type="checkbox"
                      checked={requireSecondApprover}
                      onChange={(e) => setRequireSecondApprover(e.target.checked)}
                    />
                    Require second approver (Maker-Checker)
                  </label>
                </div>

                <label htmlFor="uom-aliases" style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, marginBottom: 10 }}>
                  UOM Aliases (e.g. pcs=each)
                  <textarea
                    id="uom-aliases"
                    name="uomAliases"
                    rows={2}
                    className="apple-input"
                    value={uomAliasesText}
                    onChange={(e) => setUomAliasesText(e.target.value)}
                    placeholder="pcs=each&#10;box=case"
                    style={{ marginTop: 4, fontSize: '0.8rem' }}
                  />
                </label>

                <button
                  type="button"
                  className="apple-btn-primary"
                  disabled={busy || !clientId}
                  onClick={async () => {
                    if (!clientId) return;
                    setBusy(true);
                    setErrorMsg(null);
                    try {
                      const uomAliases = uomAliasesText
                        .split(/\r?\n/)
                        .map((line) => line.trim())
                        .filter(Boolean)
                        .map((line) => {
                          const [alias, canonical] = line.split('=').map((s) => s.trim());
                          return alias && canonical ? { alias, canonicalUom: canonical } : null;
                        })
                        .filter((x): x is { alias: string; canonicalUom: string } => x !== null);
                      await apiFetch('/v1/policies', {
                        method: 'PUT',
                        body: JSON.stringify({
                          clientId,
                          maxPriceVarianceBps: priceTolBps,
                          allowShippingWithoutPo,
                          maxShippingPctOfSubtotal: maxShippingPctBps,
                          autoApproveMatched,
                          requireSecondApprover,
                          uomAliases,
                        }),
                      });
                      setStatusMsg('Reconciliation tolerance policy saved.');
                    } catch (err) {
                      setErrorMsg(err instanceof Error ? err.message : 'Save policy failed');
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Save Policy
                </button>

                {(me.user.role === 'owner' || me.user.role === 'admin') && (
                  <>
                    <hr style={{ margin: '18px 0', borderColor: 'rgba(0,0,0,0.08)' }} />
                    <h4 style={{ fontSize: '0.94rem', fontWeight: 700, marginBottom: 8 }}>
                      Team &amp; Approvers
                    </h4>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
                      <input
                        id="invite-name"
                        name="inviteName"
                        type="text"
                        className="apple-input"
                        placeholder="Full Name"
                        value={inviteName}
                        onChange={(e) => setInviteName(e.target.value)}
                        style={{ flex: '1 1 120px' }}
                      />
                      <input
                        id="invite-email"
                        name="inviteEmail"
                        type="email"
                        className="apple-input"
                        placeholder="Email"
                        value={inviteEmail}
                        onChange={(e) => setInviteEmail(e.target.value)}
                        style={{ flex: '1 1 150px' }}
                      />
                      <select
                        id="invite-role"
                        name="inviteRole"
                        className="apple-input"
                        style={{ width: 'auto' }}
                        value={inviteRole}
                        onChange={(e) =>
                          setInviteRole(
                            e.target.value as
                              | 'bookkeeper'
                              | 'reviewer'
                              | 'read_only'
                              | 'admin'
                              | 'owner',
                          )
                        }
                      >
                        <option value="bookkeeper">Bookkeeper</option>
                        <option value="reviewer">Reviewer</option>
                        <option value="read_only">Read Only</option>
                        <option value="admin">Admin</option>
                        {me.user.role === 'owner' && <option value="owner">Owner</option>}
                      </select>
                      <button
                        type="button"
                        className="apple-btn-primary"
                        disabled={busy || !inviteEmail.trim() || !inviteName.trim()}
                        onClick={async () => {
                          setBusy(true);
                          setErrorMsg(null);
                          try {
                            await apiFetch('/v1/team', {
                              method: 'POST',
                              body: JSON.stringify({
                                fullName: inviteName.trim(),
                                email: inviteEmail.trim(),
                                role: inviteRole,
                              }),
                            });
                            setInviteEmail('');
                            setInviteName('');
                            const t = await apiFetch<{ members: TeamMember[] }>('/v1/team');
                            setTeamMembers(t.members ?? []);
                            setStatusMsg('Team invite sent.');
                          } catch (err) {
                            setErrorMsg(err instanceof Error ? err.message : 'Invite failed');
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        Invite
                      </button>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: '0.8rem' }}>
                      {teamMembers.map((m) => (
                        <div
                          key={m.id}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 8,
                            padding: '8px 10px',
                            background: '#f5f5f7',
                            borderRadius: 10,
                          }}
                        >
                          <div>
                            <strong>{m.full_name}</strong> ({m.email})
                          </div>
                          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                            <select
                              aria-label={`Role for ${m.email}`}
                              value={m.role}
                              disabled={busy || m.user_id === me.user.id}
                              onChange={async (e) => {
                                const nextRole = e.target.value;
                                setBusy(true);
                                setErrorMsg(null);
                                try {
                                  await apiFetch(`/v1/team/${m.id}`, {
                                    method: 'PATCH',
                                    body: JSON.stringify({ role: nextRole }),
                                  });
                                  const t = await apiFetch<{ members: TeamMember[] }>('/v1/team');
                                  setTeamMembers(t.members ?? []);
                                  setStatusMsg(`Updated role for ${m.email}.`);
                                } catch (err) {
                                  setErrorMsg(
                                    err instanceof Error ? err.message : 'Role update failed',
                                  );
                                } finally {
                                  setBusy(false);
                                }
                              }}
                            >
                              <option value="read_only">read_only</option>
                              <option value="reviewer">reviewer</option>
                              <option value="bookkeeper">bookkeeper</option>
                              <option value="admin">admin</option>
                              <option value="owner">owner</option>
                            </select>
                            <button
                              type="button"
                              className="apple-btn-secondary"
                              style={{ padding: '4px 10px', fontSize: '0.74rem' }}
                              disabled={busy || m.user_id === me.user.id}
                              onClick={async () => {
                                const nextStatus = m.status === 'active' ? 'disabled' : 'active';
                                setBusy(true);
                                setErrorMsg(null);
                                try {
                                  await apiFetch(`/v1/team/${m.id}`, {
                                    method: 'PATCH',
                                    body: JSON.stringify({ status: nextStatus }),
                                  });
                                  const t = await apiFetch<{ members: TeamMember[] }>('/v1/team');
                                  setTeamMembers(t.members ?? []);
                                  setStatusMsg(`Member ${m.email} is now ${nextStatus}.`);
                                } catch (err) {
                                  setErrorMsg(
                                    err instanceof Error ? err.message : 'Status update failed',
                                  );
                                } finally {
                                  setBusy(false);
                                }
                              }}
                            >
                              {m.status === 'active' ? 'Disable' : 'Enable'}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </article>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
