import { formatDateTime } from '../../shared/dates.js';
import { useCallback, useEffect, useState } from 'react';
import { SlidersHorizontal, AlertTriangle, QrCode, Clock, DollarSign, Image as ImageIcon, KeyRound, Building2, ShieldCheck, Lock, CreditCard, Palette, Languages, Package, MessageSquare, Tag, FileText, Printer, Receipt, Type, X } from 'lucide-react';
import { readPrinterMode, writePrinterMode } from '../../shared/escpos';
import * as ui from '../../shared/ui';
import { readDeviceKey, writeDeviceKey } from '../qr/JustQr';
import PrivacyContactCard from './PrivacyContactCard';
import SetupSheetCard from './SetupSheetCard';

// ── SettingsTab - system preferences & account controls ───────────────────────
// Houses the toggles that used to live crammed in the sidebar's "Tools" dropdown
// (QR Orders, Auto-Close, Product Images) as proper labelled setting rows, plus
// account actions (change password) and read-only business info.
//
// Self-contained: pulls only what it needs from ctx.

import { BUSINESS_TYPE } from '../../shared/businessType.js';
import MailSettingsCard from './MailSettingsCard';
import TwoStepCard from './TwoStepCard';
import EmailCard from './EmailCard';
import PrivacyCard from './PrivacyCard';

// Reusable iOS-style toggle switch.
function Toggle({ on, onChange, disabled }) {
  return (
    <button role="switch" aria-checked={on} disabled={disabled} onClick={onChange}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition disabled:opacity-40 ${on ? 'bg-brand' : 'bg-white/15'}`}>
      <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${on ? 'translate-x-5' : 'translate-x-0.5'}`} />
    </button>
  );
}

function SettingRow({ icon: Icon, title, desc, children, tone = 'default' }) {
  const iconTone = tone === 'default' ? 'text-brand-text bg-brand/15 border-brand/30' : 'text-fg/75 bg-white/5 border-white/10';
  return (
    <div className="flex items-center gap-4 px-4 py-4">
      <div className={`w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 ${iconTone}`}>
        <Icon size={16} />
      </div>
      <div className="flex-1 min-w-0">
        <p className="font-bold text-fg text-sm">{title}</p>
        {desc && <p className="text-fg/70 text-xs mt-0.5 leading-snug">{desc}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function Card({ title, children }) {
  return (
    <div>
      <p className="text-[11px] font-black uppercase tracking-wider text-fg/65 mb-2 px-1">{title}</p>
      <div className="bg-white/5 border border-white/10 rounded-2xl divide-y divide-white/5">{children}</div>
    </div>
  );
}

// How credit limits are applied across the business. Mirrors CREDIT_MODES on
// the server - the server is authoritative and rejects anything else.
const CREDIT_MODES = [
  { value: 'off',        label: 'No limits',        desc: 'Clients can buy on account without restriction.' },
  { value: 'per_client', label: 'Per client',       desc: 'Only clients with their own limit are restricted.' },
  { value: 'global',     label: 'Same for all',     desc: 'One limit applies to every client.' },
  { value: 'both',       label: 'Both',             desc: 'A shared default, overridden by a client’s own limit.' },
];

// Appearance is a per-device preference (localStorage), not a business setting -
// one shop can run a dark register and a light warehouse tablet.
// One look only (the original black and green); the picker hides itself
// while there is a single choice.
const THEMES = [
  { value: 'default', label: 'Forest',  hint: 'Dark charcoal + green' },
];

const readTheme = () => 'default';

const LANGUAGES = [
  { value: 'en', label: 'English' },
  { value: 'fil', label: 'Taglish' },
];

// Free-text setting: saves on blur so we don't PATCH on every keystroke.
// `defaultValue` + a key tied to the stored value keeps it uncontrolled while
// still picking up an external refresh after save.
function TextSetting({ label, hint, value, onSave, placeholder, multiline, maxLength = 400 }) {
  const common = {
    defaultValue: value ?? '',
    placeholder,
    maxLength,
    onBlur: e => {
      const next = e.target.value.trim();
      if (next !== String(value ?? '')) onSave(next);
    },
    className: 'w-full bg-white/5 border border-white/10 focus:border-brand text-fg placeholder-fg/70 px-3 py-2.5 rounded-xl outline-none transition text-sm',
  };
  return (
    <div>
      <label className="text-[10px] font-bold text-fg/70 uppercase tracking-widest block mb-1.5">{label}</label>
      {multiline
        ? <textarea key={String(value ?? '')} rows={2} {...common} className={`${common.className} resize-none`} />
        : <input key={String(value ?? '')} type="text" {...common} />}
      {hint && <p className="text-[10px] text-fg/70 mt-1 leading-snug">{hint}</p>}
    </div>
  );
}

const readLang = () => {
  try { return localStorage.getItem('dash.lang') || 'en'; } catch { return 'en'; }
};

// App-wide text size, per device. Value is a percent of the 16px base; because
// the whole app is rem-based, scaling the root font-size scales text + spacing
// together. Kept in sync with the boot-time apply in App.jsx.
const FONT_SIZES = [
  { value: 90, label: 'Small' },
  { value: 100, label: 'Normal' },
  { value: 110, label: 'Large' },
  { value: 125, label: 'X-Large' },
];
const readFontScale = () => {
  try { return Number(localStorage.getItem('dash.fontScale')) || 100; } catch { return 100; }
};

// Offered rather than typed: a mistyped zone would be rejected by the server,
// and a *valid but wrong* one would quietly move every report, EOD count and
// midnight close by hours.
const TIME_ZONES = [
  'Asia/Manila', 'Asia/Singapore', 'Asia/Hong_Kong', 'Asia/Taipei', 'Asia/Tokyo',
  'Asia/Seoul', 'Asia/Bangkok', 'Asia/Jakarta', 'Asia/Kuala_Lumpur', 'Asia/Dubai',
  'Australia/Sydney', 'Europe/London', 'America/Los_Angeles', 'America/New_York', 'UTC',
];

export default function SettingsTab({ ctx }) {
  const {
    systemSettings = {}, toggleQROrders, toggleAutoClose, toggleImages,
    toggleRequireCashShift, toggleSharedDrawer, toggleBlindClose, saveVarianceThreshold, saveDrawerMaxHours,
    toggleAskOperatorEachSale,
    isSuperAdmin, setChangePwModal, setChangePwError, BIZ_NAME, activeAdmin,
    saveSetting, apiFetch, reloadModules,
  } = ctx;

  // Optional accounting modules. VAT already worked as a switch; these follow
  // the same shape rather than inventing a second mechanism. A module that is
  // off is off end to end - its routes refuse and its screen never appears.
  const [modules, setModules] = useState([]);
  const [moduleBusy, setModuleBusy] = useState('');
  // A failed load used to make the whole card vanish, which is the worst of
  // both worlds: no switches, no error, and no way to tell whether this
  // business has no optional modules or whether the request simply did not
  // come back. Now the section is always there and says which it is.
  const [modulesError, setModulesError] = useState('');
  const loadModules = useCallback(async () => {
    setModulesError('');
    try {
      const res = await apiFetch('/api/settings/modules');
      const d = await res.json();
      if (d.success) setModules(d.modules || []);
      else setModulesError(d.error || 'Could not load the module list.');
    } catch {
      setModulesError('Could not reach the server.');
    }
  }, [apiFetch]);
  useEffect(() => { loadModules(); }, [loadModules]);

  // What every document a person holds is called. Served rather than hard-coded
  // here: the sample beside each field has to be what the server will really
  // print, not this screen's guess at it.
  const [docSeries, setDocSeries] = useState([]);
  const [seriesBusy, setSeriesBusy] = useState('');
  const loadDocSeries = useCallback(async () => {
    try {
      const d = await (await apiFetch('/api/settings/document-series')).json();
      if (d.success) setDocSeries(d.series || []);
    } catch { /* the card simply stays empty rather than blocking Settings */ }
  }, [apiFetch]);
  useEffect(() => { loadDocSeries(); }, [loadDocSeries]);

  // What still has to be set before trading - and which of it has a deadline.
  // The receipt serial start number locks the moment the first receipt is
  // issued, so "you can still fix this" is the part worth saying out loud.
  const [readiness, setReadiness] = useState(null);
  const loadReadiness = useCallback(async () => {
    try {
      const r = await apiFetch('/api/settings/readiness');
      if (!r.ok) return;
      const d = await r.json();
      if (d.success) setReadiness(d);
    } catch { /* the card simply does not appear */ }
  }, [apiFetch]);
  useEffect(() => { loadReadiness(); }, [loadReadiness]);
  // Saving anything can clear an outstanding item, so re-read after a change.
  useEffect(() => { if (systemSettings) loadReadiness(); }, [systemSettings, loadReadiness]);

  // The server normalises whatever was typed (case, stray punctuation, a
  // trailing dash) and hands back the whole list with fresh samples, so the
  // screen shows the result of the rule rather than re-implementing it.
  const saveSeriesPrefix = async (series, raw) => {
    if (String(raw).trim().toUpperCase() === series.prefix) return;
    setSeriesBusy(series.key);
    try {
      const d = await (await apiFetch(`/api/settings/${series.key}`, {
        method: 'PATCH', body: JSON.stringify({ value: raw }),
      })).json();
      if (d.success && d.series) setDocSeries(d.series);
      else await loadDocSeries();
    } catch { await loadDocSeries(); }
    finally { setSeriesBusy(''); }
  };

  const toggleModule = async (mod) => {
    setModuleBusy(mod.key);
    try {
      const res = await apiFetch(`/api/settings/${mod.key}`, {
        method: 'PATCH', body: JSON.stringify({ value: !mod.enabled }),
      });
      const d = await res.json();
      if (d.success && d.modules) {
        setModules(d.modules);
        // The sidebar keeps its own copy of the module list to decide which
        // tabs exist. Updating only the switch here left the tab missing (or
        // stranded) until the operator reloaded the page by hand.
        reloadModules?.();
      }
    } catch { /* leave the switch where it was */ }
    finally { setModuleBusy(''); }
  };

  const qrOn    = systemSettings.isAcceptingQROrders !== false;
  const autoOn  = systemSettings.autoCloseEnabled !== false;
  const cashShiftOn = systemSettings.requireCashShift !== false;
  const sharedDrawerOn = systemSettings.sharedDrawer === true;
  const blindOn = systemSettings.blindClose !== false;
  const askOperatorOn = systemSettings.askOperatorEachSale === true;
  const varThreshold = Number.isFinite(Number(systemSettings.varianceThreshold)) ? Number(systemSettings.varianceThreshold) : 50;
  const drawerMaxHours = Number.isFinite(Number(systemSettings.drawerMaxHours)) ? Number(systemSettings.drawerMaxHours) : 0;
  const imgOn   = systemSettings.imagesEnabled !== false;

  const [theme, setTheme] = useState(readTheme);
  const [lang, setLang] = useState(readLang);
  const [fontScale, setFontScale] = useState(readFontScale);
  const [touch, setTouch] = useState(() => { try { return localStorage.getItem('dash.touch') === '1'; } catch { return false; } });
  const applyTouch = (on) => {
    setTouch(on);
    document.documentElement.classList.toggle('touch-mode', on);
    try { localStorage.setItem('dash.touch', on ? '1' : '0'); } catch { /* this session only */ }
  };
  const applyFontScale = (v) => {
    setFontScale(v);
    document.documentElement.style.fontSize = (16 * v / 100) + 'px';
    try { localStorage.setItem('dash.fontScale', String(v)); } catch { /* private mode: applies for this session only */ }
  };

  // Image settings (logo, payment QR) stored as base64 data-URLs - same
  // approach as product images, resized to keep the payload small. `busyKey`
  // tracks which uploader is mid-encode so only its button shows "Uploading…".
  const [busyKey, setBusyKey] = useState('');
  const uploadImageSetting = (settingKey, e, maxW) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusyKey(settingKey);
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = (ev) => {
      const img = new Image();
      img.src = ev.target.result;
      img.onload = async () => {
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, maxW / img.width);
        canvas.width = img.width * scale; canvas.height = img.height * scale;
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        await saveSetting(settingKey, canvas.toDataURL('image/webp', 0.85));
        setBusyKey('');
      };
      img.onerror = () => setBusyKey('');
    };
    reader.onerror = () => setBusyKey('');
  };
  const currentLogo = systemSettings.businessLogo || '';
  const currentPrintLogo = systemSettings.printLogo || '';
  const currentQr = systemSettings.paymentQrImage || '';
  const [printerMode, setPrinterMode] = useState(readPrinterMode);
  const applyPrinterMode = (v) => { setPrinterMode(v); writePrinterMode(v); };

  const applyTheme = (v) => {
    setTheme(v);
    document.documentElement.setAttribute('data-theme', v);
    try { localStorage.setItem('dash.theme', v); } catch { /* private mode: applies for this session only */ }
  };
  const applyLang = (v) => {
    setLang(v);
    try { localStorage.setItem('dash.lang', v); } catch { /* as above */ }
  };

  // Defaults match the portal's own fallbacks: prices stay hidden unless
  // explicitly enabled (log pricing is confirmed by staff), notes stay on.
  const portalShowPrices = systemSettings.portalShowPrices === true;
  const portalAllowNotes = systemSettings.portalAllowNotes !== false;

  const creditMode = systemSettings.creditLimitMode || 'off';
  const globalLimit = systemSettings.globalCreditLimit ?? '';
  const usesGlobal = creditMode === 'global' || creditMode === 'both';

  // VAT. Off by default so an untouched system keeps behaving as a non-VAT
  // (percentage-tax) business, which is what every existing install is.
  const vatOn = systemSettings.vatEnabled === true;
  const vatRate = systemSettings.vatRate ?? 12;
  const scPwdOrder = systemSettings.scPwdOrder === 'discount-first' ? 'discount-first' : 'vat-first';
  // Default inclusive - Philippine retail convention, and how every order booked
  // before this option existed was priced.
  const vatInclusive = systemSettings.vatInclusive !== false;

  return (
    <div className="p-4 sm:p-6 max-w-3xl mx-auto">
      {/* Header */}
      <div className="flex items-center gap-3 mb-6">
        <div className="w-10 h-10 rounded-xl bg-brand/15 border border-brand/30 flex items-center justify-center">
          <SlidersHorizontal size={19} className="text-brand-text" />
        </div>
        <div>
          <h1 className="text-xl font-black text-fg leading-none">Settings</h1>
          <p className="text-fg/65 text-xs font-bold mt-1">System preferences &amp; account</p>
        </div>
      </div>

      {/* Before the first sale, one of these can still be put right; afterwards
          it cannot. Shown at the top because a warning further down the page
          is a warning nobody reads in time. */}
      {isSuperAdmin && readiness && !readiness.ready && (
        <div className={`mb-6 rounded-2xl border px-4 py-4 ${
          readiness.urgent ? 'bg-amber-500/10 border-amber-500/30' : 'bg-white/5 border-white/10'
        }`}>
          <div className="flex items-start gap-3">
            <AlertTriangle size={18} className={readiness.urgent ? 'text-warning shrink-0 mt-0.5' : 'text-fg/65 shrink-0 mt-0.5'} />
            <div className="flex-1 min-w-0">
              <p className="font-black text-fg text-sm">
                {readiness.urgent
                  ? 'Set this before your first sale'
                  : `${readiness.outstanding} setting${readiness.outstanding === 1 ? '' : 's'} still to fill in`}
              </p>
              <ul className="mt-2 space-y-1.5">
                {readiness.items.filter(i => !i.set).map(i => (
                  <li key={i.key} className="text-xs leading-snug">
                    <span className={`font-bold ${i.severity === 'locks' ? 'text-warning' : 'text-fg/80'}`}>{i.label}</span>
                    {i.severity === 'locks' && (
                      <span className="ml-1.5 text-[10px] font-black uppercase tracking-wider bg-amber-500/20 text-warning px-1.5 py-0.5 rounded">locks after the first receipt</span>
                    )}
                    <span className="block text-fg/65">{i.note}</span>
                  </li>
                ))}
              </ul>
              {readiness.serialLocked && (
                <p className="text-[10px] text-fg/65 mt-2">
                  The receipt series has already issued {readiness.receiptsIssued} receipt{readiness.receiptsIssued === 1 ? '' : 's'}, so its starting number is now fixed.
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="space-y-6">
        {/* QR display first: it is what a counter tablet is set up for. */}
        {BUSINESS_TYPE !== 'log' && (isSuperAdmin || ctx.can?.('settings.manage')) && <QrDevicesCard apiFetch={apiFetch} />}
        {(isSuperAdmin || ctx.can?.('settings.manage')) && <MailSettingsCard apiFetch={apiFetch} isSuperAdmin={isSuperAdmin} />}
        {/* Everyone can protect their own account. */}
        <EmailCard apiFetch={apiFetch} />
        <TwoStepCard apiFetch={apiFetch} isSuperAdmin={isSuperAdmin} />
        {(isSuperAdmin || ctx.can?.('privacy.manage')) && <PrivacyCard apiFetch={apiFetch} can={(p) => isSuperAdmin || !!ctx.can?.(p)} />}

        {/* Everything the business has to type in, kept in one linked sheet. */}
        {isSuperAdmin && (
          <SetupSheetCard apiFetch={apiFetch} can={ctx.can} isSuperAdmin={isSuperAdmin} businessType={BUSINESS_TYPE}
            parseImportFile={ctx.parseImportFile} onImported={ctx.fetchData} />
        )}

        {(isSuperAdmin || ctx.can?.('settings.manage')) && (
          <PrivacyContactCard value={systemSettings.privacyContact} onSave={v => saveSetting?.('privacyContact', v)} />
        )}

        {/* System toggles - superadmin only */}
        {isSuperAdmin ? (
          <Card title="System">
            {BUSINESS_TYPE !== 'log' && (
              <SettingRow icon={QrCode} title="QR Orders"
                desc={qrOn ? 'Customers can place orders by scanning the table QR.' : 'QR ordering is closed; scans are rejected.'}>
                <Toggle on={qrOn} onChange={toggleQROrders} />
              </SettingRow>
            )}
            {/* Every day boundary in the system hangs off this: which day a
                sale belongs to, when the EOD count locks, when the midnight
                close fires, and the range every report covers. */}
            <div className="flex items-start gap-4 px-4 py-4">
              <div className="w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 text-brand-text bg-brand/15 border-brand/30">
                <Clock size={16} />
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-bold text-fg text-sm">Time zone</p>
                <p className="text-fg/70 text-xs mt-0.5 leading-snug">
                  The business&apos;s own clock. It decides which day a sale belongs to, when the day&apos;s count locks, and what a daily report covers - whatever timezone the server itself runs in.
                </p>
                <label htmlFor="biz-tz" className="sr-only">Business time zone</label>
                <select
                  id="biz-tz"
                  value={systemSettings.businessTimeZone || 'Asia/Manila'}
                  onChange={e => saveSetting?.('businessTimeZone', e.target.value)}
                  className="mt-2 w-full max-w-xs bg-white/5 border border-white/10 focus:border-brand text-fg px-3 py-2.5 rounded-xl outline-none transition font-bold"
                >
                  {TIME_ZONES.map(tz => <option key={tz} value={tz}>{tz.replace(/_/g, ' ')}</option>)}
                </select>
                <p className="text-[10px] text-fg/65 mt-1.5">
                  Changing this takes effect at once. Do it between trading days - mid-day it moves where the current day&apos;s sales are counted.
                </p>
              </div>
            </div>

            <SettingRow icon={Clock} title="Automatic Midnight Close"
              desc={autoOn ? 'The day auto-closes & archives at midnight.' : 'Manual close required; the day stays open past midnight.'}>
              <Toggle on={autoOn} onChange={toggleAutoClose} />
            </SettingRow>
            <SettingRow icon={DollarSign} title="Require Cash Shift on Login"
              desc={cashShiftOn
                ? 'Staff must declare a starting cash float before starting a shift.'
                : 'Login skips the starting-cash prompt entirely - for shops with no cash drawer to reconcile.'}>
              <Toggle on={cashShiftOn} onChange={toggleRequireCashShift} />
            </SettingRow>
            <SettingRow icon={DollarSign} title="One Shared Cash Drawer"
              desc={sharedDrawerOn
                ? 'One till for the shop: the float is declared once, everyone rings on it, one person counts at close.'
                : 'Each cashier declares their own float and answers for their own till.'}>
              <Toggle on={sharedDrawerOn} onChange={toggleSharedDrawer} />
            </SettingRow>
            {sharedDrawerOn && (
              <>
                <SettingRow icon={DollarSign} title="Blind Close"
                  desc={blindOn
                    ? 'Whoever counts cannot see the expected total first - the only way a variance means anything.'
                    : 'The expected total is visible before counting. A short drawer can be written up as an exact one.'}>
                  <Toggle on={blindOn} onChange={toggleBlindClose} />
                </SettingRow>
                <SettingRow icon={Clock} title="Session Limit (hours)"
                  desc={drawerMaxHours > 0
                    ? `A drawer open longer than ${drawerMaxHours}h is closed uncounted and flagged, so a forgotten close cannot sweep the next day's sales into it. Set 0 to turn this off.`
                    : 'No limit: a drawer stays open until somebody closes it. Set a number of hours to bound it - useful where the shop never shuts.'}>
                  <input type="number" min="0" max="168" step="1" defaultValue={drawerMaxHours}
                    onBlur={e => { if (Number(e.target.value) !== drawerMaxHours) saveDrawerMaxHours?.(e.target.value); }}
                    className="w-24 bg-page-bg border border-white/10 rounded-lg px-3 py-2 text-sm text-fg text-right font-bold outline-none focus:border-accent" />
                </SettingRow>
                <SettingRow icon={DollarSign} title="Variance Alert Threshold"
                  desc={`Closes more than this far out are flagged for review. Small differences are normal; escalating all of them means none get looked at.`}>
                  <input type="number" min="0" step="1" defaultValue={varThreshold}
                    onBlur={e => { if (Number(e.target.value) !== varThreshold) saveVarianceThreshold?.(e.target.value); }}
                    className="w-24 bg-page-bg border border-white/10 rounded-lg px-3 py-2 text-sm text-fg text-right font-bold outline-none focus:border-accent" />
                </SettingRow>
              </>
            )}
            <SettingRow icon={Lock} title="Ask Who Is Ringing, Every Sale"
              desc={askOperatorOn
                ? 'The register locks after each sale; the next person enters their PIN first. Exact attribution, at the cost of a PIN on every sale.'
                : 'Whoever is signed in keeps the register until somebody switches with their PIN. Fewer taps, and sales follow whoever last took it.'}>
              <Toggle on={askOperatorOn} onChange={toggleAskOperatorEachSale} />
            </SettingRow>
            <SettingRow icon={ImageIcon} title="Product Images"
              desc={imgOn ? 'Product images show across the menu, portal & lists.' : 'Images are hidden app-wide (faster, text-only).'}>
              <Toggle on={imgOn} onChange={toggleImages} />
            </SettingRow>
          </Card>
        ) : (
          <Card title="System">
            <div className="flex items-center gap-3 px-4 py-5 text-fg/65">
              <Lock size={15} />
              <span className="text-sm font-bold">System toggles are superadmin-only.</span>
            </div>
          </Card>
        )}

        {/* Branding - business logo, shown on sidebar, login, receipts, menu & portal. */}
        {isSuperAdmin && (
          <Card title="Branding">
            <div className="px-4 py-4">
              <div className="flex items-start gap-4">
                <div className="w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 text-brand-text bg-brand/15 border-brand/30">
                  <ImageIcon size={16} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-fg text-sm">Business Logo</p>
                  <p className="text-fg/70 text-xs mt-0.5 leading-snug">
                    Shown on the sidebar, login screen, printed receipts, the menu and the client portal. PNG or JPG; it's resized automatically.
                  </p>
                  <div className="flex items-center gap-4 mt-3 flex-wrap">
                    <div
                      className="w-20 h-20 border border-white/10 flex items-center justify-center overflow-hidden shrink-0"
                      style={{ borderRadius: systemSettings.logoRadius || '12px', ...(systemSettings.logoColor ? { backgroundColor: systemSettings.logoColor } : {}) }}
                    >
                      {currentLogo
                        ? <img src={currentLogo} alt="Logo" className="max-w-full max-h-full object-contain" />
                        : <ImageIcon size={22} className={systemSettings.logoColor ? 'text-white/60' : 'text-fg/65'} />}
                    </div>
                    <div className="flex flex-col gap-2">
                      <label className="cursor-pointer inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider bg-brand text-on-brand hover:bg-brand/90 transition min-h-[40px]">
                        {busyKey === 'businessLogo' ? 'Uploading…' : (currentLogo ? 'Replace Logo' : 'Upload Logo')}
                        <input type="file" accept="image/*" className="hidden" disabled={busyKey === 'businessLogo'} onChange={(e) => uploadImageSetting('businessLogo', e, 300)} />
                      </label>
                      {currentLogo && (
                        <button onClick={() => saveSetting('businessLogo', '')} className="px-4 py-2 rounded-xl text-xs font-bold uppercase tracking-wider bg-white/5 text-fg/75 border border-white/10 hover:text-danger hover:border-red-400/40 transition min-h-[38px]">
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="mt-3 space-y-3">
                      <div>
                        <p className="text-[10px] text-fg/70 uppercase font-bold tracking-widest mb-2">Logo Background Color</p>
                        <div className="flex flex-wrap gap-2">
                          {/* Clear / no color */}
                          <button
                            onClick={() => { saveSetting('logoColor', ''); saveSetting('logoRadius', '12px'); }}
                            className={`w-8 h-8 rounded-lg border-2 transition hover:scale-110 flex items-center justify-center ${!systemSettings.logoColor ? 'border-brand bg-brand/10' : 'border-white/20 bg-white/5'}`}
                            title="No background color"
                          >
                            <X size={14} className={!systemSettings.logoColor ? 'text-brand-text' : 'text-fg/65'} />
                          </button>
                          {['#ef4444','#f97316','#eab308','#22c55e','#14b8a6','#3b82f6','#8b5cf6','#ec4899','#6b7280','#1e293b'].map(color => (
                            <button
                              key={color}
                              onClick={() => saveSetting('logoColor', systemSettings.logoColor === color ? '' : color)}
                              className="w-8 h-8 rounded-lg transition hover:scale-110"
                              style={{ backgroundColor: color, outline: systemSettings.logoColor === color ? '2px solid white' : 'none', outlineOffset: '2px' }}
                              title={color}
                            />
                          ))}
                        </div>
                        <p className="text-[10px] text-fg/65 mt-1.5">Used as background behind the logo on screen and in print.</p>
                      </div>
                      <div>
                        <p className="text-[10px] text-fg/70 uppercase font-bold tracking-widest mb-2">Corner Radius</p>
                        <div className="flex gap-2 flex-wrap">
                          {[{label:'None',v:'0px'},{label:'Small',v:'6px'},{label:'Medium',v:'12px'},{label:'Large',v:'20px'},{label:'Circle',v:'9999px'}].map(({label,v}) => (
                            <button
                              key={v}
                              onClick={() => saveSetting('logoRadius', v)}
                              className={`px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wider transition border ${(systemSettings.logoRadius || '12px') === v ? 'bg-brand text-on-brand border-brand' : 'border-white/10 text-fg/75 hover:border-white/30'}`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                </div>
              </div>
            </div>

            {/* Payment QR - when set, staff can show it at checkout for the
                customer to scan (GCash/Maya/bank QR). */}
            <div className="px-4 py-4 border-t border-white/5">
              <div className="flex items-start gap-4">
                <div className="w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 text-brand-text bg-brand/15 border-brand/30">
                  <QrCode size={16} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-fg text-sm">Payment QR</p>
                  <p className="text-fg/70 text-xs mt-0.5 leading-snug">
                    Your GCash / Maya / bank QR. Once uploaded, staff get a “Show Payment QR” button at checkout for the customer to scan.
                  </p>
                  <div className="flex items-center gap-4 mt-3 flex-wrap">
                    <div className="w-20 h-20 rounded-xl border border-white/10 bg-white/5 flex items-center justify-center overflow-hidden shrink-0">
                      {currentQr
                        ? <img src={currentQr} alt="Payment QR" className="max-w-full max-h-full object-contain" />
                        : <QrCode size={22} className="text-fg/65" />}
                    </div>
                    <div className="flex flex-col gap-2">
                      <label className="cursor-pointer inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider bg-brand text-on-brand hover:bg-brand/90 transition min-h-[40px]">
                        {busyKey === 'paymentQrImage' ? 'Uploading…' : (currentQr ? 'Replace QR' : 'Upload QR')}
                        <input type="file" accept="image/*" className="hidden" disabled={busyKey === 'paymentQrImage'} onChange={(e) => uploadImageSetting('paymentQrImage', e, 500)} />
                      </label>
                      {currentQr && (
                        <button onClick={() => saveSetting('paymentQrImage', '')} className="px-4 py-2 rounded-xl text-xs font-bold uppercase tracking-wider bg-white/5 text-fg/75 border border-white/10 hover:text-danger hover:border-red-400/40 transition min-h-[38px]">
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </Card>
        )}

        {/* Credit limits - superadmin only, and only meaningful where clients
            buy on account. */}
        {isSuperAdmin && (
          <Card title="VAT">
            <div className="px-4 py-4">
              <div className="flex items-start gap-4">
                <div className="w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 text-brand-text bg-brand/15 border-brand/30">
                  <Receipt size={16} />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <p className="font-bold text-fg text-sm">VAT-registered</p>
                      <p className="text-fg/65 text-xs mt-0.5 leading-snug">
                        {vatOn
                          ? 'Receipts break out output VAT. The 3% percentage-tax report is switched off - a VAT-registered business does not owe it.'
                          : 'Non-VAT. Sales are reported under the 3% percentage tax.'}
                      </p>
                    </div>
                    <Toggle on={vatOn} onChange={() => saveSetting?.('vatEnabled', !vatOn)} />
                  </div>

                  {vatOn && (
                    <>
                      <div className="mt-4">
                        <label className="text-[10px] font-bold text-fg/70 uppercase tracking-widest block mb-1.5">
                          VAT rate (%)
                        </label>
                        <input
                          type="text"
                          inputMode="decimal"
                          defaultValue={vatRate}
                          onBlur={e => {
                            const n = Number(String(e.target.value).replace(/[\s%]/g, ''));
                            // Reject garbage rather than writing it - the server
                            // would fall back to 12% anyway, and a field showing
                            // an impossible rate is worse than one that resets.
                            if (!Number.isFinite(n) || n < 0 || n >= 100) { e.target.value = vatRate; return; }
                            saveSetting?.('vatRate', n);
                          }}
                          placeholder="12"
                          className="w-full bg-white/5 border border-white/10 focus:border-brand text-fg placeholder-fg/70 px-4 py-3 rounded-xl outline-none transition text-sm tabular-nums"
                        />
                        <p className="text-[10px] text-fg/65 mt-1.5">
                          Standard Philippine VAT is 12%.
                        </p>
                      </div>

                      {/* A delivery charge is generally part of gross receipts and
                          VATable - but a business that merely passes a courier's
                          own fee through bills it differently, so it is asked
                          rather than assumed. Stamped per order, so changing it
                          never restates a receipt already issued. */}
                      <div className="mt-4">
                        <label className="flex items-start gap-2 cursor-pointer">
                          <input type="checkbox" checked={systemSettings.deliveryFeeVatable === true}
                            onChange={e => saveSetting?.('deliveryFeeVatable', e.target.checked)}
                            className="mt-0.5 accent-brand" />
                          <span>
                            <span className="text-[11px] font-bold text-fg block">Delivery fees carry VAT</span>
                            <span className="text-[10px] text-fg/65 leading-snug block">On by most businesses: the delivery service is part of gross receipts. Leave off only if you bill a courier&apos;s fee as a pass-through. Ask your accountant.</span>
                          </span>
                        </label>
                      </div>

                      <div className="mt-4">
                        <label htmlFor="biz-tin" className="text-[10px] font-bold text-fg/70 uppercase tracking-widest block mb-1.5">
                          VAT registration TIN
                        </label>
                        <input
                          id="biz-tin"
                          type="text"
                          defaultValue={systemSettings.businessTin || ''}
                          onBlur={e => saveSetting?.('businessTin', e.target.value.trim())}
                          placeholder="000-000-000-00000"
                          className="w-full bg-white/5 border border-white/10 focus:border-brand text-fg placeholder-fg/70 px-4 py-3 rounded-xl outline-none transition font-bold"
                        />
                        <p className="text-[10px] text-fg/65 mt-1.5">
                          Printed on every invoice and receipt. A VAT invoice without the seller&apos;s TIN does not let a VAT-registered buyer claim the VAT.
                        </p>
                      </div>

                      <div className="mt-4">
                        <label className="text-[10px] font-bold text-fg/70 uppercase tracking-widest block mb-1.5">
                          Price basis
                        </label>
                        <div className="grid grid-cols-2 gap-2">
                          {[
                            { v: true, label: 'VAT-inclusive' },
                            { v: false, label: 'VAT-exclusive' },
                          ].map(opt => (
                            <button key={String(opt.v)}
                              onClick={() => saveSetting?.('vatInclusive', opt.v)}
                              className={`px-3 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider border transition ${
                                vatInclusive === opt.v
                                  ? 'bg-brand text-on-brand border-brand'
                                  : 'bg-white/5 text-fg/65 border-white/10 hover:text-fg hover:bg-white/10'
                              }`}>
                              {opt.label}
                            </button>
                          ))}
                        </div>
                        <p className="text-[10px] text-fg/65 mt-1.5 leading-relaxed">
                          {vatInclusive
                            ? 'Listed prices already contain VAT. A ₱112 item stays ₱112 - the receipt just breaks out the ₱12 VAT inside it. Standard for Philippine retail.'
                            : 'Listed prices are net; VAT is added on top. A ₱100 item rings up at ₱112. Common in B2B quoting.'}
                          {' '}Switching this re-prices open orders.
                        </p>
                      </div>

                      {/* SC/PWD ordering only bites under inclusive pricing - with
                          exclusive prices there is no embedded VAT to sequence the
                          discount against, so the choice would do nothing. */}
                      {vatInclusive && (
                        <div className="mt-4">
                          <label className="text-[10px] font-bold text-fg/70 uppercase tracking-widest block mb-1.5">
                            SC/PWD calculation
                          </label>
                          <div className="grid grid-cols-2 gap-2">
                            {[
                              { v: 'vat-first', label: 'VAT first' },
                              { v: 'discount-first', label: 'Discount first' },
                            ].map(opt => (
                              <button key={opt.v}
                                onClick={() => saveSetting?.('scPwdOrder', opt.v)}
                                className={`px-3 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider border transition ${
                                  scPwdOrder === opt.v
                                    ? 'bg-brand text-on-brand border-brand'
                                    : 'bg-white/5 text-fg/65 border-white/10 hover:text-fg hover:bg-white/10'
                                }`}>
                                {opt.label}
                              </button>
                            ))}
                          </div>
                          <p className="text-[10px] text-fg/65 mt-1.5 leading-relaxed">
                            {scPwdOrder === 'vat-first'
                              ? 'Strip the VAT, then apply the discount to the VAT-less amount. This is the BIR treatment.'
                              : 'Apply the discount to the VAT-inclusive price, then strip the VAT from what remains.'}
                            {' '}For percentage discounts both give the same total and differ only in the discount
                            shown on the receipt; for flat peso discounts the totals genuinely differ.
                          </p>
                        </div>
                      )}
                    </>
                  )}

                  {/* What the receipt has to carry to BE a registered receipt:
                      the authority/permit number it was printed or issued
                      under, the machine it was issued from, and the serial
                      series. Blank until the business has them, and printed
                      only when filled in. */}
                  <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div className="sm:col-span-2">
                      <p className="text-[11px] font-bold text-fg">Receipt registration (BIR)</p>
                      <p className="text-[10px] text-fg/65 leading-snug">Printed at the foot of every receipt and invoice. Copy these from your Authority to Print or Permit to Use.</p>
                    </div>
                    <div>
                      <label htmlFor="bir-permit" className="text-[10px] font-bold text-fg/70 uppercase tracking-widest block mb-1">ATP / Permit no.</label>
                      <input id="bir-permit" type="text" defaultValue={systemSettings.birPermitNo || ''}
                        onBlur={e => saveSetting?.('birPermitNo', e.target.value.trim())}
                        className="w-full bg-white/5 border border-white/10 focus:border-brand text-fg px-3 py-2.5 rounded-xl outline-none transition text-sm" />
                    </div>
                    <div>
                      <label htmlFor="bir-min" className="text-[10px] font-bold text-fg/70 uppercase tracking-widest block mb-1">Machine ID / serial</label>
                      <input id="bir-min" type="text" defaultValue={systemSettings.birMachineId || ''}
                        onBlur={e => saveSetting?.('birMachineId', e.target.value.trim())}
                        className="w-full bg-white/5 border border-white/10 focus:border-brand text-fg px-3 py-2.5 rounded-xl outline-none transition text-sm" />
                    </div>
                    <div>
                      <label htmlFor="or-start" className="text-[10px] font-bold text-fg/70 uppercase tracking-widest block mb-1">Continue serials from</label>
                      <input id="or-start" type="number" min="0" defaultValue={systemSettings.orStartNumber ?? 0}
                        onBlur={e => saveSetting?.('orStartNumber', Number(e.target.value) || 0)}
                        className="w-full bg-white/5 border border-white/10 focus:border-brand text-fg px-3 py-2.5 rounded-xl outline-none transition text-sm" />
                      <p className="text-[10px] text-fg/65 mt-1">Set once, before the first sale: the number your registered series is already up to. The prefix it prints under lives in Document numbering below.</p>
                    </div>
                  </div>

                  <p className="text-[10px] text-fg/65 mt-3 leading-relaxed">
                    Changing this affects <span className="text-fg/80 font-bold">new orders only</span>.
                    Receipts already issued keep the rate they were rung up under.
                  </p>
                </div>
              </div>
            </div>
          </Card>
        )}

        {/* Every business already has its own names for these - "SI-2026-000123"
            on the books, a receipt booklet with its own series. The numbering
            used to be fixed in code, so the system and the paperwork could only
            ever disagree. Each series ships with a sensible default, so nothing
            is blank on day one and a business that does not care never has to
            look here. */}
        {isSuperAdmin && (
          <Card title="Document numbering">
            <div className="px-4 py-4">
              <p className="text-[11px] text-fg/65 leading-snug mb-3">
                What each document is called. Renaming one changes what future documents are called
                and it never renumbers anything already issued, nor restarts a sequence.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {docSeries.map(series => (
                  <div key={series.key}>
                    <label htmlFor={`series-${series.code}`} className="text-[10px] font-bold text-fg/70 uppercase tracking-widest block mb-1">
                      {series.label}
                      {series.registered && <span className="ml-1.5 text-[10px] text-warning normal-case tracking-normal">registered series</span>}
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id={`series-${series.code}`}
                        type="text"
                        // The server decides the final shape of a prefix, so the
                        // field has to show what was STORED, not what was typed:
                        // keying on the resolved value remounts it once the
                        // answer comes back, turning "soa-" into "SOA" in place.
                        key={`${series.key}-${series.prefix}`}
                        defaultValue={series.prefix}
                        placeholder={series.defaultPrefix}
                        disabled={seriesBusy === series.key}
                        onBlur={e => saveSeriesPrefix(series, e.target.value)}
                        className="w-28 bg-white/5 border border-white/10 focus:border-brand text-fg px-3 py-2 rounded-xl outline-none transition text-sm font-bold uppercase disabled:opacity-50"
                      />
                      <span className="text-[11px] text-fg/65 font-mono truncate" title={series.sample}>{series.sample}</span>
                    </div>
                    <p className="text-[10px] text-fg/65 mt-1 leading-snug">{series.note}</p>
                  </div>
                ))}
              </div>
            </div>
          </Card>
        )}

        {/* Not every business needs every one of these. A cafe on percentage
            tax withholds nothing and pays three people in cash; a company with
            staff and a landlord needs both. Off by default, because an unused
            module on the sidebar is noise. */}
        {isSuperAdmin && (
          <Card title="Accounting modules">
            {modulesError && (
              <div className="px-4 py-4 flex items-center gap-3">
                <p className="text-xs text-warning flex-1">
                  {modulesError} The switches cannot be shown until this loads.
                </p>
                <button onClick={loadModules}
                  className="text-[10px] border border-white/15 text-fg/70 hover:text-fg hover:bg-white/5 px-3 py-1.5 rounded-lg font-bold uppercase tracking-wider transition">
                  Retry
                </button>
              </div>
            )}
            <div className="divide-y divide-white/5">
              {modules.map(mod => (
                <div key={mod.key} className="px-4 py-4 flex items-start gap-4">
                  <div className={`w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 ${
                    mod.enabled ? 'text-brand-text bg-brand/15 border-brand/30' : 'text-fg/65 bg-white/5 border-white/10'
                  }`}>
                    <FileText size={16} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <p className="font-bold text-fg text-sm">{mod.label}</p>
                        <p className="text-fg/65 text-xs mt-0.5 leading-snug">{mod.blurb}</p>
                      </div>
                      <Toggle on={mod.enabled} disabled={moduleBusy === mod.key}
                        onChange={() => toggleModule(mod)} />
                    </div>
                    {!mod.enabled && (
                      <p className="text-[10px] text-fg/70 mt-2 leading-relaxed">
                        Switched off: its screen is hidden and nothing posts to its accounts.
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </Card>
        )}

        {isSuperAdmin && (
          <Card title="Credit Limits">
            <div className="px-4 py-4">
              <div className="flex items-start gap-4">
                <div className="w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 text-brand-text bg-brand/15 border-brand/30">
                  <CreditCard size={16} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-fg text-sm">How limits apply</p>
                  <p className="text-fg/65 text-xs mt-0.5 leading-snug">
                    {CREDIT_MODES.find(m => m.value === creditMode)?.desc}
                  </p>
                  <div className="grid grid-cols-2 gap-2 mt-3">
                    {CREDIT_MODES.map(m => (
                      <button key={m.value}
                        onClick={() => saveSetting?.('creditLimitMode', m.value)}
                        className={`px-3 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider border transition ${
                          creditMode === m.value
                            ? 'bg-brand text-on-brand border-brand'
                            : 'bg-white/5 text-fg/65 border-white/10 hover:text-fg hover:bg-white/10'
                        }`}>
                        {m.label}
                      </button>
                    ))}
                  </div>
                  {usesGlobal && (
                    <div className="mt-4">
                      <label className="text-[10px] font-bold text-fg/70 uppercase tracking-widest block mb-1.5">
                        Limit for all clients (₱)
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        defaultValue={globalLimit}
                        onBlur={e => saveSetting?.('globalCreditLimit', e.target.value === '' ? null : Number(String(e.target.value).replace(/[,\s₱]/g, '')))}
                        placeholder="e.g. 50000"
                        className="w-full bg-white/5 border border-white/10 focus:border-brand text-fg placeholder-fg/70 px-4 py-3 rounded-xl outline-none transition text-sm tabular-nums"
                      />
                      <p className="text-[10px] text-fg/65 mt-1.5">
                        Applies to every client{creditMode === 'both' ? ' that has no limit of its own' : ''}.
                        Blank = no shared limit.
                      </p>
                    </div>
                  )}
                  <p className="text-[10px] text-fg/65 mt-3 leading-relaxed">
                    Only <span className="text-fg/80 font-bold">on-account</span> (non-cash) orders use credit.
                    Cash sales settle immediately and are never blocked.
                  </p>
                </div>
              </div>
            </div>
          </Card>
        )}

        {/* Client Portal - copy & branding shown to logged-in clients and on the
            order slip. Superadmin-only, and only meaningful in logistics mode
            (the portal is a log-only surface). Read publicly by the portal via
            /api/public/portal-settings, so keep operational settings out. */}
        {isSuperAdmin && BUSINESS_TYPE === 'log' && (
          <Card title="Client Portal">
            <SettingRow icon={Tag} title="Show Prices"
              desc={portalShowPrices
                ? 'Clients see each product’s price and a running cart total.'
                : 'Prices are hidden; the portal shows “Inquire price” and staff confirm the total.'}>
              <Toggle on={portalShowPrices} onChange={() => saveSetting?.('portalShowPrices', !portalShowPrices)} />
            </SettingRow>

            <SettingRow icon={MessageSquare} title="Order Notes"
              desc={portalAllowNotes
                ? 'Clients can attach notes/special instructions to an order.'
                : 'The notes box is hidden from the checkout drawer.'}>
              <Toggle on={portalAllowNotes} onChange={() => saveSetting?.('portalAllowNotes', !portalAllowNotes)} />
            </SettingRow>

            {/* Welcome & announcements */}
            <div className="flex items-start gap-4 px-4 py-4">
              <div className="w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 text-brand-text bg-brand/15 border-brand/30">
                <Package size={16} />
              </div>
              <div className="flex-1 min-w-0 space-y-3">
                <div>
                  <p className="font-bold text-fg text-sm">Welcome &amp; Announcements</p>
                  <p className="text-fg/70 text-xs mt-0.5 leading-snug">Shown at the top of the portal after a client signs in.</p>
                </div>
                <TextSetting label="Welcome title" value={systemSettings.portalWelcomeTitle}
                  placeholder="e.g. Welcome back" maxLength={60}
                  onSave={v => saveSetting?.('portalWelcomeTitle', v)} />
                <TextSetting label="Welcome message" value={systemSettings.portalWelcomeMessage} multiline
                  placeholder="e.g. Browse the catalogue and send us your order - we’ll confirm pricing on Messenger."
                  onSave={v => saveSetting?.('portalWelcomeMessage', v)} />
                <TextSetting label="Announcement banner" value={systemSettings.portalAnnouncement} multiline
                  hint="Highlighted notice, e.g. holiday cut-off dates. Leave blank to hide."
                  placeholder="e.g. Cut-off for Dec 24 deliveries is Dec 20, 5PM."
                  onSave={v => saveSetting?.('portalAnnouncement', v)} />
              </div>
            </div>

            {/* Support & payment */}
            <div className="flex items-start gap-4 px-4 py-4">
              <div className="w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 text-brand-text bg-brand/15 border-brand/30">
                <MessageSquare size={16} />
              </div>
              <div className="flex-1 min-w-0 space-y-3">
                <div>
                  <p className="font-bold text-fg text-sm">Support &amp; Payment</p>
                  <p className="text-fg/70 text-xs mt-0.5 leading-snug">Where clients send payment proof and reach you. Overrides VITE_FB_LINK.</p>
                </div>
                <TextSetting label="Support link" value={systemSettings.portalSupportLink}
                  placeholder="https://m.me/yourpage" maxLength={300}
                  onSave={v => saveSetting?.('portalSupportLink', v)} />
                <TextSetting label="Support button label" value={systemSettings.portalSupportLabel}
                  placeholder="Send payment proof" maxLength={40}
                  onSave={v => saveSetting?.('portalSupportLabel', v)} />
                <TextSetting label="Payment instructions" value={systemSettings.portalPaymentInstructions} multiline
                  hint="Shown in the checkout drawer and on the success screen."
                  placeholder="e.g. GCash 0917-000-0000 (Juan D.). Send the receipt on Messenger."
                  onSave={v => saveSetting?.('portalPaymentInstructions', v)} />
              </div>
            </div>

            {/* Order slip letterhead */}
            <div className="flex items-start gap-4 px-4 py-4">
              <div className="w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 text-brand-text bg-brand/15 border-brand/30">
                <FileText size={16} />
              </div>
              <div className="flex-1 min-w-0 space-y-3">
                <div>
                  <p className="font-bold text-fg text-sm">Order Slip Letterhead</p>
                  <p className="text-fg/70 text-xs mt-0.5 leading-snug">Printed at the top of the client’s order slip and its PDF.</p>
                </div>
                <TextSetting label="Company name" value={systemSettings.portalCompanyName}
                  hint={`Leave blank to print “${BIZ_NAME}” (your deployment name). Type here only to print a different legal/trade name.`}
                  placeholder={BIZ_NAME} maxLength={80}
                  onSave={v => saveSetting?.('portalCompanyName', v)} />
                <TextSetting label="Address" value={systemSettings.portalCompanyAddress} multiline
                  placeholder="e.g. 123 Warehouse Rd, Cebu City" maxLength={160}
                  onSave={v => saveSetting?.('portalCompanyAddress', v)} />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <TextSetting label="Phone" value={systemSettings.portalCompanyPhone}
                    placeholder="+63 917 000 0000" maxLength={40}
                    onSave={v => saveSetting?.('portalCompanyPhone', v)} />
                  <TextSetting label="Email" value={systemSettings.portalCompanyEmail}
                    placeholder="orders@example.com" maxLength={80}
                    onSave={v => saveSetting?.('portalCompanyEmail', v)} />
                </div>
                <TextSetting label="Slip footer / terms" value={systemSettings.portalSlipFooter} multiline
                  hint="Leave blank to use the default “final total is confirmed by our team” note."
                  placeholder="e.g. Goods remain our property until paid in full."
                  onSave={v => saveSetting?.('portalSlipFooter', v)} />
              </div>
            </div>
          </Card>
        )}

        {/* Printer Settings - superadmin only. Log prints an ORIGINAL + DUPLICATE
            A4 document on order payment (format & paper size below). fb prints a
            single thermal receipt by default (fast food / bar / restaurant);
            the duplicate copy is optional and off unless toggled on. */}
        {isSuperAdmin && (
          <Card title="Printer Settings">
            {BUSINESS_TYPE === 'log' ? (
              <div className="flex items-start gap-4 px-4 py-4">
                <div className="w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 text-brand-text bg-brand/15 border-brand/30">
                  <Printer size={16} />
                </div>
                <div className="flex-1 min-w-0 space-y-3">
                  <div>
                    <p className="font-bold text-fg text-sm">Receipt format &amp; paper</p>
                    <p className="text-fg/70 text-xs mt-0.5 leading-snug">What prints when an order is paid, and on what paper. The A4 document always prints an original and a duplicate.</p>
                  </div>
                  <div>
                    <p className="text-xs font-bold text-fg/65 mb-1.5">Receipt format</p>
                    <div className="grid grid-cols-3 gap-2">
                      {[
                        { v: 'billing', label: 'Billing / A4' },
                        { v: 'thermal', label: 'Thermal 80mm' },
                        { v: 'both', label: 'Both' },
                      ].map(opt => {
                        const active = (systemSettings.logReceiptFormat || 'billing') === opt.v;
                        return (
                          <button key={opt.v} onClick={() => saveSetting?.('logReceiptFormat', opt.v)}
                            className={`px-3 py-2 rounded-xl text-xs font-bold uppercase tracking-wider border transition ${
                              active ? 'bg-brand text-on-brand border-brand' : 'bg-white/5 text-fg/75 border-white/10 hover:text-fg hover:bg-white/10'
                            }`}>
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <p className="text-xs font-bold text-fg/65 mb-1.5">Print size (A4 document)</p>
                    <div className="grid grid-cols-4 gap-2">
                      {['A4', 'Letter', 'Legal', 'A5'].map(sz => {
                        const active = (systemSettings.portalPrintSize || 'A4') === sz;
                        return (
                          <button key={sz} onClick={() => saveSetting?.('portalPrintSize', sz)}
                            className={`px-3 py-2 rounded-xl text-xs font-bold uppercase tracking-wider border transition ${
                              active ? 'bg-brand text-on-brand border-brand' : 'bg-white/5 text-fg/75 border-white/10 hover:text-fg hover:bg-white/10'
                            }`}>
                            {sz}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <p className="text-xs font-bold text-fg/65 mb-1.5">Thermal paper width</p>
                    <p className="text-fg/70 text-[11px] mb-1.5 leading-snug">The order slip auto-adjusts and stays centered for whichever roll is loaded.</p>
                    <div className="grid grid-cols-2 gap-2">
                      {[{ v: '58', label: '58mm' }, { v: '80', label: '80mm' }].map(opt => {
                        const active = String(systemSettings.thermalPaperWidth || 80) === opt.v;
                        return (
                          <button key={opt.v} onClick={() => saveSetting?.('thermalPaperWidth', opt.v)}
                            className={`px-3 py-2 rounded-xl text-xs font-bold uppercase tracking-wider border transition ${
                              active ? 'bg-brand text-on-brand border-brand' : 'bg-white/5 text-fg/75 border-white/10 hover:text-fg hover:bg-white/10'
                            }`}>
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <>
                <SettingRow icon={Printer} title="Duplicate Copy"
                  desc={systemSettings.fbDuplicateReceipt === true
                    ? 'Each receipt prints twice - an original and a duplicate.'
                    : 'A single receipt prints per order (typical for fast food, bars & restaurants).'}>
                  <Toggle on={systemSettings.fbDuplicateReceipt === true} onChange={() => saveSetting?.('fbDuplicateReceipt', !(systemSettings.fbDuplicateReceipt === true))} />
                </SettingRow>
                <div className="px-4 py-4 border-t border-white/5">
                  <p className="text-xs font-bold text-fg/65 mb-1.5">Thermal paper width</p>
                  <p className="text-fg/70 text-[11px] mb-1.5 leading-snug">The receipt auto-adjusts and stays centered for whichever roll is loaded.</p>
                  <div className="grid grid-cols-2 gap-2 max-w-xs">
                    {[{ v: '58', label: '58mm' }, { v: '80', label: '80mm' }].map(opt => {
                      const active = String(systemSettings.thermalPaperWidth || 80) === opt.v;
                      return (
                        <button key={opt.v} onClick={() => saveSetting?.('thermalPaperWidth', opt.v)}
                          className={`px-3 py-2 rounded-xl text-xs font-bold uppercase tracking-wider border transition ${
                            active ? 'bg-brand text-on-brand border-brand' : 'bg-white/5 text-fg/75 border-white/10 hover:text-fg hover:bg-white/10'
                          }`}>
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
            {/* Print Logo - separate logo used on receipts/billing docs. Toggle ON = use uploaded print logo; OFF = use business logo. */}
            <div className="px-4 py-4 border-t border-white/5">
              <div className="flex items-start gap-4">
                <div className="w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 text-brand-text bg-brand/15 border-brand/30">
                  <ImageIcon size={16} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-fg text-sm">Print Logo</p>
                  <p className="text-fg/70 text-xs mt-0.5 leading-snug">
                    Upload a separate logo for printed receipts and documents, or use the business logo.
                  </p>
                  {(() => {
                    const usePrintLogo = !!systemSettings.printLogoEnabled;
                    return (
                      <>
                        <div className="flex items-center gap-3 mt-3">
                          <button
                            onClick={() => saveSetting('printLogoEnabled', !usePrintLogo)}
                            className={`relative w-10 h-5 rounded-full transition-colors shrink-0 ${usePrintLogo ? 'bg-brand' : 'bg-white/15'}`}
                          >
                            <span className={`absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-all ${usePrintLogo ? 'left-5' : 'left-0.5'}`} />
                          </button>
                          <span className="text-xs text-fg/65 font-bold">
                            {usePrintLogo ? 'Using uploaded print logo' : 'Using business logo for print'}
                          </span>
                        </div>
                        {usePrintLogo && (
                          <div className="flex items-center gap-4 mt-3 flex-wrap">
                            <div className="w-20 h-20 rounded-xl border border-white/10 bg-white/5 flex items-center justify-center overflow-hidden shrink-0">
                              {currentPrintLogo
                                ? <img src={currentPrintLogo} alt="Print logo" className="max-w-full max-h-full object-contain" />
                                : <Printer size={22} className="text-fg/65" />}
                            </div>
                            <div className="flex flex-col gap-2">
                              <label className="cursor-pointer inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider bg-brand text-on-brand hover:bg-brand/90 transition min-h-[40px]">
                                {busyKey === 'printLogo' ? 'Uploading…' : (currentPrintLogo ? 'Replace Print Logo' : 'Upload Print Logo')}
                                <input type="file" accept="image/*" className="hidden" disabled={busyKey === 'printLogo'} onChange={(e) => uploadImageSetting('printLogo', e, 400)} />
                              </label>
                              {currentPrintLogo && (
                                <button onClick={() => saveSetting('printLogo', '')} className="px-4 py-2 rounded-xl text-xs font-bold uppercase tracking-wider bg-white/5 text-fg/75 border border-white/10 hover:text-danger hover:border-red-400/40 transition min-h-[38px]">
                                  Remove
                                </button>
                              )}
                              {!currentPrintLogo && (
                                <p className="text-[10px] text-fg/65 leading-snug">No print logo uploaded yet.</p>
                              )}
                            </div>
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>
              </div>
            </div>
          </Card>
        )}

        {/* Appearance & language - per device, so every role can set their own. */}
        <Card title="This Device">
          {THEMES.length > 1 && (
          <div className="px-4 py-4">
            <div className="flex items-start gap-4">
              <div className="w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 text-brand-text bg-brand/15 border-brand/30">
                <Palette size={16} />
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-bold text-fg text-sm">Appearance</p>
                <p className="text-fg/70 text-xs mt-0.5 leading-snug">
                  {THEMES.find(t => t.value === theme)?.hint} · saved on this device only
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3">
                  {THEMES.map(t => (
                    <button key={t.value} onClick={() => applyTheme(t.value)}
                      className={`px-3 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider border transition ${
                        theme === t.value
                          ? 'bg-brand text-on-brand border-brand'
                          : 'bg-white/5 text-fg/75 border-white/10 hover:text-fg hover:bg-white/10'
                      }`}>
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
          )}

          <div className="px-4 py-4">
            <div className="flex items-start gap-4">
              <div className="w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 text-fg/75 bg-white/5 border-white/10">
                <Type size={16} />
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-bold text-fg text-sm">Text Size</p>
                <p className="text-fg/70 text-xs mt-0.5 leading-snug">
                  Scales the whole app - bigger is easier to read on a tablet at arm's length. Saved on this device only.
                </p>
                <div className="grid grid-cols-4 gap-2 mt-3 max-w-md">
                  {FONT_SIZES.map(s => (
                    <button key={s.value} onClick={() => applyFontScale(s.value)}
                      className={`px-2 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider border transition ${
                        fontScale === s.value
                          ? 'bg-brand text-on-brand border-brand'
                          : 'bg-white/5 text-fg/75 border-white/10 hover:text-fg hover:bg-white/10'
                      }`}>
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="px-4 py-4">
            <div className="flex items-start gap-4">
              <div className="flex-1 min-w-0">
                <p className="font-bold text-fg text-sm">Touch screen</p>
                <p className="text-fg/70 text-xs mt-0.5 leading-snug">
                  Bigger buttons and fields, easier to tap on a tablet or phone. Saved on this device only.
                </p>
              </div>
              <button type="button" role="switch" aria-checked={touch} aria-label="Touch screen" onClick={() => applyTouch(!touch)}
                className={`w-11 h-6 rounded-full shrink-0 relative transition ${touch ? 'bg-brand' : 'bg-white/15'}`}>
                <span className={`absolute top-0.5 w-5 h-5 rounded-full bg-white transition-all ${touch ? 'left-[22px]' : 'left-0.5'}`} />
              </button>
            </div>
          </div>

          <div className="px-4 py-4">
            <div className="flex items-start gap-4">
              <div className="w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 text-fg/75 bg-white/5 border-white/10">
                <Languages size={16} />
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-bold text-fg text-sm">Language</p>
                <p className="text-fg/70 text-xs mt-0.5 leading-snug">
                  Interface language for this device.
                </p>
                <div className="grid grid-cols-2 gap-2 mt-3 max-w-xs">
                  {LANGUAGES.map(l => (
                    <button key={l.value} onClick={() => applyLang(l.value)}
                      className={`px-3 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider border transition ${
                        lang === l.value
                          ? 'bg-brand text-on-brand border-brand'
                          : 'bg-white/5 text-fg/75 border-white/10 hover:text-fg hover:bg-white/10'
                      }`}>
                      {l.label}
                    </button>
                  ))}
                </div>
                <p className="text-[10px] text-fg/65 mt-2 leading-relaxed">
                  Your choice is saved, but most screens are still English-only -
                  translations are being added screen by screen.
                </p>
              </div>
            </div>
          </div>

          <div className="px-4 py-4">
            <div className="flex items-start gap-4">
              <div className="w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 text-fg/75 bg-white/5 border-white/10">
                <Printer size={16} />
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-bold text-fg text-sm">Receipt Printing</p>
                <p className="text-fg/70 text-xs mt-0.5 leading-snug">
                  {printerMode === 'browser'
                    ? 'Always uses the browser print dialog - this device never probes for a paired Bluetooth/USB thermal printer.'
                    : 'Tries a paired Bluetooth or USB thermal printer first, falling back to the browser print dialog. Saved on this device only.'}
                </p>
                <div className="grid grid-cols-2 gap-2 mt-3 max-w-xs">
                  {[['auto', 'Auto (Thermal)'], ['browser', 'Browser Only']].map(([v, label]) => (
                    <button key={v} onClick={() => applyPrinterMode(v)}
                      className={`px-3 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider border transition ${
                        printerMode === v
                          ? 'bg-brand text-on-brand border-brand'
                          : 'bg-white/5 text-fg/75 border-white/10 hover:text-fg hover:bg-white/10'
                      }`}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </Card>

        {/* Account */}
        <Card title="Account">
          <SettingRow icon={KeyRound} title="Password" desc="Change the password for your account." tone="muted">
            <button onClick={() => { setChangePwError?.(''); setChangePwModal?.(true); }}
              className="text-sm font-bold px-4 py-2 rounded-xl bg-white/5 text-fg/70 hover:bg-white/10 hover:text-fg transition">
              Change
            </button>
          </SettingRow>
        </Card>

        {/* Business info (read-only) */}
        <Card title="Business">
          <SettingRow icon={Building2} title={BIZ_NAME || 'Business'} desc={`Mode: ${BUSINESS_TYPE === 'log' ? 'Logistics' : 'Food & Beverage'} · Non-VAT registered`} tone="muted">
            <span className="text-[10px] font-black uppercase tracking-widest bg-brand/15 border border-brand/30 text-brand-text px-2 py-1 rounded-full">
              {BUSINESS_TYPE.toUpperCase()}
            </span>
          </SettingRow>
          <SettingRow icon={ShieldCheck} title="Signed in as" desc={`${activeAdmin?.name || '-'} · ${activeAdmin?.role || '-'}`} tone="muted">
            <span />
          </SettingRow>
        </Card>
      </div>
    </div>
  );
}

// Devices that may show the ordering QR from the login screen ("Just QR").
function QrDevicesCard({ apiFetch }) {
  const [devices, setDevices] = useState(null);
  const [thisKey, setThisKey] = useState(readDeviceKey());
  const [thisId, setThisId] = useState(() => { try { return localStorage.getItem('semivra_qr_device_id') || ''; } catch { return ''; } });
  const [busy, setBusy] = useState(false);
  const [label, setLabel] = useState('Counter tablet');

  const load = useCallback(async () => {
    try {
      const r = await apiFetch('/api/qr-devices');
      const d = await r.json();
      setDevices(d.success ? d.devices : []);
    } catch { setDevices([]); }
  }, [apiFetch]);
  useEffect(() => { load(); }, [load]);

  const enableHere = async () => {
    setBusy(true);
    try {
      const r = await apiFetch('/api/qr-devices', { method: 'POST', body: JSON.stringify({ label }) });
      const d = await r.json();
      if (!d.success) return ui.alert(d.error || 'Could not turn this device on.');
      writeDeviceKey(d.key);
      try { localStorage.setItem('semivra_qr_device_id', d.device._id); } catch { /* private mode */ }
      setThisKey(d.key); setThisId(d.device._id);
      ui.toast('This device can now show the QR from the login screen.', { tone: 'success' });
      load();
    } finally { setBusy(false); }
  };

  const revoke = async (id) => {
    if (!(await ui.confirm('Switch this device off? It will stop showing the QR without a sign-in.'))) return;
    const r = await apiFetch(`/api/qr-devices/${id}`, { method: 'DELETE' });
    const d = await r.json();
    if (!d.success) return ui.alert(d.error || 'Could not switch it off.');
    if (id === thisId) {
      writeDeviceKey('');
      try { localStorage.removeItem('semivra_qr_device_id'); } catch { /* private mode */ }
      setThisKey(''); setThisId('');
    }
    load();
  };

  const hereOn = !!thisKey && (devices || []).some(d => d._id === thisId);
  return (
    <Card title="QR display">
      <div className="px-4 py-4 space-y-4">
        <p className="text-sm text-fg/75">
          The login screen has a <b>Just QR</b> button that shows the ordering code without anyone signing in. Anyone who scans
          that code can send orders to the kitchen, so it only works on devices you turn on here.
        </p>
        {hereOn ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm font-bold text-success">This device can show the QR.</span>
            <button onClick={() => revoke(thisId)} className="text-xs font-bold uppercase tracking-wider px-3 py-2 rounded-lg border border-white/15 text-fg/80 hover:text-fg hover:bg-white/5 transition">Switch off here</button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <input value={label} onChange={e => setLabel(e.target.value)} aria-label="Name for this device" maxLength={60}
              className="flex-1 min-w-[180px] bg-page-bg border border-white/10 rounded-lg px-3 py-2 text-sm text-fg outline-none focus:border-brand" />
            <button onClick={enableHere} disabled={busy}
              className="bg-brand hover:bg-brand-dark text-on-brand text-xs font-black uppercase tracking-wider px-4 py-2.5 rounded-lg transition disabled:opacity-50">
              Let this device show the QR
            </button>
          </div>
        )}
        {devices && devices.length > 0 && (
          <div>
            <p className="text-[11px] font-black uppercase tracking-widest text-fg/70 mb-2">Devices turned on</p>
            <ul className="divide-y divide-white/5 border border-white/10 rounded-lg">
              {devices.map(d => (
                <li key={d._id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <span className="text-fg">{d.label}{d._id === thisId ? <span className="text-fg/70"> (this device)</span> : null}</span>
                  <span className="text-fg/70 text-xs ml-auto">{d.lastUsedAt ? `last used ${formatDateTime(d.lastUsedAt)}` : 'not used yet'}</span>
                  <button onClick={() => revoke(d._id)} className="text-danger text-xs font-bold uppercase">Switch off</button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Card>
  );
}
