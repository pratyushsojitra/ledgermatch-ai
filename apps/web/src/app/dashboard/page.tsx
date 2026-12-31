'use client';

import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { API_URL, apiFetch, extractApiError, getCsrfToken } from '../../lib/api';
import { BrandMarkSvg } from '../../components/Icons';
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

type TabKey = 'queue' | 'pos' | 'vendors' | 'integrations';

const ZERO_DECIMAL_CURRENCIES = new Set([
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'ISK',
  'JPY',
  'KMF',
  'KRW',
  'PYG',
  'RWF',
  'UGX',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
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
  for (let i = 0; i < exp; i++) {
    scale *= 10n;
  }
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
      return 'Ready to Approve';
    case 'needs_review':
      return 'Needs Review';
    case 'waiting_for_receipt':
      return 'Waiting Receipt';
    case 'approved':
      return 'Approved';
    case 'synced':
      return 'Synced to QBO';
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
  const [totpEnrollData, setTotpEnrollData] = useState<{ secret: string; otpauthUri: string; recoveryCodes: string[] } | null>(null);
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
  const [inviteRole, setInviteRole] = useState<'bookkeeper' | 'reviewer' | 'read_only' | 'admin' | 'owner'>('bookkeeper');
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
        setUomAliasesText(
          (p.uomAliases ?? []).map((u) => `${u.alias}=${u.canonical_uom}`).join('\n'),
        );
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

      setStatusMsg(`Reconciled ${invNum} against PO-1049 & GRN!`);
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
        setStatusMsg(`Queued ${file.name} for async extraction & reconciliation...`);
        for (let attempt = 0; attempt < 20; attempt++) {
          await new Promise((r) => setTimeout(r, 1500));
          const poll = await apiFetch<{ status: string }>(`/v1/invoices/${data.invoiceId}/status`).catch(() => null);
          if (poll && poll.status !== 'queued' && poll.status !== 'extracting') {
            break;
          }
        }
      }

      setStatusMsg(`Processed ${file.name}!`);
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
      setStatusMsg(`QBO bill sync queued (requestid: ${res.requestId}).`);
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
            Loading LedgerMatch workspace...
          </p>
        </div>
      </main>
    );
  }

  const activeClient = me.clients.find((c) => c.id === clientId) ?? me.clients[0];
  const pendingCount = invoices.filter((i) => i.status === 'needs_review' || i.status === 'ready_to_approve').length;
  const distinctCurrencies = new Set(invoices.map((i) => i.currency).filter(Boolean));
  const totalMinorSum = invoices.reduce((acc, i) => acc + BigInt(Math.trunc(i.totalMinor ?? 0)), 0n);
  const kpiTotalDisplay =
    distinctCurrencies.size > 1
      ? 'Mixed currencies'
      : formatMinor(totalMinorSum, [...distinctCurrencies][0] ?? 'USD');

  return (
    <div className="app-shell">
      {/* LEFT SIDEBAR */}
      <aside className="sidebar">
        <div>
          <Link href="/" className="brand">
            <span className="brand-mark">
              <BrandMarkSvg />
            </span>
            <span>LedgerMatch</span>
          </Link>

          <div
            style={{
              marginTop: 18,
              padding: '10px 12px',
              background: 'var(--bg)',
              border: '1px solid var(--border)',
              borderRadius: 10,
            }}
          >
            <div style={{ fontSize: '0.75rem', color: 'var(--muted)' }}>Active Firm &amp; Client</div>
            <div style={{ fontWeight: 700, fontSize: '0.92rem' }}>
              {me.tenant?.name ?? 'Workspace'}
            </div>
            <select
              value={clientId ?? ''}
              onChange={(e) => {
                const cid = e.target.value;
                setSelectedClientId(cid);
                setSelectedBulkIds([]);
                void refreshAll(cid);
                void refreshClientMeta(cid, me?.user.role);
              }}
              style={{ marginTop: 6, width: '100%', fontSize: '0.8rem' }}
            >
              {me.clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.display_name} ({c.default_currency})
                </option>
              ))}
            </select>
          </div>

          <nav className="sidebar-nav" aria-label="Workspace Sections">
            <button
              type="button"
              className={`sidebar-item ${tab === 'queue' ? 'active' : ''}`}
              onClick={() => setTab('queue')}
            >
              <span>Reconciliation Queue</span>
              {pendingCount > 0 && <span className="badge pill-warn">{pendingCount}</span>}
            </button>

            <button
              type="button"
              className={`sidebar-item ${tab === 'pos' ? 'active' : ''}`}
              onClick={() => setTab('pos')}
            >
              <span>Purchase Orders &amp; GRNs</span>
              <span style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>{pos.length}</span>
            </button>

            <button
              type="button"
              className={`sidebar-item ${tab === 'vendors' ? 'active' : ''}`}
              onClick={() => setTab('vendors')}
            >
              <span>Vendors</span>
              <span style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>{vendors.length}</span>
            </button>

            <button
              type="button"
              className={`sidebar-item ${tab === 'integrations' ? 'active' : ''}`}
              onClick={() => setTab('integrations')}
            >
              <span>Integrations &amp; Billing</span>
            </button>
          </nav>
        </div>

        <div style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
          <div style={{ fontSize: '0.82rem', fontWeight: 600 }}>{me.user.email}</div>
          <div style={{ fontSize: '0.76rem', color: 'var(--muted)', marginBottom: 10 }}>
            Role: {me.user.role} · Plan: {billingPlan}
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="btn btn-secondary"
            style={{ width: '100%' }}
          >
            Sign Out
          </button>
        </div>
      </aside>

      {/* MAIN CONTENT */}
      <main className="app-main">
        {/* Top Action Bar */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 14,
            marginBottom: 22,
          }}
        >
          <div>
            <h1 style={{ fontSize: '1.65rem', letterSpacing: '-0.02em' }}>
              {tab === 'queue' && 'AP Exception & 3-Way Match Queue'}
              {tab === 'pos' && 'Purchase Orders & Goods Receipts'}
              {tab === 'vendors' && 'Supplier Directory'}
              {tab === 'integrations' && 'QuickBooks Online, Email Alias & Billing'}
            </h1>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            <label className="btn btn-secondary" style={{ cursor: 'pointer' }}>
              Upload PO CSV
              <input
                type="file"
                accept=".csv,text/csv"
                hidden
                disabled={busy || !clientId}
                onChange={(e) => handleCsvUpload(e, 'purchase-orders-csv')}
              />
            </label>
            <label className="btn btn-secondary" style={{ cursor: 'pointer' }}>
              Upload Receipt CSV
              <input
                type="file"
                accept=".csv,text/csv"
                hidden
                disabled={busy || !clientId}
                onChange={(e) => handleCsvUpload(e, 'receipts-csv')}
              />
            </label>
            <label className="btn btn-secondary" style={{ cursor: 'pointer' }}>
              Upload Invoice PDF
              <input
                type="file"
                accept="application/pdf,.pdf"
                hidden
                disabled={busy || !clientId}
                onChange={handlePdfUpload}
              />
            </label>
            <button
              type="button"
              onClick={runSampleDemo}
              disabled={busy || !clientId}
              className="btn btn-primary"
            >
              {busy ? <Spinner size={15} label="Running..." /> : '+ Run Live Demo'}
            </button>
          </div>
        </div>

        {statusMsg && (
          <div
            className="badge pill-ok"
            style={{ display: 'block', padding: '10px 14px', borderRadius: 10, marginBottom: 16 }}
          >
            {statusMsg}
          </div>
        )}
        {errorMsg && (
          <div
            className="error-box"
            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}
          >
            <span>{errorMsg}</span>
            {(errorMsg.includes('QUOTA') || errorMsg.includes('LIMIT') || errorMsg.includes('PILOT')) && (
              <button
                type="button"
                className="btn btn-primary"
                style={{ padding: '4px 12px', fontSize: '0.8rem', whiteSpace: 'nowrap' }}
                onClick={() => setTab('integrations')}
              >
                Upgrade Plan →
              </button>
            )}
          </div>
        )}

        {me.user.emailVerified === false && (
          <div
            className="card"
            style={{
              marginBottom: 16,
              borderColor: 'var(--warning)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 10,
            }}
          >
            <span style={{ fontSize: '0.88rem' }}>
              Please verify your email address to unlock PDF uploads and QuickBooks sync.
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setErrorMsg(null);
                  try {
                    await apiFetch('/v1/auth/resend-verification', { method: 'POST' });
                    setStatusMsg('Verification email resent. Check your inbox or dev console.');
                  } catch (err) {
                    setErrorMsg(err instanceof Error ? err.message : 'Resend failed');
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Resend Verification
              </button>
              <Link href="/verify-email" className="btn btn-primary">
                Enter Token
              </Link>
            </div>
          </div>
        )}

        {/* Simple 3-Step Client Workflow Guide */}
        {(pos.length === 0 || invoices.length === 0) && (
          <div
            className="card"
            style={{
              marginBottom: 18,
              borderColor: 'var(--primary)',
              background: 'var(--surface-2)',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 10,
                marginBottom: 10,
              }}
            >
              <strong>Quick Start: Simple 3-Step Invoice Matching</strong>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ padding: '4px 10px', fontSize: '0.78rem' }}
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
                  className="btn btn-secondary"
                  style={{ padding: '4px 10px', fontSize: '0.78rem' }}
                  onClick={() =>
                    downloadSampleCsv(
                      'sample_receipts.csv',
                      'receipt_number,po_number,vendor_name,line_no,received_qty,accepted_qty,uom\nGRN-901,PO-2001,Global Fasteners,1,500,480,each\n',
                    )
                  }
                >
                  Sample Receipt CSV
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ padding: '4px 12px', fontSize: '0.78rem' }}
                  disabled={busy || !clientId}
                  onClick={runSampleDemo}
                >
                  + Try 1-Click Live Demo
                </button>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', fontSize: '0.84rem', color: 'var(--muted)' }}>
              <span>{pos.length > 0 ? '✅' : '1️⃣'} Upload PO &amp; Receipt CSV ({pos.length} POs)</span>
              <span>{invoices.length > 0 ? '✅' : '2️⃣'} Upload Vendor Invoice PDF (or forward to alias)</span>
              <span>3️⃣ Fix any price/qty mismatch &amp; Approve to QuickBooks / CSV</span>
            </div>
          </div>
        )}

        {/* KPI Cards */}
        <div className="grid-4" style={{ marginBottom: 24 }}>
          <article className="card">
            <p style={{ fontSize: '0.8rem', marginBottom: 4 }}>Invoices Processed</p>
            <h3 style={{ fontSize: '1.55rem' }}>{invoices.length}</h3>
          </article>
          <article className="card">
            <p style={{ fontSize: '0.8rem', marginBottom: 4 }}>Needs Review</p>
            <h3
              style={{
                fontSize: '1.55rem',
                color: pendingCount > 0 ? 'var(--warning)' : 'var(--accent)',
              }}
            >
              {pendingCount}
            </h3>
          </article>
          <article className="card">
            <p style={{ fontSize: '0.8rem', marginBottom: 4 }}>Total Payables Tracked</p>
            <h3 style={{ fontSize: '1.45rem' }}>{kpiTotalDisplay}</h3>
          </article>
          <article className="card">
            <p style={{ fontSize: '0.8rem', marginBottom: 4 }}>Open POs / Vendors</p>
            <h3 style={{ fontSize: '1.45rem' }}>
              {pos.length} / {vendors.length}
            </h3>
          </article>
        </div>

        {/* TAB 1: RECONCILIATION QUEUE */}
        {tab === 'queue' && (
          <div className="grid-2" style={{ alignItems: 'start', gridTemplateColumns: '0.9fr 1.1fr' }}>
            {/* Left Pane: Filterable Queue */}
            <section className="card">
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
                {(
                  [
                    'all',
                    'ready_to_approve',
                    'needs_review',
                    'waiting_for_receipt',
                    'approved',
                    'synced',
                    'rejected',
                    'quota_exceeded',
                  ] as const
                ).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setFilterStatus(s)}
                    className={`btn ${filterStatus === s ? 'btn-primary' : 'btn-secondary'}`}
                    style={{ padding: '5px 10px', fontSize: '0.76rem' }}
                  >
                    {formatInvoiceStatus(s)}
                  </button>
                ))}
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ padding: '5px 10px', fontSize: '0.76rem' }}
                  disabled={busy || !clientId || selectedBulkIds.length === 0}
                  onClick={async () => {
                    if (!clientId || selectedBulkIds.length === 0) return;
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
                      setStatusMsg(
                        `Approved ${res.approvedIds.length} invoice(s)` +
                          (res.skippedIds.length > 0 ? ` (${res.skippedIds.length} skipped)` : '.'),
                      );
                      await refreshAll(clientId);
                    } catch (err) {
                      setErrorMsg(err instanceof Error ? err.message : 'Bulk approve failed');
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Bulk Approve ({selectedBulkIds.length})
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ padding: '5px 10px', fontSize: '0.76rem' }}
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
                  Export Approved CSV
                </button>
              </div>

              <div className="form-group" style={{ marginBottom: 12 }}>
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search invoice # or vendor..."
                />
              </div>

              {filteredInvoices.length === 0 ? (
                <div style={{ padding: '24px 0', textAlign: 'center', color: 'var(--muted)' }}>
                  <p style={{ marginBottom: 12 }}>
                    No invoices match this filter. Click <strong>+ Run Live Demo</strong> to test a
                    real 3-way PO + Receipt mismatch!
                  </p>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {filteredInvoices.map((inv) => (
                    <div
                      key={inv.id}
                      style={{
                        display: 'flex',
                        gap: 8,
                        alignItems: 'center',
                        padding: 12,
                        borderRadius: 10,
                        border:
                          selectedId === inv.id
                            ? '1px solid var(--primary)'
                            : '1px solid var(--border)',
                        background: selectedId === inv.id ? 'var(--surface-2)' : 'var(--bg)',
                      }}
                    >
                      {inv.status === 'ready_to_approve' && (
                        <input
                          type="checkbox"
                          aria-label={`Select ${inv.invoiceNumber ?? inv.id}`}
                          checked={selectedBulkIds.includes(inv.id)}
                          onChange={(e) => {
                            setSelectedBulkIds((prev) =>
                              e.target.checked ? [...prev, inv.id] : prev.filter((id) => id !== inv.id),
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
                          color: 'var(--text)',
                          cursor: 'pointer',
                          padding: 0,
                        }}
                      >
                        <div
                          style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}
                        >
                          <strong>{inv.invoiceNumber ?? 'Unnumbered'}</strong>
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
                            color: 'var(--muted)',
                            fontSize: '0.84rem',
                          }}
                        >
                          <span>{inv.vendorName ?? 'Unknown Vendor'}</span>
                          <span>{formatMinor(inv.totalMinor, inv.currency)}</span>
                        </div>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Right Pane: Line Detail, Exceptions, Dispute Draft & Audit */}
            <section className="card">
              {!detail ? (
                <p>Select an invoice from the queue to inspect line items and exceptions.</p>
              ) : (
                <div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: 14,
                    }}
                  >
                    <div>
                      <h2 style={{ fontSize: '1.15rem' }}>{detail.invoiceNumber}</h2>
                      <span style={{ color: 'var(--muted)', fontSize: '0.84rem' }}>
                        {detail.vendorName} · PO: {detail.poNumberCandidates.join(', ') || 'None'} ·
                        v{detail.rowVersion}
                      </span>
                    </div>
                    <span className="badge pill-warn">{detail.matchStatus}</span>
                  </div>

                  {detail.exceptions.length > 0 && (
                    <div style={{ marginBottom: 16 }}>
                      <strong style={{ fontSize: '0.86rem', color: 'var(--warning)' }}>
                        Flagged Discrepancies
                      </strong>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
                        {detail.exceptions.map((ex) => (
                          <span key={ex.id} className="badge pill-danger">
                            {ex.exceptionCode} ({ex.status})
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  <div
                    style={{
                      background: 'var(--bg)',
                      border: '1px solid var(--border)',
                      borderRadius: 10,
                      overflowX: 'auto',
                      marginBottom: 16,
                    }}
                  >
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>#</th>
                          <th>Description</th>
                          <th>Qty</th>
                          <th>Unit Price</th>
                          <th>Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.lines.map((line) => (
                          <tr key={line.id}>
                            <td>{line.lineNo}</td>
                            <td>
                              <strong>{line.description}</strong>
                              <div style={{ fontSize: '0.76rem', color: 'var(--muted)' }}>
                                SKU: {line.itemCode ?? '-'} · Page {line.evidencePage ?? 1}
                              </div>
                            </td>
                            <td>
                              <input
                                type="text"
                                defaultValue={(line.quantity ?? '0').replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1')}
                                style={{ width: 82, fontSize: '0.8rem' }}
                                onBlur={async (e) => {
                                  const nextQty = e.target.value.trim();
                                  if (!nextQty || nextQty === (line.quantity ?? '0') || !clientId) return;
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
                                    setErrorMsg(err instanceof Error ? err.message : 'Line update failed');
                                  }
                                }}
                              />{' '}
                              {line.uom}
                            </td>
                            <td>
                              <input
                                type="number"
                                min={0}
                                title="Unit price in minor units"
                                defaultValue={line.unitPriceMinor ?? 0}
                                style={{ width: 84, fontSize: '0.8rem' }}
                                onBlur={async (e) => {
                                  const nextPrice = Number(e.target.value);
                                  if (!Number.isInteger(nextPrice) || nextPrice < 0 || nextPrice === line.unitPriceMinor || !clientId) {
                                    return;
                                  }
                                  try {
                                    await apiFetch(`/v1/invoices/${detail.id}/lines`, {
                                      method: 'PATCH',
                                      body: JSON.stringify({
                                        lines: [{ id: line.id, unitPriceMinor: nextPrice }],
                                      }),
                                    });
                                    setStatusMsg(`Updated line #${line.lineNo} unit price & re-reconciled.`);
                                    await refreshAll(clientId, detail.id);
                                  } catch (err) {
                                    setErrorMsg(err instanceof Error ? err.message : 'Line price update failed');
                                  }
                                }}
                              />
                              <div style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>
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

                  <div style={{ marginBottom: 16 }}>
                    <strong style={{ fontSize: '0.86rem', display: 'block', marginBottom: 6 }}>
                      Source Invoice PDF Preview
                    </strong>
                    <iframe
                      title={`Invoice PDF ${detail.invoiceNumber ?? detail.id}`}
                      src={`${API_URL}/v1/invoices/${detail.id}/pdf`}
                      style={{
                        width: '100%',
                        height: 260,
                        border: '1px solid var(--border)',
                        borderRadius: 8,
                        background: '#fff',
                      }}
                    />
                  </div>

                  {detail.disputeEmailDraft && (
                    <div style={{ marginBottom: 16 }}>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          marginBottom: 6,
                        }}
                      >
                        <strong style={{ fontSize: '0.86rem' }}>
                          1-Click Vendor Dispute Draft
                        </strong>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            style={{ padding: '4px 10px', fontSize: '0.78rem' }}
                            onClick={() =>
                              navigator.clipboard.writeText(detail.disputeEmailDraft ?? '')
                            }
                          >
                            Copy Email
                          </button>
                          <a
                            className="btn btn-secondary"
                            style={{ padding: '4px 10px', fontSize: '0.78rem' }}
                            href={`mailto:?subject=${encodeURIComponent(
                              `Invoice ${detail.invoiceNumber ?? detail.id} Discrepancy`,
                            )}&body=${encodeURIComponent(detail.disputeEmailDraft ?? '')}`}
                          >
                            Open Mail App
                          </a>
                          <button
                            type="button"
                            className="btn btn-secondary"
                            style={{ padding: '4px 10px', fontSize: '0.78rem' }}
                            disabled={busy || !clientId}
                            onClick={async () => {
                              if (!clientId) return;
                              setBusy(true);
                              setErrorMsg(null);
                              try {
                                await apiFetch(`/v1/invoices/${detail.id}/dispute-sent`, {
                                  method: 'POST',
                                  body: JSON.stringify({ note: 'Vendor dispute logged from dashboard' }),
                                });
                                setStatusMsg('Dispute marked as sent and recorded in audit log.');
                                await refreshAll(clientId, detail.id);
                              } catch (err) {
                                setErrorMsg(err instanceof Error ? err.message : 'Dispute log failed');
                              } finally {
                                setBusy(false);
                              }
                            }}
                          >
                            Mark Sent
                          </button>
                        </div>
                      </div>
                      <pre
                        style={{
                          background: 'var(--bg)',
                          border: '1px solid var(--border)',
                          borderRadius: 8,
                          padding: 10,
                          fontSize: '0.78rem',
                          color: 'var(--muted)',
                          whiteSpace: 'pre-wrap',
                        }}
                      >
                        {detail.disputeEmailDraft}
                      </pre>
                    </div>
                  )}

                  <div className="form-group">
                    <label htmlFor="overrideReason">
                      Reviewer Reason (required for Tolerance Override)
                    </label>
                    <input
                      id="overrideReason"
                      type="text"
                      value={overrideReason}
                      onChange={(e) => setOverrideReason(e.target.value)}
                      placeholder="e.g. Buyer approved 3.2% price hike per quote Q-883"
                    />
                  </div>

                  {me.user.totpEnabled && (
                    <div className="form-group">
                      <label htmlFor="totpCode">2FA Authenticator Code (TOTP)</label>
                      <input
                        id="totpCode"
                        type="text"
                        value={totpCode}
                        onChange={(e) => setTotpCode(e.target.value)}
                        placeholder="6-digit code"
                        maxLength={8}
                      />
                    </div>
                  )}

                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 18 }}>
                    {detail.status === 'ready_to_approve' && (
                      <button
                        type="button"
                        disabled={busy}
                        className="btn btn-primary"
                        onClick={() => handleDecision('approve')}
                      >
                        Approve Matched
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      className={detail.status === 'ready_to_approve' ? 'btn btn-secondary' : 'btn btn-primary'}
                      onClick={() => handleDecision('override')}
                    >
                      Override &amp; Approve
                    </button>
                    <button
                      type="button"
                      disabled={busy || !clientId}
                      className="btn btn-secondary"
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
                      Re-Reconcile
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      className="btn btn-secondary"
                      onClick={() => handleDecision('hold')}
                    >
                      Hold
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      className="btn btn-secondary"
                      style={{ borderColor: 'var(--danger)', color: '#fca5a5' }}
                      onClick={() => handleDecision('reject')}
                    >
                      Reject
                    </button>
                    {detail.status === 'approved' && (
                      <button
                        type="button"
                        disabled={busy}
                        className="btn btn-primary"
                        onClick={handleQboSync}
                      >
                        Sync to QuickBooks
                      </button>
                    )}
                  </div>

                  <div>
                    <strong style={{ fontSize: '0.86rem' }}>Immutable Audit Trail</strong>
                    <div style={{ marginTop: 8, fontSize: '0.8rem', color: 'var(--muted)' }}>
                      {detail.auditLogs.map((a) => (
                        <div key={a.id} style={{ padding: '4px 0' }}>
                          • <strong>{a.action}</strong> ({a.actorType})
                          {a.reason ? ` — "${a.reason}"` : ''}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 2: PURCHASE ORDERS & RECEIPTS */}
        {tab === 'pos' && (
          <section className="card">
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 12,
                marginBottom: 16,
              }}
            >
              <div>
                <h2 style={{ fontSize: '1.15rem' }}>Imported Purchase Orders &amp; Receipts</h2>
                <p style={{ fontSize: '0.86rem' }}>
                  Download sample CSV templates or upload your own PO/GRN exports.
                </p>
              </div>
              <div style={{ display: 'flex', gap: 10 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() =>
                    downloadSampleCsv(
                      'sample_pos.csv',
                      'po_number,vendor_name,currency,line_no,item_code,description,ordered_qty,uom,unit_price\nPO-2001,Global Fasteners,USD,1,BOLT-8,Stainless Steel Bolt M8,500,each,1.25\n',
                    )
                  }
                >
                  Download Sample PO CSV
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() =>
                    downloadSampleCsv(
                      'sample_receipts.csv',
                      'receipt_number,po_number,vendor_name,line_no,received_qty,accepted_qty,uom\nGRN-901,PO-2001,Global Fasteners,1,500,480,each\n',
                    )
                  }
                >
                  Download Sample Receipt CSV
                </button>
              </div>
            </div>

            {pos.length === 0 ? (
              <p>No Purchase Orders imported yet.</p>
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
          <section className="card">
            <h2 style={{ fontSize: '1.15rem', marginBottom: 14 }}>Supplier Master</h2>
            {vendors.length === 0 ? (
              <p>No vendors yet. Import a PO or run the demo to create suppliers.</p>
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
                      <td style={{ color: 'var(--muted)' }}>
                        {new Date(v.createdAt).toLocaleDateString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        )}

        {/* TAB 4: INTEGRATIONS & BILLING */}
        {tab === 'integrations' && (
          <div className="grid-3">
            <article className="card">
              <h3>Client Email Ingestion Alias</h3>
              <p style={{ margin: '10px 0' }}>
                Forward supplier invoice PDFs directly to this address:
              </p>
              <code
                style={{
                  display: 'block',
                  padding: 10,
                  background: 'var(--bg)',
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  fontSize: '0.82rem',
                  wordBreak: 'break-all',
                  marginBottom: 12,
                }}
              >
                {activeClient?.ingestion_alias}
              </code>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() =>
                  navigator.clipboard.writeText(activeClient?.ingestion_alias ?? '')
                }
              >
                Copy Email Alias
              </button>

              <hr style={{ margin: '16px 0', borderColor: 'var(--border)' }} />
              <h4 style={{ fontSize: '0.95rem', marginBottom: 8 }}>Add Client Workspace</h4>
              <div className="form-group">
                <input
                  type="text"
                  placeholder="Client Name (e.g. Acme Corp)"
                  value={newClientName}
                  onChange={(e) => setNewClientName(e.target.value)}
                />
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  type="text"
                  value={newClientCurrency}
                  onChange={(e) => setNewClientCurrency(e.target.value.toUpperCase())}
                  maxLength={3}
                  style={{ width: 72 }}
                />
                <button
                  type="button"
                  className="btn btn-primary"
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
                  Create Client
                </button>
              </div>
            </article>

            <article className="card">
              <h3>QuickBooks Online Sync</h3>
              <p style={{ margin: '10px 0' }}>
                Status:{' '}
                <strong style={{ color: qboConnected ? 'var(--accent)' : 'var(--warning)' }}>
                  {qboConnected ? 'Connected' : 'Not Connected'}
                </strong>
              </p>
              <p style={{ fontSize: '0.84rem', marginBottom: 14 }}>
                Uses AES-256-GCM encrypted OAuth tokens and Intuit <code>requestid</code>{' '}
                idempotency on bill creation.
              </p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {!qboConnected ? (
                  <button
                    type="button"
                    className="btn btn-primary"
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
                    Connect QuickBooks
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-secondary"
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

              <hr style={{ margin: '16px 0', borderColor: 'var(--border)' }} />
              <h4 style={{ fontSize: '0.95rem', marginBottom: 8 }}>Tolerance &amp; Approval Policy</h4>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
                <label style={{ fontSize: '0.78rem' }}>
                  Price Tol (bps)
                  <input
                    type="number"
                    min={0}
                    max={5000}
                    value={priceTolBps}
                    onChange={(e) => setPriceTolBps(Number(e.target.value))}
                    style={{ width: 84, display: 'block' }}
                  />
                </label>
                <label style={{ fontSize: '0.78rem' }}>
                  Max Shipping (bps)
                  <input
                    type="number"
                    min={0}
                    max={10000}
                    value={maxShippingPctBps}
                    onChange={(e) => setMaxShippingPctBps(Number(e.target.value))}
                    style={{ width: 92, display: 'block' }}
                  />
                </label>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10, fontSize: '0.8rem' }}>
                <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    type="checkbox"
                    checked={allowShippingWithoutPo}
                    onChange={(e) => setAllowShippingWithoutPo(e.target.checked)}
                  />
                  Allow shipping charges without PO line
                </label>
                <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    type="checkbox"
                    checked={autoApproveMatched}
                    onChange={(e) => setAutoApproveMatched(e.target.checked)}
                  />
                  Auto-approve clean 3-way matches
                </label>
                <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    type="checkbox"
                    checked={requireSecondApprover}
                    onChange={(e) => setRequireSecondApprover(e.target.checked)}
                  />
                  Require second approver (Maker-Checker)
                </label>
              </div>
              <label style={{ display: 'block', fontSize: '0.78rem', marginBottom: 10 }}>
                UOM Aliases (alias=canonical per line, e.g. pcs=each)
                <textarea
                  rows={2}
                  value={uomAliasesText}
                  onChange={(e) => setUomAliasesText(e.target.value)}
                  placeholder="pcs=each&#10;box=case"
                  style={{ width: '100%', marginTop: 4, fontSize: '0.78rem' }}
                />
              </label>
              <button
                type="button"
                className="btn btn-secondary"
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
                    setStatusMsg('Reconciliation tolerance policy & aliases saved.');
                  } catch (err) {
                    setErrorMsg(err instanceof Error ? err.message : 'Save policy failed');
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Save Policy
              </button>
            </article>

            <article className="card card-highlight">
              <h3>Plan &amp; Billing Usage</h3>
              <p style={{ margin: '10px 0' }}>
                Current Plan: <strong style={{ textTransform: 'uppercase' }}>{billingPlan}</strong>
                {billingUsage && (
                  <span style={{ display: 'block', fontSize: '0.8rem', color: 'var(--muted)' }}>
                    Status: {billingUsage.subscription_status} · Docs:{' '}
                    {billingUsage.usage.docs_this_month} / {billingUsage.entitlements.docs_per_month} ·
                    Clients: {billingUsage.usage.clients} / {billingUsage.entitlements.max_clients} ·
                    Users: {billingUsage.usage.users} / {billingUsage.entitlements.max_users}
                    {billingPlan === 'pilot' &&
                      ` (Pilot: ${billingUsage.pilot_docs_used}/${billingUsage.pilot_docs_limit})`}
                  </span>
                )}
              </p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
                {(['starter', 'pro', 'enterprise'] as const).map((tier) => (
                  <button
                    key={tier}
                    type="button"
                    className={tier === 'pro' ? 'btn btn-primary' : 'btn btn-secondary'}
                    disabled={busy || billingPlan === tier}
                    onClick={async () => {
                      setBusy(true);
                      setErrorMsg(null);
                      try {
                        const res = await apiFetch<{ checkoutUrl: string }>('/v1/billing/checkout', {
                          method: 'POST',
                          headers: totpCode.trim() ? { 'X-TOTP-Code': totpCode.trim() } : {},
                          body: JSON.stringify({ planCode: tier }),
                        });
                        window.location.href = res.checkoutUrl;
                      } catch (err) {
                        setErrorMsg(err instanceof Error ? err.message : 'Checkout failed');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    {tier === 'starter' && 'Starter ($49/mo)'}
                    {tier === 'pro' && 'Pro ($129/mo)'}
                    {tier === 'enterprise' && 'Enterprise ($299/mo)'}
                  </button>
                ))}
                <button
                  type="button"
                  className="btn btn-secondary"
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
                  Billing Portal
                </button>
              </div>

              <hr style={{ margin: '16px 0', borderColor: 'var(--border)' }} />
              <h4 style={{ fontSize: '0.95rem', marginBottom: 8 }}>Two-Factor Auth (TOTP)</h4>
              <button
                type="button"
                className="btn btn-secondary"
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
                    setStatusMsg('TOTP secret generated. Add to your authenticator app and verify below.');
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
                  <div>Secret: <code>{totpEnrollData.secret}</code></div>
                  <div style={{ marginBottom: 8 }}>Recovery: {totpEnrollData.recoveryCodes.join(', ')}</div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      type="text"
                      placeholder="6-digit code"
                      maxLength={8}
                      value={totpVerifyCode}
                      onChange={(e) => setTotpVerifyCode(e.target.value)}
                      style={{ width: 120 }}
                    />
                    <button
                      type="button"
                      className="btn btn-primary"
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
                          setStatusMsg('TOTP 2FA verified and activated!');
                        } catch (err) {
                          setErrorMsg(err instanceof Error ? err.message : 'TOTP verification failed');
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Verify &amp; Activate
                    </button>
                  </div>
                </div>
              )}

              {(me.user.role === 'owner' || me.user.role === 'admin') && (
                <>
                  <hr style={{ margin: '16px 0', borderColor: 'var(--border)' }} />
                  <h4 style={{ fontSize: '0.95rem', marginBottom: 8 }}>Team &amp; Approvers</h4>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
                    <input
                      type="text"
                      placeholder="Full Name"
                      value={inviteName}
                      onChange={(e) => setInviteName(e.target.value)}
                      style={{ flex: '1 1 110px', fontSize: '0.78rem' }}
                    />
                    <input
                      type="email"
                      placeholder="Email"
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      style={{ flex: '1 1 140px', fontSize: '0.78rem' }}
                    />
                    <select
                      value={inviteRole}
                      onChange={(e) =>
                        setInviteRole(
                          e.target.value as 'bookkeeper' | 'reviewer' | 'read_only' | 'admin' | 'owner',
                        )
                      }
                      style={{ fontSize: '0.78rem' }}
                    >
                      <option value="bookkeeper">Bookkeeper</option>
                      <option value="reviewer">Reviewer</option>
                      <option value="read_only">Read Only</option>
                      <option value="admin">Admin</option>
                      {me.user.role === 'owner' && <option value="owner">Owner</option>}
                    </select>
                    <button
                      type="button"
                      className="btn btn-primary"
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
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: '0.78rem' }}>
                    {teamMembers.map((m) => (
                      <div
                        key={m.id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 6,
                          padding: '6px 8px',
                          background: 'var(--bg)',
                          borderRadius: 6,
                          border: '1px solid var(--border)',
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
                                setErrorMsg(err instanceof Error ? err.message : 'Role update failed');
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
                            className="btn btn-secondary"
                            style={{ padding: '2px 8px', fontSize: '0.72rem' }}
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
                                setErrorMsg(err instanceof Error ? err.message : 'Status update failed');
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
  );
}
