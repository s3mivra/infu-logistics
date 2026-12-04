// Clients who pressed "Need help?" in the portal. Floats at the bottom of every
// staff screen, with the client's email and phone, and keeps beeping and
// notifying until someone marks it handled.
import { useEffect, useRef, useState } from 'react';
import { LifeBuoy, Mail, Phone, Check } from 'lucide-react';
import * as ui from '../../shared/ui';

const REMIND_MS = 30000;

const beep = () => {
  try {
    const C = window.AudioContext || window.webkitAudioContext; if (!C) return;
    const a = new C(); const o = a.createOscillator(); const g = a.createGain();
    o.type = 'square'; o.frequency.value = 880; g.gain.value = 0.08;
    o.connect(g); g.connect(a.destination); o.start();
    o.frequency.setValueAtTime(660, a.currentTime + 0.2); o.stop(a.currentTime + 0.45);
    setTimeout(() => a.close(), 800);
  } catch { /* no sound */ }
};
const notify = (r) => {
  try {
    if (typeof Notification === 'undefined') return;
    if (Notification.permission === 'granted') new Notification(`${r.clientName} needs help`, { body: [r.message, r.phone, r.email].filter(Boolean).join(' · '), tag: `help-${r._id}`, renotify: true });
    else if (Notification.permission === 'default') Notification.requestPermission();
  } catch { /* not allowed */ }
};

export default function HelpAlerts({ apiFetch, socket }) {
  const [list, setList] = useState([]);
  const [busy, setBusy] = useState('');
  const listRef = useRef(list); listRef.current = list;

  const load = async () => {
    try { const d = await (await apiFetch('/api/help-requests')).json(); if (d.success) setList(d.requests || []); } catch { /* next time */ }
  };
  useEffect(() => {
    load();
    const onNew = (r) => { setList((l) => [...l.filter((x) => String(x._id) !== String(r._id)), r]); beep(); notify(r); };
    const onDone = ({ _id }) => setList((l) => l.filter((x) => String(x._id) !== String(_id)));
    socket?.on('helpRequest', onNew); socket?.on('helpRequestHandled', onDone);
    socket?.on('connect', load);
    const poll = setInterval(load, 60000);
    // Until it is handled, it does not go quiet.
    const remind = setInterval(() => { const l = listRef.current; if (l.length) { beep(); notify(l[0]); } }, REMIND_MS);
    return () => { socket?.off('helpRequest', onNew); socket?.off('helpRequestHandled', onDone); socket?.off('connect', load); clearInterval(poll); clearInterval(remind); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!list.length) return null;
  const handle = async (r) => {
    if (!(await ui.confirm({ title: `Handled ${r.clientName}'s request?`, message: 'The alert stops on every screen.', confirmLabel: 'Mark handled' }))) return;
    setBusy(String(r._id));
    try {
      const d = await (await apiFetch(`/api/help-requests/${r._id}/handle`, { method: 'POST', body: JSON.stringify({}) })).json();
      if (!d.success) ui.alert(d.error || 'Could not mark it.');
      await load();
    } catch { ui.alert('Network error.'); } finally { setBusy(''); }
  };

  return (
    <div className="fixed bottom-3 right-3 z-[9990] w-[min(24rem,calc(100vw-1.5rem))] space-y-2" role="alert" aria-live="assertive">
      {list.map((r) => (
        <div key={r._id} className="rounded-2xl border-2 border-red-500 bg-surface shadow-2xl shadow-red-900/40 p-3 space-y-2">
          <div className="flex items-start gap-2">
            <LifeBuoy size={18} className="text-red-500 shrink-0 mt-0.5" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-black text-fg">{r.clientName}{r.clientCode ? ` · ${r.clientCode}` : ''} needs help</p>
              <p className="text-[11px] text-fg/65">{new Date(r.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</p>
              {r.message && <p className="text-xs text-fg/85 whitespace-pre-line mt-1">{r.message}</p>}
            </div>
          </div>
          <div className="flex flex-col gap-1 text-xs font-bold">
            {r.phone ? <a href={`tel:${r.phone}`} className="flex items-center gap-1.5 text-brand-text hover:underline"><Phone size={13} /> {r.phone}</a> : <span className="text-fg/60 flex items-center gap-1.5"><Phone size={13} /> No phone on file</span>}
            {r.email ? <a href={`mailto:${r.email}`} className="flex items-center gap-1.5 text-brand-text hover:underline break-all"><Mail size={13} /> {r.email}</a> : <span className="text-fg/60 flex items-center gap-1.5"><Mail size={13} /> No email on file</span>}
          </div>
          <button type="button" disabled={busy === String(r._id)} onClick={() => handle(r)}
            className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-black disabled:opacity-40"><Check size={14} /> Mark handled</button>
        </div>
      ))}
    </div>
  );
}
