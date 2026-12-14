import { useEffect, useState } from 'react';
import { Mail } from 'lucide-react';
import * as ui from '../../shared/ui';

// Your own email, for "Forgot password?" on the sign-in screen. The superadmin
// can save one too, but never gets a reset link - that account is recovered by
// hand, since whoever got into its mailbox would own the system.
export default function EmailCard({ apiFetch }) {
  const [state, setState] = useState(null);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    apiFetch('/api/users/me/email').then((r) => r.json()).then((d) => { if (alive && d.success) { setState(d); setEmail(d.email || ''); } }).catch(() => {});
    return () => { alive = false; };
  }, [apiFetch]);
  if (!state) return null;

  const save = async () => {
    setBusy(true);
    try {
      const d = await (await apiFetch('/api/users/me/email', { method: 'PUT', body: JSON.stringify({ email: email.trim() }) })).json();
      if (!d.success) return ui.alert(d.error || 'Could not save.');
      setState((s) => ({ ...s, email: d.email }));
      ui.toast(d.email ? 'Email saved.' : 'Email removed.', { tone: 'success' });
    } catch { ui.alert('Network error.'); } finally { setBusy(false); }
  };
  const changed = email.trim().toLowerCase() !== (state.email || '');

  return (
    <div className="bg-sidebar-bg border border-white/10 rounded-2xl p-5">
      <h3 className="font-black text-fg flex items-center gap-2 mb-1"><Mail size={16} /> Email for password reset</h3>
      <p className="text-xs text-fg/70 mb-3">
        {state.canReset
          ? 'If you forget your password, "Forgot password?" on the sign-in screen sends a reset link here.'
          : 'Owner accounts are never reset by email - whoever got into the mailbox would control the system. Use your backup codes or ask for help.'}
        {state.canReset && !state.mailReady && ' Email sending is not set up yet (Settings → Email), so no link can go out until it is.'}
      </p>
      <div className="flex gap-2">
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" aria-label="Your email"
          className="flex-1 bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-fg outline-none focus:border-brand" />
        <button type="button" onClick={save} disabled={busy || !changed}
          className="px-4 py-2 rounded-lg font-bold text-xs uppercase tracking-wider bg-brand text-on-brand disabled:opacity-50">Save</button>
      </div>
    </div>
  );
}
