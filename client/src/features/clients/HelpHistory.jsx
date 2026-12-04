// Every "Need help?" a client sent from the portal: open ones first, then
// handled ones with who handled them and when.
import { useEffect, useState } from 'react';
import { X, Phone, Mail } from 'lucide-react';
import { formatDateTime } from '../../shared/dates.js';

export default function HelpHistory({ apiFetch, onClose }) {
  const [rows, setRows] = useState(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  useEffect(() => {
    const t = setTimeout(async () => {
      try {
        const qs = new URLSearchParams(); if (q.trim()) qs.set('q', q.trim()); if (status) qs.set('status', status);
        const d = await (await apiFetch(`/api/help-requests/history?${qs}`)).json();
        setRows(d.success ? d.requests : []);
      } catch { setRows([]); }
    }, 250);
    return () => clearTimeout(t);
  }, [q, status]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex justify-center items-stretch sm:p-4" role="dialog" aria-modal="true" aria-label="Help requests">
      <div className="bg-surface w-full max-w-3xl sm:rounded-2xl border border-white/10 flex flex-col overflow-hidden">
        <div className="flex items-start gap-3 p-4 border-b border-white/10">
          <div className="flex-1 space-y-2">
            <h3 className="text-lg font-black text-fg">Help requests</h3>
            <div className="flex flex-wrap gap-2">
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search client" aria-label="Search client" className="w-full sm:w-64 bg-white/5 border border-white/10 rounded-lg px-2 py-2 text-xs text-fg" />
              <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status" className="bg-white/5 border border-white/10 rounded-lg px-2 py-2 text-xs text-fg">
                <option value="">All</option><option value="Open">Open</option><option value="Handled">Handled</option>
              </select>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-2 rounded-lg hover:bg-white/10 text-fg/80"><X size={18} /></button>
        </div>
        <div className="flex-1 overflow-auto p-4 space-y-2">
          {!rows && <p className="text-sm text-fg/75">Loading…</p>}
          {rows && !rows.length && <p className="text-sm text-fg/75">No help requests{q || status ? ' match' : ' yet'}.</p>}
          {(rows || []).map((r) => (
            <div key={r._id} className={`rounded-xl border p-3 space-y-1 ${r.status === 'Open' ? 'border-red-500/60' : 'border-white/10'}`}>
              <div className="flex flex-wrap items-center gap-2">
                <p className="flex-1 text-sm font-black text-fg">{r.clientName}{r.clientCode ? ` · ${r.clientCode}` : ''}</p>
                <span className={`text-[10px] font-black uppercase px-2 py-0.5 rounded ${r.status === 'Open' ? 'bg-red-600 text-white' : 'bg-white/10 text-fg/75'}`}>{r.status}</span>
              </div>
              <p className="text-[11px] text-fg/65">Asked {formatDateTime(r.createdAt)}{r.status === 'Handled' ? ` · handled by ${r.handledBy || 'staff'} ${formatDateTime(r.handledAt)}` : ''}</p>
              {r.message && <p className="text-xs text-fg/85 whitespace-pre-line">{r.message}</p>}
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs font-bold">
                {r.phone && <a href={`tel:${r.phone}`} className="flex items-center gap-1 text-brand-text hover:underline"><Phone size={12} /> {r.phone}</a>}
                {r.email && <a href={`mailto:${r.email}`} className="flex items-center gap-1 text-brand-text hover:underline break-all"><Mail size={12} /> {r.email}</a>}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
