import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bell, AlertTriangle, AlertCircle, Info, RefreshCw, ChevronDown } from 'lucide-react';
import { useDashboard } from '../dashboard/DashboardContext';
import HelpHistory from '../clients/HelpHistory';
import { HAS_CLIENT_LOGIN } from '../../shared/businessType.js';

// Header bell: one collapsible panel aggregating everything that needs
// attention, grouped by area (stock, expiry, receivables...), with every row
// clickable straight through to the offending record.
//
// The whole point is that an alert nobody navigates to is an alert nobody acts
// on - so each item carries `tab`/`sub`/`focusId` from the server and this
// component turns that into a real jump.

const SEVERITY = {
  critical: { Icon: AlertCircle,    dot: 'bg-red-500',    text: 'text-danger',    ring: 'border-red-500/30' },
  warn:     { Icon: AlertTriangle,  dot: 'bg-yellow-500', text: 'text-warning', ring: 'border-yellow-500/30' },
  info:     { Icon: Info,           dot: 'bg-brand',      text: 'text-brand-text',      ring: 'border-brand/30' },
};

// Groups, so one long list becomes a few short ones. Keyed by the server's
// `kind`; anything new the server starts sending lands in "Other" rather than
// disappearing. Order here is the order the sections are shown in.
export const NOTIF_GROUPS = [
  { key: 'stock',    label: 'Stock levels',  kinds: ['below_zero', 'low_stock'] },
  { key: 'expiry',   label: 'Expiry',        kinds: ['expired', 'expiring'] },
  { key: 'orders',   label: 'Orders',        kinds: ['parked_order', 'client_edited'] },
  { key: 'ar',       label: 'Receivables',   kinds: ['ar_overdue'] },
  { key: 'purchase', label: 'Purchasing',    kinds: ['po_short', 'po_overdue'] },
  { key: 'sheets',   label: 'Stock sheets',  kinds: ['sheet_changed', 'sheet_error'] },
];
const groupOf = (kind) => NOTIF_GROUPS.find(g => g.kinds.includes(kind))?.key || 'other';
export function groupNotifications(items = []) {
  const all = [...NOTIF_GROUPS, { key: 'other', label: 'Other', kinds: [] }];
  return all
    .map(g => {
      const list = items.filter(i => groupOf(i.kind) === g.key);
      return { ...g, items: list, critical: list.filter(i => i.severity === 'critical').length };
    })
    .filter(g => g.items.length > 0);
}

// How often to refresh while the tab is open. Deliberately slow - none of these
// signals change second-to-second, and the POS tablet has better things to do.

// `align` controls which way the dropdown opens. The default 'right' suits a
// top bar (panel hangs left from the button); 'left' is for the desktop
// sidebar, where a right-anchored panel would run off the left of the screen.
export default function NotificationBell({ align = 'right', full = false }) {
  // The feed lives on the dashboard and is shared with the Inventory badge.
  // The bell used to fetch its own copy every two minutes while the badge
  // recounted instantly in the browser, so the two could show different
  // numbers for the same stock. One feed, read in both places, cannot.
  const { setActiveTab, setLedgerSubTab, setInvSubTab, notifData, notifLoading, loadNotifications, apiFetch } = useDashboard();
  const [helpOpen, setHelpOpen] = useState(false);
  const [open, setOpen] = useState(false);
  // Which group tab is showing ('all' = every group, in sections), and which
  // sections are folded away. Both are only for this sitting.
  const [groupKey, setGroupKey] = useState('all');
  const [folded, setFolded] = useState({});
  const data = notifData || { items: [], count: 0, criticalCount: 0 };
  const loading = !!notifLoading;
  const panelRef = useRef(null);
  const btnRef = useRef(null);
  // Screen position for the panel. It is rendered through a portal (see below),
  // so it needs real coordinates rather than being laid out next to the button.
  const [anchor, setAnchor] = useState(null);

  const PANEL_W = () => Math.min(window.innerWidth * 0.92, 416);   // matches w-[min(92vw,26rem)]
  const measure = useCallback(() => {
    const b = btnRef.current?.getBoundingClientRect();
    if (!b) return;
    const w = PANEL_W();
    const raw = align === 'left' ? b.left : b.right - w;
    const left = Math.max(8, Math.min(raw, window.innerWidth - w - 8));
    const top = b.bottom + 8;
    setAnchor({ top, left, width: w, maxHeight: Math.max(160, window.innerHeight - top - 12) });
  }, [align]);

  // Keep it pinned to the button while open.
  useEffect(() => {
    if (!open) return;
    measure();
    const on = () => measure();
    window.addEventListener('resize', on);
    window.addEventListener('scroll', on, true);
    return () => { window.removeEventListener('resize', on); window.removeEventListener('scroll', on, true); };
  }, [open, measure]);

  // A dead/expired session used to mean this poll kept firing every 2 minutes
  // forever (401 after 401 after 401 in the console), because apiFetch's own
  // 401 handling clears auth state asynchronously - there's a window where
  // this component is still mounted and the interval is still armed. Once a
  // poll comes back 401, stop scheduling more instead of retrying blind.
  // Refresh button: refetch the shared feed on demand.
  const load = useCallback(() => { loadNotifications?.(); }, [loadNotifications]);

  // Close on outside click and on Esc.
  useEffect(() => {
    if (!open) return;
    const onDown = (e) => {
      if (panelRef.current?.contains(e.target) || btnRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey); };
  }, [open]);

  const go = (item) => {
    setOpen(false);
    // A page inside the tab: the Inventory tab's own sub-nav (below zero ->
    // Stock control), otherwise the Ledger's.
    if (item.sub && item.tab === 'inventory') setInvSubTab?.(item.sub);
    else if (item.sub && setLedgerSubTab) setLedgerSubTab(item.sub);
    if (item.tab) setActiveTab(item.tab);
    // Let the target tab mount before asking the browser to scroll to the row.
    if (item.focusId) {
      setTimeout(() => {
        const el = document.querySelector(`[data-notif-id="${item.focusId}"]`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          el.classList.add('ring-2', 'ring-brand');
          setTimeout(() => el.classList.remove('ring-2', 'ring-brand'), 2500);
        }
      }, 350);
    }
  };

  const count = data.count;
  const groups = groupNotifications(data.items);
  // A tab whose items have all been dealt with falls back to All.
  const current = groupKey === 'all' ? null : groups.find(g => g.key === groupKey) || null;
  const shown = current ? [current] : groups;

  const Row = (item) => {
    const s = SEVERITY[item.severity] || SEVERITY.info;
    return (
      <button
        key={item.id}
        onClick={() => go(item)}
        className="w-full text-left flex items-start gap-3 px-4 py-3 border-b border-white/5 hover:bg-white/5 transition group"
      >
        <span className={`mt-1 w-2 h-2 rounded-full shrink-0 ${s.dot}`} />
        <span className="min-w-0 flex-1">
          <span className={`block text-sm font-bold ${s.text} break-words`}>{item.title}</span>
          {item.detail && (
            <span className="block text-fg/70 text-xs mt-0.5 break-words">{item.detail}</span>
          )}
        </span>
        <span className="text-fg/65 group-hover:text-fg/75 text-xs font-black shrink-0 mt-0.5">›</span>
      </button>
    );
  };
  const tab = (key, label, n, crit) => (
    <button
      key={key}
      onClick={() => setGroupKey(key)}
      aria-pressed={(current?.key || 'all') === key}
      className={`shrink-0 px-2.5 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider border transition min-h-[32px] ${
        (current?.key || 'all') === key ? 'bg-brand text-on-brand border-brand' : 'bg-white/5 text-fg/80 border-white/10 hover:bg-white/10'
      }`}
    >
      {label} <span className={crit ? 'text-danger' : ''}>{n}</span>
    </button>
  );
  const badge = count > 99 ? '99+' : String(count);

  return (
    <div className="relative">
      <button
        ref={btnRef}
        onClick={() => { if (!open) { measure(); load(); } setOpen(o => !o); }}
        aria-label={count ? `Notifications: ${count} item(s) need attention` : 'Notifications: nothing needs attention'}
        aria-expanded={open}
        className={`relative flex items-center justify-center gap-1.5 p-2 rounded-xl font-bold text-xs border transition ${full ? 'w-full' : ''} ${
          data.criticalCount > 0
            ? 'bg-red-700 text-white border-red-700 hover:bg-red-500/60'
            : count > 0
              ? 'bg-amber-400 text-black border-amber-400 hover:bg-amber-300'
              : 'bg-white/5 text-fg/75 border-white/10 hover:bg-white/10 hover:text-fg'
        }`}
      >
        <Bell size={20} />
        {/* Sits on the button, so it takes the button's own foreground -
            a fixed white here was unreadable on the amber state. */}
        {/* A corner badge on the bell, not text beside it: beside it, "99+"
            pushed the button past the edge of the collapsed sidebar. */}
        {count > 0 && (
          <span className={`absolute -top-1.5 -right-1.5 min-w-[20px] h-5 px-1 rounded-full text-[10px] leading-none font-black flex items-center justify-center ring-2 ring-sidebar-bg ${
            data.criticalCount > 0 ? 'bg-white text-red-700' : 'bg-black text-amber-300'}`}>
            {badge}
          </span>
        )}
      </button>

      {/* Rendered into <body>, NOT next to the button: the desktop sidebar is
          overflow-hidden, which clipped an absolutely-positioned panel at its
          edge. A portal escapes every ancestor's overflow and stacking context. */}
      {open && anchor && createPortal(
        <div
          ref={panelRef}
          role="dialog"
          aria-label="Notifications"
          style={{ position: 'fixed', top: anchor.top, left: anchor.left, width: anchor.width, maxHeight: anchor.maxHeight }}
          className="overflow-hidden flex flex-col bg-surface border border-white/10 rounded-2xl shadow-elev-3 z-[9999] animate-scale-in"
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-white/10 shrink-0">
            <div>
              <h3 className="text-fg font-black text-sm uppercase tracking-wider">Needs Attention</h3>
              <p className="text-fg/65 text-[10px] font-bold uppercase tracking-widest mt-0.5">
                {count === 0 ? 'All clear' : `${count} item${count === 1 ? '' : 's'}`}
                {data.criticalCount > 0 && ` · ${data.criticalCount} critical`}
              </p>
            </div>
            {HAS_CLIENT_LOGIN && <button type="button" onClick={() => { setOpen(false); setHelpOpen(true); }}
              className="ml-auto mr-2 px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-fg/80 text-[10px] font-bold uppercase tracking-wider">Help requests</button>}
            <button
              onClick={load}
              disabled={loading}
              aria-label="Refresh notifications"
              className="w-8 h-8 rounded-lg bg-white/5 hover:bg-white/10 text-fg/70 hover:text-fg flex items-center justify-center transition disabled:opacity-40"
            >
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>

          {groups.length > 1 && (
            <div className="flex gap-1.5 px-3 py-2 border-b border-white/10 overflow-x-auto shrink-0" role="toolbar" aria-label="Notification groups">
              {tab('all', 'All', count, data.criticalCount > 0)}
              {groups.map(g => tab(g.key, g.label, g.items.length, g.critical > 0))}
            </div>
          )}
          <div className="flex-1 overflow-y-auto custom-scrollbar">
            {count === 0 ? (
              <div className="px-4 py-10 text-center">
                <p className="text-fg/70 text-sm font-bold">Nothing needs attention</p>
                <p className="text-fg/65 text-xs mt-1">Stock, expiry, A/R and POs all look fine.</p>
              </div>
            ) : (
              shown.map(g => (
                <section key={g.key} aria-label={g.label}>
                  {/* Section headers only when several groups share the list. */}
                  {!current && (
                    <button
                      onClick={() => setFolded(f => ({ ...f, [g.key]: !f[g.key] }))}
                      aria-expanded={!folded[g.key]}
                      className="w-full flex items-center justify-between px-4 py-2 bg-white/[0.03] border-b border-white/5 text-[10px] font-black uppercase tracking-widest text-fg/70 hover:text-fg sticky top-0 backdrop-blur"
                    >
                      <span>{g.label} · {g.items.length}{g.critical > 0 && <span className="text-danger"> · {g.critical} critical</span>}</span>
                      <ChevronDown size={13} className={`transition ${folded[g.key] ? '-rotate-90' : ''}`} />
                    </button>
                  )}
                  {(current || !folded[g.key]) && g.items.map(Row)}
                </section>
              ))
            )}
          </div>
        </div>,
        document.body
      )}
      {helpOpen && createPortal(<HelpHistory apiFetch={apiFetch} onClose={() => setHelpOpen(false)} />, document.body)}
    </div>
  );
}
