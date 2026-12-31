'use client';

import { useEffect, useState } from 'react';
import { API_URL } from '../lib/api';

interface PdfPreviewBoxProps {
  invoiceId: string;
  invoiceNumber: string | null;
}

/**
 * Loads authenticated invoice PDFs via fetch -> Blob URL so API CSP frame-ancestors:'none'
 * never breaks inline preview, and seeded demo rows without a PDF file show a clean empty state.
 */
export function PdfPreviewBox({ invoiceId, invoiceNumber }: PdfPreviewBoxProps) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing'>('loading');
  const [blobUrl, setBlobUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    setStatus('loading');
    setBlobUrl(null);

    void fetch(`${API_URL}/v1/invoices/${invoiceId}/pdf`, { credentials: 'include' })
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) {
          setStatus('missing');
          return;
        }
        const blob = await res.blob();
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setBlobUrl(objectUrl);
        setStatus('ready');
      })
      .catch(() => {
        if (!cancelled) setStatus('missing');
      });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [invoiceId]);

  if (status === 'loading') {
    return (
      <div className="pdf-empty-box mono">
        Loading source PDF preview…
      </div>
    );
  }

  if (status === 'missing' || !blobUrl) {
    return (
      <div className="pdf-empty-box">
        <strong>Sample Reconciliation Record ({invoiceNumber ?? invoiceId.slice(0, 8)})</strong>
        <span>
          Source PDF binary is not attached to this synthetic demo seed. Upload any supplier PDF via{' '}
          <code>Upload Invoice PDF</code> to inspect pages inline.
        </span>
      </div>
    );
  }

  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <object
        data={blobUrl}
        type="application/pdf"
        aria-label={`Invoice PDF ${invoiceNumber ?? invoiceId}`}
        style={{
          width: '100%',
          height: 280,
          border: '1px solid var(--border)',
          borderRadius: 8,
          background: '#fff',
        }}
      >
        <div className="pdf-empty-box">
          <span>Inline PDF rendering unavailable in this browser view.</span>
          <a href={blobUrl} target="_blank" rel="noopener noreferrer" className="btn btn-secondary">
            Open Invoice PDF
          </a>
        </div>
      </object>
      <div style={{ textAlign: 'right' }}>
        <a
          href={blobUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="mono"
          style={{ fontSize: '0.76rem', color: 'var(--blue)' }}
        >
          Open full PDF in new tab ↗
        </a>
      </div>
    </div>
  );
}
