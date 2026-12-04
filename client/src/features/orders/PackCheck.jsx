// Packing check: an order's lines start unchecked; each product QR scanned on
// the paired phone ticks one off. A code that is not in the order, or one too
// many, shows in red. The phone is paired once here and stays paired (12 hours).
import { useEffect, useMemo, useState } from 'react';
import { QRCode } from 'react-qr-code';
import { X, Smartphone, CheckCircle2, Circle, AlertTriangle, Minus, Plus } from 'lucide-react';
import { socket } from '../../shared/staffSocket.js';
import * as ui from '../../shared/ui';

const PAIR_KEY = 'scanner.pair';
const readPair = () => { try { const p = JSON.parse(localStorage.getItem(PAIR_KEY) || 'null'); return p && new Date(p.expiresAt) > new Date() ? p : null; } catch { return null; } };
const countsKey = (id) => `packcheck.${id}`;

export default function PackCheck({ order, lines, products = [], apiFetch, onClose }) {
  const [pair, setPair] = useState(readPair);
  const [phoneOn, setPhoneOn] = useState(false);
  const [showPair, setShowPair] = useState(!readPair());
  const [counts, setCounts] = useState(() => { try { return JSON.parse(sessionStorage.getItem(countsKey(order._id)) || '{}'); } catch { return {}; } });
  const [wrong, setWrong] = useState([]);
  const [flash, setFlash] = useState(null);

  const codeById = useMemo(() => new Map(products.map((p) => [String(p._id), p.productCode || ''])), [products]);
  const rows = useMemo(() => lines.map((it, i) => ({ key: String(i), name: it.name, qty: Number(it.quantity) || 0, code: String(it.productCode || codeById.get(String(it.productId || '')) || '').trim() })), [lines, codeById]);
  useEffect(() => { try { sessionStorage.setItem(countsKey(order._id), JSON.stringify(counts)); } catch { /* full */ } }, [counts, order._id]);

  const scanned = (code) => {
    const c = String(code).trim().toUpperCase();
    setCounts((cur) => {
      const row = rows.find((r) => r.code && r.code.toUpperCase() === c && (cur[r.key] || 0) < r.qty);
      if (row) { setFlash({ ok: true, text: `${row.name} ✓` }); return { ...cur, [row.key]: (cur[row.key] || 0) + 1 }; }
      const inOrder = rows.some((r) => r.code.toUpperCase() === c);
      setFlash({ ok: false, text: inOrder ? `${code}: already all scanned` : `${code}: not in this order` });
      setWrong((w) => [{ code, extra: inOrder, at: Date.now() }, ...w].slice(0, 20));
      return cur;
    });
  };

  useEffect(() => {
    if (!pair) return undefined;
    const onScan = (d) => { if (d?.sessionId === pair.id) { setPhoneOn(true); scanned(d.code); } };
    const onConn = (d) => { if (d?.sessionId === pair.id) { setPhoneOn(true); setShowPair(false); } };
    const onEnd = (d) => { if (d?.sessionId === pair.id) { localStorage.removeItem(PAIR_KEY); setPair(null); setPhoneOn(false); } };
    socket.on('scannerScan', onScan); socket.on('scannerConnected', onConn); socket.on('scannerEnded', onEnd);
    return () => { socket.off('scannerScan', onScan); socket.off('scannerConnected', onConn); socket.off('scannerEnded', onEnd); };
  }, [pair, rows]); // eslint-disable-line react-hooks/exhaustive-deps

  const newPair = async () => {
    try {
      const d = await (await apiFetch('/api/scanner/pair', { method: 'POST', body: JSON.stringify({}) })).json();
      if (!d.success) return ui.alert(d.error || 'Could not pair.');
      const p = { id: d.id, token: d.token, expiresAt: d.expiresAt };
      localStorage.setItem(PAIR_KEY, JSON.stringify(p)); setPair(p); setPhoneOn(false); setShowPair(true);
    } catch { ui.alert('Network error.'); }
  };
  const unpair = async () => {
    if (pair) { try { await apiFetch(`/api/scanner/${pair.id}/end`, { method: 'POST', body: JSON.stringify({}) }); } catch { /* ends at expiry */ } }
    localStorage.removeItem(PAIR_KEY); setPair(null); setPhoneOn(false);
  };

  const total = rows.reduce((t, r) => t + r.qty, 0);
  const done = rows.reduce((t, r) => t + Math.min(r.qty, counts[r.key] || 0), 0);
  const allDone = total > 0 && done >= total;
  const link = pair ? `${window.location.origin}/scan/${pair.token}` : '';
  const bump = (r, n) => setCounts((c) => ({ ...c, [r.key]: Math.max(0, Math.min(r.qty, (c[r.key] || 0) + n)) }));

  return (
    <div className="fixed inset-0 z-[9999] bg-black/70 flex justify-center items-stretch sm:p-4" role="dialog" aria-modal="true" aria-label="Packing check">
      <div className="bg-surface w-full max-w-2xl sm:rounded-2xl border border-white/10 flex flex-col overflow-hidden">
        <div className="flex items-start gap-3 p-4 border-b border-white/10">
          <div className="flex-1 min-w-0">
            <h3 className="text-lg font-black text-fg">Packing check · {order.orderNumber}</h3>
            <p className="text-xs text-fg/75">{order.customerName || 'Walk-in'} · {done} of {total} scanned</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-2 rounded-lg hover:bg-white/10 text-fg/80"><X size={18} /></button>
        </div>
        <div className="flex-1 overflow-auto p-4 space-y-3">
          <div className="rounded-xl border border-white/10 p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Smartphone size={16} className={phoneOn ? 'text-success' : 'text-fg/60'} />
              <p className="flex-1 text-xs font-bold text-fg/85">{!pair ? 'No phone paired' : phoneOn ? 'Phone scanner connected' : 'Phone paired - waiting for it to open the link'}</p>
              {pair && <button type="button" onClick={() => setShowPair((s) => !s)} className="px-2.5 py-1.5 rounded-lg bg-white/8 text-fg/85 text-[11px] font-bold">{showPair ? 'Hide QR' : 'Show QR'}</button>}
              {pair ? <button type="button" onClick={unpair} className="px-2.5 py-1.5 rounded-lg bg-white/8 text-fg/85 text-[11px] font-bold">Unpair</button>
                : <button type="button" onClick={newPair} className="px-2.5 py-1.5 rounded-lg bg-brand text-on-brand text-[11px] font-black">Pair a phone</button>}
            </div>
            {pair && showPair && <div className="fixed inset-0 z-[10000] bg-black/75 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Pair a phone" onClick={(e) => { if (e.target === e.currentTarget) setShowPair(false); }}>
              <div className="bg-surface border border-white/10 rounded-2xl w-full max-w-sm p-5 space-y-3 text-center">
                <div className="flex items-center justify-between"><h3 className="text-base font-black text-fg">Scan with the phone</h3>
                  <button type="button" onClick={() => setShowPair(false)} aria-label="Close" className="p-1.5 rounded-lg hover:bg-white/10 text-fg/80"><X size={16} /></button></div>
                <div className="bg-white p-3 rounded-xl inline-block"><QRCode value={link} size={220} /></div>
                <p className="text-[11px] text-fg/75">Open the phone's camera and point it here. The scanner page shows this business's name - that is how you know it is the right link. Only this screen gets its scans. It works for 12 hours or until Unpair.</p>
                <p className="text-xs font-bold text-fg/85">{phoneOn ? 'Phone connected.' : 'Waiting for the phone…'}</p>
              </div>
            </div>}
          </div>

          {flash && <p className={`rounded-xl px-3 py-2 text-sm font-black ${flash.ok ? 'bg-emerald-500/15 text-success' : 'bg-red-500/15 text-danger'}`}>{flash.text}</p>}
          {allDone && <p className="rounded-xl px-3 py-2 text-sm font-black bg-emerald-500/20 text-success flex items-center gap-2"><CheckCircle2 size={16} /> Everything in this order is checked.</p>}

          <ul className="divide-y divide-white/5">
            {rows.map((r) => {
              const n = Math.min(r.qty, counts[r.key] || 0); const ok = n >= r.qty;
              return (
                <li key={r.key} className="flex items-center gap-2 py-2">
                  {ok ? <CheckCircle2 size={18} className="text-success shrink-0" /> : <Circle size={18} className="text-fg/40 shrink-0" />}
                  <div className="flex-1 min-w-0">
                    <p className={`text-sm font-bold ${ok ? 'text-success' : 'text-fg'}`}>{r.name}</p>
                    <p className="text-[11px] text-fg/60">{r.code || 'No item code - tick by hand'}</p>
                  </div>
                  <button type="button" onClick={() => bump(r, -1)} aria-label={`One less ${r.name}`} className="p-1 rounded bg-white/5 text-fg/70"><Minus size={12} /></button>
                  <span className="tabular-nums text-sm font-black w-14 text-center">{n}/{r.qty}</span>
                  <button type="button" onClick={() => bump(r, 1)} aria-label={`One more ${r.name}`} className="p-1 rounded bg-white/5 text-fg/70"><Plus size={12} /></button>
                </li>
              );
            })}
          </ul>

          {wrong.length > 0 && <div className="rounded-xl border border-red-500/40 p-3 space-y-1">
            <p className="text-xs font-black text-danger flex items-center gap-1.5"><AlertTriangle size={13} /> Wrong scans</p>
            {wrong.map((w) => <p key={w.at} className="text-xs text-fg/80">{w.code} - {w.extra ? 'one too many' : 'not in this order'}</p>)}
          </div>}
          <button type="button" onClick={() => { setCounts({}); setWrong([]); setFlash(null); }} className="text-[11px] text-fg/65 underline">Start over</button>
        </div>
      </div>
    </div>
  );
}
