// The phone side of the packing scanner. Opened from the QR on the logistics
// screen: the server confirms the link is this business's and still paired,
// then every product QR the camera reads goes to that screen.
import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import jsQR from 'jsqr';
import { API_URL } from '../../shared/apiBase.js';
import { BUSINESS_NAME } from '../../shared/businessType.js';
import { scanSound } from '../../shared/scanSound.js';

// After any read the scanner rests a moment, so one product is not read twice;
// the same code needs a longer gap.
const REST_MS = 1200;
const SAME_CODE_MS = 2500;

export default function ScannerPage() {
  const { token } = useParams();
  const [link, setLink] = useState(null);     // { pairedBy, expiresAt } once verified
  const [error, setError] = useState('');
  const [camError, setCamError] = useState('');
  const [last, setLast] = useState(null);
  const [recent, setRecent] = useState([]);
  const [typed, setTyped] = useState('');
  const video = useRef(null);
  const lastRead = useRef({ code: '', at: 0 });
  const [resting, setResting] = useState(false);
  const [check, setCheck] = useState(null);      // the order being scanned for: its lines and counts
  const [picking, setPicking] = useState(false);
  const [orders, setOrders] = useState(null);
  const base = `${API_URL}/api/scanner/link/${encodeURIComponent(token)}`;

  // The order's lines and counts, kept fresh (scans from any screen show here too).
  const loadCheck = () => fetch(`${base}/check`).then((r) => r.json()).then((d) => { if (d.success) setCheck(d.order); }).catch(() => {});
  useEffect(() => {
    if (!link) return undefined;
    loadCheck(); const t = setInterval(loadCheck, 2500);
    return () => clearInterval(t);
  }, [link]); // eslint-disable-line react-hooks/exhaustive-deps
  const openPicker = async () => {
    setPicking(true); setOrders(null);
    try { const d = await (await fetch(`${base}/orders`)).json(); setOrders(d.success ? d.orders : []); } catch { setOrders([]); }
  };
  const pick = async (o) => {
    try {
      const d = await (await fetch(`${base}/order`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderId: o._id }) })).json();
      if (!d.success) { setError(d.error || 'Could not pick it.'); return; }
      setPicking(false); setLast(null); await loadCheck();
    } catch { setError('No connection.'); }
  };

  useEffect(() => {
    fetch(`${API_URL}/api/scanner/link/${encodeURIComponent(token)}`).then((r) => r.json())
      .then((d) => (d.success ? setLink(d) : setError(d.error || 'This scanner link is not valid.')))
      .catch(() => setError('No connection. Check the phone is online and try again.'));
  }, [token]);

  const send = async (code) => {
    const now = Date.now();
    if (now - lastRead.current.at < REST_MS) return;
    if (code === lastRead.current.code && now - lastRead.current.at < SAME_CODE_MS) return;
    lastRead.current = { code, at: now };
    setResting(true); setTimeout(() => setResting(false), REST_MS);
    try { navigator.vibrate?.(80); } catch { /* none */ }
    try {
      const d = await (await fetch(`${API_URL}/api/scanner/link/${encodeURIComponent(token)}/scan`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) })).json();
      if (!d.success) { setError(d.error || 'Not sent.'); scanSound(false); return; }
      const ok = d.result ? d.result.ok : !!d.product;
      scanSound(ok);
      const row = { code, name: d.result?.text || d.product, at: now, ok, done: d.result?.done, order: d.result?.orderNumber };
      setLast(row); setRecent((r) => [row, ...r].slice(0, 15)); loadCheck();
    } catch { scanSound(false); setLast({ code, name: null, at: now, failed: true }); }
  };

  // The camera: the browser's own QR reader where there is one, jsQR elsewhere (iPhone).
  useEffect(() => {
    if (!link) return undefined;
    let stream; let stop = false; let timer;
    const canvas = document.createElement('canvas'); const g = canvas.getContext('2d', { willReadFrequently: true });
    const detector = typeof window.BarcodeDetector === 'function' ? new window.BarcodeDetector({ formats: ['qr_code'] }) : null;
    const tick = async () => {
      if (stop) return;
      const v = video.current;
      if (v && v.readyState >= 2) {
        try {
          let code = '';
          if (detector) { const hits = await detector.detect(v); code = hits[0]?.rawValue || ''; }
          else {
            const w = 480; const h = Math.round((v.videoHeight / v.videoWidth) * w) || 360;
            canvas.width = w; canvas.height = h; g.drawImage(v, 0, 0, w, h);
            code = jsQR(g.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' })?.data || '';
          }
          if (code) send(code.trim());
        } catch { /* next frame */ }
      }
      timer = setTimeout(tick, 200);
    };
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        if (stop) { stream.getTracks().forEach((t) => t.stop()); return; }
        video.current.srcObject = stream; await video.current.play(); tick();
      } catch { setCamError('The camera could not start. Allow camera access for this page, or type the code below.'); }
    })();
    return () => { stop = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, [link]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error && !link) return <div className="min-h-screen bg-page-bg flex items-center justify-center p-6 text-center"><p className="text-danger font-bold">{error}</p></div>;
  if (!link) return <div className="min-h-screen bg-page-bg flex items-center justify-center p-6"><p className="text-fg/75">Checking the link…</p></div>;
  return (
    <div className="min-h-screen bg-page-bg text-fg p-3 space-y-3 max-w-md mx-auto">
      <div className="rounded-xl border border-emerald-500/50 bg-emerald-500/10 px-3 py-2">
        <p className="text-sm font-black text-success">Scanner for {BUSINESS_NAME || 'this business'}</p>
        <p className="text-[11px] text-fg/75">Paired by {link.pairedBy} · works until {new Date(link.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</p>
      </div>
      <div className="rounded-xl border border-white/10 bg-surface px-3 py-2 flex items-center gap-2">
        <div className="flex-1 min-w-0">
          <p className="text-[10px] uppercase tracking-wider text-fg/60 font-bold">Scanning for</p>
          <p className="text-sm font-black truncate">{check ? `${check.orderNumber} · ${check.customerName}` : 'No order picked'}</p>
        </div>
        <button type="button" onClick={openPicker} className="px-3 py-2 rounded-lg bg-brand text-on-brand text-xs font-black">{check ? 'Change order' : 'Pick order'}</button>
      </div>
      {picking && <div className="fixed inset-0 z-50 bg-black/70 flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label="Pick an order">
        <div className="bg-surface w-full max-w-md max-h-[80vh] rounded-t-2xl sm:rounded-2xl flex flex-col">
          <div className="flex items-center justify-between p-3 border-b border-white/10">
            <p className="font-black">Pick the order to scan</p>
            <button type="button" onClick={() => setPicking(false)} className="px-3 py-1.5 rounded-lg bg-white/10 text-xs font-bold">Close</button>
          </div>
          <div className="overflow-auto p-2 space-y-1.5">
            {!orders && <p className="text-sm text-fg/70 p-2">Loading…</p>}
            {orders && !orders.length && <p className="text-sm text-fg/70 p-2">No orders are being prepared right now.</p>}
            {(orders || []).map((o) => (
              <button key={o._id} type="button" onClick={() => pick(o)} className={`w-full text-left rounded-xl border px-3 py-2.5 ${check?._id === o._id ? 'border-brand bg-brand/10' : 'border-white/10 bg-white/5'}`}>
                <p className="text-sm font-black">{o.orderNumber} <span className="text-[10px] font-bold text-fg/60 uppercase">{o.status}</span></p>
                <p className="text-xs text-fg/75">{o.customerName} · {o.lines} product{o.lines === 1 ? '' : 's'}, {o.qty} pcs</p>
              </button>
            ))}
          </div>
        </div>
      </div>}
      <div className="relative rounded-2xl overflow-hidden bg-black aspect-[3/4]">
        <video ref={video} playsInline muted className="w-full h-full object-cover" />
        <div className={`absolute inset-[18%] border-4 rounded-2xl pointer-events-none transition-colors ${resting ? 'border-amber-400' : 'border-white/70'}`} />
        <p className="absolute bottom-2 inset-x-0 text-center text-xs font-black text-white drop-shadow">{resting ? 'Wait…' : 'Ready - point at a product QR'}</p>
      </div>
      {camError && <p className="text-xs text-warning font-bold">{camError}</p>}
      {error && <p className="text-xs text-danger font-bold">{error}</p>}
      {last && <div className={`rounded-xl p-3 ${last.failed || last.ok === false ? 'bg-red-500/20' : 'bg-emerald-500/20'}`}>
        <p className="text-lg font-black">{last.ok === false || last.failed ? '✗ ' : '✓ '}{last.code}</p>
        <p className="text-sm font-bold">{last.failed ? 'Not sent - check the connection' : last.name || 'No product has this code'}</p>
        {last.order && <p className="text-[11px] opacity-80">{last.order}{last.done ? ' - everything checked' : ''}</p>}
        {!last.order && !last.failed && <p className="text-[11px] opacity-80">Pick an order above to tick it off.</p>}
      </div>}
      {check && <div className="rounded-xl border border-white/10 bg-surface p-2">
        <p className="text-xs font-black px-1 pb-1">{check.lines.reduce((t, l) => t + l.scanned, 0)} of {check.lines.reduce((t, l) => t + l.qty, 0)} scanned</p>
        <ul className="divide-y divide-white/5">
          {check.lines.map((l) => (
            <li key={l.key} className={`flex items-center gap-2 px-1 py-2 ${l.scanned >= l.qty ? 'text-success' : ''}`}>
              <span className="text-base">{l.scanned >= l.qty ? '✓' : '○'}</span>
              <span className="flex-1 min-w-0"><span className="block text-sm font-bold truncate">{l.name}</span><span className="block text-[10px] opacity-60">{l.code || 'No item code'}</span></span>
              <span className="text-sm font-black tabular-nums">{l.scanned}/{l.qty}</span>
            </li>
          ))}
        </ul>
      </div>}
      <form onSubmit={(e) => { e.preventDefault(); if (typed.trim()) { lastRead.current = { code: '', at: 0 }; send(typed.trim()); setTyped(''); } }} className="flex gap-2">
        <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Or type the item code" aria-label="Item code" className="flex-1 bg-surface border border-white/10 rounded-xl px-3 py-2 text-sm" />
        <button type="submit" className="px-4 rounded-xl bg-brand text-on-brand font-black text-sm">Send</button>
      </form>
      {recent.length > 1 && <ul className="text-xs text-fg/75 space-y-1">{recent.slice(1).map((r) => <li key={r.at}>{r.code}{r.name ? ` · ${r.name}` : ''}</li>)}</ul>}
    </div>
  );
}
