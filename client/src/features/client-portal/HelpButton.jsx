// The red "Need help?" button on every client portal screen. Pressing it tells
// the team, whose screens keep reminding them until someone handles it.
import { useEffect, useState } from 'react';
import { LifeBuoy, X } from 'lucide-react';
import { loadSession } from './clientSession';
import { API_URL } from '../../shared/apiBase.js';

export default function HelpButton() {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [err, setErr] = useState('');
  const session = loadSession();
  const token = session?.token;

  const call = async (method, body) => {
    const r = await fetch(`${API_URL}/api/client/help`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return r.json();
  };
  // Whether a request is still open: shown on the button, checked now and then.
  useEffect(() => {
    if (!token) return undefined;
    let live = true;
    const check = () => call('GET').then((d) => { if (live && d?.success) setWaiting(d.open); }).catch(() => {});
    check(); const t = setInterval(check, 60000);
    return () => { live = false; clearInterval(t); };
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!token) return null;
  const send = async () => {
    setBusy(true); setErr('');
    try {
      const d = await call('POST', { message });
      if (!d.success) { setErr(d.error || 'Could not send. Please call us instead.'); return; }
      setWaiting(true); setMessage('');
    } catch { setErr('No connection. Please call us instead.'); } finally { setBusy(false); }
  };

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label="Have a problem? Get help"
        className="fixed bottom-5 left-3 sm:left-5 z-40 flex items-center gap-1.5 bg-red-600 hover:bg-red-700 text-white font-black text-xs px-3.5 py-2.5 rounded-full shadow-xl shadow-red-900/40 active:scale-95 transition">
        <LifeBuoy size={15} /> {waiting ? 'Help is coming' : 'Need help?'}
      </button>
      {open && (
        <div className="fixed inset-0 z-[60] bg-black/60 flex items-end sm:items-center justify-center p-3" role="dialog" aria-modal="true" aria-label="Get help" onClick={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="bg-surface border border-white/10 rounded-2xl w-full max-w-sm p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-lg font-black text-fg">Have a problem?</h3>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="p-1.5 rounded-lg hover:bg-white/10 text-fg/80"><X size={18} /></button>
            </div>
            {waiting && <p className="text-sm text-success font-bold">The team has been told. They will contact you by email or phone soon.</p>}
            <p className="text-xs text-fg/75">{waiting ? 'Anything to add? It goes to the same request.' : 'Tell us what is wrong (optional). The team gets an alert at once and will contact you.'}</p>
            <textarea value={message} onChange={(e) => setMessage(e.target.value)} maxLength={500} rows={3} placeholder="What happened?" aria-label="What happened"
              className="w-full bg-page-bg border border-white/10 rounded-xl px-3 py-2 text-sm text-fg resize-none" />
            {err && <p className="text-xs text-danger font-bold">{err}</p>}
            <button type="button" disabled={busy || (waiting && !message.trim())} onClick={send}
              className="w-full py-3 rounded-xl bg-red-600 hover:bg-red-700 text-white font-black text-sm disabled:opacity-40">{busy ? 'Sending…' : waiting ? 'Add to my request' : 'Ask for help'}</button>
          </div>
        </div>
      )}
    </>
  );
}
