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
      setLast(row); setRecent((r) => [row, ...r].slice(0, 15));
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
        {!last.order && !last.failed && <p className="text-[11px] opacity-80">Open Scan check on an order to tick it off.</p>}
      </div>}
      <form onSubmit={(e) => { e.preventDefault(); if (typed.trim()) { lastRead.current = { code: '', at: 0 }; send(typed.trim()); setTyped(''); } }} className="flex gap-2">
        <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Or type the item code" aria-label="Item code" className="flex-1 bg-surface border border-white/10 rounded-xl px-3 py-2 text-sm" />
        <button type="submit" className="px-4 rounded-xl bg-brand text-on-brand font-black text-sm">Send</button>
      </form>
      {recent.length > 1 && <ul className="text-xs text-fg/75 space-y-1">{recent.slice(1).map((r) => <li key={r.at}>{r.code}{r.name ? ` · ${r.name}` : ''}</li>)}</ul>}
    </div>
  );
}
