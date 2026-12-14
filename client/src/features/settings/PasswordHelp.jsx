import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Eye, EyeOff } from 'lucide-react';

// On the sign-in screen: "Forgot password?" emails a one-time link to the
// address saved in Settings → Email; opening that link (…/?reset=<token>)
// shows the "choose a new password" form here. Not for the superadmin.
const box = 'w-full bg-white/5 border border-white/10 focus:border-brand text-fg placeholder-fg/70 text-center py-3 rounded-xl outline-none mb-3 font-bold';
const post = async (apiUrl, path, body) => {
  const res = await fetch(`${apiUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify(body) });
  return res.json().catch(() => ({ success: false, error: 'Something went wrong. Try again.' }));
};

export default function PasswordHelp({ apiUrl, base = '/api/auth' }) {
  const token = (() => { try { return new URLSearchParams(window.location.search).get('reset') || ''; } catch { return ''; } })();
  const [mode, setMode] = useState(token ? 'reset' : '');
  const [name, setName] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [msg, setMsg] = useState({ text: '', ok: false });
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);

  const close = () => {
    setMode(''); setMsg({ text: '', ok: false }); setPw(''); setPw2('');
    if (token) { try { window.history.replaceState({}, '', window.location.pathname); } catch { /* leave the URL */ } }
  };
  const ask = async (e) => {
    e.preventDefault(); e.stopPropagation(); setBusy(true);
    const d = await post(apiUrl, `${base}/forgot-password`, { name: name.trim() });
    setMsg({ text: d.message || d.error || '', ok: !!d.success }); setBusy(false);
  };
  const reset = async (e) => {
    e.preventDefault(); e.stopPropagation();
    if (pw !== pw2) return setMsg({ text: 'The two passwords do not match.', ok: false });
    setBusy(true);
    const d = await post(apiUrl, `${base}/reset-password`, { token, password: pw });
    setMsg({ text: d.message || d.error || '', ok: !!d.success }); setBusy(false);
    if (d.success) { try { window.history.replaceState({}, '', window.location.pathname); } catch { /* fine */ } }
  };

  return (
    <>
      <button type="button" onClick={() => { setMode('forgot'); setMsg({ text: '', ok: false }); }}
        className="mt-4 text-xs text-fg/70 hover:text-fg underline">Forgot password?</button>
      {/* Portalled: the client login renders this inside its own <form>, and a
          form nested in a form is dropped by the browser - "Send link" then
          submitted the sign-in form and reloaded the page. */}
      {mode && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60" onClick={() => !busy && close()}>
          <form onSubmit={mode === 'reset' ? reset : ask} onClick={(e) => e.stopPropagation()}
            className="bg-sidebar-bg border border-white/10 p-6 rounded-2xl w-full max-w-sm text-center" role="dialog" aria-modal="true" aria-labelledby="pw-help-title">
            <h2 id="pw-help-title" className="text-lg font-black text-fg mb-1">{mode === 'reset' ? 'Choose a new password' : 'Forgot password'}</h2>
            <p className="text-xs text-fg/70 mb-4">{mode === 'reset'
              ? 'At least 8 characters. You will be signed out everywhere else.'
              : 'Enter your username or email. We will email you a link to set a new password.'}</p>
            {msg.text && <p className={`text-sm rounded-xl px-3 py-2 mb-3 ${msg.ok ? 'bg-green-500/10 text-success' : 'bg-red-500/10 text-danger'}`}>{msg.text}</p>}
            {mode === 'forgot' && !msg.ok && (
              <input className={box} placeholder="Username or email" aria-label="Username or email" value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
            )}
            {mode === 'reset' && !msg.ok && (
              <>
                <input type={show ? 'text' : 'password'} className={box} placeholder="New password" aria-label="New password" autoComplete="new-password" minLength={8} value={pw} onChange={(e) => setPw(e.target.value)} required autoFocus />
                <input type={show ? 'text' : 'password'} className={box} placeholder="Type it again" aria-label="Type the new password again" autoComplete="new-password" minLength={8} value={pw2} onChange={(e) => setPw2(e.target.value)} required />
                <button type="button" onClick={() => setShow((v) => !v)} aria-pressed={show}
                  className="mb-3 inline-flex items-center gap-1 text-xs text-fg/70 hover:text-fg">
                  {show ? <EyeOff size={14} /> : <Eye size={14} />}{show ? 'Hide password' : 'Show password'}
                </button>
              </>
            )}
            <div className="flex gap-2">
              <button type="button" onClick={close} disabled={busy} className="flex-1 border border-white/15 text-fg/80 font-bold py-3 rounded-xl text-sm">{msg.ok ? 'Back to sign in' : 'Cancel'}</button>
              {!msg.ok && (
                <button type="submit" disabled={busy} className="flex-1 bg-brand text-on-brand font-black py-3 rounded-xl text-sm disabled:opacity-50">
                  {busy ? '…' : mode === 'reset' ? 'Save password' : 'Send link'}
                </button>
              )}
            </div>
          </form>
        </div>,
        document.body,
      )}
    </>
  );
}
