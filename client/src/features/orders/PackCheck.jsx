// Packing check: an order's lines start unchecked; each product QR scanned on
// the paired phone ticks one off. The server keeps the count, so every screen
// with this order open shows each scan as it happens. A code that is not in
// the order, or one too many, shows in red. The phone stays paired 12 hours.
import { useEffect, useRef, useState } from 'react';
import { QRCode } from 'react-qr-code';
import { X, Smartphone, CheckCircle2, Circle, AlertTriangle, Minus, Plus } from 'lucide-react';
import { socket } from '../../shared/staffSocket.js';
import * as ui from '../../shared/ui';
import { scanSound } from '../../shared/scanSound.js';

const PAIR_KEY = 'scanner.pair';
const readPair = () => { try { const p = JSON.parse(localStorage.getItem(PAIR_KEY) || 'null'); return p && new Date(p.expiresAt) > new Date() ? p : null; } catch { return null; } };

// lines: [{ ...item, idx }] - idx is the line's place in the whole order.
export default function PackCheck({ order, lines, products = [], apiFetch, onClose }) {
  const [pair, setPair] = useState(readPair);
  const [phoneOn, setPhoneOn] = useState(false);
  const [showPair, setShowPair] = useState(false);
  const [elsewhere, setElsewhere] = useState(false);
  const [state, setState] = useState({ counts: {}, wrong: [], last: null });
  const seenAt = useRef(0);

  const codeById = new Map(products.map((p) => [String(p._id), p.productCode || '']));
  const rows = lines.map((it) => ({ key: String(it.idx), name: it.name, qty: Number(it.quantity) || 0, code: String(it.productCode || codeById.get(String(it.productId || '')) || '').trim() }));

  const take = (d) => {
    setState({ counts: d.counts || {}, wrong: d.wrong || [], last: d.last || null });
    if (d.last?.at && d.last.at > seenAt.current) { if (seenAt.current) scanSound(d.last.ok); seenAt.current = d.last.at; }
  };
  useEffect(() => {
    apiFetch(`/api/pack-check/${order._id}`).then((r) => r.json()).then((d) => { if (d.success) { seenAt.current = d.last?.at || 1; take(d); } }).catch(() => {});
    const onUpd = (d) => { if (d?.orderId === String(order._id)) take(d); };
    socket.on('packCheckUpdated', onUpd);
    return () => socket.off('packCheckUpdated', onUpd);
  }, [order._id]); // eslint-disable-line react-hooks/exhaustive-deps

  // The phone's scans go to the order whose Scan check was opened last.
  useEffect(() => {
    if (!pair) return undefined;
    apiFetch(`/api/scanner/${pair.id}/order`, { method: 'POST', body: JSON.stringify({ orderId: order._id }) }).catch(() => {});
    const onScan = (d) => { if (d?.sessionId === pair.id) setPhoneOn(true); };
    const onConn = (d) => { if (d?.sessionId === pair.id) { setPhoneOn(true); setShowPair(false); } };
    const onEnd = (d) => { if (d?.sessionId === pair.id) { localStorage.removeItem(PAIR_KEY); setPair(null); setPhoneOn(false); } };
    const onPick = (d) => { if (d?.sessionId === pair.id) setElsewhere(d.orderId !== String(order._id)); };
    setElsewhere(false); socket.on('scannerOrder', onPick);
    socket.on('scannerScan', onScan); socket.on('scannerConnected', onConn); socket.on('scannerEnded', onEnd);
    return () => { socket.off('scannerScan', onScan); socket.off('scannerConnected', onConn); socket.off('scannerEnded', onEnd); socket.off('scannerOrder', onPick); };
  }, [pair, order._id]); // eslint-disable-line react-hooks/exhaustive-deps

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
  const adjust = async (body) => {
    try { const d = await (await apiFetch(`/api/pack-check/${order._id}/adjust`, { method: 'POST', body: JSON.stringify(body) })).json(); if (d.success) take(d); else ui.alert(d.error || 'Could not change it.'); } catch { ui.alert('Network error.'); }
  };

  const counts = state.counts || {};
  const total = rows.reduce((t, r) => t + r.qty, 0);
  const done = rows.reduce((t, r) => t + Math.min(r.qty, counts[r.key] || 0), 0);
  const allDone = total > 0 && done >= total;
  const link = pair ? `${window.location.origin}/scan/${pair.token}` : '';
  const last = state.last;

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
          <div className="rounded-xl border border-white/10 p-3 flex flex-wrap items-center gap-2">
            <Smartphone size={16} className={phoneOn ? 'text-success' : 'text-fg/60'} />
            <p className="flex-1 text-xs font-bold text-fg/85">{!pair ? 'No phone paired' : elsewhere ? 'The phone picked another order - its scans go there' : phoneOn ? 'Phone scanner connected - scans go to this order' : 'Phone paired - scans go to this order'}</p>
            {pair && <button type="button" onClick={() => setShowPair(true)} className="px-2.5 py-1.5 rounded-lg bg-white/8 text-fg/85 text-[11px] font-bold">Show QR</button>}
            {pair ? <button type="button" onClick={unpair} className="px-2.5 py-1.5 rounded-lg bg-white/8 text-fg/85 text-[11px] font-bold">Unpair</button>
              : <button type="button" onClick={newPair} className="px-2.5 py-1.5 rounded-lg bg-brand text-on-brand text-[11px] font-black">Pair a phone</button>}
          </div>
          {pair && showPair && <div className="fixed inset-0 z-[10000] bg-black/75 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Pair a phone" onClick={(e) => { if (e.target === e.currentTarget) setShowPair(false); }}>
            <div className="bg-surface border border-white/10 rounded-2xl w-full max-w-sm p-5 space-y-3 text-center">
              <div className="flex items-center justify-between"><h3 className="text-base font-black text-fg">Scan with the phone</h3>
                <button type="button" onClick={() => setShowPair(false)} aria-label="Close" className="p-1.5 rounded-lg hover:bg-white/10 text-fg/80"><X size={16} /></button></div>
              <div className="bg-white p-3 rounded-xl inline-block"><QRCode value={link} size={220} /></div>
              <p className="text-[11px] text-fg/75">Open the phone's camera and point it here. The scanner page shows this business's name - that is how you know it is the right link. It works for 12 hours or until Unpair.</p>
              <p className="text-xs font-bold text-fg/85">{phoneOn ? 'Phone connected.' : 'Waiting for the phone…'}</p>
            </div>
          </div>}

          {last && <p key={last.at} className={`rounded-xl px-3 py-2 text-sm font-black animate-scale-in ${last.ok ? 'bg-emerald-500/15 text-success' : 'bg-red-500/15 text-danger'}`}>{last.ok ? '✓ ' : '✗ '}{last.text}</p>}
          {allDone && <p className="rounded-xl px-3 py-2 text-sm font-black bg-emerald-500/20 text-success flex items-center gap-2"><CheckCircle2 size={16} /> Everything in this order is checked.</p>}

          <ul className="divide-y divide-white/5">
            {rows.map((r) => {
              const n = Math.min(r.qty, counts[r.key] || 0); const ok = n >= r.qty;
              return (
                <li key={r.key} className={`flex items-center gap-2 py-2 ${last?.ok && last.code === r.code.toUpperCase() ? 'bg-emerald-500/10 rounded-lg' : ''}`}>
                  {ok ? <CheckCircle2 size={18} className="text-success shrink-0" /> : <Circle size={18} className="text-fg/40 shrink-0" />}
                  <div className="flex-1 min-w-0">
                    <p className={`text-sm font-bold ${ok ? 'text-success' : 'text-fg'}`}>{r.name}</p>
                    <p className="text-[11px] text-fg/60">{r.code || 'No item code - tick by hand'}</p>
                  </div>
                  <button type="button" onClick={() => adjust({ key: r.key, delta: -1 })} aria-label={`One less ${r.name}`} className="p-1 rounded bg-white/5 text-fg/70"><Minus size={12} /></button>
                  <span className="tabular-nums text-sm font-black w-14 text-center">{n}/{r.qty}</span>
                  <button type="button" onClick={() => adjust({ key: r.key, delta: 1 })} aria-label={`One more ${r.name}`} className="p-1 rounded bg-white/5 text-fg/70"><Plus size={12} /></button>
                </li>
              );
            })}
          </ul>

          {state.wrong.length > 0 && <div className="rounded-xl border border-red-500/40 p-3 space-y-1">
            <p className="text-xs font-black text-danger flex items-center gap-1.5"><AlertTriangle size={13} /> Wrong scans</p>
            {state.wrong.map((w) => <p key={w.at} className="text-xs text-fg/80">{w.code} - {w.extra ? 'one too many' : 'not in this order'}</p>)}
          </div>}
          <button type="button" onClick={async () => { if (await ui.confirm({ title: 'Start the check over?', message: 'Every count on this order goes back to zero, on every screen.', confirmLabel: 'Start over' })) adjust({ reset: true }); }} className="text-[11px] text-fg/65 underline">Start over</button>
        </div>
      </div>
    </div>
  );
}
