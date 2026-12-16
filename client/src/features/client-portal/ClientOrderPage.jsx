import { formatDateTime } from '../../shared/dates.js';
import { useState, useEffect, useCallback, useMemo, memo, useRef } from 'react';
import { formatPeso } from '../../shared/money.js';
import QtyInput from '../../shared/ui/QtyInput';
import { useNavigate } from 'react-router-dom';
import { io } from 'socket.io-client';
import { usePaymentMethods } from '../../shared/usePaymentMethods';
import * as ui from '../../shared/ui';
import { loadSession, clearSession, saveSession, loadDraft, saveDraft } from './clientSession';
import { CLIENT_THEMES, applyClientTheme, cachedClientTheme, clearClientTheme } from './clientTheme';
import { buildBillingDocHTML, printBillingDoc } from '../../shared/billingDocument';
import PortalGuide from './PortalGuide';
import { maxOf, clampCart, applyLimits, orderable } from './clientStock.js';
import { afterRefund } from '../../shared/afterRefund.js';
import {
  Package, ShoppingCart, Plus, Minus, X, LogOut, CheckCircle,
  CreditCard, Loader2, ChevronLeft, Search, Download, FileText, Menu, Megaphone,
  Settings, KeyRound, Palette, UserCircle, Eye, EyeOff, QrCode,
} from 'lucide-react';

let _pdfLibPromise = null;

// '' is meaningful: it means same-origin (nginx proxies /api), so use ?? not ||
// - an UNSET var still falls back to the dev LAN box.
import { API_URL } from '../../shared/apiBase.js';
const BIZ_NAME = (import.meta.env.VITE_BUSINESS_NAME || 'Semivra').toUpperCase();
// transports: WebSocket first, then long-polling as a fallback. It used to be
// websocket-only with upgrade:false, which meant that if anything between the
// browser and the server declined to forward the upgrade - a proxy, a CDN, a
// captive network - realtime did not degrade, it simply died, silently: no new
// orders appearing, no stock updates, and nothing on screen saying so. Polling
// is heavier, so it is the fallback rather than the default.
const socket = io(API_URL, { transports: ['websocket', 'polling'] });
// See AdminDashboard.jsx for why: an open socket blocks bfcache, so
// disconnect before the page would be frozen and reconnect if restored from it.
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => { try { socket.disconnect(); } catch { /* already gone */ } });
  window.addEventListener('pageshow', (e) => { if (e.persisted) { try { socket.connect(); } catch { /* ignore */ } } });
}

// ── helpers ───────────────────────────────────────────────────────────────────

const PAYMENT_LABELS = {
  Cash: 'Cash on Delivery',
  'E-Wallet': 'E-Wallet',
  'Bank Transfer': 'Bank Transfer',
  'Credit Card': 'Credit Card',
  'Credit': 'Credit',
  QR: 'QR / Scan to Pay',
  Check: 'Check',
};

// Fallback support link. The `portalSupportLink` setting overrides it, so a shop
// can change where clients send payment proof without a rebuild.
const FB_LINK_ENV = import.meta.env.VITE_FB_LINK || '';

// The billing block already configured for this deployment. Portal settings
// override these; unset settings inherit them rather than showing blanks.
const ENV_BILLING = {
  name: import.meta.env.VITE_BILLING_NAME || '',
  address1: import.meta.env.VITE_BILLING_ADDRESS1 || '',
  address2: import.meta.env.VITE_BILLING_ADDRESS2 || '',
  phone: import.meta.env.VITE_BILLING_PHONE || '',
  email: import.meta.env.VITE_BILLING_EMAIL || '',
  bank: import.meta.env.VITE_BILLING_BANK || '',
  accountName: import.meta.env.VITE_BILLING_ACCOUNT_NAME || '',
  accountNo: import.meta.env.VITE_BILLING_ACCOUNT_NO || '',
};

// Client-selectable payment methods - mirrors the POS order tab, minus delivery partners.
// Nothing paid yet: only then may the client cancel (a paid order needs a refund from us).
const unpaid = (o) => !((o.payments || []).some(p => Number(p.amount) > 0) || Number(o.amountPaid) > 0
  || (o.arPayments || []).some(p => Number(p.amount) > 0) || (o.reservationDeposits || []).some(d => Number(d.amount) > 0));

const CLIENT_PAYMENT_METHODS = ['Cash', 'Bank Transfer', 'Check', 'QR', 'GCash', 'Maya', 'Maribank', 'Other E-Wallet', 'Credit'];
// Nicer labels for the canonical tenders; a custom one (e.g. "GoTyme" added in
// the Payment Routing screen) just displays its own name as-is.
const METHOD_LABELS = { QR: 'QR / Scan to Pay', Maribank: 'Maribank / Seabank' };
// Tenders whose reference number is the ONLY handle on the money afterwards:
// a QR confirmation number. A check is not asked for here: whoever collects it
// records its number, bank and date when the collection is entered.
const REFERENCE_REQUIRED = ['QR'];

const peso = formatPeso;
// Map an order's status to a client-facing queue state for the portal sidebar.
// The first step after ordering asks the client to send payment proof on FB.
const STATUS_VIEW = (status, order) => {
  switch (status) {
    case 'Reserved':
      return { label: 'Reserved for you', tone: 'blue',
        msg: order?.reservedFor
          ? `We reserved this order for ${new Date(order.reservedFor).toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}. You can still change it until it is paid.`
          : 'We reserved this order for you. You can still change it until it is paid.' };
    case 'Pending':
      return { label: 'Sent to logistics', tone: 'amber',
        msg: 'Please send your payment proof so we can process your order.', needsProof: true };
    case 'Preparing':
      return { label: 'Preparing order', tone: 'blue', msg: 'Payment received - your order is being prepared.' };
    case 'Partially Fulfilled':
      return { label: 'Partially fulfilled', tone: 'blue', msg: 'Some items are ready; the rest will follow.' };
    case 'Out for Delivery':
      return { label: 'Out for delivery', tone: 'blue', msg: 'Your order is on the way.' };
    // "Ready for pickup" is only true while the order is still WAITING to be
    // collected. Once it's been handed over, saying so contradicts the fully
    // filled progress rail - these are terminal states, so name them.
    case 'Awaiting Pickup':
      return { label: 'Ready for pickup', tone: 'blue', msg: 'Your order is ready for pickup.' };
    case 'Delivered':
      return { label: 'Delivered', tone: 'green', msg: 'Your order has been delivered.', canConfirm: true };
    case 'Picked Up':
      return { label: 'Picked up', tone: 'green', msg: 'Your order has been picked up.', canConfirm: true };
    case 'Completed':
      return { label: 'Completed', tone: 'green', msg: 'This order is complete. Thank you!', canConfirm: true };
    case 'Cancelled':
      return order?.cancelledByClient
        ? { label: 'Cancelled by you', tone: 'red', msg: 'You cancelled this order.' }
        : { label: 'Cancelled by us', tone: 'red', msg: 'We cancelled this order. Contact us if you have questions.' };
    case 'Voided':
    case 'Refunded':
      return { label: status, tone: 'red', msg: `This order was ${String(status).toLowerCase()}.` };
    default:
      return { label: status || 'Processing', tone: 'gray', msg: '' };
  }
};

// Progress rail on the slip. Cancelled/voided orders leave the happy path, so
// they render as a single terminal step instead of a half-filled timeline.
const SLIP_STEPS = ['Ordered', 'Payment confirmed', 'Preparing', 'On the way', 'Completed'];
const STEP_INDEX = {
  Reserved: 0, Pending: 0,
  Preparing: 2, 'Partially Fulfilled': 2,
  'Out for Delivery': 3, 'Awaiting Pickup': 3,
  Delivered: 4, 'Picked Up': 4, Completed: 4,
};
const isTerminated = (s) => ['Cancelled', 'Voided', 'Refunded'].includes(s);

// Filter chips group the portal's many granular statuses into the 4 buckets a
// client actually cares about: still moving, partially done, cancelled, or done.
const FILTER_BUCKETS = [
  { key: 'all',       label: 'All',                statuses: null },
  { key: 'sent',      label: 'Sent',                statuses: ['Reserved', 'Pending', 'Preparing', 'Out for Delivery', 'Awaiting Pickup'] },
  { key: 'partial',   label: 'Partially Fulfilled', statuses: ['Partially Fulfilled'] },
  { key: 'complete',  label: 'Complete',            statuses: ['Completed', 'Delivered', 'Picked Up'] },
  { key: 'cancelled', label: 'Cancelled',           statuses: ['Cancelled', 'Voided', 'Refunded'] },
];

const TONE_CLS = {
  amber: 'bg-amber-500 border-amber-500 text-white',
  blue:  'bg-blue-500 border-blue-500 text-white',
  green: 'bg-emerald-500 border-emerald-500 text-white',
  red:   'bg-red-700 border-red-500/30 text-white',
  gray:  'bg-white border-white text-black',
};

const ProductCard = memo(({ product, onAdd, onPreview, showPrices }) => {
  // Unorderable when staff 86'd it OR the linked stock is depleted (stockAvailable).
  const unavailable = maxOf(product) === 0;
  const discount = (product.effectiveDiscountPercent ?? product.discountPercent) || 0;
  const base = Number(product.basePrice || 0);
  // What the server charges (lib/salePricing.js + lib/discounts.js): the sale
  // price replaces the list price, and the client's own discount still applies
  // on top - the same as at the POS. Showing the sale price alone quoted a
  // different number from the one charged.
  const hasSale = product.activeSalePrice != null;
  const net = (hasSale ? Number(product.activeSalePrice) : base) * (1 - discount / 100);
  // SRP = the list price before this client's tier or discount (srpPrice is
  // kept when a tier's set price replaced basePrice for this buyer).
  const srp = Number(product.srpPrice ?? base);
  const offPct = srp > 0 ? Math.round((1 - net / srp) * 100) : 0;
  return (
  <div
    // Tapping the card previews the product (its image, full-size) - it no
    // longer adds to cart. Only the + button below does that, so a customer
    // browsing/looking at photos can't accidentally order something.
    onClick={() => onPreview(product)}
    className={`bg-sidebar-bg rounded-2xl border p-3 transition-all duration-150 group relative
      ${unavailable
        ? 'border-white/5 opacity-50'
        : 'border-white/5 hover:border-brand/30 active:scale-[0.97]'} cursor-pointer`}
  >
    {/* Product image - only present when the "Product Images" setting is on
        (the server strips product.image for customers when disabled). */}
    <div className="w-full h-24 sm:h-28 mb-3 rounded-xl flex items-center justify-center overflow-hidden" style={{ background: 'color-mix(in srgb, currentColor 6%, transparent)' }}>
      {product.image
        ? <img src={product.image} alt={product.name} loading="lazy" className="w-full h-full object-contain p-2" style={{ filter: 'drop-shadow(0 6px 16px rgba(0,0,0,0.55))' }} />
        : <Package size={32} className="opacity-20" />}
    </div>
    {/* Stock / sale badges sit on the photo corner so the name below gets
        the card's full width (on a phone they squeezed it to a few letters). */}
    <h3 className="font-bold text-fg text-[13px] sm:text-sm leading-snug whitespace-normal break-words line-clamp-2" title={String(product.name ?? '')}>{product.name}</h3>
    <div>
      <div className="absolute top-4 right-4 flex flex-col items-end gap-1">
        {hasSale && <span className="text-[10px] font-black uppercase tracking-wider px-2 py-1 rounded-full bg-orange-500 text-white">Sale</span>}
        <span className={`text-[10px] font-black uppercase tracking-wider px-2 py-1 rounded-full border ${unavailable ? 'bg-white border-white text-black' : 'bg-emerald-400 border-emerald-400 text-white'}`}>
          {unavailable ? 'Out of Stock' : maxOf(product) <= 10 ? `Only ${maxOf(product)} left` : 'In Stock'}
        </span>
      </div>
    </div>
    {product.description && <p className="text-fg/70 text-xs mt-1 line-clamp-2">{product.description}</p>}
    <div className="flex items-center justify-between gap-2 mt-3">
      {showPrices ? (
        <div className="min-w-0">
          <p className={`font-black text-sm leading-none ${hasSale ? 'text-warning' : 'text-fg'}`}>{peso(net)}</p>
          {srp - net > 0.004 && (
            <p className="text-fg/65 text-[10px] mt-1 whitespace-nowrap">SRP <span className="line-through">{peso(srp)}</span>{offPct > 0 && <span className="ml-1 font-bold text-success">-{offPct}%</span>}</p>
          )}
        </div>
      ) : (
        <p className="text-fg/70 font-black text-[11px] uppercase tracking-wider">Inquire price</p>
      )}
      {!unavailable && (
        <button
          onClick={e => { e.stopPropagation(); onAdd(product); }}
          className="w-10 h-10 shrink-0 bg-brand rounded-xl flex items-center justify-center shadow-lg shadow-brand/40 hover:bg-brand-dark transition active:scale-90"
          aria-label={`Add ${product.name}`}
        >
          <Plus size={20} className="text-white" strokeWidth={2.5} />
        </button>
      )}
    </div>
  </div>
  );
});
ProductCard.displayName = 'ProductCard';

// Pinch/scroll/double-tap zoom for the product preview photo. Self-contained
// (no external gesture lib) - supports two-finger pinch and single-finger
// drag-to-pan once zoomed (touch), mouse wheel zoom + drag-to-pan (desktop),
// and a double-click/double-tap to jump between 1x and 2.5x centered on
// where the user clicked. Resets to 1x whenever the image itself changes
// (new product opened), via the `src` key remount below.
const ZoomableImage = ({ src, alt }) => {
  const wrapRef = useRef(null);
  const [scale, setScale] = useState(1);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const drag = useRef(null);       // { startX, startY, origX, origY } while panning (mouse or 1-finger)
  const pinch = useRef(null);      // { dist, scale } while 2-finger pinching

  const clampScale = (s) => Math.min(4, Math.max(1, s));
  const clampPos = (p, s) => {
    if (!wrapRef.current) return p;
    const { width, height } = wrapRef.current.getBoundingClientRect();
    const maxX = (width * (s - 1)) / 2;
    const maxY = (height * (s - 1)) / 2;
    return { x: Math.min(maxX, Math.max(-maxX, p.x)), y: Math.min(maxY, Math.max(-maxY, p.y)) };
  };

  const toggleZoom = (clientX, clientY) => {
    if (scale > 1) { setScale(1); setPos({ x: 0, y: 0 }); return; }
    if (!wrapRef.current) { setScale(2.5); return; }
    const rect = wrapRef.current.getBoundingClientRect();
    // Zoom in centered on the tap/click point rather than the image center.
    const offX = (rect.width / 2 - (clientX - rect.left)) * (2.5 - 1);
    const offY = (rect.height / 2 - (clientY - rect.top)) * (2.5 - 1);
    setScale(2.5);
    setPos(clampPos({ x: offX, y: offY }, 2.5));
  };

  // React's synthetic onWheel is attached passively, so e.preventDefault()
  // there is silently ignored and the page scrolls right through the zoom -
  // has to be a real DOM listener with { passive: false } to actually stop it.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const handler = (e) => {
      e.preventDefault();
      setScale(s => {
        const next = clampScale(s - e.deltaY * 0.0025);
        setPos(p => (next <= 1 ? { x: 0, y: 0 } : clampPos(p, next)));
        return next;
      });
    };
    el.addEventListener('wheel', handler, { passive: false });
    return () => el.removeEventListener('wheel', handler);
  }, []);

  const onMouseDown = (e) => {
    if (scale <= 1) return;
    drag.current = { startX: e.clientX, startY: e.clientY, origX: pos.x, origY: pos.y };
  };
  const onMouseMove = (e) => {
    if (!drag.current) return;
    const next = { x: drag.current.origX + (e.clientX - drag.current.startX), y: drag.current.origY + (e.clientY - drag.current.startY) };
    setPos(clampPos(next, scale));
  };
  const endDrag = () => { drag.current = null; };

  const touchDist = (touches) => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
  const onTouchStart = (e) => {
    if (e.touches.length === 2) {
      pinch.current = { dist: touchDist(e.touches), scale };
      drag.current = null;
    } else if (e.touches.length === 1 && scale > 1) {
      const t = e.touches[0];
      drag.current = { startX: t.clientX, startY: t.clientY, origX: pos.x, origY: pos.y };
    }
  };
  const onTouchMove = (e) => {
    if (e.touches.length === 2 && pinch.current) {
      e.preventDefault();
      const next = clampScale(pinch.current.scale * (touchDist(e.touches) / pinch.current.dist));
      setScale(next);
      if (next <= 1) setPos({ x: 0, y: 0 }); else setPos(p => clampPos(p, next));
    } else if (e.touches.length === 1 && drag.current) {
      e.preventDefault();
      const t = e.touches[0];
      const next = { x: drag.current.origX + (t.clientX - drag.current.startX), y: drag.current.origY + (t.clientY - drag.current.startY) };
      setPos(clampPos(next, scale));
    }
  };
  const onTouchEnd = (e) => {
    if (e.touches.length < 2) pinch.current = null;
    if (e.touches.length === 0) drag.current = null;
  };

  return (
    <div ref={wrapRef}
      className="relative w-full h-full flex items-center justify-center overflow-hidden touch-none select-none"
      style={{ cursor: scale > 1 ? 'grab' : 'zoom-in', overscrollBehavior: 'contain' }}
      onDoubleClick={e => toggleZoom(e.clientX, e.clientY)}
      onMouseDown={onMouseDown} onMouseMove={onMouseMove} onMouseUp={endDrag} onMouseLeave={endDrag}
      onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd}
    >
      <img src={src} alt={alt} draggable={false}
        className="w-full h-full object-contain p-4 transition-transform duration-100 ease-out"
        style={{ filter: 'drop-shadow(0 6px 16px rgba(0,0,0,0.55))', transform: `translate(${pos.x}px, ${pos.y}px) scale(${scale})` }}
      />
      {scale === 1 && (
        <span className="absolute bottom-2 right-2 text-[10px] font-bold uppercase tracking-wider text-white/70 bg-black/40 px-2 py-1 rounded-full pointer-events-none">
          Pinch or double-tap to zoom
        </span>
      )}
    </div>
  );
};

// ── main component ────────────────────────────────────────────────────────────

export default function ClientOrderPage() {
  const navigate = useNavigate();

  // Auth
  const [clientInfo, setClientInfo] = useState(null);
  const [token, setToken] = useState('');
  // Guards the draft-save effect: without it the first render (empty cart) would
  // overwrite the draft we're about to restore.
  const draftReady = useRef(false);

  // Portal customization (admin-editable copy/branding, read from a public route)
  const [portal, setPortal] = useState({});

  // Products
  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [activeCategory, setActiveCategory] = useState('All');
  const [productSearch, setProductSearch] = useState('');
  const [loadingProducts, setLoadingProducts] = useState(true);

  // Cart
  const [cart, setCart] = useState([]);
  const [cartOpen, setCartOpen] = useState(false);
  // Product preview - tapping a card opens this instead of adding to cart;
  // the + button on the card (and the Add to Cart button in here) are the
  // only things that actually add an item.
  const [previewProduct, setPreviewProduct] = useState(null);

  // Order state
  const [paymentMethod, setPaymentMethod] = useState('Cash');
  const [orderNotes, setOrderNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [successOrder, setSuccessOrder] = useState(null);
  const [showQr, setShowQr] = useState(false);
  // Set once the QR has actually been opened, so the reference field appears
  // when the customer closes it - the point at which they have the number.
  const [qrScanned, setQrScanned] = useState(false);
  const [paymentReference, setPaymentReference] = useState('');
  const [paymentCheckDate, setPaymentCheckDate] = useState('');

  // Order status queue (portal sidebar)
  const [myOrders, setMyOrders] = useState([]);
  const [queueOpen, setQueueOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);   // mobile hamburger menu
  const [orderFilter, setOrderFilter] = useState('all');
  const [slipOrder, setSlipOrder] = useState(null);
  // Changing a reserved order: { orderId, qty: [per line] } while the editor is open.
  const [editDraft, setEditDraft] = useState(null);
  const [editSaving, setEditSaving] = useState(false);        // order shown in the PO-slip popup
  const [slipDownloading, setSlipDownloading] = useState(false);
  const [announcementOpen, setAnnouncementOpen] = useState(true);

  // Client's own account settings
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [theme, setTheme] = useState(cachedClientTheme);
  const [nameForm, setNameForm] = useState('');
  const [nameBusy, setNameBusy] = useState(false);
  const [pwForm, setPwForm] = useState({ current: '', next: '', confirm: '', show: false });
  const [pwBusy, setPwBusy] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState(null);   // { tone, text }

  // ── Derived portal config ───────────────────────────────────────────────────
  // Every field falls back to the deployment's env before falling back to a
  // generic default, so a fresh install already shows the right company details
  // on the slip without an admin having to retype what's in .env.
  const pick = (...vals) => {
    for (const v of vals) { const s = String(v ?? '').trim(); if (s) return s; }
    return '';
  };
  const supportLink = pick(portal.portalSupportLink, FB_LINK_ENV);
  const supportLabel = pick(portal.portalSupportLabel, 'Send payment proof');
  const showPrices = portal.portalShowPrices === true;
  const allowNotes = portal.portalAllowNotes !== false;
  const companyName = pick(portal.portalCompanyName, ENV_BILLING.name, BIZ_NAME);
  const companyAddress = pick(
    portal.portalCompanyAddress,
    [ENV_BILLING.address1, ENV_BILLING.address2].filter(Boolean).join(', '),
  );
  const companyPhone = pick(portal.portalCompanyPhone, ENV_BILLING.phone);
  const companyEmail = pick(portal.portalCompanyEmail, ENV_BILLING.email);
  const slipFooter = pick(portal.portalSlipFooter,
    'Final total is confirmed by our team - this slip is a reference only.');
  const paymentInstructions = pick(
    portal.portalPaymentInstructions,
    // Nothing configured? Fall back to the bank details already in .env.
    ENV_BILLING.bank && ENV_BILLING.accountNo
      ? `${ENV_BILLING.bank} · ${ENV_BILLING.accountName || companyName} · ${ENV_BILLING.accountNo}`
      : '',
  );
  const welcomeTitle = pick(portal.portalWelcomeTitle, 'Welcome back');
  const welcomeMessage = pick(portal.portalWelcomeMessage,
    'Browse the catalogue and send us your order. Our team confirms pricing before dispatch.');

  // On mount: restore session + any in-progress draft
  useEffect(() => {
    const session = loadSession();
    if (!session) { navigate('/client/portal', { replace: true }); return; }

    const { token: storedToken, info } = session;
    setToken(storedToken);
    setClientInfo(info);

    // Apply the client's OWN theme immediately from the cached value (no flash),
    // then from their account once the profile fetch lands. Never reads the
    // staff `dash.theme` - see clientTheme.js.
    applyClientTheme(info.theme || cachedClientTheme());

    // Restore the draft BEFORE falling back to the client's default payment
    // method, so a refresh mid-checkout keeps whatever they had picked.
    const draft = loadDraft(info);
    if (draft) {
      setCart(Array.isArray(draft.cart) ? draft.cart : []);
      setOrderNotes(typeof draft.orderNotes === 'string' ? draft.orderNotes : '');
      if (draft.activeCategory) setActiveCategory(draft.activeCategory);
      if (draft.cartOpen) setCartOpen(true);
      if (draft.successOrder) setSuccessOrder(draft.successOrder);
    }
    const preset = draft?.paymentMethod || info.paymentMethod;
    setPaymentMethod(CLIENT_PAYMENT_METHODS.includes(preset) ? preset : 'Cash');

    draftReady.current = true;
  }, [navigate]);

  // Persist the draft on every change so a refresh, an app switch, or a killed
  // tab never costs the client their basket.
  useEffect(() => {
    if (!draftReady.current || !clientInfo) return;
    saveDraft(clientInfo, { cart, paymentMethod, orderNotes, activeCategory, cartOpen, successOrder });
  }, [clientInfo, cart, paymentMethod, orderNotes, activeCategory, cartOpen, successOrder]);

  // Portal customization - public route, no token needed.
  useEffect(() => {
    fetch(`${API_URL}/api/public/portal-settings`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (d?.success) setPortal(d.settings || {}); })
      .catch(() => { /* fall back to defaults */ });
  }, []);

  // Keep the copy live when an admin edits it while a client is on the page.
  useEffect(() => {
    const LIVE_KEYS = new Set(['paymentQrImage', 'businessLogo', 'logoColor', 'logoRadius']);
    const onSettings = ({ key, value }) => {
      if (key && (key.startsWith('portal') || LIVE_KEYS.has(key))) setPortal(p => ({ ...p, [key]: value }));
    };
    socket.on('settingsUpdated', onSettings);
    return () => socket.off('settingsUpdated', onSettings);
  }, []);

  // Fetch products
  const fetchProducts = useCallback(async () => {
    setLoadingProducts(true);
    try {
      const [prodRes, catRes] = await Promise.all([
        // Signed in, so the server prices each product for THIS client (their
        // discount / tier). Without the token everyone got the plain list price.
        fetch(`${API_URL}/api/products`, token ? { headers: { Authorization: `Bearer ${token}` } } : undefined),
        fetch(`${API_URL}/api/categories`),
      ]);
      const prodData = await prodRes.json();
      const catData = await catRes.json();
      // A price tier above list is this client's price for the product - show
      // and send it as the product's own price (the server charges the same).
      setProducts((prodData.products || []).filter(p => !p.isArchived)
        .map(p => (p.buyerUnitPrice != null ? { ...p, srpPrice: p.basePrice, basePrice: p.buyerUnitPrice } : p)));
      setCategories(catData.categories || []);
    } catch { /* silently retry on socket event */ }
    finally { setLoadingProducts(false); }
  }, [token]);

  useEffect(() => { if (token) fetchProducts(); }, [token, fetchProducts]);

  // Real-time menu refresh
  useEffect(() => {
    // Debounced: menuUpdated is broadcast on every completed order in the
    // shop, not just ones relevant to this client.
    let menuTimer = null;
    const handleMenuUpdated = () => {
      clearTimeout(menuTimer);
      menuTimer = setTimeout(fetchProducts, 1500);
    };
    socket.on('menuUpdated', handleMenuUpdated);
    return () => { clearTimeout(menuTimer); socket.off('menuUpdated', handleMenuUpdated); };
  }, [fetchProducts]);

  // Client's own orders → status queue sidebar
  const [myDeposits, setMyDeposits] = useState(null); // { balance, items }
  const fetchMyOrders = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch(`${API_URL}/api/client/orders`, { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (data.success) setMyOrders((data.orders || []).map(afterRefund));   // after a return: what they kept
      // Deposits ride on the profile; refreshed with the orders so a deposit
      // staff just applied disappears from the balance at the same moment.
      const pr = await fetch(`${API_URL}/api/client/profile`, { headers: { Authorization: `Bearer ${token}` } });
      const pd = await pr.json();
      if (pd.success) setMyDeposits(pd.profile.deposits || null);
    } catch { /* ignore */ }
  }, [token]);

  useEffect(() => { if (token) fetchMyOrders(); }, [token, fetchMyOrders]);

  // Quotations this client has asked for. Only fetched for buyers who are
  // quoted before they buy - everyone else has none, and asking would be a
  // request per page load that could only ever come back empty.
  const [myQuotes, setMyQuotes] = useState([]);
  const fetchMyQuotes = useCallback(async () => {
    if (!token || clientInfo?.requiresQuote !== true) return;
    try {
      const res = await fetch(`${API_URL}/api/client/quotations`, { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (data.success) setMyQuotes(data.quotations || []);
    } catch { /* leave the last good view */ }
  }, [token, clientInfo?.requiresQuote]);

  useEffect(() => { fetchMyQuotes(); }, [fetchMyQuotes]);

  // Accepting hands back the prices that were quoted, and those are what the
  // order is placed at - not the list prices the catalogue shows.
  const acceptQuote = useCallback(async (q) => {
    const ok = await ui.confirm(
      `Accept ${q.quoteNumber} at ${'\u20b1'}${Number(q.quotedTotal || 0).toLocaleString('en-PH', { minimumFractionDigits: 2 })}?`
      + String.fromCharCode(10, 10)
      + 'This puts the quoted items in your cart at the agreed prices, ready to order.',
    );
    if (!ok) return;
    try {
      const res = await fetch(`${API_URL}/api/client/quotations/${q._id}/accept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!data.success) { ui.alert(data.error || 'Could not accept that quote.'); return; }
      // Straight into the cart at the agreed prices, so the last step is the
      // ordinary one the client already knows.
      setCart((data.items || []).map(i => ({
        productId: i.productId, name: i.name, price: i.price, quantity: i.quantity,
        // Carried to the order so the server charges the agreed price.
        quotationId: i.quotationId,
      })));
      setCartOpen(true);
      fetchMyQuotes();
      ui.alert('Accepted. The quoted items are in your cart - place the order to confirm.');
    } catch { ui.alert('Network error.'); }
  }, [token, fetchMyQuotes]);

  const declineQuote = useCallback(async (q) => {
    if (!(await ui.confirm(`Decline ${q.quoteNumber}?`))) return;
    try {
      await fetch(`${API_URL}/api/client/quotations/${q._id}/decline`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({}),
      });
      fetchMyQuotes();
    } catch { ui.alert('Network error.'); }
  }, [token, fetchMyQuotes]);

  const confirmReceived = useCallback(async (orderId) => {
    try {
      const res = await fetch(`${API_URL}/api/client/orders/${orderId}/received`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (data.success) fetchMyOrders();
      else ui.alert(data.error || 'Could not confirm.');
    } catch { ui.alert('Network error.'); }
  }, [token, fetchMyOrders]);

  // Save the client's changes to their reserved order.
  const saveEdit = useCallback(async (order) => {
    if (!editDraft || editDraft.orderId !== order._id) return;
    const changes = (order.items || []).map((it, index) => ({ index, quantity: Number(editDraft.qty[index]) || 0 }))
      .filter(c => c.quantity !== Number(order.items[c.index].quantity));
    const adds = (editDraft.adds || []).filter(a => Number(a.quantity) > 0).map(a => ({ productId: a.productId, quantity: Number(a.quantity) }));
    if (!changes.length && !adds.length) { setEditDraft(null); return; }
    if (!adds.length && changes.every(c => c.quantity === 0) && changes.length === order.items.length) {
      return ui.alert('An order needs at least one item. Cancel the order instead.');
    }
    setEditSaving(true);
    try {
      const res = await fetch(`${API_URL}/api/client/orders/${order._id}/edit`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ changes, adds }),
      });
      const data = await res.json();
      if (data.success) { setEditDraft(null); setSlipOrder(data.order); fetchMyOrders(); ui.toast?.('Your order was updated. We have been told.', { tone: 'success' }); }
      else ui.alert(data.error || 'Could not change the order.');
    } catch { ui.alert('Network error.'); }
    finally { setEditSaving(false); }
  }, [editDraft, token, fetchMyOrders]);

  // Cancel a still-pending or reserved (unpaid) order from the portal.
  const cancelOrder = useCallback(async (orderId) => {
    if (!(await ui.confirm('Cancel this order? This cannot be undone.'))) return;
    try {
      const res = await fetch(`${API_URL}/api/client/orders/${orderId}/cancel`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (data.success) { setSlipOrder(null); fetchMyOrders(); }
      else ui.alert(data.error || 'Could not cancel.');
    } catch { ui.alert('Network error.'); }
  }, [token, fetchMyOrders]);

  // Live updates: refresh the queue whenever any order changes, + gentle poll.
  useEffect(() => {
    if (!token) return;
    const refresh = () => fetchMyOrders();
    // Signed in on the socket too, so the server can tell this client the
    // moment we change one of their orders.
    socket.auth = { token }; socket.disconnect(); socket.connect();
    const mine = (d) => {
      refresh();
      if (d?.orderNumber) ui.toast(`Order ${d.orderNumber} was updated${d.status ? ` - ${d.status}` : ''}.`, { tone: 'info' });
    };
    socket.on('myOrderUpdated', mine);
    // A phone app put in the background loses its connection and misses
    // changes: catch up when it comes back, reconnects or gets online again.
    const back = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    window.addEventListener('online', refresh);
    socket.on('connect', refresh);
    socket.on('orderUpdated', refresh);
    socket.on('erpUpdated', refresh);
    const iv = setInterval(refresh, 15000);
    return () => { document.removeEventListener('visibilitychange', back); window.removeEventListener('focus', back); window.removeEventListener('online', refresh); socket.off('connect', refresh); socket.off('myOrderUpdated', mine); socket.off('orderUpdated', refresh); socket.off('erpUpdated', refresh); clearInterval(iv); };
  }, [token, fetchMyOrders]);

  // Keep an open slip in sync with the live order list - otherwise a status
  // change behind the modal leaves the client reading a stale slip.
  useEffect(() => {
    if (!slipOrder) return;
    const fresh = myOrders.find(o => o._id === slipOrder._id);
    if (fresh && fresh !== slipOrder) setSlipOrder(fresh);
  }, [myOrders, slipOrder]);

  // Active orders still in the pipeline (exclude finished/cancelled from the badge count).
  const activeOrders = useMemo(
    () => myOrders.filter(o => !['Completed', 'Delivered', 'Picked Up', 'Cancelled', 'Voided', 'Refunded'].includes(o.status)),
    [myOrders]
  );

  const filteredOrders = useMemo(() => {
    const bucket = FILTER_BUCKETS.find(b => b.key === orderFilter);
    if (!bucket || !bucket.statuses) return myOrders;
    return myOrders.filter(o => bucket.statuses.includes(o.status));
  }, [myOrders, orderFilter]);

  // A PLACED order's line discount lives in TWO fields: productDiscountPercent
  // (the server-resolved client/segment/price-tier rate, set at order creation)
  // and discountPercent (a separate cashier-typed override on an existing
  // order, added later by staff). The server's own math takes whichever is
  // higher (see validateOrderMath) - reading only `discountPercent` here
  // showed a tiered client the full undiscounted price even though the order
  // total they were actually charged already had the tier rate applied.
  const lineDiscPct = (it) => Math.max(Number(it.productDiscountPercent || 0), Number(it.discountPercent || 0));

  const linesTotal = useCallback((order) => (order?.items || []).reduce(
    (s, i) => s + Number(i.price || 0) * (1 - lineDiscPct(i) / 100) * Number(i.quantity || 0), 0
  ), []);
  // What the client is actually charged: the order's own total from the
  // server - which includes a discount the shop added to the whole order
  // afterwards, and any delivery fee - falling back to the lines.
  const orderTotal = useCallback((order) => (Number.isFinite(Number(order?.total)) && order?.total != null ? Number(order.total) : linesTotal(order)), [linesTotal]);
  // The order-wide discount on top of the line discounts, when the shop gave one.
  const orderDiscount = useCallback((order) => Math.max(0, Math.round((linesTotal(order) + (Number(order?.deliveryFee) || 0) - orderTotal(order)) * 100) / 100), [linesTotal, orderTotal]);

  // Renders the slip using the SAME shared A4 document template as the staff-side
  // order slip / billing statement, so the client's copy is the identical layout.
  // Letterhead/terms/deposit all come from the portal settings.
  const downloadOrderSlip = useCallback(async (order) => {
    setSlipDownloading(true);
    try {
      const items = (order.items || []).map((it, idx) => {
        const pct = lineDiscPct(it);
        const unit = Number(it.price || 0) * (1 - pct / 100);
        return {
          code: it.productCode || String(idx + 1),
          desc: String(it.name || '') + (pct > 0 ? ` (list ${peso(Number(it.price || 0))}, less ${pct}%)` : ''),
          qty: it.quantity ?? 0,
          unitPrice: unit,
          total: unit * Number(it.quantity || 0),
        };
      });
      printBillingDoc(buildBillingDocHTML({
        docTitle: 'ORDER SLIP',
        dateLabel: 'Placed',
        dateStr: formatDateTime(order.createdAt),
        settings: portal,
        metaFields: [
          { label: 'Billed To', value: clientInfo?.name || clientInfo?.username || 'Client' },
          { label: 'Client Code', value: clientInfo?.clientCode || '' },
          { label: 'Order No.', value: order.orderNumber },
        ],
        subFields: [
          { label: 'Status', value: STATUS_VIEW(order.status, order).label },
          ...(order.billingNumber ? [{ label: 'Billing No.', value: order.billingNumber }] : []),
          ...(order.orNumber ? [{ label: 'OR No.', value: order.orNumber }] : []),
          ...((order.deliveryReceipts || []).length || order.drNumber ? [{ label: 'DR No.', value: (order.deliveryReceipts || []).map(d => d.drNumber).join(', ') || order.drNumber }] : []),
          ...(order.paymentMethod ? [{ label: 'Payment', value: order.paymentMethod }] : []),
        ],
        schedRows: order.orderNotes ? [{ label: 'Notes:', value: order.orderNotes }] : [],
        items,
        // A return is taken off as a share of the whole sale, so with mixed line
        // discounts the kept lines can come to a little less than the total.
        totals: [...(order.originalTotal ? [{ label: 'Original total', value: order.originalTotal }, { label: 'Less returned', value: -(Math.round((order.originalTotal - order.total) * 100) / 100) }] : []),
          ...(order.originalTotal && orderTotal(order) - linesTotal(order) - (Number(order.deliveryFee) || 0) > 0.004 ? [{ label: 'Adjustment', value: Math.round((orderTotal(order) - linesTotal(order) - (Number(order.deliveryFee) || 0)) * 100) / 100 }] : []),
          ...(orderDiscount(order) > 0.004 ? [{ label: 'Discount', value: -orderDiscount(order) }] : []), ...((Number(order.deliveryFee) || 0) > 0 ? [{ label: order.feeLabel || 'Delivery Fee', value: Number(order.deliveryFee) }] : []), { label: order.originalTotal ? 'TOTAL AFTER RETURN' : 'TOTAL', value: orderTotal(order), grand: true }],
      }));
    } catch {
      ui.alert('Could not generate the slip. Please try again.');
    } finally {
      setSlipDownloading(false);
    }
  }, [portal, clientInfo, orderTotal, orderDiscount, linesTotal]);

  // Cart helpers
  const cartRef = useRef(cart);
  useEffect(() => { cartRef.current = cart; }, [cart]);
  // However a line got there - typed, ordered again, or kept from yesterday - it is
  // never more than there is. A quote asks for a price, so it is not limited.
  useEffect(() => {
    if (clientInfo?.requiresQuote === true) return;
    const r = clampCart(cart, products);
    if (!r.notes.length) return;
    setCart(r.cart);
    ui.toast(`${r.notes.join('. ')}.`, { duration: 4000 });
  }, [cart, products, clientInfo?.requiresQuote]);
  const addToCart = useCallback((product) => {
    const max = maxOf(product);
    if (max === 0) return;
    if ((cartRef.current.find(i => i.productId === String(product._id))?.quantity || 0) >= max) { ui.toast(`Only ${max} of ${product.name} left - you have all of them in your cart.`, { duration: 2200 }); return; }
    setCart(prev => {
      const idx = prev.findIndex(i => i.productId === String(product._id));
      if (idx >= 0) {
        const updated = [...prev];
        updated[idx] = { ...updated[idx], quantity: updated[idx].quantity + 1 };
        return updated;
      }
      return [...prev, {
        productId: String(product._id),
        name: product.name,
        productCode: product.productCode,
        // Display only - the server re-prices every line from the records.
        price: product.activeSalePrice ?? product.basePrice,
        // effectiveDiscountPercent reflects the per-client override (when applicable);
        // falls back to the product default if there's no override.
        discountPercent: (product.effectiveDiscountPercent ?? product.discountPercent) || 0,
        quantity: 1,
        selectedAddOns: [],
      }];
    });
    // Non-blocking confirmation - only the FIRST add opens the cart drawer/bar;
    // tapping several different products after that has no other feedback.
    ui.toast(`${product.name} added to cart`, { tone: 'success', duration: 1600 });
  }, []);

  // Order again: put a past order's items back in the cart, at today's prices
  // (the server prices every line from the records when it is placed). What is
  // no longer sold or is out of stock is left out, and the client is told.
  const orderAgain = useCallback((order) => {
    const found = [], missing = [];
    for (const item of order.items || []) {
      const prod = products.find(p => (item.productCode && p.productCode === item.productCode) || (item.productId && String(p._id) === String(item.productId)));
      if (maxOf(prod) === 0) { missing.push(item.name); continue; }
      found.push({ prod, quantity: Math.max(1, Math.round(Number(item.quantity) || 1)) });
    }
    if (!found.length) { ui.alert('None of the items on that order can be ordered right now.'); return; }
    setCart(prev => {
      const next = [...prev];
      for (const { prod, quantity } of found) {
        const idx = next.findIndex(i => i.productId === String(prod._id));
        if (idx >= 0) next[idx] = { ...next[idx], quantity: next[idx].quantity + quantity };
        else next.push({
          productId: String(prod._id), name: prod.name, productCode: prod.productCode,
          price: prod.activeSalePrice ?? prod.basePrice,
          discountPercent: (prod.effectiveDiscountPercent ?? prod.discountPercent) || 0,
          quantity, selectedAddOns: [],
        });
      }
      return next;
    });
    ui.toast(`${found.length} item(s) added to your cart${missing.length ? ` - ${missing.length} not available now` : ''}.`, { tone: 'success', duration: 2600 });
    if (missing.length) ui.alert(`Not added, because they are not available right now: ${missing.join(', ')}.`);
  }, [products]);

  const changeQty = useCallback((productId, delta) => {
    setCart(prev => prev
      .map(i => i.productId === productId ? { ...i, quantity: i.quantity + delta } : i)
      .filter(i => i.quantity > 0));
  }, []);

  const netPrice = (i) => (i.price || 0) * (1 - (i.discountPercent || 0) / 100);
  const cartTotal = useMemo(() => cart.reduce((s, i) => s + netPrice(i) * i.quantity, 0), [cart]);
  const cartCount = useMemo(() => cart.reduce((s, i) => s + i.quantity, 0), [cart]);

  const visibleProducts = useMemo(() => {
    // Raw material, no SRP (basePrice <= 0) - stock the admin tracks but never sells.
    let active = products.filter(p => !p.isArchived && (p.basePrice || 0) > 0);
    if (activeCategory === 'Bulk') active = active.filter(p => p.isBulk);
    else if (activeCategory !== 'All') active = active.filter(p => p.category === activeCategory);
    const q = productSearch.trim().toLowerCase();
    if (q) active = active.filter(p =>
      p.name?.toLowerCase().includes(q) ||
      p.productCode?.toLowerCase().includes(q) ||
      p.description?.toLowerCase().includes(q)
    );
    return active;
  }, [products, activeCategory, productSearch]);

  const handleLogout = () => {
    clearSession();      // also drops this client's saved draft
    clearClientTheme();  // next client on this device starts from the default
    navigate('/client/portal', { replace: true });
  };

  // ── Client account settings ─────────────────────────────────────────────────
  const authHeaders = useMemo(
    () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }),
    [token]
  );

  // Pull the authoritative profile when the panel opens, so a theme changed on
  // another device shows up here rather than the stale login snapshot.
  useEffect(() => {
    if (!settingsOpen || !token) return;
    setSettingsMsg(null);
    fetch(`${API_URL}/api/client/profile`, { headers: authHeaders })
      .then(r => r.json())
      .then(d => {
        if (!d.success) return;
        setNameForm(d.profile.username || '');
        const t = applyClientTheme(d.profile.theme || cachedClientTheme());
        setTheme(t);
        setClientInfo(prev => {
          const merged = { ...prev, ...d.profile };
          saveSession(token, merged);   // keep the cached session in step
          return merged;
        });
      })
      .catch(() => { /* panel still usable offline */ });
  }, [settingsOpen, token, authHeaders]);

  const chooseTheme = useCallback(async (value) => {
    const applied = applyClientTheme(value);   // optimistic: instant feedback
    setTheme(applied);
    try {
      const res = await fetch(`${API_URL}/api/client/profile`, {
        method: 'PATCH', headers: authHeaders, body: JSON.stringify({ theme: applied }),
      });
      const d = await res.json();
      if (!d.success) { setSettingsMsg({ tone: 'bad', text: d.error || 'Could not save the theme.' }); return; }
      setClientInfo(prev => { const m = { ...prev, theme: applied }; saveSession(token, m); return m; });
      setSettingsMsg({ tone: 'ok', text: 'Appearance saved to your account.' });
    } catch {
      setSettingsMsg({ tone: 'bad', text: 'Saved on this device only - network error.' });
    }
  }, [authHeaders, token]);

  const saveUsername = useCallback(async () => {
    const next = nameForm.trim().toLowerCase();
    if (!next || next === (clientInfo?.username || '')) return;
    setNameBusy(true); setSettingsMsg(null);
    try {
      const res = await fetch(`${API_URL}/api/client/profile`, {
        method: 'PATCH', headers: authHeaders, body: JSON.stringify({ username: next }),
      });
      const d = await res.json();
      if (!d.success) { setSettingsMsg({ tone: 'bad', text: d.error || 'Could not change the username.' }); return; }
      setClientInfo(prev => { const m = { ...prev, ...d.profile }; saveSession(token, m); return m; });
      setNameForm(d.profile.username);
      setSettingsMsg({ tone: 'ok', text: 'Username updated. Use it next time you sign in.' });
    } catch {
      setSettingsMsg({ tone: 'bad', text: 'Network error.' });
    } finally { setNameBusy(false); }
  }, [nameForm, clientInfo, authHeaders, token]);

  const savePassword = useCallback(async () => {
    if (pwForm.next !== pwForm.confirm) {
      setSettingsMsg({ tone: 'bad', text: 'The two new passwords do not match.' });
      return;
    }
    setPwBusy(true); setSettingsMsg(null);
    try {
      const res = await fetch(`${API_URL}/api/client/password`, {
        method: 'POST', headers: authHeaders,
        body: JSON.stringify({ currentPassword: pwForm.current, newPassword: pwForm.next }),
      });
      const d = await res.json();
      if (!d.success) { setSettingsMsg({ tone: 'bad', text: d.error || 'Could not change the password.' }); return; }
      // Every other session ended with the change; this one continues on the
      // fresh token the server sent back.
      if (d.token) { saveSession(d.token, clientInfo); setToken(d.token); }
      setPwForm({ current: '', next: '', confirm: '', show: false });
      setSettingsMsg({ tone: 'ok', text: 'Password changed. You stay signed in here; every other device has been signed out.' });
    } catch {
      setSettingsMsg({ tone: 'bad', text: 'Network error.' });
    } finally { setPwBusy(false); }
  }, [pwForm, authHeaders, clientInfo]);

  // Some buyers are quoted before they buy. For them the cart asks for a price
  // rather than committing to one, and nothing is ordered or charged until the
  // business has priced it and they have said yes.
  const quoteOnly = clientInfo?.requiresQuote === true;
  const [requestingQuote, setRequestingQuote] = useState(false);

  const handleRequestQuote = async () => {
    if (!orderable(cart).length || requestingQuote) return;
    setRequestingQuote(true);
    try {
      const res = await fetch(`${API_URL}/api/client/quotations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          items: orderable(cart).map(c => ({
            productId: c.productId, name: c.name,
            quantity: c.quantity, price: c.price,
          })),
          notes: orderNotes.trim(),
        }),
      });
      const data = await res.json();
      if (!data.success) { ui.alert(data.error || 'Could not send that request.'); return; }
      setCart([]);
      setCartOpen(false);
      setOrderNotes('');
      ui.alert(
        `Request ${data.quotation.quoteNumber} sent.` + String.fromCharCode(10, 10) + data.note,
      );
    } catch {
      ui.alert('Network error. Please try again.');
    } finally { setRequestingQuote(false); }
  };

  const handleSubmitOrder = async () => {
    if (!orderable(cart).length || submitting) return;
    if (needsReference && !paymentReference.trim()) {
      ui.alert(paymentMethod === 'Check'
        ? 'Enter the check number before placing the order.'
        : 'Enter the reference number from your payment app before placing the order.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch(`${API_URL}/api/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          items: orderable(cart),
          table: 'Client Order',
          customerName: clientInfo?.name || clientInfo?.username || 'Client',
          paymentMethod,
          orderNotes: orderNotes.trim(),
          ...(paymentReference.trim() ? { paymentReference: paymentReference.trim() } : {}),
          ...(isCheckPayment && paymentCheckDate ? { paymentCheckDate } : {}),
        }),
      });
      const data = await res.json();
      if (data.success) {
        setSuccessOrder(data.order);
        setCart([]);
        setCartOpen(false);
        setOrderNotes('');
        setPaymentReference('');
        setPaymentCheckDate('');
        setQrScanned(false);
        fetchMyOrders();
      } else {
        if (data.stockLimits) {
          // Cut the cart to what there is, so they can look at it and send again.
          setProducts(prev => applyLimits(prev, data.stockLimits));
          ui.alert(`${data.error}\n\nYour order was not placed. Your cart now has what is left - check it and place the order again.`);
          fetchProducts();
        } else ui.alert(data.error || 'Order failed. Please try again.');
      }
    } catch {
      ui.alert('Network error. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  // Same COA-derived list the POS and QR menu read - added here so a payment
  // method someone just enabled in Routing appears without a portal reload.
  const { grouped: paymentGroups } = usePaymentMethods(null, socket);

  // Closing the QR is the hand-off from "go pay" to "tell us what you paid".
  const closeQr = () => { setShowQr(false); setQrScanned(true); };
  // The reference is required for a QR payment, and also once someone has
  // actually opened the QR - at that point they have paid, whatever pill is
  // selected, and the payment is unmatchable without the number.
  const needsReference = REFERENCE_REQUIRED.includes(paymentMethod) || qrScanned;
  const isCheckPayment = paymentMethod === 'Check';

  // Support CTA, reused across the success screen, the queue and the cart.
  const SupportLink = ({ label = supportLabel, className = '' }) => (supportLink ? (
    <a href={supportLink} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}
      className={`inline-flex items-center gap-2 bg-white/10 hover:bg-white/20 transition rounded-lg px-3 py-2 text-[11px] font-black text-fg ${className}`}>
      {label} →
    </a>
  ) : null);

  // ── Success screen ──────────────────────────────────────────────────────────
  if (successOrder) {
    return (
      <div className="min-h-svh bg-page-bg flex flex-col items-center justify-center p-4 sm:p-6 text-center">
        <div className="w-16 h-16 rounded-full bg-emerald-500/20 flex items-center justify-center mb-4">
          <CheckCircle size={32} className="text-success" />
        </div>
        <h2 className="text-2xl font-black text-fg mb-1">Sent to Logistics!</h2>
        <p className="text-fg/75 text-sm mb-3">Your order has been received.</p>
        {/* POS reference - show this to staff so they can pull up the same order. */}
        <div className="bg-page-bg border border-brand/30 rounded-2xl px-4 py-3 mb-3 w-full max-w-sm">
          <p className="text-[10px] uppercase tracking-widest text-fg/70 font-black mb-1">Order Reference (show to staff)</p>
          <p className="text-brand-text font-mono font-black text-lg tracking-wider">{successOrder.orderNumber}</p>
          {successOrder.billingNumber && (
            <p className="text-fg/75 text-[11px] font-mono mt-1">Billing: <span className="text-fg/80 font-bold">{successOrder.billingNumber}</span></p>
          )}
        </div>

        {/* First queue state: ask for payment proof */}
        <div className="bg-amber-500/10 border border-amber-500/30 text-warning rounded-2xl px-4 py-3 w-full max-w-sm mb-5 text-left">
          <p className="text-xs font-black uppercase tracking-wider mb-1">Next step - Payment proof</p>
          <p className="text-[12px] leading-snug opacity-90">
            {paymentInstructions || 'Please send your payment proof so we can start preparing your order.'}
          </p>
          <SupportLink className="mt-2" />
        </div>
        {/* Same rule as the slip: the order exists, so its line prices are known
            and shown. Gating this on showPrices while the slip one tap away
            printed a total made the two screens contradict each other. */}
        <div className="bg-sidebar-bg border border-white/10 rounded-2xl p-5 w-full max-w-sm mb-6 text-left space-y-2">
          {successOrder.items?.map((item, i) => {
            const unit = Number(item.price || 0) * (1 - lineDiscPct(item) / 100);
            return (
              <div key={i} className="flex justify-between gap-3 text-sm">
                <span className="text-fg font-bold min-w-0 truncate">
                  {item.name}
                  <span className="text-fg/70 font-normal font-mono"> ×{item.quantity}</span>
                </span>
                <span className="text-fg/70 font-mono shrink-0 tabular-nums">{peso(unit * Number(item.quantity || 0))}</span>
              </div>
            );
          })}
          <div className="border-t border-white/10 pt-2 flex justify-between items-baseline gap-3">
            <span className="text-[11px] font-black uppercase tracking-widest text-fg/70">Total</span>
            <span className="text-fg font-black text-base tabular-nums">{peso(orderTotal(successOrder))}</span>
          </div>
          <p className="text-[11px] text-fg/70 italic">Final total is confirmed by our team.</p>
        </div>
        <div className="flex flex-col sm:flex-row gap-2 w-full max-w-sm">
          <button
            onClick={() => { setSlipOrder(successOrder); }}
            className="flex-1 bg-white/5 hover:bg-white/10 text-fg font-black px-6 py-3 rounded-xl transition uppercase tracking-widest text-xs flex items-center justify-center gap-2"
          >
            <FileText size={14} /> View slip
          </button>
          <button
            onClick={() => setSuccessOrder(null)}
            className="flex-1 bg-brand hover:bg-brand-dark text-on-brand font-black px-6 py-3 rounded-xl transition uppercase tracking-widest text-xs"
          >
            Place Another Order
          </button>
        </div>
        {slipOrder && <OrderSlipModal />}
      </div>
    );
  }

  // ── Order slip modal ────────────────────────────────────────────────────────
  // Declared as a closure so both the success screen and the main UI render the
  // exact same document.
  function OrderSlipModal() {
    const v = STATUS_VIEW(slipOrder.status, slipOrder);
    const terminated = isTerminated(slipOrder.status);
    const stepIdx = STEP_INDEX[slipOrder.status] ?? 0;
    const items = slipOrder.items || [];
    const totalQty = items.reduce((s, i) => s + Number(i.quantity || 0), 0);
    const contact = [companyAddress, companyPhone, companyEmail].filter(Boolean);

    return (
      <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/70 backdrop-blur-sm"
        onClick={() => setSlipOrder(null)} role="dialog" aria-modal="true" aria-label="Order slip">
        <div className="bg-sidebar-bg border border-white/10 rounded-t-3xl sm:rounded-2xl w-full sm:max-w-lg max-h-[92vh] sm:max-h-[88vh] overflow-hidden flex flex-col text-left"
          onClick={e => e.stopPropagation()}>

          {/* Sticky close bar - the document itself has no chrome */}
          <div className="flex items-center justify-between px-4 sm:px-5 py-3 border-b border-white/10 flex-shrink-0">
            <p className="font-black text-brand-text text-[10px] uppercase tracking-widest">Order Slip</p>
            <button onClick={() => setSlipOrder(null)} className="p-2 -mr-2 rounded-xl text-fg/70 hover:text-fg hover:bg-white/10 transition" aria-label="Close">
              <X size={16} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto">
            {/* ── The slip, styled as a paper document on a light sheet ── */}
            <div className="bg-white text-neutral-900 m-3 sm:m-4 rounded-xl overflow-hidden shadow-lg">

              {/* Letterhead */}
              <div className="px-5 pt-5 pb-4 border-b-2 border-neutral-900">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="font-black text-lg leading-tight truncate" title={String((companyName) ?? '')}>{companyName}</h2>
                    {contact.map((c, i) => (
                      <p key={i} className="text-[10.5px] text-neutral-500 leading-snug">{c}</p>
                    ))}
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-[10px] font-black uppercase tracking-[0.18em] text-brand-text">Order Slip</p>
                    <p className="font-mono font-black text-sm mt-1">{slipOrder.orderNumber}</p>
                    <span className={`inline-block mt-2 text-[10px] font-black uppercase tracking-wider px-2 py-1 rounded-full ${
                      terminated ? 'bg-red-100 text-red-700'
                      : stepIdx >= 4 ? 'bg-emerald-100 text-emerald-700'
                      : slipOrder.status === 'Partially Fulfilled' ? 'bg-blue-100 text-blue-700'
                      : 'bg-amber-100 text-amber-800'}`}>
                      {v.label}
                    </span>
                  </div>
                </div>
              </div>

              {/* Billed to / order meta */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 px-5 py-4 border-b border-neutral-200">
                <div>
                  <p className="text-[10px] font-black uppercase tracking-[0.15em] text-brand-text mb-1">Billed to</p>
                  <p className="font-bold text-sm leading-tight">{clientInfo?.name || clientInfo?.username || 'Client'}</p>
                  {clientInfo?.clientCode && <p className="text-[11px] text-brand-text font-mono">{clientInfo.clientCode}</p>}
                </div>
                <div className="sm:text-right space-y-1">
                  <p className="text-[10px] font-black uppercase tracking-[0.15em] text-brand-text mb-1">Details</p>
                  <p className="text-[11.5px]"><span className="text-brand-text">Placed </span>{formatDateTime(slipOrder.createdAt)}</p>
                  {slipOrder.billingNumber && (
                    <p className="text-[11.5px]"><span className="text-brand-text">Billing </span><span className="font-mono">{slipOrder.billingNumber}</span></p>
                  )}
                  {slipOrder.paymentMethod && (
                    <p className="text-[11.5px]"><span className="text-brand-text">Payment </span>{PAYMENT_LABELS[slipOrder.paymentMethod] || slipOrder.paymentMethod}</p>
                  )}
                </div>
              </div>

              {/* Status + progress rail */}
              <div className="px-5 py-4 border-b border-neutral-200">
                <div className="flex items-center gap-2 mb-3">
                  <span className={`text-[10px] font-black uppercase tracking-wider px-3 py-1 rounded-full ${
                    terminated ? 'bg-red-100 text-red-700'
                    : stepIdx >= 4 ? 'bg-emerald-100 text-emerald-700'
                    : 'bg-amber-100 text-amber-800'}`}>
                    {v.label}
                  </span>
                </div>
                {/* Each step owns an equal-width cell with the dot dead centre
                    and its label centred beneath. The connector is split into
                    two halves per cell (hidden at the two outer ends) so the
                    track meets each dot instead of trailing off one side. */}
                {terminated ? (
                  <p className="text-[11.5px] text-brand-text">{v.msg}</p>
                ) : (
                  <ol className="flex items-start gap-0">
                    {SLIP_STEPS.map((s, i) => {
                      const done = i <= stepIdx;
                      const track = (filled) => filled ? 'bg-neutral-900' : 'bg-neutral-200';
                      return (
                        <li key={s} className="flex-1 min-w-0">
                          <div className="flex items-center">
                            <span className={`h-0.5 flex-1 ${i === 0 ? 'bg-transparent' : track(i <= stepIdx)}`} />
                            <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${done ? 'bg-neutral-900' : 'bg-neutral-300'}`} />
                            <span className={`h-0.5 flex-1 ${i === SLIP_STEPS.length - 1 ? 'bg-transparent' : track(i < stepIdx)}`} />
                          </div>
                          <p className={`text-[10px] leading-tight mt-2 px-1 text-center ${done ? 'text-neutral-900 font-bold' : 'text-neutral-600'}`}>{s}</p>
                        </li>
                      );
                    })}
                  </ol>
                )}
                {/* Partial dispatch: the rail sits at Preparing, so spell out that
                    some units are already out while the rest are still being prepared,
                    otherwise the timeline looks stuck and contradicts the badge. */}
                {slipOrder.status === 'Partially Fulfilled' && (() => {
                  const doneU = (slipOrder.items || []).reduce((s, it) => s + (it.fulfilledQty || 0), 0);
                  const totU  = (slipOrder.items || []).reduce((s, it) => s + (it.quantity || 0), 0);
                  return (
                    <p className="text-[11px] font-bold text-blue-600 mt-3 flex items-center gap-1">
                      <span className="inline-block w-1.5 h-1.5 rounded-full bg-blue-500" />
                      Partial dispatch - {doneU} of {totU} unit{totU === 1 ? '' : 's'} delivered; the rest are being prepared.
                    </p>
                  );
                })()}
              </div>

              {/* Item table.
                  Prices are ALWAYS itemised here, regardless of portalShowPrices.
                  That setting governs the CATALOGUE, where a rate isn't agreed yet
                  ("Inquire price"); by the time an order exists its line prices are
                  recorded on the order itself, so the slip can state what was
                  charged. The footer still notes the team confirms the final total. */}
              <div className="px-5 py-4">
                <div className="grid gap-2 pb-2 mb-2 border-b border-neutral-300 text-[10px] font-black uppercase tracking-[0.12em] text-brand-text grid-cols-[1fr_4.25rem_1.75rem_4.5rem] sm:grid-cols-[1rem_1fr_2.75rem_4.25rem_1.75rem_4.5rem]">
                  <span className="hidden sm:block">#</span>
                  <span>Item</span>
                  <span className="text-right hidden sm:block">Unit</span>
                  <span className="text-right">SRP</span>
                  <span className="text-right">Qty</span>
                  <span className="text-right">Amount</span>
                </div>
                {items.length === 0 && <p className="text-[11.5px] text-brand-text italic py-2">No items on this order.</p>}
                {items.map((item, i) => {
                  const gross = Number(item.price || 0);
                  const pct = lineDiscPct(item);
                  // The unit selling price IS the SRP for these items; it now has its
                  // own column, so the old "₱x each" sub-line under the name is gone.
                  const unit = gross * (1 - pct / 100);
                  // Pack/unit label (e.g. "1kg", "150g") derived server-side from the
                  // linked INVENTORY item (packSize + display unit) and returned on the
                  // product. Looked up live, so it also covers older orders. Falls back
                  // to the product's own base size for anything without a stock link.
                  const prod = products.find(p => (item.productCode && p.productCode === item.productCode) || (item.productId && String(p._id) === String(item.productId)));
                  const sizeLabel = (prod?.unitLabel || prod?.baseSize || '').trim();
                  return (
                    <div key={i} className="grid gap-2 py-2 border-b border-neutral-100 text-[12px] items-start grid-cols-[1fr_4.25rem_1.75rem_4.5rem] sm:grid-cols-[1rem_1fr_2.75rem_4.25rem_1.75rem_4.5rem]">
                      <span className="text-brand-text tabular-nums hidden sm:block">{i + 1}</span>
                      <span className="min-w-0">
                        <span className="font-semibold block leading-snug break-words">{item.name}</span>
                        {item.productCode && <span className="text-[10px] text-brand-text font-mono">{item.productCode}</span>}
                        {sizeLabel && <span className="text-[10px] text-brand-text block sm:hidden">{sizeLabel}</span>}
                        {pct > 0 && (
                          <span className="text-[10px] text-brand-text block">
                            Your price <span className="font-bold">{peso(unit)}</span> <span className="font-bold text-emerald-600">-{pct}%</span>
                          </span>
                        )}
                        {slipOrder.status === 'Partially Fulfilled' && (item.fulfilledQty || 0) > 0 && (item.fulfilledQty || 0) < (item.quantity || 0) && (
                          <span className="text-[10px] font-black block mt-1">
                            <span className="text-emerald-600">Fulfilled: {item.fulfilledQty}</span>
                            <span className="text-neutral-600"> | </span>
                            <span className="text-amber-600">Remaining: {Math.max(0, (item.quantity || 0) - (item.fulfilledQty || 0))}</span>
                          </span>
                        )}
                        {slipOrder.status === 'Partially Fulfilled' && (item.fulfilledQty || 0) >= (item.quantity || 0) && (item.quantity || 0) > 0 && (
                          <span className="text-[10px] font-black block mt-1 text-emerald-600">✓ Fulfilled: {item.quantity}</span>
                        )}
                      </span>
                      <span className="text-right tabular-nums text-brand-text hidden sm:block">{sizeLabel || '-'}</span>
                      <span className={`text-right tabular-nums ${pct > 0 ? 'line-through text-brand-text' : ''}`}>{peso(gross)}</span>
                      <span className="text-right tabular-nums font-semibold">{item.quantity}</span>
                      <span className="text-right tabular-nums font-semibold">{peso(unit * Number(item.quantity || 0))}</span>
                    </div>
                  );
                })}

                {/* Totals */}
                <div className="flex items-baseline justify-between gap-3 pt-3 mt-1">
                  <span className="text-[10px] font-black uppercase tracking-[0.12em] text-brand-text">
                    {totalQty} item{totalQty === 1 ? '' : 's'}
                  </span>
                  <span className="text-right">
                    <span className="text-[10px] font-black uppercase tracking-[0.12em] text-brand-text block leading-none mb-1">{slipOrder.originalTotal ? 'Total after return' : 'Total'}</span>
                    <span className="font-black text-base tabular-nums leading-none">{peso(orderTotal(slipOrder))}</span>
                    {slipOrder.originalTotal && <span className="block text-[10px] text-neutral-600">Original {peso(slipOrder.originalTotal)}, less {peso(slipOrder.originalTotal - slipOrder.total)} returned</span>}
                    {orderDiscount(slipOrder) > 0.004 && <span className="block text-[10px] text-success font-bold">incl. ₱{orderDiscount(slipOrder).toFixed(2)} discount</span>}
                  </span>
                </div>
              </div>

              {(slipOrder.amendments || []).length > 0 && (
                <div className="px-5 pb-3">
                  <p className="text-[10px] font-black uppercase tracking-[0.15em] text-neutral-600 mb-1">Changes to this order</p>
                  {slipOrder.amendments.map(a => (
                    <p key={a.revision} className="text-[11px] text-neutral-600 leading-snug">
                      {new Date(a.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · {(a.changes || []).map(c => c.to === 0 ? `${c.name} removed` : `${c.name} ${c.from} → ${c.to}`).join(', ')} · {a.reason}
                    </p>
                  ))}
                </div>
              )}
              {/* Notes & terms */}
              {slipOrder.orderNotes && (
                <div className="px-5 pb-3">
                  <p className="text-[10px] font-black uppercase tracking-[0.15em] text-neutral-600 mb-1">Notes</p>
                  <p className="text-[11.5px] text-neutral-600 leading-snug whitespace-pre-line">{slipOrder.orderNotes}</p>
                </div>
              )}
              <div className="px-5 py-3 bg-neutral-50 border-t border-neutral-200">
                <p className="text-[10.5px] text-neutral-500 italic leading-snug">{slipFooter}</p>
              </div>
            </div>

            {/* Actions that belong to the portal, not the document */}
            <div className="px-4 sm:px-5 pb-4 space-y-2">
              {STATUS_VIEW(slipOrder.status).needsProof && supportLink && (
                <SupportLink className="w-full justify-center py-3" />
              )}
              {STATUS_VIEW(slipOrder.status).canConfirm && !slipOrder.clientReceived && (
                <button onClick={() => confirmReceived(slipOrder._id)}
                  className="w-full bg-emerald-500 hover:bg-emerald-400 transition rounded-xl px-3 py-3 text-[11px] font-black text-white uppercase tracking-wider">
                  I received my order
                </button>
              )}
              {slipOrder.status === 'Reserved' && !unpaid(slipOrder) && (
                <p className="text-center text-[11px] text-fg/70">This order is paid. Contact us to change this order.</p>
              )}
              {slipOrder.status === 'Reserved' && unpaid(slipOrder) && (editDraft?.orderId === slipOrder._id ? (
                <div className="rounded-xl border border-white/10 p-3 space-y-2">
                  <p className="text-[10px] font-black uppercase tracking-widest text-fg/70">Change your order</p>
                  {(slipOrder.items || []).map((it, i) => (
                    <div key={i} className="flex items-center justify-between gap-3 text-sm sm:text-xs py-1 border-b border-white/5 last:border-0">
                      <span className={`flex-1 min-w-0 break-words leading-snug ${Number(editDraft.qty[i]) === 0 ? 'line-through text-fg/50' : 'text-fg'}`}>{it.name}</span>
                      <div className="flex items-center gap-2 shrink-0">
                        <button type="button" aria-label={`Less ${it.name}`} onClick={() => setEditDraft(d => ({ ...d, qty: d.qty.map((q, j) => (j === i ? Math.max(0, Number(q) - 1) : q)) }))}
                          className="w-10 h-10 sm:w-8 sm:h-8 rounded-lg bg-white/10 active:bg-white/20 text-fg text-base font-black touch-manipulation select-none">−</button>
                        <span className="w-9 text-center font-mono font-bold tabular-nums">{editDraft.qty[i]}</span>
                        <button type="button" aria-label={`More ${it.name}`} onClick={() => setEditDraft(d => ({ ...d, qty: d.qty.map((q, j) => (j === i ? Number(q) + 1 : q)) }))}
                          className="w-10 h-10 sm:w-8 sm:h-8 rounded-lg bg-white/10 active:bg-white/20 text-fg text-base font-black touch-manipulation select-none">+</button>
                      </div>
                    </div>
                  ))}
                  {(editDraft.adds || []).map((a, k) => (
                    <div key={`add-${k}`} className="flex items-center justify-between gap-3 text-sm sm:text-xs py-1 border-b border-white/5 last:border-0">
                      <span className="flex-1 min-w-0 break-words leading-snug text-brand-text">+ {a.name}</span>
                      <div className="flex items-center gap-2 shrink-0">
                        <button type="button" aria-label={`Less ${a.name}`} onClick={() => setEditDraft(d => ({ ...d, adds: d.adds.map((x, j) => (j === k ? { ...x, quantity: Math.max(0, x.quantity - 1) } : x)).filter(x => x.quantity > 0) }))}
                          className="w-10 h-10 sm:w-8 sm:h-8 rounded-lg bg-white/10 active:bg-white/20 text-fg text-base font-black touch-manipulation select-none">−</button>
                        <span className="w-9 text-center font-mono font-bold tabular-nums">{a.quantity}</span>
                        <button type="button" aria-label={`More ${a.name}`} onClick={() => setEditDraft(d => ({ ...d, adds: d.adds.map((x, j) => (j === k ? { ...x, quantity: Math.min(x.quantity + 1, maxOf(products.find(p => String(p._id) === x.productId) || { maxOrder: null })) } : x)) }))}
                          className="w-10 h-10 sm:w-8 sm:h-8 rounded-lg bg-white/10 active:bg-white/20 text-fg text-base font-black touch-manipulation select-none">+</button>
                      </div>
                    </div>
                  ))}
                  {(() => {
                    // Products that can be added here: available, and needing no size or option picked.
                    const onOrder = new Set([...(slipOrder.items || []).map(it => String(it.productId)), ...(editDraft.adds || []).map(a => a.productId)]);
                    const addable = products.filter(p => maxOf(p) > 0 && !(p.modifierGroups || []).length && !onOrder.has(String(p._id)));
                    if (!addable.length) return null;
                    return (
                      <select value="" aria-label="Add a product" onChange={e => {
                        const p = addable.find(x => String(x._id) === e.target.value);
                        if (p) setEditDraft(d => ({ ...d, adds: [...(d.adds || []), { productId: String(p._id), name: p.name, quantity: 1 }] }));
                      }} className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-3 sm:py-2 text-base sm:text-xs text-fg font-bold outline-none focus:border-brand/60">
                        <option value="">+ Add a product…</option>
                        {addable.map(p => <option key={p._id} value={String(p._id)}>{p.name} · {peso(Number(p.basePrice) || 0)}</option>)}
                      </select>
                    );
                  })()}
                  <p className="text-[10.5px] text-fg/60">Set a line to 0 to remove it. Prices follow your current price; we check stock when you save.</p>
                  <div className="flex flex-col-reverse sm:flex-row gap-2">
                    <button type="button" disabled={editSaving} onClick={() => saveEdit(slipOrder)}
                      className="w-full sm:flex-1 bg-brand text-on-brand rounded-xl py-4 sm:py-3 text-[11px] font-black uppercase tracking-wider disabled:opacity-50">{editSaving ? 'Saving…' : 'Save changes'}</button>
                    <button type="button" onClick={() => setEditDraft(null)} className="w-full sm:w-auto py-3 sm:py-0 px-3 text-[11px] font-bold text-fg/70 underline">Cancel</button>
                  </div>
                </div>
              ) : (
                <button type="button" onClick={() => setEditDraft({ orderId: slipOrder._id, qty: (slipOrder.items || []).map(it => Number(it.quantity) || 0), adds: [] })}
                  className="w-full border border-brand/40 text-brand-text hover:bg-brand/10 transition rounded-xl px-3 py-3 text-[11px] font-black uppercase tracking-wider">
                  Change order
                </button>
              ))}
              {['Pending', 'Reserved'].includes(slipOrder.status) && unpaid(slipOrder) && (
                <button onClick={() => cancelOrder(slipOrder._id)}
                  className="w-full border border-red-500/30 text-danger hover:bg-red-500/10 transition rounded-xl px-3 py-3 text-[11px] font-black uppercase tracking-wider">
                  Cancel order
                </button>
              )}
            </div>
          </div>

          <div className="p-3 sm:p-4 border-t border-white/10 flex-shrink-0 space-y-2">
            {(slipOrder.items || []).length > 0 && (
              <button onClick={() => { orderAgain(slipOrder); setSlipOrder(null); }}
                className="w-full border border-white/15 text-fg hover:bg-white/5 font-black py-3 rounded-xl transition uppercase tracking-widest text-xs">
                Order these again
              </button>
            )}
            <button onClick={() => downloadOrderSlip(slipOrder)} disabled={slipDownloading}
              className="w-full flex items-center justify-center gap-2 bg-brand hover:bg-brand-dark disabled:opacity-60 text-on-brand font-black py-3 rounded-xl transition uppercase tracking-widest text-xs">
              {slipDownloading ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
              {slipDownloading ? 'Preparing…' : 'Download Slip (PDF)'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── Main ordering UI ────────────────────────────────────────────────────────
  return (
    <div className="min-h-svh bg-page-bg flex flex-col text-fg">

      {/* QR Payment modal */}
      {showQr && portal.paymentQrImage && (
        <div
          className="fixed inset-0 z-[200] flex justify-center overflow-y-auto bg-black/80 p-4"
          onClick={closeQr}
        >
          <div
            className="bg-sidebar-bg border border-white/10 rounded-2xl p-5 flex flex-col items-center gap-4 max-w-xs w-full my-auto"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between w-full">
              <p className="font-bold text-fg text-sm">Scan to Pay</p>
              <button onClick={closeQr} className="text-fg/70 hover:text-fg transition">
                <X size={18} />
              </button>
            </div>
            <img
              src={portal.paymentQrImage}
              alt="Payment QR"
              className="w-full max-w-[220px] rounded-xl object-contain"
            />
            {showPrices && cartTotal > 0 && (
              <div className="w-full text-center">
                <p className="text-[10px] uppercase tracking-widest text-fg/70 font-bold">Amount</p>
                <p className="text-2xl font-black text-fg tabular-nums">{peso(cartTotal)}</p>
              </div>
            )}
            <p className="text-xs text-fg/70 text-center">
              Scan with GCash, Maya, or your banking app. Keep the confirmation
              number - you'll be asked for it next.
            </p>
            {/* Closing is what advances the flow: it's the moment the customer
                has paid and has a reference number in front of them. */}
            <button
              onClick={closeQr}
              className="w-full py-3 rounded-xl bg-brand text-on-brand text-xs font-black uppercase tracking-widest hover:bg-brand/90 transition"
            >
              I've Paid - Enter Reference
            </button>
          </div>
        </div>
      )}

      {/* Header - below `sm` the client name and actions collapse into a
          hamburger so the brand and the cart badge still fit on a 320px screen. */}
      <header className="sticky top-0 z-30 bg-sidebar-bg border-b border-white/5 px-3 sm:px-4 h-14 flex items-center justify-between gap-2 flex-shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {portal.businessLogo
            ? <img src={portal.businessLogo} alt="" className="w-7 h-7 rounded-lg object-cover shrink-0" />
            : <Package size={18} className="text-brand-text shrink-0" />}
          <span className="font-black text-fg text-xs sm:text-sm uppercase tracking-widest truncate" title={String((companyName) ?? '')}>{companyName}</span>
        </div>

        {/* Desktop / tablet actions */}
        <div className="hidden sm:flex items-center gap-3">
          {clientInfo && (
            <span className="text-fg/70 text-xs max-w-[12rem] truncate">
              {clientInfo.name || clientInfo.username}
            </span>
          )}
          <button
            onClick={() => { setQueueOpen(true); fetchMyOrders(); }}
            className="relative p-2 rounded-xl text-fg/65 hover:text-fg hover:bg-white/10 transition"
            aria-label="My orders"
            title="My orders"
          >
            <Package size={16} />
            {activeOrders.length > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-brand text-on-brand text-[10px] font-black flex items-center justify-center">
                {activeOrders.length}
              </span>
            )}
          </button>
          <button
            onClick={() => setSettingsOpen(true)}
            className="p-2 rounded-xl text-fg/65 hover:text-fg hover:bg-white/10 transition"
            aria-label="My settings"
            title="My settings"
          >
            <Settings size={16} />
          </button>
          <button
            onClick={handleLogout}
            className="p-2 rounded-xl text-fg/70 hover:text-fg hover:bg-white/10 transition"
            aria-label="Sign out"
          >
            <LogOut size={16} />
          </button>
        </div>

        {/* Mobile hamburger */}
        <button
          onClick={() => setMenuOpen(true)}
          className="sm:hidden relative p-2 -mr-1 rounded-xl text-fg/70 hover:text-fg hover:bg-white/10 transition"
          aria-label="Open menu"
          aria-expanded={menuOpen}
        >
          <Menu size={20} />
          {activeOrders.length > 0 && (
            <span className="absolute top-0.5 right-0.5 min-w-[15px] h-[15px] px-1 rounded-full bg-brand text-on-brand text-[10px] font-black flex items-center justify-center">
              {activeOrders.length}
            </span>
          )}
        </button>
      </header>

      {/* ── Mobile menu (hamburger) ───────────────────────────────────────────── */}
      {menuOpen && (
        <div className="fixed inset-0 z-50 sm:hidden flex justify-end" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="flex-1 bg-black/60 backdrop-blur-sm" onClick={() => setMenuOpen(false)} />
          <nav className="w-64 max-w-[80vw] h-full bg-sidebar-bg border-l border-white/10 flex flex-col overflow-y-auto">
            <div className="flex items-center justify-between px-4 h-14 border-b border-white/5">
              <div className="min-w-0">
                <p className="text-fg font-black text-xs uppercase tracking-widest truncate" title={String((clientInfo?.name || clientInfo?.username || 'Client') ?? '')}>{clientInfo?.name || clientInfo?.username || 'Client'}</p>
                {clientInfo?.clientCode && <p className="text-fg/65 text-[10px] font-mono truncate">{clientInfo.clientCode}</p>}
              </div>
              <button onClick={() => setMenuOpen(false)} className="p-2 -mr-2 rounded-xl text-fg/70 hover:text-fg hover:bg-white/10 transition" aria-label="Close menu">
                <X size={16} />
              </button>
            </div>
            <div className="p-3 space-y-2">
              <button
                onClick={() => { setMenuOpen(false); setQueueOpen(true); fetchMyOrders(); }}
                className="w-full flex items-center gap-3 px-3 py-3 rounded-xl text-sm font-bold text-fg/70 hover:text-fg hover:bg-white/5 transition"
              >
                <Package size={16} /> My orders
                {activeOrders.length > 0 && (
                  <span className="ml-auto min-w-[18px] h-[18px] px-1 rounded-full bg-brand text-on-brand text-[10px] font-black flex items-center justify-center">
                    {activeOrders.length}
                  </span>
                )}
              </button>
              <button
                onClick={() => { setMenuOpen(false); setCartOpen(true); }}
                className="w-full flex items-center gap-3 px-3 py-3 rounded-xl text-sm font-bold text-fg/70 hover:text-fg hover:bg-white/5 transition"
              >
                <ShoppingCart size={16} /> Your order
                {cartCount > 0 && (
                  <span className="ml-auto min-w-[18px] h-[18px] px-1 rounded-full bg-brand text-on-brand text-[10px] font-black flex items-center justify-center">
                    {cartCount}
                  </span>
                )}
              </button>
              {supportLink && (
                <a href={supportLink} target="_blank" rel="noopener noreferrer"
                  onClick={() => setMenuOpen(false)}
                  className="w-full flex items-center gap-3 px-3 py-3 rounded-xl text-sm font-bold text-fg/70 hover:text-fg hover:bg-white/5 transition">
                  <CreditCard size={16} /> {supportLabel}
                </a>
              )}
              <button
                onClick={() => { setMenuOpen(false); setSettingsOpen(true); }}
                className="w-full flex items-center gap-3 px-3 py-3 rounded-xl text-sm font-bold text-fg/70 hover:text-fg hover:bg-white/5 transition"
              >
                <Settings size={16} /> My settings
              </button>
            </div>
            <div className="mt-auto p-3 border-t border-white/5">
              <button
                onClick={() => { setMenuOpen(false); handleLogout(); }}
                className="w-full flex items-center gap-3 px-3 py-3 rounded-xl text-sm font-bold text-danger hover:bg-red-500/10 transition"
              >
                <LogOut size={16} /> Sign out
              </button>
            </div>
          </nav>
        </div>
      )}

      {/* ── Order status queue (sidebar drawer) ───────────────────────────────── */}
      {queueOpen && (
        <div className="fixed inset-0 z-50 flex" role="dialog" aria-modal="true" aria-label="My orders">
          <div className="flex-1 bg-black/60 backdrop-blur-sm" onClick={() => setQueueOpen(false)} />
          <aside className="w-full max-w-sm h-full bg-sidebar-bg border-l border-white/10 flex flex-col animate-slide-in-right">
            <div className="flex items-center justify-between px-4 h-14 border-b border-white/5 flex-shrink-0">
              <h2 className="font-black text-fg text-sm uppercase tracking-widest flex items-center gap-2">
                <Package size={16} className="text-brand-text" /> My Orders
              </h2>
              <button onClick={() => setQueueOpen(false)} className="p-2 rounded-xl text-fg/70 hover:text-fg hover:bg-white/10 transition" aria-label="Close">
                <X size={16} />
              </button>
            </div>
            {myDeposits?.balance > 0 && (
              <div className="mx-4 mt-3 rounded-xl border border-green-500/25 bg-green-500/10 px-3 py-3">
                <div className="flex justify-between items-baseline text-xs">
                  <span className="text-fg/75 font-bold">Deposit on file</span>
                  <span className="text-success font-black tabular-nums">{peso(myDeposits.balance)}</span>
                </div>
                <p className="text-[10px] text-fg/65 mt-1">Paid ahead of your orders. Our team applies it to your next invoice.</p>
              </div>
            )}
            {/* Filter chips - group the many granular statuses into what a client
                actually asks about: still moving, partial, cancelled, or done. */}
            <div className="flex gap-2 px-4 py-3 overflow-x-auto scrollbar-hide custom-scrollbar border-b border-white/5 flex-shrink-0">
              {FILTER_BUCKETS.map(b => (
                <button key={b.key} onClick={() => setOrderFilter(b.key)}
                  className={`px-3 py-2 rounded-full text-[11px] font-bold whitespace-nowrap transition flex-shrink-0
                    ${orderFilter === b.key ? 'bg-brand text-on-brand' : 'bg-white/5 text-fg/75 hover:text-fg'}`}>
                  {b.label}
                </button>
              ))}
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {/* Quotes waiting on the client come first: one of them needs an
                  answer, and an answer is worth more than scrolling history. */}
              {myQuotes.filter(q => ['Requested', 'Quoted'].includes(q.status)).map(q => (
                <div key={q._id} className="bg-white/5 border border-brand/30 rounded-2xl p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-black text-fg text-sm">{q.quoteNumber}</p>
                      <p className="text-[11px] text-fg/70">
                        {q.lines?.length || 0} item(s)
                        {q.validUntil ? ` \u00b7 valid to ${new Date(q.validUntil).toLocaleDateString('en-PH', { month: 'short', day: 'numeric' })}` : ''}
                      </p>
                    </div>
                    <span className={`text-[10px] font-black uppercase tracking-wider px-2 py-1 rounded shrink-0 ${
                      q.status === 'Quoted' ? 'text-brand-text bg-brand/10' : 'text-warning bg-amber-400/10'
                    }`}>
                      {q.status === 'Quoted' ? 'Priced' : 'With us'}
                    </span>
                  </div>

                  {q.status === 'Quoted' ? (
                    <>
                      <p className="text-lg font-black text-fg tabular-nums mt-2">
                        {'\u20b1'}{Number(q.quotedTotal || 0).toLocaleString('en-PH', { minimumFractionDigits: 2 })}
                      </p>
                      {q.quoteNotes && <p className="text-[11px] text-fg/75 mt-1 leading-relaxed">{q.quoteNotes}</p>}
                      <div className="flex gap-2 mt-3">
                        <button onClick={() => acceptQuote(q)}
                          className="flex-1 bg-brand hover:bg-brand-dark text-on-brand font-black py-3 rounded-xl text-[11px] uppercase tracking-widest transition">
                          Accept
                        </button>
                        <button onClick={() => declineQuote(q)}
                          className="px-4 border border-white/15 text-fg/75 hover:text-fg font-bold py-3 rounded-xl text-[11px] uppercase tracking-widest transition">
                          Decline
                        </button>
                      </div>
                    </>
                  ) : (
                    <p className="text-[11px] text-fg/70 mt-2 leading-relaxed">
                      We are pricing this. Nothing has been ordered or charged.
                    </p>
                  )}
                </div>
              ))}

              {myOrders.length === 0 ? (
                <div className="flex flex-col items-center py-16 text-center">
                  <Package size={36} className="text-fg/10 mb-3" />
                  <p className="text-fg/70 text-sm font-bold">No orders yet.</p>
                </div>
              ) : filteredOrders.length === 0 ? (
                <div className="flex flex-col items-center py-16 text-center">
                  <Package size={36} className="text-fg/10 mb-3" />
                  <p className="text-fg/70 text-sm font-bold">No orders in this filter.</p>
                </div>
              ) : filteredOrders.map(o => {
                const v = STATUS_VIEW(o.status, o);
                const items = o.items || [];
                const totalQty = items.reduce((s, i) => s + Number(i.quantity || 0), 0);
                const orderTotal = o.originalTotal ? o.total : items.reduce((s, i) => {
                  const unit = Number(i.price || 0) * (1 - lineDiscPct(i) / 100);
                  return s + unit * Number(i.quantity || 0);
                }, 0);
                // Lazada-style summary: name every item up to 2, then fold the
                // rest into "+N more" rather than listing a long receipt here -
                // the full breakdown is what "View slip" is for.
                const shown = items.slice(0, 2);
                const extra = items.length - shown.length;
                return (
                  <div key={o._id}
                    className="bg-page-bg border border-white/10 rounded-2xl overflow-hidden hover:border-brand/30 transition">
                    {/* Status strip - the first thing a Lazada-style card leads
                        with, so "where is my order" is answered before anything else. */}
                    <div className={`flex items-center justify-between gap-2 px-4 py-2 ${TONE_CLS[v.tone] || TONE_CLS.gray}`}>
                      <span className="text-[11px] font-black uppercase tracking-wider">{v.label}</span>
                      <span className="font-mono text-[10px] font-bold opacity-80 tracking-wide">{o.orderNumber}</span>
                    </div>

                    <div className="p-4 cursor-pointer" onClick={() => setSlipOrder(o)}>
                      {v.msg && <p className="text-fg/75 text-[11px] leading-snug mb-3">{v.msg}</p>}
                      {o.revision > 0 && (
                        <p className="text-info text-[11px] leading-snug mb-3 font-bold">Updated by our team{o.amendments?.length ? `: ${o.amendments[o.amendments.length - 1].reason}` : ''}</p>
                      )}

                      {/* Item summary */}
                      <div className="space-y-2">
                        {shown.map((it, i) => (
                          <div key={i} className="flex items-center justify-between gap-3 text-xs">
                            <span className="text-fg/70 truncate min-w-0">
                              {it.name} <span className="text-fg/65 font-mono">×{it.quantity}</span>
                            </span>
                            {showPrices && (
                              <span className="text-fg/75 font-mono shrink-0 tabular-nums">
                                {peso(Number(it.price || 0) * (1 - lineDiscPct(it) / 100) * Number(it.quantity || 0))}
                              </span>
                            )}
                          </div>
                        ))}
                        {extra > 0 && <p className="text-fg/65 text-[11px] italic">+{extra} more item{extra === 1 ? '' : 's'}</p>}
                      </div>

                      {/* Total + view slip, footer-style */}
                      <div className="flex items-center justify-between gap-3 mt-3 pt-3 border-t border-white/5">
                        <span className="text-fg/65 text-[10px]">
                          {totalQty} item{totalQty === 1 ? '' : 's'} · {new Date(o.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                        </span>
                        {showPrices ? (
                          <span className="text-fg font-black text-sm">{peso(orderTotal)}</span>
                        ) : (
                          <span className="text-fg/65 text-[10px] font-black uppercase tracking-wider inline-flex items-center gap-1"><FileText size={12} /> View slip</span>
                        )}
                      </div>
                    </div>

                    {/* Actions - Lazada-style outlined pills, right-aligned,
                        only the ones relevant to this order's current state. */}
                    {(v.needsProof || v.canConfirm || o.status === 'Pending') && (
                      <div className="flex items-center justify-end gap-2 px-4 pb-4 flex-wrap">
                        {v.needsProof && <SupportLink className="" />}
                        {v.canConfirm && (
                          o.clientReceived ? (
                            <p className="text-[11px] font-black inline-flex items-center gap-2 text-success"><CheckCircle size={14} /> Received - thank you!</p>
                          ) : (
                            <button onClick={e => { e.stopPropagation(); confirmReceived(o._id); }}
                              className="bg-emerald-500 hover:bg-emerald-400 transition rounded-full px-4 py-2 text-[11px] font-black text-fg uppercase tracking-wider">
                              I received my order
                            </button>
                          )
                        )}
                        {['Pending', 'Reserved'].includes(o.status) && unpaid(o) && (
                          <button onClick={e => { e.stopPropagation(); cancelOrder(o._id); }}
                            className="border border-red-500/30 text-danger hover:bg-red-500/10 transition rounded-full px-4 py-2 text-[11px] font-black uppercase tracking-wider">
                            Cancel order
                          </button>
                        )}
                        <button onClick={() => setSlipOrder(o)}
                          className="border border-white/10 text-fg/65 hover:text-fg hover:border-white/20 transition rounded-full px-4 py-2 text-[11px] font-black uppercase tracking-wider">
                          View slip
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>
        </div>
      )}

      {/* ── PO Slip popup ─────────────────────────────────────────────────────── */}
      {slipOrder && <OrderSlipModal />}

      {/* ── Product preview - tapping a card opens this (its photo, full size),
          rather than adding it to cart. "Add to Cart" here is the only way
          this modal itself adds an item. ──────────────────────────────────── */}
      {previewProduct && (() => {
        const p = previewProduct;
        const unavailable = maxOf(p) === 0;
        const discount = (p.effectiveDiscountPercent ?? p.discountPercent) || 0;
        const base = Number(p.basePrice || 0);
        const hasSale = p.activeSalePrice != null;
        const net = (hasSale ? Number(p.activeSalePrice) : base) * (1 - discount / 100);
        const srp = Number(p.srpPrice ?? base);
        const offPct = srp > 0 ? Math.round((1 - net / srp) * 100) : 0;
        return (
          <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/80 backdrop-blur-sm"
            onClick={() => setPreviewProduct(null)} role="dialog" aria-modal="true" aria-label={p.name}>
            <div className="bg-sidebar-bg border border-white/10 rounded-t-3xl sm:rounded-2xl w-full sm:max-w-sm max-h-[92vh] overflow-hidden flex flex-col"
              onClick={e => e.stopPropagation()}>
              <div className="relative w-full h-72 sm:h-80 shrink-0" style={{ background: 'color-mix(in srgb, currentColor 6%, transparent)' }}>
                {p.image
                  ? <ZoomableImage key={p.image} src={p.image} alt={p.name} />
                  : <div className="w-full h-full flex items-center justify-center"><Package size={56} className="opacity-20" /></div>}
                <button onClick={() => setPreviewProduct(null)} className="absolute top-3 right-3 w-8 h-8 rounded-full bg-black/50 hover:bg-black/70 flex items-center justify-center text-white z-10" aria-label="Close">
                  <X size={16} />
                </button>
              </div>
              <div className="p-5 overflow-y-auto custom-scrollbar">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="font-bold text-fg text-lg leading-snug whitespace-normal break-words">{p.name}</h3>
                  <span className={`shrink-0 text-[10px] font-black uppercase tracking-wider px-2 py-1 rounded-full border ${unavailable ? 'bg-white border-white text-black' : 'bg-emerald-400 border-emerald-400 text-white'}`}>
                    {unavailable ? 'Out of Stock' : maxOf(p) <= 10 ? `Only ${maxOf(p)} left` : 'In Stock'}
                  </span>
                </div>
                {p.description && <p className="text-fg/75 text-sm mt-2 leading-relaxed">{p.description}</p>}
                {showPrices && (
                  <div className="flex items-center gap-2 mt-3">
                    <p className={`font-black text-xl ${hasSale ? 'text-warning' : 'text-fg'}`}>{peso(net)}</p>
                    {srp - net > 0.004 && <p className="text-fg/65 text-sm whitespace-nowrap">SRP <span className="line-through">{peso(srp)}</span>{offPct > 0 && <span className="ml-1 font-bold text-success">-{offPct}% your price</span>}</p>}
                  </div>
                )}
                {!unavailable && (
                  <button
                    onClick={() => { addToCart(p); setPreviewProduct(null); }}
                    className="mt-4 w-full bg-brand hover:bg-brand-dark text-on-brand font-bold text-sm py-3 rounded-xl transition active:scale-[0.98] flex items-center justify-center gap-2"
                  >
                    <Plus size={16} strokeWidth={2.5} /> Add to Cart
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── Client account settings ───────────────────────────────────────────── */}
      {settingsOpen && (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/70 backdrop-blur-sm"
          onClick={() => setSettingsOpen(false)} role="dialog" aria-modal="true" aria-label="My settings">
          <div className="bg-sidebar-bg border border-white/10 rounded-t-3xl sm:rounded-2xl w-full sm:max-w-md max-h-[92vh] sm:max-h-[88vh] overflow-hidden flex flex-col"
            onClick={e => e.stopPropagation()}>

            <div className="flex items-center justify-between px-5 py-4 border-b border-white/10 flex-shrink-0">
              <h2 className="font-black text-fg text-sm uppercase tracking-widest flex items-center gap-2">
                <Settings size={16} className="text-brand-text" /> My settings
              </h2>
              <button onClick={() => setSettingsOpen(false)} className="p-2 -mr-2 rounded-xl text-fg/70 hover:text-fg hover:bg-white/10 transition" aria-label="Close">
                <X size={16} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-6">
              {settingsMsg && (
                <p className={`text-xs font-bold rounded-xl px-3 py-3 ${settingsMsg.tone === 'ok'
                  ? 'bg-emerald-500/10 border border-emerald-500/30 text-success'
                  : 'bg-red-500/10 border border-red-500/30 text-danger'}`}>
                  {settingsMsg.text}
                </p>
              )}

              {/* Account */}
              <section>
                <p className="text-[10px] font-black uppercase tracking-widest text-fg/70 mb-2 flex items-center gap-2">
                  <UserCircle size={12} /> Account
                </p>
                <div className="bg-page-bg border border-white/10 rounded-xl p-4 space-y-3">
                  <div className="flex justify-between items-start gap-3 text-xs">
                    <span className="text-fg/70 shrink-0">Business</span>
                    <span className="text-fg font-bold text-right min-w-0 break-words">{clientInfo?.name}</span>
                  </div>
                  {clientInfo?.clientCode && (
                    <div className="flex justify-between gap-3 text-xs">
                      <span className="text-fg/70">Client code</span>
                      <span className="text-fg font-mono">{clientInfo.clientCode}</span>
                    </div>
                  )}
                  {myDeposits?.balance > 0 && (
                    <div className="flex justify-between gap-3 text-xs">
                      <span className="text-fg/70">Deposit on file</span>
                      <span className="text-success font-bold tabular-nums">{peso(myDeposits.balance)}</span>
                    </div>
                  )}
                  <div>
                    <label htmlFor="cp-username" className="text-[10px] font-bold text-fg/70 uppercase tracking-widest block mb-2">Username</label>
                    <div className="flex gap-2">
                      <input id="cp-username" type="text" value={nameForm}
                        onChange={e => setNameForm(e.target.value)}
                        autoComplete="username" spellCheck="false"
                        className="flex-1 min-w-0 bg-white/5 border border-white/10 focus:border-brand text-fg px-3 py-3 rounded-xl outline-none transition text-sm" />
                      <button onClick={saveUsername}
                        disabled={nameBusy || !nameForm.trim() || nameForm.trim().toLowerCase() === (clientInfo?.username || '')}
                        className="shrink-0 bg-brand hover:bg-brand-dark disabled:opacity-40 text-on-brand font-black px-4 rounded-xl transition text-xs uppercase tracking-wider">
                        {nameBusy ? <Loader2 size={14} className="animate-spin" /> : 'Save'}
                      </button>
                    </div>
                    <p className="text-[10px] text-fg/65 mt-2">Letters, digits, dot, dash and underscore. This is what you sign in with.</p>
                  </div>
                </div>
              </section>

              {/* Password */}
              <section>
                <p className="text-[10px] font-black uppercase tracking-widest text-fg/70 mb-2 flex items-center gap-2">
                  <KeyRound size={12} /> Password
                </p>
                <div className="bg-page-bg border border-white/10 rounded-xl p-4 space-y-3">
                  {[
                    { key: 'current', label: 'Current password', auto: 'current-password' },
                    { key: 'next', label: 'New password', auto: 'new-password' },
                    { key: 'confirm', label: 'Confirm new password', auto: 'new-password' },
                  ].map(f => (
                    <div key={f.key}>
                      <label htmlFor={`cp-pw-${f.key}`} className="text-[10px] font-bold text-fg/70 uppercase tracking-widest block mb-2">{f.label}</label>
                      <div className="relative">
                        <input id={`cp-pw-${f.key}`} type={pwForm.show ? 'text' : 'password'}
                          value={pwForm[f.key]} autoComplete={f.auto}
                          onChange={e => setPwForm(p => ({ ...p, [f.key]: e.target.value }))}
                          className="w-full bg-white/5 border border-white/10 focus:border-brand text-fg px-3 py-3 pr-10 rounded-xl outline-none transition text-sm" />
                        {f.key === 'current' && (
                          <button type="button" onClick={() => setPwForm(p => ({ ...p, show: !p.show }))}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-fg/65 hover:text-fg/70 transition"
                            aria-label={pwForm.show ? 'Hide passwords' : 'Show passwords'}>
                            {pwForm.show ? <EyeOff size={16} /> : <Eye size={16} />}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                  <button onClick={savePassword}
                    disabled={pwBusy || !pwForm.current || pwForm.next.length < 8}
                    className="w-full mt-1 bg-brand hover:bg-brand-dark disabled:opacity-40 text-on-brand font-black py-3 rounded-xl transition text-xs uppercase tracking-wider flex items-center justify-center gap-2">
                    {pwBusy ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />}
                    Change password
                  </button>
                  <p className="text-[10px] text-fg/65">At least 8 characters, and different from your current one.</p>
                </div>
              </section>

              {/* Appearance - this client's own, not the shop's. Hidden while
                  there is only the one look. */}
              {CLIENT_THEMES.length > 1 && <section>
                <p className="text-[10px] font-black uppercase tracking-widest text-fg/70 mb-2 flex items-center gap-2">
                  <Palette size={12} /> Appearance
                </p>
                <div className="bg-page-bg border border-white/10 rounded-xl p-4">
                  <div className="grid grid-cols-2 gap-2">
                    {CLIENT_THEMES.map(t => (
                      <button key={t.value} onClick={() => chooseTheme(t.value)}
                        className={`px-3 py-3 rounded-xl text-xs font-bold uppercase tracking-wider border transition text-left ${
                          theme === t.value
                            ? 'bg-brand text-on-brand border-brand'
                            : 'bg-white/5 text-fg/65 border-white/10 hover:text-fg hover:bg-white/10'}`}>
                        {t.label}
                      </button>
                    ))}
                  </div>
                  <p className="text-[10px] text-fg/65 mt-3">
                    {CLIENT_THEMES.find(t => t.value === theme)?.hint} · saved to your account, so it follows you to any device.
                    Changing it here never affects anyone else.
                  </p>
                </div>
              </section>}
            </div>
          </div>
        </div>
      )}

      {/* Welcome + announcement (admin-editable copy) */}
      {(welcomeTitle || welcomeMessage) && (
        <div className="px-3 sm:px-4 pt-3">
          <div className="bg-sidebar-bg border border-white/10 rounded-2xl px-4 py-3">
            {welcomeTitle && (
              <p className="text-fg font-black text-sm">
                {welcomeTitle}
                {clientInfo && <span className="text-brand-text">, {clientInfo.name || clientInfo.username}</span>}
              </p>
            )}
            {welcomeMessage && (
              <p className="text-fg/75 text-xs mt-1 leading-snug">{welcomeMessage}</p>
            )}
          </div>
        </div>
      )}
      {portal.portalAnnouncement && announcementOpen && (
        <div className="px-3 sm:px-4 pt-3">
          <div className="flex items-start gap-3 bg-amber-500/10 border border-amber-500/30 text-warning rounded-2xl px-4 py-3">
            <Megaphone size={16} className="shrink-0 mt-1" />
            <p className="text-xs leading-snug flex-1">{portal.portalAnnouncement}</p>
            <button onClick={() => setAnnouncementOpen(false)} className="shrink-0 text-warning hover:text-amber-100 transition" aria-label="Dismiss announcement">
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* The tutorial - only while the order is still empty. */}
      {cart.length === 0 && !loadingProducts && visibleProducts.length > 0 && (
        <PortalGuide quoteOnly={quoteOnly} showPrices={showPrices} hasQr={!!portal.paymentQrImage} />
      )}

      {/* Search + category filter - sticky right under the header, so both
          stay reachable while scrolling the product grid instead of
          scrolling away with the welcome banner and announcement above them. */}
      <div className="sticky top-14 z-20 bg-page-bg flex-shrink-0">
        {/* Product search */}
        <div className="px-3 sm:px-4 pt-3 pb-1">
          <div className="relative">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-fg/65" />
            <input
              type="text"
              value={productSearch}
              onChange={e => setProductSearch(e.target.value)}
              placeholder="Search products by name or code…"
              className="w-full bg-white/5 border border-white/10 focus:border-brand rounded-xl pl-9 pr-9 py-3 text-sm text-fg placeholder-fg/70 outline-none transition"
            />
            {productSearch && (
              <button onClick={() => setProductSearch('')} aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-fg/70 hover:text-fg transition">
                <X size={16} />
              </button>
            )}
          </div>
        </div>

        {/* Category filter */}
        <div className="flex gap-2 px-3 sm:px-4 py-3 overflow-x-auto scrollbar-hide border-b border-white/5">
          {/* A category with nothing sellable in it (e.g. raw materials only - no
              SRP) never gets its own pill - there'd be nothing to show anyway. */}
          {['All', ...(products.some(p => p.isBulk) ? ['Bulk'] : []), ...categories.filter(c => products.some(p => p.category === c.name && !p.isArchived && (p.basePrice || 0) > 0)).map(c => c.name)].map(cat => (
            <button
              key={cat}
              onClick={() => setActiveCategory(cat)}
              className={`px-4 py-2 rounded-full text-xs font-bold whitespace-nowrap transition flex-shrink-0
                ${activeCategory === cat ? 'bg-brand text-on-brand' : 'bg-white/5 text-fg/75 hover:text-fg'}`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {/* Product grid - leaves room at the bottom for the cart FAB on mobile */}
      <div className="flex-1 p-3 sm:p-4 pb-28 overflow-y-auto">
        {loadingProducts ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 size={28} className="animate-spin text-brand-text" />
          </div>
        ) : visibleProducts.length === 0 ? (
          <div className="flex flex-col items-center py-20 text-center">
            <Package size={40} className="text-fg/10 mb-4" />
            <p className="text-fg/70 font-bold text-sm">
              {productSearch.trim() ? `No products match "${productSearch.trim()}".` : 'No products available.'}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 sm:gap-3">
            {visibleProducts.map(p => (
              <ProductCard key={p._id} product={p} onAdd={addToCart} onPreview={setPreviewProduct} showPrices={showPrices} />
            ))}
          </div>
        )}
      </div>

      {/* Cart FAB */}
      {cartCount > 0 && !cartOpen && (
        <div className="fixed bottom-5 sm:bottom-6 left-1/2 -translate-x-1/2 z-40 w-[calc(100%-1.5rem)] sm:w-auto max-w-sm">
          <button
            onClick={() => setCartOpen(true)}
            className="w-full flex items-center justify-center gap-3 bg-brand hover:bg-brand-dark text-on-brand font-black px-6 py-4 rounded-2xl shadow-2xl shadow-brand/40 transition active:scale-95"
          >
            <ShoppingCart size={18} />
            <span>{cartCount} item{cartCount !== 1 ? 's' : ''}</span>
            {showPrices && <span className="ml-auto tabular-nums">{peso(cartTotal)}</span>}
          </button>
        </div>
      )}

      {/* Cart drawer */}
      {cartOpen && (
        <div className="fixed inset-0 z-50 flex flex-col bg-page-bg">

          {/* Drawer header */}
          <div className="flex items-center gap-2 sm:gap-3 px-3 sm:px-4 h-14 bg-sidebar-bg border-b border-white/5 flex-shrink-0">
            <button
              onClick={() => setCartOpen(false)}
              className="p-2 rounded-xl text-fg/70 hover:text-fg hover:bg-white/10 transition"
              aria-label="Back"
            >
              <ChevronLeft size={18} />
            </button>
            <div className="flex-1 min-w-0">
              <h2 className="font-black text-fg text-sm uppercase tracking-widest">Your Order</h2>
              <p className="text-fg/70 text-xs truncate" title={String((clientInfo?.name || clientInfo?.username) ?? '')}>{clientInfo?.name || clientInfo?.username}</p>
            </div>
          </div>

          {/* Cart items */}
          <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-3">
            {cart.length === 0 && (
              <div className="flex flex-col items-center py-16 text-center">
                <ShoppingCart size={36} className="text-fg/10 mb-3" />
                <p className="text-fg/70 text-sm font-bold">Your order is empty.</p>
                <p className="text-fg/70 text-xs mt-1 max-w-xs leading-snug">
                  Go back and tap <span className="font-black text-brand-text">+</span> on a product to add it. It will appear here, where you choose how to pay and send it.
                </p>
                <button onClick={() => setCartOpen(false)}
                  className="mt-4 px-4 py-2 rounded-xl text-xs font-black uppercase tracking-wider bg-brand text-on-brand hover:bg-brand-dark transition">
                  Browse products
                </button>
              </div>
            )}
            {cart.map(item => {
              const lineMax = quoteOnly ? Infinity : maxOf(products.find(p => String(p._id) === item.productId) || { maxOrder: null });
              return (
              <div key={item.productId} className={`flex items-center gap-2 sm:gap-3 bg-sidebar-bg border rounded-xl px-3 sm:px-4 py-3 ${item.quantity === 0 ? 'border-danger/30 opacity-80' : 'border-white/5'}`}>
                <div className="flex-1 min-w-0">
                  {item.productCode && (
                    <p className="text-fg/65 text-[10px] font-mono uppercase tracking-widest truncate">{item.productCode}</p>
                  )}
                  <p className="font-bold text-fg text-sm leading-snug line-clamp-2 break-words" title={String((item.name) ?? '')}>{item.name}</p>
                  {showPrices
                    ? <p className="text-fg/75 text-[11px] tabular-nums">{peso(netPrice(item))} each</p>
                    : <p className="text-fg/65 text-[10px] italic">Price confirmed by our team</p>}
                  {lineMax === 0
                    ? <p className="text-danger text-[10px] font-bold">Out of stock - not ordered. Tap − to remove.</p>
                    : Number.isFinite(lineMax) && <p className="text-fg/65 text-[10px] tabular-nums">{lineMax} available</p>}
                </div>
                <div className="flex items-center gap-2 sm:gap-2 flex-shrink-0">
                  <button
                    onClick={() => changeQty(item.productId, -1)}
                    className="w-8 h-8 rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center transition"
                    aria-label={`Decrease ${item.name}`}
                  >
                    <Minus size={14} />
                  </button>
                  <QtyInput value={item.quantity} label={`Quantity of ${item.name}`} max={Number.isFinite(lineMax) && lineMax > 0 ? lineMax : undefined}
                    onChange={q => setCart(prev => prev.map(i => i.productId === item.productId ? { ...i, quantity: q } : i))} />
                  <button
                    onClick={() => changeQty(item.productId, 1)}
                    className="w-8 h-8 rounded-lg bg-brand/20 hover:bg-brand/30 text-brand-text flex items-center justify-center transition disabled:opacity-40"
                    disabled={item.quantity >= lineMax}
                    aria-label={`Increase ${item.name}`}
                  >
                    <Plus size={14} />
                  </button>
                </div>
                <p className="text-fg/75 font-black text-[11px] w-16 sm:w-20 text-right flex-shrink-0 tabular-nums">
                  {showPrices ? peso(netPrice(item) * item.quantity) : `×${item.quantity}`}
                </p>
              </div>
            );
            })}

            {/* Payment method (pre-set, can be changed) */}
            <div className="bg-sidebar-bg border border-white/10 rounded-xl p-4 space-y-3">
              <div className="flex items-center gap-2 text-xs font-bold text-fg/70 uppercase tracking-widest">
                <CreditCard size={14} />
                Payment Method
              </div>
              {/* Styled pill grid - groups come from the live COA-derived list
                  (see usePaymentMethods), so a sub-account added in the
                  Payment Routing screen (Admin → Accounts & Periods) shows up
                  here without a redeploy. 'Credit' is a portal-only
                  on-account concept, not a COA tender, so it's appended as a
                  fixed extra pill rather than pulled from that list. */}
              {[
                { label: 'In-Store', methods: [...(paymentGroups['In-Store'] || []), { name: 'Credit' }] },
                { label: 'E-Wallets', methods: paymentGroups['E-Wallets'] || [] },
              ].filter(group => group.methods.length > 0).map(group => (
                <div key={group.label}>
                  <p className="text-[10px] font-bold text-fg/65 uppercase tracking-widest mb-2">{group.label}</p>
                  <div className="flex flex-wrap gap-2">
                    {group.methods.map(m => (
                      <button
                        key={m.name}
                        onClick={() => setPaymentMethod(m.name)}
                        className={`px-3 py-2 rounded-lg text-xs font-bold border transition ${
                          paymentMethod === m.name
                            ? 'bg-brand text-on-brand border-brand'
                            : 'bg-white/5 text-fg/65 border-white/10 hover:border-white/30 hover:text-fg'
                        }`}
                      >
                        {METHOD_LABELS[m.name] || m.name}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              {/* Pay Now button - only shown when a QR image is uploaded */}
              {portal.paymentQrImage && (
                <button
                  onClick={() => setShowQr(true)}
                  className={`w-full mt-1 flex items-center justify-center gap-2 py-3 rounded-xl text-xs font-bold uppercase tracking-wider transition ${
                    qrScanned
                      ? 'bg-white/5 text-fg/75 border border-white/10 hover:bg-white/10'
                      : 'bg-brand text-on-brand hover:bg-brand/90'
                  }`}
                >
                  <QrCode size={14} />
                  {qrScanned ? 'Show QR again' : 'Pay Now - Scan QR'}
                </button>
              )}

              {/* Reference number. Appears once the QR has been scanned (or QR
                  is picked outright) and blocks the order until filled: a QR
                  payment lands in the wallet with nothing linking it to this
                  order except this number. */}
              {needsReference && (
                <div className="rounded-xl border border-brand/30 bg-brand/10 p-3 space-y-2">
                  <div className="flex items-center gap-2">
                    <p className="text-[10px] font-black uppercase tracking-widest text-brand-text">
                      {isCheckPayment ? 'Check Number' : 'Reference Number'}
                    </p>
                    <span className="text-[10px] font-black uppercase text-danger">Required</span>
                  </div>
                  <input
                    value={paymentReference}
                    onChange={e => setPaymentReference(e.target.value)}
                    placeholder={isCheckPayment ? 'e.g. 0012345' : 'e.g. 0012 3456 7890'}
                    inputMode="text"
                    autoComplete="off"
                    className="w-full bg-white/5 border border-white/10 focus:border-brand text-fg placeholder-fg/70 px-3 py-3 rounded-xl outline-none transition text-sm font-bold tabular-nums"
                  />
                  {isCheckPayment && (
                    <div>
                      <p className="text-[10px] font-black uppercase tracking-widest text-fg/70 mb-1">Check Date</p>
                      <input
                        type="date"
                        value={paymentCheckDate}
                        onChange={e => setPaymentCheckDate(e.target.value)}
                        className="w-full bg-white/5 border border-white/10 focus:border-brand text-fg px-3 py-3 rounded-xl outline-none transition text-sm font-bold"
                      />
                    </div>
                  )}
                  <p className="text-[10px] text-fg/70 leading-snug">
                    {isCheckPayment
                      ? 'The number printed on the check, and the date written on it if post-dated. We use these to track it until it clears.'
                      : 'The confirmation or transaction number your payment app showed after sending. We use it to match your payment to this order.'}
                  </p>
                </div>
              )}
              {clientInfo?.paymentMethod && clientInfo.paymentMethod !== paymentMethod && (
                <p className="text-xs text-fg/65">
                  Default: {PAYMENT_LABELS[clientInfo.paymentMethod] || clientInfo.paymentMethod}
                  {' '}
                  <button onClick={() => setPaymentMethod(clientInfo.paymentMethod)} className="text-brand-text underline">Reset</button>
                </p>
              )}
            </div>

            {/* Order notes */}
            {allowNotes && (
              <div className="bg-sidebar-bg border border-white/5 rounded-xl p-4">
                <p className="text-xs font-bold text-fg/70 uppercase tracking-widest mb-2">Order Notes (optional)</p>
                <textarea
                  value={orderNotes}
                  onChange={e => setOrderNotes(e.target.value)}
                  placeholder="Special instructions, delivery notes…"
                  rows={2}
                  className="w-full bg-white/5 border border-white/10 focus:border-brand text-fg placeholder-fg/70 px-3 py-2 rounded-xl outline-none transition text-sm resize-none"
                />
              </div>
            )}
          </div>

          {/* Drawer footer */}
          <div className="p-3 sm:p-4 bg-sidebar-bg border-t border-white/5 flex-shrink-0 space-y-2">
            {showPrices && cart.length > 0 && (
              <div className="flex items-baseline justify-between px-1">
                <span className="text-xs font-black uppercase tracking-widest text-fg/70">Estimated total</span>
                <span className="text-fg font-black text-lg tabular-nums">{peso(cartTotal)}</span>
              </div>
            )}
            <div className="bg-amber-500/10 border border-amber-500/30 text-warning rounded-xl px-3 py-3 text-[11px] leading-snug">
              <p className="font-black uppercase tracking-wider mb-1">Pricing &amp; Payment</p>
              <p className="opacity-90">
                {paymentInstructions
                  || 'Final total will be confirmed by our team. After placing the order, please contact us for payment.'}
              </p>
              <SupportLink label={supportLabel} className="mt-2" />
            </div>
            {quoteOnly ? (
              <>
                <button
                  onClick={handleRequestQuote}
                  disabled={requestingQuote || orderable(cart).length === 0}
                  className="w-full bg-brand hover:bg-brand-dark text-on-brand font-black py-4 rounded-xl transition shadow-lg shadow-brand/20 uppercase tracking-widest text-sm flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  {requestingQuote ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle size={16} />}
                  {requestingQuote ? 'Sending…' : 'Request a Quote'}
                </button>
                <p className="text-fg/70 text-[11px] text-center mt-2 leading-relaxed">
                  Nothing is ordered or charged. The prices above are indicative - we will price this
                  and send it back for you to accept.
                </p>
              </>
            ) : (
              <button
                onClick={handleSubmitOrder}
                disabled={submitting || orderable(cart).length === 0 || (needsReference && !paymentReference.trim())}
                className="w-full bg-brand hover:bg-brand-dark text-on-brand font-black py-4 rounded-xl transition shadow-lg shadow-brand/20 uppercase tracking-widest text-sm flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {submitting ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle size={16} />}
                {submitting
                  ? 'Placing Order…'
                  : (needsReference && !paymentReference.trim()) ? 'Enter Reference to Continue' : 'Place Order'}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
