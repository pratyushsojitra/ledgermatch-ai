'use client';

import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { API_URL, apiFetch } from '../../lib/api';

interface MeResponse {
  user: { id: string; email: string; role: string };
  tenant: { id: string; name: string; slug: string; plan_code: string } | null;
  clients: Array<{
    id: string;
    display_name: string;
    ingestion_alias: string;
    default_currency: string;
  }>;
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

function formatMinor(minor: number | null, currency: string | null): string {
  if (minor === null) return '-';
  const cur = currency ?? 'USD';
  const divisor = cur === 'JPY' ? 1 : 100;
  return `${cur} ${(minor / divisor).toFixed(cur === 'JPY' ? 0 : 2)}`;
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
  const [filterStatus, setFilterStatus] = useState<'all' | 'needs_review' | 'approved' | 'rejected'>('all');
  const [search, setSearch] = useState('');

  const [invoices, setInvoices] = useState<InvoiceSummary[]>([]);
  const [pos, setPos] = useState<PoSummary[]>([]);
  const [vendors, setVendors] = useState<VendorSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<InvoiceDetail | null>(null);

  const [overrideReason, setOverrideReason] = useState('');
  const [qboConnected, setQboConnected] = useState(false);
  const [billingPlan, setBillingPlan] = useState('pilot');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const clientId = me?.clients[0]?.id ?? null;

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

  useEffect(() => {
    apiFetch<MeResponse>('/v1/auth/me')
      .then(async (userRes) => {
        setMe(userRes);
        const cid = userRes.clients[0]?.id;
        if (cid) {
          await refreshAll(cid);
          apiFetch<{ connected: boolean }>(`/v1/qbo/status?clientId=${cid}`)
            .then((q) => setQboConnected(q.connected))
            .catch(() => {});
        }
        apiFetch<{ plan_code?: string }>('/v1/billing/status')
          .then((b) => {
            if (b.plan_code) setBillingPlan(b.plan_code);
          })
          .catch(() => {});
      })
      .catch(() => router.replace('/login'))
      .finally(() => setLoading(false));
  }, [router, refreshAll]);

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
      const res = await fetch(`${API_URL}/v1/invoices/upload-pdf?clientId=${clientId}`, {
        method: 'POST',
        credentials: 'include',
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'PDF upload failed');
      setStatusMsg(`Uploaded & reconciled ${file.name}!`);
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
      const res = await apiFetch<{ processedRows: number }>(`/v1/imports/${kind}`, {
        method: 'POST',
        body: JSON.stringify({ clientId, csvText }),
      });
      setStatusMsg(`Imported ${res.processedRows} rows from ${file.name}.`);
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
      <main className="auth-shell">
        <p style={{ color: 'var(--muted)' }}>Loading LedgerMatch control plane...</p>
      </main>
    );
  }

  const defaultClient = me.clients[0];
  const pendingCount = invoices.filter((i) => i.status === 'needs_review').length;
  const totalMinorSum = invoices.reduce((acc, i) => acc + (i.totalMinor ?? 0), 0);

  return (
    <div className="app-shell">
      {/* LEFT SIDEBAR */}
      <aside className="sidebar">
        <div>
          <Link href="/" className="brand">
            <span className="brand-mark">LM</span>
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
            <div style={{ fontSize: '0.75rem', color: 'var(--muted)' }}>Active Firm</div>
            <div style={{ fontWeight: 700, fontSize: '0.92rem' }}>
              {me.tenant?.name ?? 'Workspace'}
            </div>
            <div style={{ fontSize: '0.76rem', color: 'var(--accent)', marginTop: 2 }}>
              ● {defaultClient?.display_name ?? 'Default Client'}
            </div>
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
              {busy ? 'Running...' : '+ Run Live Demo'}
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
        {errorMsg && <div className="error-box">{errorMsg}</div>}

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
            <h3 style={{ fontSize: '1.45rem' }}>{formatMinor(totalMinorSum, 'USD')}</h3>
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
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                {(['all', 'needs_review', 'approved', 'rejected'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setFilterStatus(s)}
                    className={`btn ${filterStatus === s ? 'btn-primary' : 'btn-secondary'}`}
                    style={{ padding: '5px 10px', fontSize: '0.78rem' }}
                  >
                    {s.replace('_', ' ')}
                  </button>
                ))}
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
                    <button
                      key={inv.id}
                      type="button"
                      onClick={() => selectInvoice(inv.id)}
                      style={{
                        textAlign: 'left',
                        padding: 14,
                        borderRadius: 10,
                        border:
                          selectedId === inv.id
                            ? '1px solid var(--primary)'
                            : '1px solid var(--border)',
                        background: selectedId === inv.id ? 'var(--surface-2)' : 'var(--bg)',
                        color: 'var(--text)',
                        cursor: 'pointer',
                      }}
                    >
                      <div
                        style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}
                      >
                        <strong>{inv.invoiceNumber ?? 'Unnumbered'}</strong>
                        <span
                          className={`badge ${
                            inv.status === 'approved'
                              ? 'pill-ok'
                              : inv.status === 'rejected'
                                ? 'pill-danger'
                                : 'pill-warn'
                          }`}
                        >
                          {inv.status}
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
                              {line.quantity} {line.uom}
                            </td>
                            <td>{formatMinor(line.unitPriceMinor, detail.currency)}</td>
                            <td>
                              <strong>{formatMinor(line.lineTotalMinor, detail.currency)}</strong>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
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

                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 18 }}>
                    <button
                      type="button"
                      disabled={busy}
                      className="btn btn-primary"
                      onClick={() => handleDecision('override')}
                    >
                      Override &amp; Approve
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
                {defaultClient?.ingestion_alias}
              </code>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() =>
                  navigator.clipboard.writeText(defaultClient?.ingestion_alias ?? '')
                }
              >
                Copy Email Alias
              </button>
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
              <span className="badge pill-warn">Configure QBO_CLIENT_ID in .env</span>
            </article>

            <article className="card card-highlight">
              <h3>Plan &amp; Credit Rollover</h3>
              <p style={{ margin: '10px 0' }}>
                Current Plan: <strong style={{ textTransform: 'uppercase' }}>{billingPlan}</strong>
              </p>
              <p style={{ fontSize: '0.84rem', marginBottom: 14 }}>
                90-day credit rollover active. Boilerplate Terms &amp; Conditions pages are skipped
                at 0 credit cost.
              </p>
              <span className="badge pill-ok">Dodo Payments MoR Ready</span>
            </article>
          </div>
        )}
      </main>
    </div>
  );
}
