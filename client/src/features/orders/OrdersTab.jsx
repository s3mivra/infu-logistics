import { PACK_UNIT } from '../../shared/packUnit.js';
import { formatDate, formatDateTime } from '../../shared/dates.js';
import { groupShipments, exportTransferSlip } from '../../shared/transferSlips';
import { LoyaltyDialog } from '../cafe/CafeExtras';
import { statusTone } from '../../shared/statusTone';
import SplitPayEditor, { newSplit, splitReady, splitPayload } from '../ledger/SplitPayEditor';
import { formatPeso } from '../../shared/money.js';
import { loadXlsx } from '../../shared/xlsx';
import { autoClosedRows, cannotMatch, BACKDATE_COLUMNS } from '../../shared/autoClosedExport.js';
import { afterRefund, keptQty } from '../../shared/afterRefund.js';
import React from 'react';
import PackCheck from './PackCheck';
import OrderHistory from './OrderHistory';
import { printPdf as printQrPdf } from '../products/ProductQrCodes';
import QtyInput from '../../shared/ui/QtyInput';
import { cartLineTotal, targetAboveNormal } from '../../shared/cartDiscount';
import { Menu, X, Lock, Unlock, QrCode, Package, Users, ShoppingCart, ChefHat, FileText, Plus, Edit, Trash2, CheckCircle, Check, Clock, ChevronRight, ChevronLeft, ChevronDown, ChevronUp, Printer, Gift, Smartphone, Truck, Search, Tag, Footprints, Utensils, ShoppingBag, Bike, Car, UserX, UserCheck, Flame } from 'lucide-react';
import * as ui from '../../shared/ui';
import ScanBox from '../../shared/ScanBox';
import PromisedStock from './PromisedStock';
import ChangePayment from './ChangePayment';
import ChangePrices from './ChangePrices';
import { socket as staffSocket } from '../../shared/staffSocket';
import { publishCart, displayState, queueState, getDisplayCode } from '../../shared/customerDisplay';
import { lookupBarcode, needsChoice, scannedLine, addScanned } from './barcodeCart';

// Icon-based replacement for a native <select> - browsers can't render custom
// icons inside native <option> popups, so this is a real dropdown (button +
// floating panel) instead.
// A line's cashier discount, as a percent or as the price to charge. "%"
// applies as it is typed, as it always has; "₱" is the unit price the customer
// pays for this item, applied on Enter or when the box is left (a price typed
// digit by digit would otherwise be sent as 1, 14, 140...). The server turns a
// price into the exact percent, so the line lands on that price to the centavo.
function LineDiscountInput({ unitPrice, percent, onPercent, onPrice }) {
  const [mode, setMode] = React.useState('percent');
  const [draft, setDraft] = React.useState('');
  const commitPrice = () => {
    const v = draft.trim();
    if (v === '') return;
    onPrice(v);
    setDraft('');
  };
  const box = 'bg-white/5 border border-white/10 rounded py-0.5 text-fg text-[10px] font-bold outline-none focus:border-brand/60 placeholder:text-fg/65 tabular-nums';
  return (
    <div className="flex items-center gap-1">
      <button type="button" onClick={() => setMode(m => (m === 'percent' ? 'price' : 'percent'))}
        title={mode === 'percent' ? 'Switch to typing the price to charge' : 'Switch to typing a percent off'}
        className="text-[10px] font-black px-1 py-0.5 rounded border border-white/10 text-fg/70 hover:text-fg hover:border-brand/50">
        {mode === 'percent' ? '%' : '₱'}
      </button>
      {mode === 'percent' ? (
        <div className="relative">
          <input type="number" min="0" max="100" step="1" placeholder="0" value={percent || ''}
            onChange={e => onPercent(e.target.value)} title="Percent off this line"
            className={`w-12 pl-1.5 pr-4 ${box}`} />
          <span className="absolute right-1 top-1/2 -translate-y-1/2 text-fg/65 text-[10px] font-bold pointer-events-none">%</span>
        </div>
      ) : (
        <input type="number" min="0" step="0.01" placeholder={unitPrice.toFixed(2)} value={draft}
          onChange={e => setDraft(e.target.value)} onBlur={commitPrice}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commitPrice(); } }}
          title="Price to charge for one of this item (press Enter)"
          className={`w-16 px-1.5 ${box}`} />
      )}
    </div>
  );
}

// A pending order rung up for one of our branches: send it as a hub stock
// transfer instead of selling it. Pick a hub branch (it needs approval and
// their acceptance, as Send Stock does) or type a new branch not in the hub
// yet (no one to accept it, so the stock leaves now). The order is cancelled,
// the shipment goes in the hub's transfer history, and its slip prints.
function SendAsTransfer({ order, apiFetch, fetchOrders, pdfDeps, onOpenChange, inventory = [], itemDisplay }) {
  // Whole products: show pieces where the item has a pack size, as the Hub does.
  const shown = (l) => {
    const inv = inventory.find(i => String(i.itemName || '').trim().toUpperCase() === String(l.itemName || '').trim().toUpperCase());
    const d = inv && itemDisplay ? itemDisplay(inv) : null;
    if (d?.isPacked && d.packBase > 0) return { qty: Math.round((l.qty / d.packBase) * 1000) / 1000, have: Math.floor((l.onHand / d.packBase) * 1000) / 1000, unit: PACK_UNIT };
    return { qty: l.qty, have: l.onHand, unit: l.unit };
  };
  const [open, setOpenRaw] = React.useState(false);
  // The card hides its payment buttons while this is open: it is not a sale.
  const setOpen = (v) => { setOpenRaw(v); onOpenChange?.(v); };
  const [partners, setPartners] = React.useState(null);
  const [to, setTo] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [atCost, setAtCost] = React.useState(null);
  React.useEffect(() => {
    if (!open || atCost) return;
    apiFetch(`/api/hub/transfers/from-order/${order._id}`, { method: 'POST', body: JSON.stringify({ preview: true }) }).then(r => r.json())
      .then(d => setAtCost(d.ok ? d : { error: d.error || 'Could not price this at cost.' }))
      .catch(() => setAtCost({ error: 'Network error.' }));
  }, [open, atCost, apiFetch, order._id]);
  React.useEffect(() => {
    if (!open || partners) return;
    apiFetch('/api/hub/info').then(r => r.json())
      .then(d => setPartners((d.links || []).filter(l => l.status === 'active')))
      .catch(() => setPartners([]));
  }, [open, partners, apiFetch]);
  const isNew = to === '__new__' || (partners && partners.length === 0);
  const send = async () => {
    const customer = String(order.customerName || '').trim();
    if (isNew && (!customer || customer === 'Guest')) return ui.alert('Put the branch on the order as its customer first - it is who the transfer goes to and is billed to.');
    const body = isNew ? { newBranch: true } : { partnerSlug: to };
    if (!isNew && !body.partnerSlug) return ui.alert('Pick the branch to send to.');
    const target = isNew ? customer : (partners.find(p => p.partnerSlug === to)?.partnerName || to);
    if (!(await ui.confirm(isNew
      ? `Send ${order.orderNumber} to ${target} as a stock transfer? It is a new branch, so the stock leaves now and the order is cancelled.`
      : `Send ${order.orderNumber} to ${target} as a stock transfer? It needs approval, then ${target} accepts it. The order is cancelled.`))) return;
    setBusy(true);
    try {
      const d = await (await apiFetch(`/api/hub/transfers/from-order/${order._id}`, { method: 'POST', body: JSON.stringify(body) })).json();
      if (!d.ok) return ui.alert(d.error || 'The stock transfer was not made.');
      ui.toast(d.message || `Stock transfer ${d.shipmentRef} made.`, { tone: 'success' });
      try { const sh = groupShipments(d.transfers || [])[0]; if (sh && pdfDeps?.loadPdfLibs) await exportTransferSlip(sh, pdfDeps); } catch { /* printing is optional */ }
      setOpen(false);
      fetchOrders?.();
    } finally { setBusy(false); }
  };
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="self-end text-[10px] font-black uppercase tracking-wider text-brand-text hover:underline">
        Send as stock transfer
      </button>
    );
  }
  const field = 'mt-1 w-full bg-page-bg border border-white/10 rounded-lg px-2 py-1.5 text-xs text-fg font-bold outline-none focus:border-brand/60 normal-case tracking-normal';
  return (
    <div className="flex flex-col gap-2 p-3 rounded-lg bg-brand/5 border border-brand/20">
      <label className="text-[10px] font-bold uppercase tracking-widest text-fg/70">
        Send to branch
        {partners === null ? <p className="mt-1 text-xs text-fg/60 normal-case tracking-normal font-normal">Loading branches…</p> : (
          <select value={isNew ? '__new__' : to} onChange={e => setTo(e.target.value)} className={field} aria-label="Branch to send to">
            <option value="">Pick a branch…</option>
            {partners.map(p => <option key={p.partnerSlug} value={p.partnerSlug}>{p.partnerName || p.partnerSlug} (hub)</option>)}
            <option value="__new__">This order's customer (not in the hub)</option>
          </select>
        )}
      </label>
      {atCost && (atCost.error ? <p className="text-xs text-danger">{atCost.error}</p> : (
        <div className="rounded-lg border border-white/10 overflow-hidden">
          <p className="px-2 py-1.5 text-[10px] font-black uppercase tracking-widest text-fg/70 bg-white/5">Goes out at cost, not the order's price</p>
          {atCost.lines.map(l => (
            <div key={l.itemName} className="flex justify-between gap-2 px-2 py-1 text-xs border-t border-white/5">
              <span className="text-fg/85">{(() => { const v = shown(l); return <>{v.qty} {v.unit} {l.itemName}{l.onHand < l.qty && <span className="text-danger"> (only {v.have} {v.unit} on hand)</span>}</>; })()}</span>
              <span className="font-mono tabular-nums text-fg/85">₱{l.value.toFixed(2)}</span>
            </div>
          ))}
          <div className="flex justify-between px-2 py-1.5 text-xs border-t border-white/10 font-black">
            <span>Transfer value (at cost)</span><span className="font-mono tabular-nums text-brand-text">₱{atCost.total.toFixed(2)}</span>
          </div>
          <p className="px-2 pb-1.5 text-[10px] text-fg/55">Order price was ₱{Number(atCost.orderTotal).toFixed(2)}.</p>
        </div>
      ))}
      {isNew && partners !== null && (
        <p className="text-xs text-fg/70">
          Goes to and is billed to <span className="font-black text-fg">{order.customerName || 'Guest'}</span>, the customer on this order. No approval from them is needed: the stock leaves when you send.
        </p>
      )}
      <div className="flex gap-2">
        <button type="button" onClick={send} disabled={busy || partners === null}
          className="flex-1 bg-brand text-on-brand py-2 rounded-lg font-black text-xs uppercase tracking-widest disabled:opacity-50">{busy ? 'Sending…' : 'Send & print slip'}</button>
        <button type="button" onClick={() => setOpen(false)} className="px-3 text-xs font-bold text-fg/70 underline">Cancel</button>
      </div>
    </div>
  );
}

function IconSelect({ value, onChange, options, className = '' }) {
  const [open, setOpen] = React.useState(false);
  const selected = options.find(o => o.value === value) || options[0];
  return (
    <div className={`relative ${className}`}>
      <button type="button" onClick={() => setOpen(o => !o)}
        className="w-full flex items-center gap-2 bg-page-bg border border-white/10 rounded-xl px-3 py-2 text-fg/80 font-bold text-sm outline-none focus:border-brand/60 transition min-w-0">
        {selected?.Icon && <selected.Icon size={16} className="text-brand-text shrink-0" />}
        <span className="flex-1 text-left truncate">{selected?.label}</span>
        <ChevronDown size={14} className={`text-fg/70 transition-transform shrink-0 ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute z-20 mt-1 w-full bg-surface border border-white/10 rounded-xl overflow-hidden shadow-xl py-1 max-h-64 overflow-y-auto">
            {options.map(o => (
              <button key={o.value} type="button"
                onClick={() => { onChange(o.value); setOpen(false); }}
                className={`w-full flex items-center gap-2 px-3 py-2 text-sm font-bold text-left transition ${o.value === value ? 'bg-brand text-on-brand' : 'text-fg/80 hover:bg-white/10'}`}>
                <o.Icon size={16} className={o.value === value ? 'text-fg' : 'text-fg/75'} />
                {o.label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

import { BUSINESS_TYPE, DEFAULT_DEPARTMENT, DEPARTMENTS, DELIVERY_METHODS, departmentOf } from '../../shared/businessType.js';
// Logistics dispatches to the storage/logistics team; food & bev sends to the kitchen.
const SEND_TARGET = DEFAULT_DEPARTMENT;

// ── OrdersTab - extracted from AdminDashboard.jsx ──
// All state and handlers come in via the `ctx` prop.
// Soft, tinted status pills - the colour still says the state at a glance
// without every card shouting in solid red or yellow.
// Shared colours (shared/statusTone.js): same meaning, same colour, on every screen.
const ORDER_STATUS_TONE = new Proxy({}, { get: (_, k) => statusTone(k) });

export default function OrdersTab({ ctx }) {
  // Orders whose "Send as stock transfer" form is open: no payment buttons.
  const [xferOpen, setXferOpen] = React.useState({});
  // An order sent as a stock transfer prints as that transfer: its slip.
  const printTransferOf = async (order) => {
    try {
      const d = await (await ctx.apiFetch('/api/hub/transfers')).json();
      const sh = groupShipments((d.transfers || []).filter(t => t.shipmentRef === order.transferRef))[0];
      if (!sh) { ui.alert(`Stock transfer ${order.transferRef} was not found.`); return; }
      await exportTransferSlip(sh, { loadPdfLibs: ctx.loadPdfLibs, addLogoToPDF: ctx.addLogoToPDF, bizName: ctx.BIZ_NAME });
    } catch { ui.alert('Could not print the transfer slip.'); }
  };
  const [loyaltyOpen, setLoyaltyOpen] = React.useState(false);
  // Destructure everything from ctx
  // What this tab reads from ctx - only the names it uses. Add one here when
  // the tab needs it (scripts_temp/fix_tab_destructures.cjs would re-add all ~300).
  const {
    BIZ_NAME, COMP_REASON_LABELS, 
    POS_PER_PAGE, 
    activeAdmin, 
    apiFetch,
    applyComplimentary, applyDiscount, applyItemDiscount, 
    cashTendered,
    categories, collapsedOrders, compOverride,
    compReasonNotes, compReasonTypes, compSelections, confirmPosItem, 
    departmentFilter, discountInputs, discounts,
    displayOrders, 
    fetchOrders, 
    handleVoidOrder, 
    isPosOpen, isStatusMenuOpen, isSuperAdmin, canVoidRefund, canVoid, 
    openProductModal, orderFilter, orders, cancelledRange, setCancelledRange,
    paymentSelections, peso,
    posActiveAddOns, posActiveSize, posItemQty, setPosItemQty,
    posCart, posCategory, posCustomerName,
    posClientId, setPosClientId, posPriceTier = '', setPosPriceTier, priceTiers = [], posSalesperson, setPosSalesperson, salesStaff = [], posBuyerDiscounts, clientAccounts, coaAccounts,
    posReserveOnly, setPosReserveOnly, posReservedFor, setPosReservedFor, posDeposit, setPosDeposit, posDepositMethod, setPosDepositMethod,
    posCustomerPhone, posDeliveryAddress, posDeliveryFee, posDeliveryFeeNum, posDiscountAmt,
    posItemDiscountAmt, posGrandTotal, posSubmitting, posPage, 
    posScheduledTime, posSearch, posSelectedProduct, posSubtotal, posTable, saleThresholds,
    posBranch, setPosBranch, stockLocations,
    printOrderSlip, printBillingStatement, printDeliveryReceipt, products,
    removeAddOnFromOrder, removeComplimentary, 
    scpwdOpen, 
    setCashTendered, setCollapsedOrders, 
    setCompReasonNotes, setCompReasonTypes, setCompSelections, setDepartmentFilter,
    setDiscountInputs, 
    setIsPosOpen, setIsStatusMenuOpen, 
    setOrderFilter, setOrderSearch, orderSearch, setOrdersPage, setPaymentSelections, 
    posNotes, setPosNotes, posGuestCount, setPosGuestCount, posBarCups, setPosBarCups,
    modifierGroups, printKitchenTicket,
    paymentRefs, setPaymentRefs, paymentCheckDates, setPaymentCheckDates,
    scPwdEntry, setScPwdEntry, saveScPwdId,
    paymentMethodGroups, setPayQrOpen,
    setRefundModal, openPartial, dropRemaining,
    combos, addComboToPosCart,
    parkedOrders, fetchParked, parkCurrentOrder, resumeParked,
    setPosActiveAddOns, setPosActiveSize, setPosCart, 
    setPosCategory, setPosCustomerName, setPosCustomerPhone, setPosDeliveryAddress,
    setPosDeliveryFee, setPosPage, 
    setPosScheduledTime, setPosSearch, setPosSelectedProduct, setPosTable, 
    setScpwdOpen,
    submitManualOrder, 
    updateItemStatus, startPrepAll, updateStatus, updatingOrders,
    users, 
    systemSettings = {},
    can,
  } = ctx;
  // Type to search on the till: a letter typed with nothing selected goes to
  // the menu search. Letters only - a barcode scanner types digits and must
  // keep reaching its own box.
  const posSearchRef = React.useRef(null);
  React.useEffect(() => {
    if (!isPosOpen) return undefined;
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1 || !/[a-z]/i.test(e.key)) return;
      const t = document.activeElement;
      if (t && t !== document.body && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.querySelector('[role="dialog"]')) return;
      posSearchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isPosOpen]);

  // Mirror the cart to the customer-facing display (/display).
  React.useEffect(() => {
    publishCart(displayState({
      cart: posCart, subtotal: posSubtotal, total: posGrandTotal, business: BIZ_NAME,
      discount: Number(posDiscountAmt || 0) + Number(posItemDiscountAmt || 0),
    }), staffSocket);
  }, [posCart, posSubtotal, posGrandTotal, posDiscountAmt, posItemDiscountAmt, BIZ_NAME]);
  // And the open orders to the Now Serving board (/display?view=queue), on
  // every change and every 10 seconds, so a board opened later fills in.
  const queueJson = React.useMemo(() => JSON.stringify(queueState(orders || [], BIZ_NAME)), [orders, BIZ_NAME]);
  React.useEffect(() => {
    if (BUSINESS_TYPE === 'log') return undefined;
    const send = () => publishCart({ ...JSON.parse(queueJson), at: Date.now() }, staffSocket);
    send();
    const t = setInterval(send, 10000);
    return () => clearInterval(t);
  }, [queueJson]);
  // view: 'cart' (what the customer is ordering) or 'queue' (Now Serving).
  const openCustomerDisplay = (view = 'cart') => {
    const code = getDisplayCode();
    const q = view === 'queue' ? '?view=queue' : '';
    window.open(`/display${q}`, view === 'queue' ? 'semivra-queue-display' : 'semivra-customer-display', 'popup');
    const sep = q ? '&' : '?';
    ui.alert(`${view === 'queue' ? 'Now Serving board' : 'Customer display'} opened. On another device, open ${window.location.origin}/display${q}${sep}code=${code}`);
  };

  // A barcode scan rings the item straight up. Several products sharing the
  // code, or one that needs a size/required option, opens the usual picker so
  // a person chooses - a scan never guesses a variant.
  const onBarcodeScan = async (code) => {
    const r = await lookupBarcode(apiFetch, code);
    if (r.kind === 'missing') return { ok: false, text: `No product with barcode ${code}.` };
    if (r.kind === 'error') return { ok: false, text: r.text };
    if (r.kind === 'ambiguous') {
      setPosSearch(code); setPosPage(1);
      setPosSelectedProduct(r.product);
      return { ok: false, text: `${r.n} products share ${code} - check it is the right one.` };
    }
    const p = r.product;
    if (needsChoice(p, modifierGroups)) {
      setPosSelectedProduct(p);
      return { ok: true, text: `${p.name} - choose an option.` };
    }
    const department = categories.find(c => c.name === p.category)?.department || DEFAULT_DEPARTMENT;
    setPosCart(prev => addScanned(prev, scannedLine(p, { department, discountPercent: posBuyerDiscounts?.[p._id] || 0 })));
    return { ok: true, text: `Added ${p.name}.` };
  };

  // The POS VAT row follows the business's registration in Settings. A non-VAT
  // business has no VAT line to show at all - printing "VAT (0%)" on screen just
  // invites someone to try switching it on here, which is not where that lives.
  const vatOn = systemSettings.vatEnabled === true;

  // UI-only hint for the walk-in picker below - not persisted; the real
  // guest-vs-regular classification comes from whether a customer name is entered.
  const [walkInMode, setWalkInMode] = React.useState('guest');
  // Something the shop offers that is not on the menu: typed in at the till.
  const [openItem, setOpenItem] = React.useState(null);   // { name, price, qty, department }
  const departments = [...new Set((categories || []).map(c => c.department).filter(Boolean))];
  const addOpenItem = (e) => {
    e.preventDefault();
    const name = openItem.name.trim(), price = Number(openItem.price), qty = Math.max(1, parseInt(openItem.qty, 10) || 1);
    if (!name) return ui.alert('Type what it is.');
    if (!(price >= 0) || openItem.price === '') return ui.alert('Type its price.');
    setPosCart([...posCart, {
      name, price, listPrice: price, quantity: qty, selectedAddOns: [], discountPercent: 0, isOpenItem: true,
      department: openItem.department || departments[0] || DEFAULT_DEPARTMENT,
    }]);
    setOpenItem(null);
  };
  // The same, on a pending order's card: { [orderId]: { name, price, qty, department } }.
  const [cardOpenItem, setCardOpenItem] = React.useState({});
  const setCardItem = (id, patch) => setCardOpenItem(prev => ({ ...prev, [id]: patch === null ? null : { ...prev[id], ...patch } }));
  const addOpenItemToOrder = async (e, order) => {
    e.preventDefault();
    const it = cardOpenItem[order._id];
    const name = (it?.name || '').trim(), qty = Math.max(1, parseInt(it?.qty, 10) || 1);
    if (!name) return ui.alert('Type what it is.');
    if (it.price === '' || !(Number(it.price) >= 0)) return ui.alert('Type its price.');
    try {
      const res = await apiFetch(`/api/orders/${order._id}`, {
        method: 'PUT',
        body: JSON.stringify({ addOpenItem: { name, price: Number(it.price), quantity: qty, department: it.department || departments[0] || DEFAULT_DEPARTMENT } }),
      });
      const data = await res.json();
      if (!data.success) return ui.alert(data.error || 'The item could not be added.');
      setCardItem(order._id, null);
      fetchOrders();
    } catch (err) { console.error(err); ui.alert('The item could not be added.'); }
  };
  // A split payment being typed on an open order: { [orderId]: parts }.
  const [splitParts, setSplitParts] = React.useState({});
  const [promisedOpen, setPromisedOpen] = React.useState(false);
  const [priceChange, setPriceChange] = React.useState(null);   // the completed sale being re-priced
  const [payChange, setPayChange] = React.useState(null);   // the completed sale whose payment is being corrected
  const [noteOpen, setNoteOpen] = React.useState(false);
  // Payment-QR display (set in Settings > Branding). The overlay itself lives
  // at dashboard level so it can be opened from anywhere payment is settled -
  // the order card here, and the partial-fulfil modal, which is mounted
  // outside this component and could not otherwise reach it.
  const payQrImage = systemSettings.paymentQrImage || '';
  // "Mark Complimentary" is an edge case, not something every cashier touches
  // on every order - collapsed by default so the card reads as a normal
  // payment panel, and only expands into a form when someone actually needs it.
  const [compFormOpen, setCompFormOpen] = React.useState({});
  // Discounts are the exception, not the rule: most orders are rung up at full
  // price, and the promo picker plus the SC/PWD list were taking about a third
  // of every card to sit unused. Collapsed by default, and opened for you when
  // the order already carries one so an applied discount is never hidden.
  const [discountsOpen, setDiscountsOpen] = React.useState({});
  // The "₱ total" box of each order's discount row (a price instead of a percent).
  const [totalInputs, setTotalInputs] = React.useState({});

  // Amend: correct an open order's quantities before it is completed. Once it
  // is Completed it is an invoice, and only a refund may change it.
  const [historyFor, setHistoryFor] = React.useState(null);   // the order whose history popup is open
  const [amendModal, setAmendModal] = React.useState(null); // { order, qty: [], reason, busy, error }
  const canAmend = (order) => (isSuperAdmin || can?.('orders.manage'))
    && !order.isParked
    && !['Completed', 'Cancelled', 'Voided', 'Refunded', 'Partially Fulfilled'].includes(order.status)
    && !(order.items || []).some(i => (i.fulfilledQty || 0) > 0)
    && !((order.payments || []).length > 0);
  // Deleting an order rung up by mistake. Until an order is completed nothing
  // from it is on the books and no stock has left, so "delete" cancels it: off
  // the queue and the kitchen screen, kept in the audit log with who did it.
  // A completed order is an issued receipt and a posted sale - it cannot be
  // made to disappear, only voided, which reverses the books and the stock.
  //
  // Who may: an UNPAID ticket, anyone at the till - it is a typo. A PAID one is
  // a sale, and cancelling it takes it out of the drawer's expected cash, so it
  // takes someone allowed to void orders, or a manager's PIN for that order.
  // The server enforces the same rule (lib/approval.js); this only asks first.
  const OPEN_STATUSES = ['Pending', 'Preparing', 'Ready', 'Parked', 'Out for Delivery', 'Awaiting Pickup'];
  const isPaid = (order) => (Number(order.amountTendered) || 0) > 0 || (order.payments || []).length > 0
    || !['Pending', 'Parked', 'Reserved'].includes(order.status);
  const mayDeletePaid = isSuperAdmin || !!can?.('orders.delete');
  // A past or backdated sale is the superadmin's to void or refund (the server refuses
  // anyone else); the open day's follow the permission.
  const mayUndo = (order) => isSuperAdmin || !(order.isBackdated || order.isArchived);
  const mayVoid = (order) => !!canVoid && mayUndo(order);
  const canDelete = (order) => order.status === 'Completed'
    ? mayVoid(order)
    : OPEN_STATUSES.includes(order.status) || order.isParked;
  const [pinAsk, setPinAsk] = React.useState(null);   // { order, pin, busy, error }

  // Delivering now, collecting later (logistics). The order goes out on
  // "Credit": the sale is booked to Accounts Receivable, the drawer does not
  // expect the money, and it is settled later in Reports → Receivables - the same
  // path a bank transfer waiting to clear already takes. Someone has to owe it,
  // so it needs a customer name; with a client account the credit limit applies.
  const isUnpaidOnAccount = (order) => BUSINESS_TYPE === 'log' && order.paymentMethod === 'Credit'
    && !order.arSettled && !['Pending', 'Reserved', 'Parked', 'Cancelled', 'Voided'].includes(order.status);
  const sendUnpaid = async (order, total) => {
    const who = String(order.customerName || '').trim();
    if (!who || /^(walk-?in|guest)$/i.test(who)) {
      ui.alert("Who owes this? Put the customer's name (or their client account) on the order first, so the balance can be collected later.");
      return;
    }
    const ok = await ui.confirm({
      title: `Send ${order.orderNumber} without payment?`,
      message: `${peso(total)} is recorded as owed by ${who}. Nothing is expected in the cash drawer for it.`,
      detail: 'When they pay, tell the owner - it is recorded in Reports → Receivables, and the tag comes off.',
      confirmLabel: 'Send - not paid yet',
    });
    if (!ok) return;
    updateStatus(order._id, 'Preparing', { paymentMethod: 'Credit' });
  };
  const deleteOrder = async (order) => {
    if (order.status === 'Completed') { handleVoidOrder(order._id, order); return; }
    const paid = isPaid(order);
    const ok = await ui.confirm({
      title: `Delete ${order.orderNumber}?`,
      message: paid
        ? `This order was already paid (${peso(order.total || 0)}, ${order.paymentMethod || 'paid'}). Give that back to the customer - the cash drawer stops expecting it once the order is deleted.`
        : 'For an order entered by mistake. It leaves the queue and the kitchen screen, and nothing is booked.',
      detail: paid && !mayDeletePaid
        ? 'Because it was paid, a manager needs to approve this with their PIN next.'
        : 'It is kept in the audit log as cancelled, with your name, so it can always be traced.',
      confirmLabel: paid && !mayDeletePaid ? 'Continue' : 'Delete order',
      tone: 'danger',
    });
    if (!ok) return;
    if (paid && !mayDeletePaid) { setPinAsk({ order, pin: '', busy: false, error: '' }); return; }
    updateStatus(order._id, 'Cancelled');
  };
  // The manager types their PIN on this screen; the cashier stays signed in.
  // The approval that comes back is good for this one order, for two minutes.
  const submitPin = async (e) => {
    e?.preventDefault?.();
    const { order, pin } = pinAsk;
    setPinAsk(a => ({ ...a, busy: true, error: '' }));
    try {
      const r = await apiFetch('/api/users/authorize', { method: 'POST', body: JSON.stringify({ pin, permission: 'orders.delete', target: order._id }) });
      const d = await r.json();
      if (!d.success || !d.approval) { setPinAsk(a => ({ ...a, busy: false, pin: '', error: d.error || 'That PIN was not accepted.' })); return; }
      setPinAsk(null);
      await updateStatus(order._id, 'Cancelled', { approval: d.approval });
      ui.alert(`${order.orderNumber} deleted - approved by ${d.approver?.name}.`, { tone: 'success' });
    } catch {
      setPinAsk(a => ({ ...a, busy: false, error: 'No connection to the server.' }));
    }
  };
  // Holding an open order's stock keeps it off everyone else's orders until
  // this one completes - the promise a client has usually paid a deposit on.
  // The orders the midnight close cancelled, as the sheet Backdated Sales imports.
  const exportAutoClosed = async () => {
    try {
      const d = await (await apiFetch(`/api/orders/auto-closed?start=${cancelledRange.start}&end=${cancelledRange.end}`)).json();
      if (!d.success) return ui.alert(d.error || 'Could not export.');
      const backNote = (d.alreadyBack ? ` ${d.alreadyBack} already brought back were left out.` : '')
        + ((d.enteredAgain || []).length ? `\n\nThese look entered again (same customer and amount, up to 3 days later), so they will start as "Don't import": ${d.enteredAgain.map(x => `${x.orderNumber} as ${x.as}`).join(', ')}.` : '');
      const off = new Set(cannotMatch(d.orders)); const good = d.orders.filter(o => !off.has(o));
      const offNote = off.size ? `\n\nLeft out, to enter by hand (no items, or a total above them): ${[...off].map(o => o.orderNumber).join(', ')}` : '';
      if (!good.length) return ui.alert(`No auto-closed orders to export in this range.${backNote}${offNote}`);
      const XLSX = await loadXlsx(); const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet([BACKDATE_COLUMNS, ...autoClosedRows(good)]);
      ws['!cols'] = BACKDATE_COLUMNS.map(h => ({ wch: Math.max(14, h.length + 2) }));
      XLSX.utils.book_append_sheet(wb, ws, 'Backdated Sales');
      XLSX.writeFile(wb, `Auto-closed-orders_${cancelledRange.start}_to_${cancelledRange.end}.xlsx`);
      ui.alert(`${good.length} order(s), ${formatPeso(good.reduce((s, o) => s + (Number(o.total) || 0), 0))}, exported.${backNote}\n\nDelete the rows of any that really were cancelled, check how each was paid, then import it in Reports > Backdated Sales > Import Excel with "Reduce current inventory" on.${offNote}`);
    } catch { ui.alert('Could not export.'); }
  };
  const holdStock = async (order) => {
    if (!(await ui.confirm(`Hold this order's stock for ${order.customerName || 'this client'}? Nobody else's order can take it until this one completes.`))) return;
    try {
      const res = await apiFetch('/api/reservations', { method: 'POST', body: JSON.stringify({ orderId: order._id }) });
      const d = await res.json();
      if (!d.success) return ui.alert(d.error || 'Could not hold that stock.');
      ui.alert(`${d.reservation.reservationNumber} holds this order's stock until ${formatDate(d.reservation.expiresAt)}. Completing the order releases it.`);
      fetchOrders();
    } catch { ui.alert('Network error.'); }
  };

  // ── Cafe: bar cups ─────────────────────────────────────────────────────────
  // A dine-in order served in the shop's own cups takes no take-out cup, lid or
  // straw from stock when it is completed. It can be switched on the order
  // itself any time before that (a QR table order has no till to set it), and
  // a completed one can still be made take-out if the customer leaves with it.
  const NOT_DINE_IN = ['Takeout', 'Grab Delivery', 'Foodpanda', 'Manual Delivery', 'Pickup', 'Lalamove', 'Backdated'];
  const isDineInOrder = (order) => !NOT_DINE_IN.includes(order.table);
  const barCupLines = (order) => (order.items || []).map((it, index) => ({ index, name: it.name, left: Number(it.barCupQty) || 0 })).filter(l => l.left > 0);
  const setOrderBarCups = async (order, on) => {
    try {
      const res = await apiFetch(`/api/orders/${order._id}`, { method: 'PUT', body: JSON.stringify({ useBarCups: on }) });
      const d = await res.json();
      if (!d.success) return ui.alert(d.error || 'Could not change that.');
      fetchOrders();
    } catch { ui.alert('Network error.'); }
  };
  const [takeOut, setTakeOut] = React.useState(null);   // { orderId, qty: { [index]: n }, busy }
  // Nothing in the bar's cups to take from stock (already in take-out cups, or
  // no take-out cup set up for the drink): the customer leaving with it is just
  // recorded on the order.
  const markTakenOut = async (order) => {
    if (!(await ui.confirm({ title: 'Mark as taken out?', message: order.useBarCups
      ? 'These drinks have no take-out cup set up in Menu Setup, so nothing will be taken from stock. Set one up there if it should be.'
      : 'They were served in take-out cups already, so nothing more is taken from stock.', confirmLabel: 'Taken out' }))) return;
    try {
      const d = await (await apiFetch(`/api/orders/${order._id}/take-out`, { method: 'POST', body: JSON.stringify({}) })).json();
      if (!d.success) return ui.alert(d.error || 'Could not mark it.');
      ui.toast(d.note || 'Marked as taken out.', { tone: 'success' });
      fetchOrders();
    } catch { ui.alert('Network error - nothing was changed.'); }
  };
  const submitTakeOut = async (order) => {
    const lines = barCupLines(order)
      .map(l => ({ index: l.index, qty: Math.min(l.left, Math.max(0, Number(takeOut?.qty?.[l.index] ?? l.left))) }))
      .filter(l => l.qty > 0);
    if (!lines.length) return ui.alert('Tick the drinks that are being taken out.');
    setTakeOut(t => ({ ...t, busy: true }));
    try {
      const res = await apiFetch(`/api/orders/${order._id}/take-out`, { method: 'POST', body: JSON.stringify({ lines }) });
      const d = await res.json();
      if (!d.success) { setTakeOut(t => ({ ...t, busy: false })); return ui.alert(d.error || 'Could not make it take-out.'); }
      setTakeOut(null);
      ui.toast(`Take-out cups taken from stock for ${d.made.reduce((n, m) => n + m.qty, 0)} drink(s).`, { tone: 'success' });
      fetchOrders();
    } catch { setTakeOut(t => ({ ...t, busy: false })); ui.alert('Network error - nothing was changed.'); }
  };

  // priceMode / price per line: '₱' a new unit price, '%' a percent off; '' = unchanged.
  const openAmend = (order) => setAmendModal({ order, qty: (order.items || []).map(i => String(i.quantity)), priceMode: (order.items || []).map(() => 'price'), price: (order.items || []).map(() => ''), printName: (order.items || []).map(i => i.printName || ''), adds: [], search: '', reason: '', busy: false, error: '' });
  const unitNow = (it) => Number(it.price || 0) * (1 - Math.max(Number(it.productDiscountPercent) || 0, Number(it.discountPercent) || 0) / 100);
  // Products that can be added in place: sellable, and not needing a size or
  // option picked (those go through a new order - the server enforces the same).
  const [packOrder, setPackOrder] = React.useState(null);
  const amendableProducts = React.useMemo(() => (products || []).filter(p =>
    p.isAvailable !== false && !p.isArchived && (p.basePrice || 0) > 0 && !(p.modifierGroups || []).length
  ), [products]);
  const submitAmend = async () => {
    const m = amendModal;
    const changes = m.order.items
      .map((it, index) => {
        const c = { index };
        if (Number(m.qty[index]) !== Number(it.quantity)) c.quantity = Number(m.qty[index]);
        const pv = String(m.price?.[index] ?? '').trim();
        if (pv !== '') {
          if (m.priceMode?.[index] === 'pct') c.discountPercent = Number(pv);
          else c.price = Number(pv);
        }
        const pn = String(m.printName?.[index] ?? '').trim();
        if (pn !== (it.printName || '')) c.printName = pn;
        return c;
      })
      .filter(c => c.quantity !== undefined || c.price !== undefined || c.discountPercent !== undefined || c.printName !== undefined);
    const adds = m.adds.filter(a => Number(a.quantity) > 0).map(a => ({ productId: a.productId, quantity: Number(a.quantity) }));
    if (!changes.length && !adds.length) return setAmendModal({ ...m, error: 'Change a quantity, price or print name, or add a product.' });
    if (!m.reason.trim()) return setAmendModal({ ...m, error: 'Say why the order is changing.' });
    setAmendModal({ ...m, busy: true, error: '' });
    try {
      const res = await apiFetch(`/api/orders/${m.order._id}/amend`, { method: 'POST', body: JSON.stringify({ changes, adds, reason: m.reason.trim() }) });
      const d = await res.json();
      if (!d.success) return setAmendModal({ ...m, busy: false, error: d.error || 'Could not amend the order.' });
      setAmendModal(null);
      fetchOrders();
      ui.alert(`${d.order.orderNumber} amended (Rev ${d.order.revision}). New total ₱${Number(d.order.total).toFixed(2)}.${d.shortBy ? ` Cash tendered is now short by ₱${d.shortBy.toFixed(2)}.` : ''}`);
    } catch {
      setAmendModal({ ...m, busy: false, error: 'Network error - nothing was changed.' });
    }
  };
  // Promo rules (spend-over, day-of-week, date range, client segment) are
  // evaluated server-side per pending order. The best match is SUGGESTED in
  // the Promo control, never applied on its own: the cashier still decides,
  // exactly as with a preset. Skipped entirely when no rule is active, so a
  // business that uses none pays for no requests.
  const [promoHints, setPromoHints] = React.useState({});
  const [hasPromoRules, setHasPromoRules] = React.useState(false);
  React.useEffect(() => {
    apiFetch('/api/discount-rules?active=true')
      .then(r => r.json()).then(d => setHasPromoRules(!!(d.success && d.rules?.length)))
      .catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const pendingPromoKey = hasPromoRules
    ? (orders || []).filter(o => o.status === 'Pending')
        .map(o => `${o._id}:${o.subtotal}:${o.clientAccountId || o.clientId || ''}`).join('|')
    : '';
  React.useEffect(() => {
    if (!pendingPromoKey) { setPromoHints({}); return undefined; }
    let cancelled = false;
    const t = setTimeout(async () => {
      const pending = (orders || []).filter(o => o.status === 'Pending');
      const out = {};
      await Promise.all(pending.map(async (o) => {
        try {
          const r = await apiFetch('/api/discount-rules/evaluate', {
            method: 'POST',
            body: JSON.stringify({ subtotal: o.subtotal || 0, clientId: o.clientAccountId || o.clientId || undefined }),
          });
          const d = await r.json();
          if (d.success && d.bestRule) out[o._id] = d.bestRule;
        } catch { /* no suggestion is a safe outcome */ }
      }));
      if (!cancelled) setPromoHints(out);
    }, 400);
    return () => { cancelled = true; clearTimeout(t); };
  }, [pendingPromoKey]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
          <div className="w-full">
      {pinAsk && (
        <div className="fixed inset-0 z-[10000] bg-black/70 flex justify-center p-4 overflow-y-auto" onClick={() => !pinAsk.busy && setPinAsk(null)}>
          <form role="dialog" aria-modal="true" aria-labelledby="pin-ask-title" onSubmit={submitPin} onClick={e => e.stopPropagation()}
            className="w-full max-w-xs bg-sidebar-bg border border-white/10 rounded-2xl shadow-2xl p-5 space-y-3 my-auto">
            <h2 id="pin-ask-title" className="text-fg font-black text-base">Manager approval</h2>
            <p className="text-fg/75 text-xs leading-snug">
              Deleting paid order <b className="text-fg">{pinAsk.order.orderNumber}</b> ({peso(pinAsk.order.total || 0)}). A manager enters their PIN - you stay signed in.
            </p>
            <input type="password" inputMode="numeric" autoComplete="off" autoFocus aria-label="Manager PIN" maxLength={8}
              value={pinAsk.pin} onChange={e => setPinAsk(a => ({ ...a, pin: e.target.value.replace(/\D/g, ''), error: '' }))}
              className="w-full text-center tracking-[0.5em] text-lg font-black bg-page-bg border border-white/10 rounded-xl px-3 py-3 text-fg outline-none focus:border-brand" />
            {pinAsk.error && <p role="alert" className="text-danger text-xs font-bold">{pinAsk.error}</p>}
            <div className="flex gap-2 pt-1">
              <button type="button" disabled={pinAsk.busy} onClick={() => setPinAsk(null)}
                className="flex-1 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider bg-white/5 border border-white/10 text-fg/80 hover:text-fg">Cancel</button>
              <button type="submit" disabled={pinAsk.busy || pinAsk.pin.length < 4}
                className="flex-1 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider bg-red-600 text-white hover:bg-red-700 disabled:opacity-50">
                {pinAsk.busy ? 'Checking…' : 'Approve & delete'}
              </button>
            </div>
          </form>
        </div>
      )}
            {isPosOpen ? (
              /* ========================================== */
              /* 🛒 INLINE MANUAL CASHIER POS 🛒            */
              /* ========================================== */
              <div className="flex flex-col lg:flex-row gap-4 h-auto lg:h-[calc(100dvh-3.5rem)] w-full animate-fade-in">

                {/* LEFT COLUMN: Product Browser */}
                <div className="flex-1 flex flex-col min-h-[520px] lg:min-h-0 bg-surface border border-white/10 rounded-2xl overflow-hidden shadow-xl">

                  {/* Header */}
                  <div className="px-4 py-3 border-b border-white/10 bg-page-bg/60 shrink-0 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <ShoppingCart size={18} className="text-brand-text" />
                      <span className="font-black text-fg tracking-widest uppercase text-sm">POS Register</span>
                    </div>
                    <div className="flex items-center gap-2">
                      {/* The payment QR used to live here, beside the product
                          browser. Nobody pays while the cashier is still
                          ringing items up - it belongs on the order card,
                          next to the tender picker and the reference box,
                          which is where the money is actually settled. */}
                      <button onClick={() => setIsPosOpen(false)} className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/5 hover:bg-red-500/20 text-fg/70 hover:text-danger font-bold text-xs uppercase tracking-wider transition min-h-[40px]">
                        <ChevronLeft size={14} /> Orders
                      </button>
                    </div>
                  </div>

                  {/* Search + Category pills */}
                  <div className="px-4 pt-3 pb-2 shrink-0 space-y-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <ScanBox onScan={onBarcodeScan} placeholder="Scan barcode" className="pos-scan" />
                      <button type="button" onClick={() => openCustomerDisplay('cart')} title="A screen facing the customer showing what they ordered" className="ml-auto px-3 py-2 rounded-lg text-xs font-bold bg-white/5 border border-white/10 text-fg/80 hover:text-fg">Customer display</button>
                      {BUSINESS_TYPE !== 'log' && (
                        <button type="button" onClick={() => openCustomerDisplay('queue')} title="A screen showing which orders are preparing and which are ready" className="px-3 py-2 rounded-lg text-xs font-bold bg-white/5 border border-white/10 text-fg/80 hover:text-fg">Now serving board</button>
                      )}
                    </div>
                    <div className="relative">
                      <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-fg/65" />
                      <input
                        type="text"
                        ref={posSearchRef}
                        placeholder="Search menu items…"
                        value={posSearch}
                        onChange={e => { setPosSearch(e.target.value); setPosPage(1); }}
                        className="w-full bg-page-bg border border-white/10 rounded-xl pl-9 pr-3 py-2.5 text-fg text-sm font-medium placeholder-fg/70 outline-none focus:border-brand/60 transition"
                      />
                    </div>
                    <div className="flex gap-2 overflow-x-auto pb-1 custom-scrollbar">
                      {/* A category with nothing sellable in it (e.g. raw materials
                          only - no SRP) never gets its own pill, same rule as the
                          product grid below - there'd be nothing to show anyway. */}
                      {[{ _id: '__all', name: 'All' }, ...(products.some(p => p.isBulk) ? [{ _id: '__bulk', name: 'Bulk' }] : []), ...categories.filter(c => products.some(p => p.category === c.name && p.isAvailable !== false && (p.basePrice || 0) > 0))].map(c => (
                        <button
                          key={c._id}
                          onClick={() => { setPosCategory(c.name === 'All' ? 'All' : c.name); setPosPage(1); }}
                          className={`px-4 py-2 rounded-xl font-bold whitespace-nowrap text-xs uppercase tracking-wider transition min-h-[40px] shrink-0 ${posCategory === (c.name === 'All' ? 'All' : c.name) ? 'bg-brand text-on-brand shadow-md' : 'bg-white/5 text-fg/75 hover:text-fg hover:bg-white/10'}`}
                        >
                          {c.name}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Product grid */}
                  {(() => {
                    const posFiltered = products.filter(p =>
                      p.isAvailable !== false &&
                      (p.basePrice || 0) > 0 && // raw material, no SRP - not sellable
                      (posCategory === 'All' || (posCategory === 'Bulk' ? p.isBulk : p.category === posCategory)) &&
                      (!posSearch || p.name.toLowerCase().includes(posSearch.toLowerCase()))
                    );
                    const posTotalPages = Math.ceil(posFiltered.length / POS_PER_PAGE);
                    const posPaged = posFiltered.slice((posPage - 1) * POS_PER_PAGE, posPage * POS_PER_PAGE);
                    const activeCombos = (combos || []).filter(c => c.isActive !== false);
                    return (
                      <div className="flex-1 flex flex-col min-h-0">
                        {/* Combo / Promo strip */}
                        {activeCombos.length > 0 && (posCategory === 'All' || posCategory === 'Combos') && (
                          <div className="px-3 pt-1 pb-2 shrink-0">
                            <p className="text-[10px] font-black uppercase tracking-widest text-brand-text mb-1.5">Combos &amp; Promos</p>
                            <div className="flex gap-2 overflow-x-auto pb-1 custom-scrollbar">
                              {activeCombos.map(c => (
                                <button key={c._id} onClick={() => addComboToPosCart(c)}
                                  className="shrink-0 w-28 bg-brand/10 border border-brand/30 rounded-xl p-2.5 text-left hover:bg-brand/20 active-press transition">
                                  <p title={c.name} className="text-[11px] font-black text-fg leading-tight line-clamp-3">{c.name}</p>
                                  <p className="text-brand-text font-black text-sm mt-1 tabular-nums">₱{Number(c.price).toFixed(2)}</p>
                                  <p className="text-[10px] text-fg/70 uppercase tracking-wide mt-0.5">{(c.items||[]).length} items</p>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                        <div className="flex-1 overflow-y-auto px-3 pb-3 grid grid-cols-3 sm:grid-cols-3 xl:grid-cols-4 gap-3 content-start custom-scrollbar">
                          {posPaged.length === 0 && (
                            <div className="col-span-full flex flex-col items-center justify-center py-16 text-fg/65">
                              <ShoppingCart size={32} className="mb-3 opacity-30" />
                              <p className="font-bold text-sm uppercase tracking-widest">No items found</p>
                            </div>
                          )}
                          {posPaged.map(p => {
                            const is86      = p.isAvailable === false;
                            const outOfStock = p.stockAvailable === false;
                            const unavailable = is86 || outOfStock;
                            return (
                            <button
                              key={p._id}
                              onClick={() => { if (!unavailable) openProductModal(p); }}
                              aria-label={`${p.name} - ₱${Number(p.basePrice || p.price || 0).toFixed(2)}${unavailable ? ' (unavailable)' : ''}`}
                              className={`relative bg-page-bg/60 border rounded-2xl p-3 flex flex-col items-center text-center shadow-elev-1 group min-h-[144px] transition-colors duration-180
                                ${unavailable
                                  ? 'border-white/5 opacity-50 cursor-not-allowed'
                                  : 'border-white/10 hover:border-brand/60 hover:bg-brand/5 active-press hover:shadow-elev-2 focus-visible:border-brand cursor-pointer'
                                }`}
                            >
                              {unavailable && (
                                <span className="absolute top-1.5 right-1.5 z-10 text-[10px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded-lg
                                  bg-red-600 text-white">
                                  {is86 ? '86' : 'Out'}
                                </span>
                              )}
                              {!unavailable && p.activeSalePrice != null && (
                                <span className="absolute top-1.5 left-1.5 z-10 text-[10px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded-lg bg-orange-500 text-white">SALE</span>
                              )}
                              {p.image && systemSettings.imagesEnabled !== false ? (
                                <img src={p.image} alt="" loading="lazy" decoding="async" className="w-14 h-14 object-contain rounded-xl mb-2 group-hover:scale-105 transition-transform duration-240" style={{ filter: 'drop-shadow(0 4px 10px rgba(0,0,0,0.45))' }} />
                              ) : (
                                <div className="w-14 h-14 rounded-xl mb-2 flex items-center justify-center shrink-0"
                                  style={{ background: `hsl(${(p.name || '').split('').reduce((a, c) => a + c.charCodeAt(0), 0) % 360}, 55%, 28%)` }}
                                  aria-hidden="true">
                                  <span className="text-xl font-black text-white/80 select-none leading-none">
                                    {(p.name || '?')[0].toUpperCase()}
                                  </span>
                                </div>
                              )}
                              <div className="w-full min-h-[2.4em] flex items-center justify-center">
                                {/* Three lines, not two: two products that begin alike ("Premium
                                    Single-Origin Benguet…") were indistinguishable at the till. The
                                    full name is still one tap away in the add dialog. */}
                                <span title={p.name} className="font-bold text-xs text-fg/80 line-clamp-3 leading-tight">{p.name}</span>
                              </div>
                              {p.activeSalePrice != null ? (
                                <div className="mt-auto pt-1 flex flex-col items-center gap-0.5">
                                  <span className="text-warning font-black text-sm tabular-nums">₱{Number(p.activeSalePrice).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                                  <span className="text-fg/65 font-bold text-[10px] tabular-nums line-through">₱{Number(p.basePrice || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                                </div>
                              ) : (
                                <span className="text-brand-text font-black mt-auto pt-1 text-sm tabular-nums">₱{Number(p.basePrice || p.price || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                              )}
                            </button>
                            );
                          })}
                        </div>
                        {posTotalPages > 1 && (
                          <div className="shrink-0 flex items-center justify-between px-4 py-2.5 border-t white/10 bg-page-bg/40">
                            <button onClick={() => setPosPage(p => Math.max(1, p - 1))} disabled={posPage === 1}
                              className="px-4 py-2 rounded-xl font-bold text-xs uppercase bg-white/5 text-fg/75 hover:text-fg hover:bg-white/10 disabled:opacity-25 transition flex items-center gap-1 min-h-[40px]">
                              <ChevronLeft size={14}/> Prev
                            </button>
                            <span className="text-xs text-fg/65 font-bold">{posPage} / {posTotalPages}</span>
                            <button onClick={() => setPosPage(p => Math.min(posTotalPages, p + 1))} disabled={posPage === posTotalPages}
                              className="px-4 py-2 rounded-xl font-bold text-xs uppercase bg-white/5 text-fg/75 hover:text-fg hover:bg-white/10 disabled:opacity-25 transition flex items-center gap-1 min-h-[40px]">
                              Next <ChevronRight size={14}/>
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>

                {/* RIGHT COLUMN: Cart Dock */}
                {/* The order panel scrolls as a whole when its parts (customer, guests,
                    loyalty, cart, totals, payment) are taller than the screen. It used to
                    clip instead, so on a short screen the payment and Pay button were
                    simply cut off below the total. */}
                <div className="w-full lg:w-[380px] flex flex-col shrink-0 lg:h-full bg-surface border border-white/10 rounded-2xl overflow-y-auto custom-scrollbar shadow-xl lg:min-h-0">

                  {/* Customer info - capped on a tall form so the cart and the
                      Place Order button always keep their room; it scrolls instead. */}
                  <div className="px-3 pt-3 pb-2.5 border-b border-white/10 bg-page-bg/60 shrink-0 space-y-2">
                    {/* Client account picker - when set, server applies that client's per-product discount overrides.
                       "Guest"/"Regular" walk-in are UI hints only, not stored state - the actual
                       guest-vs-regular classification is driven by whether a customer name is
                       entered (see the name field below); a regular walk-in who racks up 3
                       Completed orders gets auto-promoted to their own CUS-1000-Axxxx client code. */}
                    {/* Who and how, side by side - one row instead of two. */}
                    <div className="grid grid-cols-2 gap-2">
                    <IconSelect
                      value={posClientId ? posClientId : (walkInMode === 'regular' ? '__regular__' : '')}
                      onChange={id => {
                        if (id === '__regular__') {
                          setWalkInMode('regular');
                          setPosClientId('');
                        } else if (!id) {
                          setWalkInMode('guest');
                          setPosClientId('');
                          setPosCustomerName('');
                        } else {
                          setWalkInMode('guest');
                          setPosClientId(id);
                          // Auto-fill the customer name from the chosen client (admin can still edit).
                          const c = clientAccounts.find(a => String(a._id) === id);
                          if (c && !posCustomerName) setPosCustomerName(c.name || c.username || '');
                        }
                      }}
                      options={[
                        { value: '', label: 'Guest Walk-In', Icon: UserX },
                        { value: '__regular__', label: 'Regular Walk-In', Icon: UserCheck },
                        ...(clientAccounts || []).map(c => ({ value: String(c._id), label: `${c.name || c.username} (${c.clientCode})`, Icon: Users })),
                      ]}
                    />
                    <IconSelect className="min-w-0" value={posTable} onChange={setPosTable} options={BUSINESS_TYPE === 'log' ? [
                      { value: 'Walk In', label: 'Walk In', Icon: Footprints },
                      { value: 'Pickup', label: 'Pickup', Icon: Package },
                      { value: 'Manual Delivery', label: 'Manual Delivery', Icon: Bike },
                      { value: 'Grab Delivery', label: 'Grab Delivery', Icon: Car },
                      { value: 'Lalamove', label: 'Lalamove', Icon: Truck },
                    ] : [
                      { value: 'Walk In', label: 'Walk In', Icon: Footprints },
                      { value: 'Dine-In', label: 'Dine-In', Icon: Utensils },
                      { value: 'Takeout', label: 'Takeout', Icon: ShoppingBag },
                      { value: 'Pickup', label: 'Pickup', Icon: Package },
                      { value: 'Manual Delivery', label: 'Manual Delivery', Icon: Bike },
                      { value: 'Grab Delivery', label: 'Grab Delivery', Icon: Car },
                      { value: 'Foodpanda', label: 'Foodpanda', Icon: Smartphone },
                    ]} />
                    </div>
                    {/* Price tier for this sale. SRP (list price) is the default and
                        what nearly every sale uses; a tier is there for the odd sale
                        that should go at, say, the dealer price. The server prices the
                        order at the tier and asks for a manager's PIN when the cashier
                        may not set tier prices themselves. */}
                    {(priceTiers || []).some(t => t.isActive !== false) && (
                      <select value={posPriceTier} onChange={e => setPosPriceTier(e.target.value)} aria-label="Price tier"
                        title="Which price to charge. SRP is the normal list price."
                        className={`w-full rounded-xl px-3 py-2 text-xs font-bold outline-none transition border focus:border-brand/60 ${posPriceTier ? 'bg-accent/10 border-accent/40 text-brand-text' : 'bg-page-bg border-white/10 text-fg'}`}>
                        <option value="">Price: SRP (list price){posClientId ? " + client's own tier" : ''}</option>
                        {priceTiers.filter(t => t.isActive !== false).map(t => (
                          <option key={t._id} value={t.name}>Price tier: {t.name}</option>
                        ))}
                      </select>
                    )}
                    {/* Live pricing preview for the selected client - resolved via the
                        SAME server logic checkout uses, so this is the real price, not
                        a guess. Empty once the picker fetch lands = this client has no
                        discount on anything currently in view. */}
                    {(posClientId || posPriceTier) && (() => {
                      const pcts = Object.values(posBuyerDiscounts || {});
                      const best = pcts.length ? Math.max(...pcts) : 0;
                      return best > 0 ? (
                        <div className="flex items-center gap-1.5 bg-accent/10 border border-accent/20 rounded-lg px-2.5 py-1.5">
                          <Tag size={12} className="text-brand-text flex-shrink-0" />
                          <span className="text-[10px] text-brand-text font-bold">Pricing applied - up to {best}% off {posPriceTier ? `at the ${posPriceTier} tier` : 'for this client'}</span>
                        </div>
                      ) : null;
                    })()}
                    {/* Which branch this device is ringing up as - only shown once there's
                        more than one location to choose between (Inventory → Places & Categories). */}
                    {(stockLocations || []).filter(l => l.isActive !== false).length > 1 && (
                      <select value={posBranch} onChange={e => setPosBranch(e.target.value)}
                        title="Which branch is this sale for? (Analytics can compare branches once orders are tagged)"
                        className="w-full bg-brand/10 border border-brand/30 rounded-xl px-3 py-2 text-brand-text font-bold text-xs uppercase tracking-wider outline-none focus:border-brand/60 transition">
                        <option value="">No Branch Set</option>
                        {stockLocations.filter(l => l.isActive !== false).map(l => (
                          <option key={l._id} value={l.name}>{l.name}</option>
                        ))}
                      </select>
                    )}
                    <div className="flex gap-2">
                    {/* Salesperson credited with the sale (logistics). Blank follows the
                        client's assigned rep, else the cashier. */}
                    {BUSINESS_TYPE === 'log' && isSuperAdmin && salesStaff.length > 0 && (() => {
                      const rep = posClientId ? (clientAccounts || []).find(a => String(a._id) === posClientId)?.assignedSalesperson : '';
                      return (
                        <div className="flex-1 min-w-0"><select value={posSalesperson} onChange={e => setPosSalesperson(e.target.value)} aria-label="Salesperson"
                          className="w-full bg-page-bg border border-white/10 rounded-xl px-3 py-2 text-fg text-xs font-bold outline-none focus:border-brand/60 transition min-w-0">
                          <option value="">{rep ? `Salesperson: ${rep} (client's rep)` : 'Salesperson: me'}</option>
                          {salesStaff.map(n => <option key={n} value={n}>Salesperson: {n}</option>)}
                        </select></div>
                      );
                    })()}
                    {(() => {
                      // A name that starts like an existing client's: Tab fills it in
                      // and picks that client, so their prices and tier apply.
                      const typed = posCustomerName.trim().toLowerCase();
                      const nameOf = (c) => c.name || c.username || '';
                      const match = !posClientId && typed.length >= 2
                        ? (clientAccounts || []).find(c => c.isActive !== false && nameOf(c).toLowerCase().startsWith(typed))
                        : null;
                      const pick = (c) => { setWalkInMode('guest'); setPosClientId(String(c._id)); setPosCustomerName(nameOf(c)); };
                      return (
                        <div className="flex-1 min-w-0 relative">
                          <input type="text"
                            placeholder={BUSINESS_TYPE === 'fb' && posTable === 'Dine-In' && !posClientId
                              ? 'Customer name (blank = Walk-in)'
                              : 'Customer / Driver Name *'}
                            value={posCustomerName} onChange={e => setPosCustomerName(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Tab' && !e.shiftKey && match) { e.preventDefault(); pick(match); } }}
                            onBlur={() => { const exact = !posClientId && typed && (clientAccounts || []).find(c => nameOf(c).trim().toLowerCase() === typed); if (exact) pick(exact); }}
                            aria-label="Customer name"
                            className="w-full bg-page-bg border border-white/10 rounded-xl px-3 py-2 text-fg font-bold placeholder-fg/70 outline-none focus:border-brand/60 text-sm transition" />
                          {match && (
                            <button type="button" onMouseDown={e => { e.preventDefault(); pick(match); }}
                              className="absolute left-0 right-0 top-full mt-1 z-20 text-left bg-surface-2 border border-brand/30 rounded-lg px-3 py-1.5 text-xs text-fg shadow-lg">
                              <span className="font-bold">{nameOf(match)}</span> <span className="text-fg/60">({match.clientCode})</span>
                              <span className="float-right text-[10px] font-bold text-brand-text uppercase tracking-wider">Tab</span>
                            </button>
                          )}
                        </div>
                      );
                    })()}
                    </div>
                    {(posTable === 'Manual Delivery' || posTable === 'Pickup' || posTable === 'Lalamove') && (
                      <div className="space-y-2 border border-brand/20 rounded-xl p-2.5 bg-brand/5">
                        <input type="tel" placeholder="Phone Number *" value={posCustomerPhone} onChange={e => setPosCustomerPhone(e.target.value)}
                          className="w-full bg-page-bg border border-white/10 rounded-lg px-3 py-2 text-fg text-xs font-bold placeholder-fg/70 outline-none focus:border-brand/50" />
                        {(posTable === 'Manual Delivery' || posTable === 'Lalamove') && (
                          <input type="text" placeholder="Delivery Address *" value={posDeliveryAddress} onChange={e => setPosDeliveryAddress(e.target.value)}
                            className="w-full bg-page-bg border border-white/10 rounded-lg px-3 py-2 text-fg text-xs font-bold placeholder-fg/70 outline-none focus:border-brand/50" />
                        )}
                        <div className="flex gap-2">
                          <input type="number" min="0" step="0.01" placeholder="Fee (₱)" value={posDeliveryFee} onChange={e => setPosDeliveryFee(e.target.value)}
                            className="w-1/2 bg-page-bg border border-white/10 rounded-lg px-3 py-2 text-fg text-xs font-bold placeholder-fg/70 outline-none focus:border-brand/50" />
                          <input type="time" value={posScheduledTime} onChange={e => setPosScheduledTime(e.target.value)}
                            className="w-1/2 bg-page-bg border border-white/10 rounded-lg px-3 py-2 text-fg text-xs font-bold outline-none focus:border-brand/50" />
                        </div>
                      </div>
                    )}
                    {/* The order note and the head count were sent to the server
                        with every sale and printed on the ticket, but there was
                        no box to type either into - so a counter order could
                        never carry "birthday, bring candle" or a party size. */}
                    {BUSINESS_TYPE === 'fb' && posTable === 'Dine-In' && (
                      <label className="flex items-center gap-2 text-xs font-bold text-fg/75">
                        Guests
                        <input type="number" min="1" step="1" inputMode="numeric" aria-label="Number of guests"
                          value={posGuestCount} onChange={e => setPosGuestCount(e.target.value)}
                          className="w-20 bg-page-bg border border-white/10 rounded-lg px-2.5 py-1.5 text-fg text-xs font-bold outline-none focus:border-brand/50" />
                      </label>
                    )}
                    {/* Dine-in in the bar's own cups: the take-out cup, lid and
                        straw in each recipe stay on the shelf. */}
                    {/* Dine-in / Take-out switched on in Menu Setup: every order says
                        which it is. A Dine-In table is dine-in and anything
                        leaving the shop is take-out; a walk-in is asked. */}
                    {/* A regular's stamp card, looked up by phone while they are at the till. */}
                    {BUSINESS_TYPE === 'fb' && (
                      <button type="button" onClick={() => setLoyaltyOpen(true)} className="self-start text-[11px] font-bold uppercase tracking-wider text-brand-text hover:underline">Loyalty card</button>
                    )}
                    {loyaltyOpen && <LoyaltyDialog apiFetch={apiFetch} onClose={() => setLoyaltyOpen(false)} />}
                    {BUSINESS_TYPE === 'fb' && systemSettings.serviceModeEnabled === true && (
                      posTable === 'Walk In' ? (
                        <div role="radiogroup" aria-label="Dine in or take out" className="grid grid-cols-2 gap-2">
                          {[[true, 'Dine in', 'Own cups - no take-out packaging used'], [false, 'Take out', 'Uses take-out cups, lids, straws']].map(([dineIn, label, hint]) => (
                            <button key={label} type="button" role="radio" aria-checked={!!posBarCups === dineIn} onClick={() => setPosBarCups?.(dineIn)}
                              className={`px-3 py-2 rounded-xl border text-left transition ${!!posBarCups === dineIn ? 'bg-brand/10 border-brand/40' : 'bg-page-bg border-white/10'}`}>
                              <span className="text-xs font-bold text-fg block">{label}</span>
                              <span className="text-[10px] text-fg/65 block">{hint}</span>
                            </button>
                          ))}
                        </div>
                      ) : (
                        <p className="text-[11px] font-bold text-fg/75 px-1">
                          {posTable === 'Dine-In' ? 'Dine in - own cups, no take-out packaging used.' : 'Take out - uses take-out cups, lids and straws.'}
                        </p>
                      )
                    )}
                    {BUSINESS_TYPE === 'fb' && systemSettings.serviceModeEnabled !== true && posTable === 'Dine-In' && (
                      <button type="button" onClick={() => setPosBarCups?.(!posBarCups)} aria-pressed={!!posBarCups}
                        title="Serve in the bar's own cups - take-out cups, lids and straws are not taken from stock. If they leave with it, use Make take-out on the completed order."
                        className={`flex items-center justify-between gap-3 px-3 py-2 rounded-xl border text-left transition ${posBarCups ? 'bg-brand/10 border-brand/40' : 'bg-page-bg border-white/10'}`}>
                        <span>
                          <span className="text-xs font-bold text-fg block">Bar cups</span>
                          <span className="text-[10px] text-fg/65 block">{posBarCups ? 'No take-out cups used for this order' : 'Off - uses take-out cups'}</span>
                        </span>
                        <span className={`w-9 h-5 rounded-full shrink-0 relative transition ${posBarCups ? 'bg-brand' : 'bg-white/15'}`}>
                          <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all ${posBarCups ? 'left-[18px]' : 'left-0.5'}`} />
                        </span>
                      </button>
                    )}
                    {!noteOpen && !posNotes ? (
                      <button type="button" onClick={() => setNoteOpen(true)}
                        className="text-[11px] font-bold text-brand-text hover:underline px-1">
                        + Add note
                      </button>
                    ) : (
                    <textarea rows={2} maxLength={300} aria-label="Order note" autoFocus={noteOpen && !posNotes}
                      placeholder={BUSINESS_TYPE === 'log' ? 'Order note (optional) - delivery window, gate, who receives' : 'Order note (optional) - e.g. birthday, serve together'}
                      value={posNotes} onChange={e => setPosNotes(e.target.value)}
                      className="w-full bg-page-bg border border-white/10 rounded-xl px-3 py-2 text-fg text-xs placeholder-fg/70 outline-none focus:border-brand/60 resize-none transition" />
                    )}
                  </div>

                  {/* Threshold sale banners */}
                  {(saleThresholds || []).map((rule, i) => {
                    const met = posSubtotal >= rule.thresholdAmount;
                    const remain = rule.thresholdAmount - posSubtotal;
                    return (
                      <div key={i} className={`mx-3 mt-2 px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-2 ${met ? 'bg-orange-500/20 text-caution border border-orange-500/30' : 'bg-white/5 text-fg/70 border border-white/8'}`}>
                        <Flame size={12} className={met ? 'text-warning' : 'text-fg/65'} />
                        {met
                          ? <span>🎉 Deal unlocked! <span className="font-black">{rule.productName}</span> gets <span className="font-black">{rule.discountPercent}%</span> off</span>
                          : <span>Spend <span className="font-black">₱{remain.toFixed(2)}</span> more → <span className="font-black">{rule.productName}</span> gets {rule.discountPercent}% off</span>
                        }
                      </div>
                    );
                  })}

                  {/* Not on the menu: the item is typed in with its price. It
                      takes nothing from stock, since it has no recipe. */}
                  <div className="px-3 pt-3">
                    {!openItem ? (
                      <button type="button" onClick={() => setOpenItem({ name: '', price: '', qty: 1, department: departments[0] || '' })}
                        className="w-full text-[11px] font-bold uppercase tracking-wider text-brand-text border border-dashed border-brand/40 rounded-lg py-2 hover:bg-brand/10 transition">
                        + Item not on the menu
                      </button>
                    ) : (
                      <form onSubmit={addOpenItem} className="bg-white/5 border border-white/10 rounded-lg p-2.5 space-y-2">
                        <input autoFocus value={openItem.name} onChange={e => setOpenItem(o => ({ ...o, name: e.target.value }))} maxLength={120}
                          placeholder="What is it?" aria-label="Item name"
                          className="w-full bg-page-bg border border-white/10 rounded-lg px-2.5 py-2 text-fg text-xs font-bold outline-none focus:border-brand/50" />
                        <div className="flex gap-2">
                          <input type="number" min="0" step="0.01" value={openItem.price} onChange={e => setOpenItem(o => ({ ...o, price: e.target.value }))}
                            placeholder="Price ₱" aria-label="Price"
                            className="w-1/2 bg-page-bg border border-white/10 rounded-lg px-2.5 py-2 text-fg text-xs font-bold outline-none focus:border-brand/50" />
                          <input type="number" min="1" step="1" value={openItem.qty} onChange={e => setOpenItem(o => ({ ...o, qty: e.target.value }))}
                            placeholder="Qty" aria-label="Quantity"
                            className="w-1/4 bg-page-bg border border-white/10 rounded-lg px-2.5 py-2 text-fg text-xs font-bold outline-none focus:border-brand/50" />
                          {departments.length > 1 && (
                            <select value={openItem.department} onChange={e => setOpenItem(o => ({ ...o, department: e.target.value }))} aria-label="Made by"
                              className="w-1/4 bg-page-bg border border-white/10 rounded-lg px-1.5 py-2 text-fg text-xs font-bold outline-none">
                              {departments.map(d => <option key={d} value={d}>{d}</option>)}
                            </select>
                          )}
                        </div>
                        <div className="flex gap-2">
                          <button type="button" onClick={() => setOpenItem(null)} className="flex-1 bg-white/5 text-fg/80 rounded-lg py-1.5 text-[11px] font-bold uppercase tracking-wider">Cancel</button>
                          <button type="submit" className="flex-1 bg-brand text-on-brand rounded-lg py-1.5 text-[11px] font-black uppercase tracking-wider">Add to order</button>
                        </div>
                        <p className="text-[10px] text-fg/65">Not on the menu, so nothing is taken from stock. Add it in Menu Setup if it is sold often.</p>
                      </form>
                    )}
                  </div>

                  {/* Cart items */}
                  <div className="flex-1 overflow-y-auto p-3 space-y-2 custom-scrollbar min-h-[140px] max-h-[50vh] lg:max-h-none">
                    {posCart.length === 0 ? (
                      <div className="h-full flex flex-col items-center justify-center gap-2 text-fg/65">
                        <ShoppingCart size={36} className="opacity-40" />
                        <p className="font-black uppercase tracking-widest text-xs">Cart is Empty</p>
                        <p className="text-[10px] text-fg/65">Tap a menu item to add</p>
                      </div>
                    ) : posCart.map((item, idx) => {
                      const addOnTotal = item.selectedAddOns.reduce((s, a) => s + Number(a.price), 0);
                      const lineBase = (item.price + addOnTotal) * item.quantity;
                      const lineTotal = cartLineTotal(item);
                      const lineDisc = lineBase - lineTotal;
                      const priceMode = item.discountMode === 'price';
                      const tooHigh = targetAboveNormal(item);
                      const setLine = (patch) => setPosCart(posCart.map((c, i) => i === idx ? { ...c, ...patch } : c));
                      return (
                        <div key={idx} className="bg-page-bg/50 p-3 rounded-xl border border-white/10 flex justify-between items-start">
                          <div className="flex-1 pr-2 min-w-0">
                            <p className="font-bold text-fg/90 text-sm leading-tight line-clamp-2 break-words" title={String((item.name) ?? '')}>{item.name}</p>
                            {/* Printing only: the customer's copy shows this name,
                                the office duplicate and the books keep the product's. */}
                            <input type="text" value={item.printName || ''} maxLength={120}
                              onChange={e => setPosCart(posCart.map((c, i) => i === idx ? { ...c, printName: e.target.value } : c))}
                              placeholder="Print as… (optional)" aria-label={`Print name for ${item.name}`}
                              title="Shown on the customer's printed copy only. The duplicate keeps the real product name."
                              className="mt-1 w-full bg-transparent border-b border-dashed border-white/15 focus:border-brand/60 text-[11px] text-fg/80 placeholder-fg/65 outline-none py-0.5" />
                            {item.selectedAddOns.map((a, i) => (
                              <p key={i} className="text-[10px] text-fg/70 flex gap-1 min-w-0"><span className="truncate" title={a.name}>+ {a.name}</span><span className="shrink-0 tabular-nums">₱{a.price}</span></p>
                            ))}
                            <div className="flex items-center gap-2 mt-2">
                              <button onClick={() => setPosCart(posCart.map((c, i) => i === idx ? {...c, quantity: Math.max(1, c.quantity - 1)} : c))}
                                className="w-8 h-8 bg-white/10 hover:bg-white/15 rounded-lg text-fg font-black flex items-center justify-center transition text-base active:scale-90">−</button>
                              <QtyInput value={item.quantity} label={`Quantity of ${item.name}`}
                                onChange={q => setPosCart(posCart.map((c, i) => i === idx ? {...c, quantity: q} : c))} />
                              <button onClick={() => setPosCart(posCart.map((c, i) => i === idx ? {...c, quantity: c.quantity + 1} : c))}
                                className="w-8 h-8 bg-white/10 hover:bg-brand/30 rounded-lg text-fg font-black flex items-center justify-center transition text-base active:scale-90">+</button>
                              {/* The line's discount, as a percent off or as the
                                  price to charge for one (₱). Switching clears
                                  the other mode's number; the server turns a
                                  price into the exact percent when it saves. */}
                              <div className="ml-1 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-fg/65">
                                {priceMode ? 'Price' : 'Disc'}
                                <div className="relative">
                                  {priceMode ? (
                                    <input
                                      aria-label="Price to charge for one"
                                      type="number" min="0" step="0.01" inputMode="decimal"
                                      placeholder={(item.price + addOnTotal).toFixed(2)}
                                      value={item.targetPrice ?? ''}
                                      onChange={e => setLine({ targetPrice: e.target.value === '' ? null : Math.max(0, parseFloat(e.target.value) || 0) })}
                                      title={tooHigh ? 'Above the normal price - this is not a discount' : 'Price to charge for one of this item'}
                                      className={`w-20 bg-white/5 border rounded-lg pl-5 pr-1.5 py-1 text-fg text-xs font-bold outline-none focus:border-brand/60 placeholder-fg/70 tabular-nums ${tooHigh ? 'border-red-500/70' : 'border-white/10'}`}
                                    />
                                  ) : (
                                    <input
                                      aria-label="Line discount percent"
                                      type="number" min="0" max="100" step="1"
                                      placeholder="0"
                                      value={item.discountPercent || ''}
                                      onChange={e => setLine({ discountPercent: Math.max(0, Math.min(100, parseFloat(e.target.value) || 0)) })}
                                      className="w-14 bg-white/5 border border-white/10 rounded-lg pl-2 pr-5 py-1 text-fg text-xs font-bold outline-none focus:border-brand/60 placeholder-fg/70 tabular-nums"
                                    />
                                  )}
                                  <span className={`absolute top-1/2 -translate-y-1/2 text-fg/65 text-[10px] font-bold pointer-events-none ${priceMode ? 'left-1.5' : 'right-1.5'}`}>{priceMode ? '₱' : '%'}</span>
                                </div>
                                <button type="button"
                                  onClick={() => setLine(priceMode
                                    ? { discountMode: 'percent', targetPrice: null }
                                    : { discountMode: 'price', discountPercent: 0 })}
                                  title={priceMode ? 'Type a percent off instead' : 'Type the price to charge instead'}
                                  aria-label={priceMode ? 'Switch to percent discount' : 'Switch to price'}
                                  className="h-7 px-1.5 rounded-lg border border-white/10 text-fg/70 hover:text-fg hover:border-brand/50 text-[10px] font-black transition">
                                  {priceMode ? '%' : '₱'}
                                </button>
                              </div>
                            </div>
                          </div>
                          <div className="flex flex-col items-end gap-1 shrink-0">
                            {lineDisc > 0 && <p className="text-[10px] text-success font-bold tabular-nums">-₱{lineDisc.toFixed(2)}</p>}
                            <p className="font-black text-brand-text text-sm tabular-nums">₱{lineTotal.toFixed(2)}</p>
                            <button onClick={() => setPosCart(posCart.filter((_, i) => i !== idx))}
                              className="w-8 h-8 flex items-center justify-center text-danger hover:bg-red-500/10 rounded-lg transition active:scale-90">
                              <Trash2 size={14}/>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Totals + CTA */}
                  <div className="px-4 pb-4 pt-2 border-t border-white/10 bg-page-bg/60 shrink-0">
                    <div className="space-y-1 mb-3">
                      <div className="flex justify-between text-xs text-fg/70 font-bold">
                        <span>Subtotal</span><span>₱{posSubtotal.toFixed(2)}</span>
                      </div>
                      {posItemDiscountAmt > 0 && (
                        <div className="flex justify-between text-xs text-success font-bold">
                          <span>Item Discounts</span><span>−₱{posItemDiscountAmt.toFixed(2)}</span>
                        </div>
                      )}
                      {posDiscountAmt > 0 && (
                        <div className="flex justify-between text-xs text-success font-bold">
                          <span>Order Discount</span><span>−₱{posDiscountAmt.toFixed(2)}</span>
                        </div>
                      )}
                      {posDeliveryFeeNum > 0 && (
                        <div className="flex justify-between text-xs text-fg/70 font-bold">
                          <span>Delivery Fee</span><span>₱{posDeliveryFeeNum.toFixed(2)}</span>
                        </div>
                      )}
                      <div className="flex justify-between items-baseline pt-1.5 border-t border-white/10">
                        <span className="text-xs text-fg/75 font-bold uppercase tracking-widest">Total</span>
                        <span className="text-3xl font-black text-fg">₱<span className="tabular-nums">{posGrandTotal.toFixed(2)}</span></span>
                      </div>
                    </div>
                    <p className="text-center text-[10px] text-fg/65 font-black uppercase tracking-[0.2em] mb-2">NON-VAT TRANSACTION</p>
                    {/* Reserve-only: skip payment now. Order is held with status Reserved
                        and the cashier promotes it later (Pending → Preparing). */}
                    <label className="flex items-center gap-2 px-3 py-2 mb-2 rounded-lg bg-white/5 border border-white/10 cursor-pointer hover:bg-white/10 transition">
                      <input type="checkbox" checked={!!posReserveOnly} onChange={e => setPosReserveOnly(e.target.checked)}
                        className="w-4 h-4 accent-brand" />
                      <span className="text-[11px] font-bold text-fg/70">Reserve only (pay later)</span>
                      <span className="ml-auto text-[10px] uppercase tracking-widest font-black text-fg/65">Status: {posReserveOnly ? 'Reserved' : 'Pending'}</span>
                    </label>
                    {/* A reservation for a later day: when it is for, and a
                        deposit taken now (held for the customer, used first
                        when it is rung up, given back if it is called off). */}
                    {posReserveOnly && (
                      <div className="grid grid-cols-2 gap-2 mb-2 p-3 rounded-lg bg-purple-500/5 border border-purple-500/20" data-testid="reserve-details">
                        <label className="col-span-2 text-[10px] font-bold uppercase tracking-widest text-fg/70">
                          For (date and time)
                          <input type="datetime-local" value={posReservedFor || ''} onChange={e => setPosReservedFor(e.target.value)}
                            className="mt-1 w-full bg-surface border border-white/10 rounded-lg px-3 py-2 text-sm text-fg normal-case tracking-normal font-bold outline-none focus:border-brand/60" />
                        </label>
                        <label className="text-[10px] font-bold uppercase tracking-widest text-fg/70">
                          Deposit now (₱)
                          <input type="number" min="0" step="0.01" inputMode="decimal" placeholder="0" value={posDeposit || ''} onChange={e => setPosDeposit(e.target.value)}
                            className="mt-1 w-full bg-surface border border-white/10 rounded-lg px-3 py-2 text-sm text-fg font-bold tabular-nums outline-none focus:border-brand/60" />
                        </label>
                        <label className="text-[10px] font-bold uppercase tracking-widest text-fg/70">
                          Paid by
                          <select value={posDepositMethod || 'Cash'} onChange={e => setPosDepositMethod(e.target.value)}
                            className="mt-1 w-full bg-surface border border-white/10 rounded-lg px-3 py-2 text-sm text-fg font-bold outline-none focus:border-brand/60">
                            {[...new Set(['Cash', 'GCash', 'Maya', 'Bank Transfer', 'Card', ...['In-Store', 'E-Wallets'].flatMap(g => (paymentMethodGroups?.[g] || []).filter(m => m.kind === 'custom').map(m => m.name))])].map(m => <option key={m} value={m}>{m}</option>)}
                          </select>
                        </label>
                        {Number(posDeposit) > posGrandTotal + 0.005 && (
                          <p className="col-span-2 text-[11px] text-danger font-bold">The deposit is more than the order total.</p>
                        )}
                      </div>
                    )}
                    <div className="flex gap-2">
                      <button
                        onClick={parkCurrentOrder}
                        className="px-4 py-4 bg-white/5 border border-white/10 text-fg/65 font-black rounded-xl uppercase tracking-wider text-xs hover:bg-white/10 hover:text-fg active:scale-98 transition flex items-center justify-center gap-1.5 min-h-[56px]"
                        title="Hold this order as an open tab">
                        <Clock size={16}/> Park
                      </button>
                      <button
                        onClick={submitManualOrder}
                        disabled={posSubmitting}
                        className="flex-1 py-3 bg-brand text-on-brand font-black rounded-xl hover:bg-brand/90 active:scale-98 transition shadow-lg shadow-brand/20 flex items-center justify-center gap-2 min-h-[56px] disabled:opacity-60 disabled:cursor-not-allowed disabled:active:scale-100"
                      >
                        <ShoppingCart size={18} className="shrink-0"/>
                        {posSubmitting ? (
                          <span className="uppercase tracking-widest text-sm">Placing…</span>
                        ) : (() => {
                          const itemCount = posCart.reduce((s, c) => s + (c.quantity || 0), 0);
                          if (itemCount === 0) return <span className="uppercase tracking-widest text-sm">Cart Empty</span>;
                          const label = itemCount === 1 ? '1 Item' : `${itemCount} Items`;
                          return (
                            <span className="flex flex-col items-center leading-tight">
                              <span className="text-[10px] uppercase tracking-widest opacity-80">Place Order · {label}</span>
                              <span className="text-lg tabular-nums">₱{posGrandTotal.toFixed(2)}</span>
                            </span>
                          );
                        })()}
                      </button>
                    </div>
                  </div>
                </div>

                {/* OPTIONS MODAL (Still an overlay so it dims the screen) */}
                {posSelectedProduct && (
                  <div className="fixed inset-0 z-[9999] bg-black/80 flex items-center justify-center p-4 backdrop-blur-sm">
                    <div className="bg-surface p-6 rounded-xl border border-gray-700 max-w-sm w-full shadow-2xl flex flex-col max-h-[90vh]">
                      
                      <div className="shrink-0 mb-4 border-b border-gray-800 pb-4">
                        <h3 className="text-2xl font-black text-fg leading-tight">{posSelectedProduct.name}</h3>
                        <p className="text-xs text-fg uppercase tracking-widest mt-1">Configure Options</p>
                      </div>
                      
                      <div className="overflow-y-auto custom-scrollbar flex-1 pr-2 pb-2">
                        
                        {/* --- SIZES (Now ALWAYS shows, even if only 1 size exists) --- */}
                        <div className="mb-6">
                          <label className="text-xs font-bold text-fg mb-2 block uppercase tracking-wider">Size Selection</label>
                          <div className="grid grid-cols-2 gap-3">
                            {/* FIX: Now correctly displays the Base Price instead of +P0 */}
                            <button onClick={() => setPosActiveSize(null)} className={`py-3 rounded-lg font-bold text-sm border transition ${posActiveSize === null ? 'bg-accent/20 border-accent text-brand-text' : 'bg-page-bg border-gray-700 text-fg hover:border-gray-500'}`}>
                              {posSelectedProduct.baseSize || 'Regular'} <span className="block text-xs mt-1 opacity-70">₱{Number(posSelectedProduct.basePrice || posSelectedProduct.price || 0).toFixed(2)}</span>
                            </button>
                            {(posSelectedProduct.sizes || []).map((s, idx) => (
                              <button key={idx} onClick={() => setPosActiveSize(idx)} className={`py-3 rounded-lg font-bold text-sm border transition ${posActiveSize === idx ? 'bg-accent/20 border-accent text-brand-text' : 'bg-page-bg border-gray-700 text-fg hover:border-gray-500'}`}>
                                {s.name} <span className="block text-xs mt-1 opacity-70">₱{Number(s.price).toFixed(2)}</span>
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* --- EXTRAS --- */}
                        {(posSelectedProduct.addOns?.length > 0) && (
                          <div>
                            <label className="text-xs font-bold text-fg/70 mb-2 block uppercase tracking-wider">Add Extras</label>
                            <div className="space-y-3">
                              {(posSelectedProduct.addOns || []).map((addon, idx) => {
                                const isSelected = posActiveAddOns.some(a => a.name === addon.name);
                                return (
                                  <label key={idx} className={`flex items-center justify-between p-3 rounded-lg cursor-pointer border transition ${isSelected ? 'bg-accent/10 border-accent/50' : 'bg-page-bg border-gray-700 hover:bg-gray-800'}`}>
                                    <div className="flex items-center gap-3">
                                      <input type="checkbox" checked={isSelected} onChange={(e) => {
                                        if (e.target.checked) setPosActiveAddOns([...posActiveAddOns, { name: addon.name, price: addon.price }]);
                                        else setPosActiveAddOns(posActiveAddOns.filter(a => a.name !== addon.name));
                                      }} className="w-5 h-5 accent-accent rounded" />
                                      <span className={`text-sm font-bold ${isSelected ? 'text-fg' : 'text-fg'}`}>{addon.name}</span>
                                    </div>
                                    <span className="text-xs text-brand-text font-black">+₱{addon.price}</span>
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="flex items-center justify-between mt-4 pt-4 border-t border-gray-800 shrink-0">
                        <span className="text-xs font-bold text-fg uppercase tracking-wider">Quantity</span>
                        <div className="flex items-center gap-3">
                          <button onClick={() => setPosItemQty(q => Math.max(1, q - 1))} className="w-9 h-9 rounded-lg bg-page-bg border border-gray-700 text-fg text-lg font-black hover:border-accent hover:text-brand-text transition flex items-center justify-center">−</button>
                          <span className="w-8 text-center text-fg font-black text-lg">{posItemQty}</span>
                          <button onClick={() => setPosItemQty(q => q + 1)} className="w-9 h-9 rounded-lg bg-page-bg border border-gray-700 text-fg text-lg font-black hover:border-accent hover:text-brand-text transition flex items-center justify-center">+</button>
                        </div>
                      </div>

                      <div className="flex gap-3 mt-3 shrink-0">
                        <button onClick={() => setPosSelectedProduct(null)} className="flex-1 py-4 bg-page-bg border border-gray-700 text-fg hover:text-brand-text font-bold rounded-xl uppercase tracking-wider text-xs transition">Cancel</button>
                        <button onClick={confirmPosItem} className="flex-1 py-4 bg-accent text-on-brand hover:bg-brand-dark font-black rounded-xl uppercase tracking-wider text-xs shadow-lg shadow-accent/20 transition">Add to Cart</button>
                      </div>
                    </div>
                  </div>
                )}

              </div>
            ) : (
              /* ========================================== */
              /* 📋 STANDARD ORDERS GRID 📋                 */
              /* ========================================== */
              <>
                <div className="flex justify-between items-center mb-6 bg-surface-2 p-3 rounded-xl border border-white/10 shadow-sm relative flex-wrap gap-3">
                  {/* Search bar */}
                  <div className="relative w-full sm:flex-1 sm:min-w-[14rem] sm:max-w-md order-last sm:order-none">
                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-fg/65 pointer-events-none" />
                    <input
                      type="text"
                      placeholder="Search name or #order…"
                      value={orderSearch}
                      onChange={e => { setOrderSearch(e.target.value); setOrdersPage(1); }}
                      className="w-full pl-8 pr-3 py-2 bg-page-bg border border-white/10 rounded-lg text-fg text-xs font-bold placeholder-fg/70 outline-none focus:border-brand/50 transition"
                    />
                    {orderSearch && (
                      <button onClick={() => setOrderSearch('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-fg/65 hover:text-fg/70 transition">
                        <X size={12} />
                      </button>
                    )}
                  </div>
                  <div className="flex gap-1 overflow-x-auto bg-page-bg border border-white/10 rounded-xl p-1">
                    {['All', ...DEPARTMENTS].map(dept => (
                      <button
                        key={dept}
                        onClick={() => setDepartmentFilter(dept)}
                        className={`px-5 py-2 rounded-lg text-xs font-black uppercase tracking-widest transition whitespace-nowrap ${departmentFilter === dept ? 'bg-brand text-on-brand shadow-md shadow-brand/20' : 'bg-transparent text-fg/75 hover:text-fg/80 hover:bg-white/5'}`}
                      >
                        {dept} View
                      </button>
                    ))}
                  </div>
                  
                  <div className="flex items-center gap-2 flex-wrap">
                    {['Cancelled', 'Completed'].includes(orderFilter) && cancelledRange && (
                      <div className="flex items-center gap-1.5" title={`${orderFilter} orders in this range, closed days included`}>
                        <input type="date" aria-label={`${orderFilter} from`} value={cancelledRange.start} max={cancelledRange.end || undefined}
                          onChange={e => setCancelledRange(r => ({ ...r, start: e.target.value }))}
                          className="bg-page-bg border border-white/10 rounded-lg px-2 py-1.5 text-fg text-xs font-bold outline-none focus:border-brand/50" />
                        <span className="text-fg/70 text-xs font-bold">to</span>
                        <input type="date" aria-label={`${orderFilter} to`} value={cancelledRange.end} min={cancelledRange.start || undefined}
                          onChange={e => setCancelledRange(r => ({ ...r, end: e.target.value }))}
                          className="bg-page-bg border border-white/10 rounded-lg px-2 py-1.5 text-fg text-xs font-bold outline-none focus:border-brand/50" />
                      </div>
                    )}
                    {BUSINESS_TYPE === 'log' && (
                      <button type="button" onClick={() => setPromisedOpen(true)} title="Open orders keeping stock from clients"
                        className="px-4 py-2 rounded-lg font-bold uppercase tracking-wider text-xs bg-white/8 text-fg/85 hover:bg-white/15">Blocking stock</button>
                    )}
                    {payChange && <ChangePayment order={payChange} apiFetch={apiFetch} onClose={() => setPayChange(null)} onDone={() => fetchOrders()} />}
                    {priceChange && <ChangePrices order={priceChange} apiFetch={apiFetch} priceTiers={priceTiers} onClose={() => setPriceChange(null)} onDone={() => fetchOrders()} />}
                    {promisedOpen && <PromisedStock apiFetch={apiFetch} loadPdfLibs={ctx.loadPdfLibs} bizName={ctx.BIZ_NAME} onClose={() => setPromisedOpen(false)}
                      onOpenOrder={(n) => { setPromisedOpen(false); setOrderFilter('All'); setOrderSearch(n); setOrdersPage(1); }} />}
                    {isSuperAdmin && orderFilter === 'Cancelled' && cancelledRange && (
                      <button type="button" onClick={exportAutoClosed} title="Excel of the orders the midnight close cancelled in this range, ready for Reports > Backdated Sales > Import Excel"
                        className="px-4 py-2 rounded-lg font-bold uppercase tracking-wider text-xs bg-white/8 text-fg/85 hover:bg-white/15">Export auto-closed</button>
                    )}
                    <div className="relative">
                      <button
                        onClick={() => setIsStatusMenuOpen(!isStatusMenuOpen)}
                        className="flex items-center gap-2 px-4 py-2 bg-brand text-on-brand rounded-lg font-bold uppercase tracking-wider text-xs hover:bg-transparent hover:text-brand-text transition shadow-md"
                      >
                        <Menu size={16} /> {orderFilter}
                      </button>
                      
                      {isStatusMenuOpen && (
                        <div className="absolute right-0 top-full mt-2 w-48 bg-surface-2 border border-white/10 rounded-xl shadow-2xl z-50 overflow-hidden flex flex-col">
                          {['All', 'Reserved', 'Pending', 'Preparing', 'Completed', 'Cancelled', 'Parked'].map(filter => {
                            // Live counts for the two states with an actionable workflow (Reserved/Parked).
                            const reservedCount = orders.filter(o => o.status === 'Reserved').length;
                            const showBadge = (filter === 'Parked' && parkedOrders.length > 0) || (filter === 'Reserved' && reservedCount > 0);
                            const badge = filter === 'Parked' ? parkedOrders.length : reservedCount;
                            const badgeCls = filter === 'Parked'
                              ? 'bg-amber-500 text-black'
                              : 'bg-purple-500 text-white';
                            return (
                              <button
                                key={filter}
                                onClick={() => { setOrderFilter(filter); setIsStatusMenuOpen(false); if (filter === 'Parked') fetchParked(); }}
                                className={`px-4 py-3 text-left text-sm font-bold transition hover:bg-white/5 ${orderFilter === filter ? 'bg-brand/10 text-brand-text border-l-4 border-brand' : 'text-fg/70 border-l-4 border-transparent'} ${showBadge ? 'flex items-center justify-between' : ''}`}
                              >
                                {filter}
                                {showBadge && <span className={`text-[10px] ${badgeCls} px-1.5 py-0.5 rounded-full`}>{badge}</span>}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    <button
                      onClick={() => setIsPosOpen(true)}
                      className="px-6 py-2 bg-transparent text-brand-text border border-brand/40 rounded-lg text-sm font-black uppercase tracking-widest hover:bg-brand hover:text-on-brand transition shadow-md whitespace-nowrap flex items-center gap-2"
                    >
                      <Plus size={16} /> Manual Order
                    </button>
                  </div>
                </div>

                {/* ── Active Table Occupancy Strip ── */}
                {(() => {
                  // Reserved orders live alongside Pending in the active list - they're held
                  // commitments waiting on payment / promotion to Preparing.
                  const activeOrders = orders.filter(o => ['Reserved','Pending','Preparing','Ready','Partially Delivered'].includes(o.status));
                  if (activeOrders.length === 0) return null;
                  const tableMap = {};
                  activeOrders.forEach(o => {
                    const t = o.table || 'Unknown';
                    if (!tableMap[t]) tableMap[t] = { table: t, count: 0, status: o.status };
                    tableMap[t].count++;
                    // Worst/most active status wins
                    const rank = { Pending: 4, Preparing: 3, Ready: 2, 'Partially Delivered': 1 };
                    if ((rank[o.status] || 0) > (rank[tableMap[t].status] || 0)) tableMap[t].status = o.status;
                  });
                  const tables = Object.values(tableMap).sort((a,b) => a.table.localeCompare(b.table));
                  return (
                    <div className="mb-4 flex flex-wrap gap-2 items-center">
                      <span className="text-[11px] text-fg/65 font-semibold shrink-0">{BUSINESS_TYPE === 'log' ? 'Active' : 'Active tables'}</span>
                      {tables.map(({ table, count, status }) => (
                        <button key={table}
                          onClick={() => { setOrderFilter('All'); setOrderSearch(table); }}
                          title={`${count} order${count !== 1 ? 's' : ''} - click to filter`}
                          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border transition hover:opacity-90
                            ${ORDER_STATUS_TONE[status] || 'bg-orange-500/15 text-warning'} border-transparent`}>
                          {table}
                          {count > 1 && <span className="bg-white/20 rounded px-1">{count}</span>}
                        </button>
                      ))}
                    </div>
                  );
                })()}

                {/* Capped at 3 columns even on the widest screens - a 4th
                    column left each order card too narrow for its item
                    names/discount rows to lay out without squeezing. */}
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 items-start">
                  {displayOrders.length === 0 ? (
                    <div className="col-span-full flex flex-col items-center justify-center py-20 px-6 text-center">
                      <div className="w-16 h-16 rounded-2xl bg-surface-2 border border-white/5 flex items-center justify-center mb-5">
                        <ShoppingCart size={28} className="text-brand-text" />
                      </div>
                      <p className="text-fg/80 font-black uppercase tracking-widest text-sm mb-1.5">
                        No orders in {departmentFilter === 'All' ? 'any' : departmentFilter} queue
                      </p>
                      <p className="text-fg/70 text-xs mb-6 max-w-xs">
                        New orders appear here instantly, whether staff ring them up or customers order by QR.
                      </p>
                      <button
                        onClick={() => setIsPosOpen(true)}
                        className="px-6 py-2.5 bg-brand text-on-brand rounded-lg text-xs font-black uppercase tracking-widest hover:bg-brand-dark transition shadow-md flex items-center gap-2"
                      >
                        <Plus size={16} /> Start a Manual Order
                      </button>
                    </div>
                  ) : (orderFilter === 'Reserved'
                    // Reservations by the day they are for, soonest first; undated last.
                    ? [...displayOrders].sort((a, b) => (a.reservedFor ? new Date(a.reservedFor).getTime() : Infinity) - (b.reservedFor ? new Date(b.reservedFor).getTime() : Infinity))
                    : displayOrders).map(order => {
                    // Items scoped to current department view (or all items when in All view)
                    const viewItems      = departmentFilter !== 'All'
                      ? order.items.filter(i => departmentOf(i) === departmentFilter)
                      : order.items;
                    const allDelivered   = order.items.length > 0 && order.items.every(i => i.itemStatus === 'Delivered');
                    const deliveredCount = viewItems.filter(i => i.itemStatus === 'Delivered').length;
                    const allDeptDone    = viewItems.length > 0 && viewItems.every(i => i.itemStatus === 'Finished' || i.itemStatus === 'Delivered');
                    const deptDoneCount  = viewItems.filter(i => i.itemStatus === 'Finished' || i.itemStatus === 'Delivered').length;
                    const isUpdating = !!updatingOrders[order._id];
                    const compEntry = compOverride[order._id];
                    const isComp = compEntry !== undefined ? compEntry.isComplimentary : order.isComplimentary;
                    const compEmpName = compEntry !== undefined ? compEntry.employeeName : (order.employeeName || '');
                    const displayDiscount = isComp ? order.subtotal : (order.discount || 0);
                    const displayTotal = isComp ? 0 : order.total;
                    // Only an order partly returned: a fully refunded one shows what it was.
                    const refundedOff = !isComp && afterRefund(order) !== order ? Number(order.refundedAmount) || 0 : 0;
                    const statusBorderColor =
                      order.status === 'Completed'           ? 'border-l-green-600' :
                      order.status === 'Ready'               ? 'border-l-blue-500' :
                      order.status === 'Partially Delivered' ? 'border-l-orange-500' :
                      order.status === 'Preparing'           ? 'border-l-yellow-500' :
                      order.status === 'Refunded'            ? 'border-l-purple-500' :
                      (order.status === 'Cancelled' || order.status === 'Voided') ? 'border-l-gray-600' :
                      'border-l-red-500';
                    return (
                      <div key={order._id} className={`bg-surface rounded-xl border border-l-4 flex flex-col shadow-sm transition-all
                        ${allDeptDone && order.status !== 'Completed' ? 'border-green-500/30 border-l-green-500' : `border-white/5 ${statusBorderColor}`}
                        ${(order.status === 'Cancelled' || order.status === 'Voided' || order.status === 'Refunded') ? 'opacity-60' : ''}`}>

                        {/* HEADER - number and actions on one line, then who and
                            how, then status. Only the chevron collapses. */}
                        <div className="px-4 pt-3.5 pb-3 flex flex-col gap-1.5">
                          <div className="flex items-center justify-between gap-2">
                            {order.transferRef ? (
                              <span className="flex flex-col leading-tight">
                                <span className="text-brand-text font-black text-sm whitespace-nowrap tabular-nums" title="Sent as a stock transfer">{order.transferRef}</span>
                                <span className="text-[10px] font-bold uppercase tracking-wider text-fg/55">Stock transfer</span>
                              </span>
                            ) : order.editedByClientAt && order.status !== 'Cancelled' ? (
                              <span className="flex flex-col leading-tight">
                                <span className="text-fg font-black text-sm whitespace-nowrap tabular-nums">{order.orderNumber}</span>
                                <span className="text-[10px] font-bold uppercase tracking-wider text-warning" title="The client changed this order from the portal - check the items before preparing">
                                  Edited by client · {new Date(order.editedByClientAt).toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                                </span>
                              </span>
                            ) : order.status === 'Cancelled' ? (
                              <span className="flex flex-col leading-tight">
                                <span className="text-fg font-black text-sm whitespace-nowrap tabular-nums">{order.orderNumber}</span>
                                <span className={`text-[10px] font-bold uppercase tracking-wider ${order.cancelledByClient ? 'text-warning' : 'text-fg/55'}`}
                                  title={order.cancelledBy ? `Cancelled by ${order.cancelledBy}` : undefined}>
                                  {order.cancelledByClient ? 'Cancelled by client' : 'Cancelled by us'}{order.cancelledBy ? ` · ${order.cancelledBy}` : ''}
                                </span>
                              </span>
                            ) : <span className="text-fg font-black text-sm whitespace-nowrap tabular-nums">{order.orderNumber}</span>}
                            <div className="flex items-center gap-0.5 flex-shrink-0 text-fg/65">
                              {order.isParked && (
                                <button onClick={() => resumeParked(order._id)} className="mr-1 px-2.5 py-1 bg-brand text-on-brand rounded-md text-[10px] font-black uppercase tracking-wider hover:bg-brand/90 transition flex items-center gap-1">
                                  <ShoppingCart size={12} /> Resume
                                </button>
                              )}
                              {canAmend(order) && (order.clientId || order.clientAccountId) && (
                                <button onClick={() => holdStock(order)} className="p-1.5 rounded-md hover:bg-white/10 hover:text-fg transition" title="Hold this order's stock for the client - a held order is not closed at midnight" aria-label="Hold stock for this order">
                                  <Lock size={14} />
                                </button>
                              )}
                              {canAmend(order) && (
                                <button onClick={() => openAmend(order)} className="p-1.5 rounded-md hover:bg-white/10 hover:text-fg transition" title="Amend order (before completion)" aria-label="Amend order">
                                  <Edit size={14} />
                                </button>
                              )}
                              {order.transferRef ? (
                                <button onClick={() => printTransferOf(order)} className="p-1.5 rounded-md hover:bg-white/10 hover:text-fg transition" title={`Print stock transfer slip ${order.transferRef}`} aria-label="Print stock transfer slip">
                                  <Printer size={14} />
                                </button>
                              ) : (<>
                              <button onClick={() => printKitchenTicket(order)} className="p-1.5 rounded-md hover:bg-white/10 hover:text-fg transition" title={`${SEND_TARGET} ticket (no prices)`} aria-label={`Print ${SEND_TARGET} ticket`}>
                                <ChefHat size={14} />
                              </button>
                              {BUSINESS_TYPE !== 'log' ? (
                                <button onClick={() => printOrderSlip(order)} className="p-1.5 rounded-md hover:bg-white/10 hover:text-fg transition" title="Print receipt" aria-label="Print receipt">
                                  <Printer size={14} />
                                </button>
                              ) : (
                                <>
                                  <button onClick={() => printBillingStatement(order)} className="p-1.5 rounded-md hover:bg-white/10 hover:text-fg transition" title="Print billing statement" aria-label="Print billing statement">
                                    <FileText size={14} />
                                  </button>
                                  <button onClick={() => printDeliveryReceipt(order)} className="p-1.5 rounded-md hover:bg-white/10 hover:text-fg transition" title="Print delivery receipt (original + duplicate)" aria-label="Print delivery receipt">
                                    <Truck size={14} />
                                  </button>
                                </>
                              )}
                              </>)}
                              {departmentFilter === 'All' && canDelete(order) && (
                                <button onClick={() => deleteOrder(order)}
                                  className="p-1.5 rounded-md hover:bg-red-500/15 hover:text-danger transition"
                                  title={order.status === 'Completed' ? 'Void order (completed - it is on the books)' : 'Delete order (entered by mistake)'}
                                  aria-label={order.status === 'Completed' ? 'Void order' : 'Delete order'}>
                                  <Trash2 size={14} />
                                </button>
                              )}
                              <button
                                onClick={() => setCollapsedOrders(prev => ({ ...prev, [order._id]: !prev[order._id] }))}
                                className="p-1.5 rounded-md hover:bg-white/10 hover:text-fg transition"
                                aria-label={collapsedOrders[order._id] ? 'Expand order' : 'Collapse order'}
                              >
                                {collapsedOrders[order._id] ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
                              </button>
                            </div>
                          </div>
                          {(order.customerName || order.table) && (
                            <p className="text-[13px] leading-snug min-w-0">
                              {order.customerName && <span className="text-fg font-semibold">{order.customerName}</span>}
                              {order.customerName && order.table && <span className="text-fg/65"> · </span>}
                              {order.table && <span className="text-fg/65">{order.table}</span>}
                            </p>
                          )}
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${ORDER_STATUS_TONE[order.status] || 'bg-white/10 text-fg/70'}`}>{order.status}</span>
                            {isUnpaidOnAccount(order) && (
                              <span title="Sent without payment - the owner records it in Reports → Receivables when it is paid"
                                className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/15 text-warning">
                                Not paid yet
                              </span>
                            )}
                            {(order.revision > 0 || ['Completed', 'Cancelled', 'Voided', 'Refunded'].includes(order.status)) && (
                              <button type="button" onClick={(e) => { e.stopPropagation(); setHistoryFor(order); }}
                                title="See every revision and how this order ended"
                                className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-sky-500/15 text-info hover:bg-sky-500/30 underline underline-offset-2">
                                {order.revision > 0 ? `Rev ${order.revision} · History` : 'History'}
                              </button>
                            )}
                            {allDeptDone && order.status !== 'Completed' && (
                              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-green-500/15 text-success flex items-center gap-1">
                                <CheckCircle size={10}/> All done
                              </span>
                            )}
                            <span className="ml-auto flex flex-col items-end leading-tight">
                              <span className="text-fg/65 text-[10px] tabular-nums" title="Entered">{
                                // A backdated sale has a day, not a time; a past order needs its day.
                                order.isBackdated ? new Date(order.createdAt).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' })
                                  : new Date(order.createdAt).toDateString() === new Date().toDateString() ? new Date(order.createdAt).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})
                                  : new Date(order.createdAt).toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                              {/* The day it was billed - what the billing statement and DR print. */}
                              {order.completedAt && !order.isBackdated && (
                                <span className="text-success text-[10px] font-bold tabular-nums" title="Billed (completed) - the date on the billing statement">
                                  Billed {new Date(order.completedAt).toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                                </span>
                              )}
                            </span>
                          </div>
                          {order.orderNotes && (
                            <p className="text-[11px] text-fg/85 bg-yellow-500/10 border-l-2 border-yellow-500/60 rounded-r px-2 py-1 italic">
                              {order.orderNotes}
                            </p>
                          )}
                        </div>

                        {/* DELIVERY / PICKUP DETAILS - only when there is something to show. */}
                        {['Manual Delivery','Pickup','Grab Delivery','Foodpanda','Lalamove'].includes(order.table)
                          && (order.customerPhone || order.deliveryAddress || order.deliveryFee > 0 || order.scheduledTime || order.dispatchStatus) && (
                          <dl className="mx-4 mb-3 grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 text-[11px]">
                            {order.customerPhone && <><dt className="text-fg/65">Phone</dt><dd className="text-fg/85 tabular-nums">{order.customerPhone}</dd></>}
                            {order.deliveryAddress && <><dt className="text-fg/65">Address</dt><dd className="text-fg/85">{order.deliveryAddress}</dd></>}
                            {(order.charges || []).length > 1
                              ? order.charges.map(c => <React.Fragment key={c.label}><dt className="text-fg/65">{c.label}</dt><dd className="text-fg/85 tabular-nums">₱{Number(c.amount).toFixed(2)}</dd></React.Fragment>)
                              : order.deliveryFee > 0 && <><dt className="text-fg/65">{order.feeLabel || 'Delivery fee'}</dt><dd className="text-fg/85 tabular-nums">₱{order.deliveryFee.toFixed(2)}</dd></>}
                            {order.scheduledTime && <><dt className="text-fg/65">Scheduled</dt><dd className="text-fg/85">{order.scheduledTime}</dd></>}
                            {/* DISPATCH PIPELINE */}
                            {order.dispatchStatus && (
                              <div className="col-span-2 flex items-center gap-1.5 flex-wrap pt-1.5 mt-0.5 border-t border-white/5">
                                <span className="text-fg/65">Dispatch</span>
                                {(['Preparing','Out for Delivery','Awaiting Pickup','Delivered','Picked Up']).map(s => {
                                  const isActive = order.dispatchStatus === s;
                                  return (
                                    <button key={s} onClick={async () => {
                                      const res = await apiFetch(`/api/orders/${order._id}/dispatch`, { method: 'PATCH', body: JSON.stringify({ dispatchStatus: s }) });
                                      if (res.ok) fetchOrders();
                                    }} className={`px-2 py-0.5 rounded-full text-[10px] font-semibold transition ${isActive ? 'bg-brand text-on-brand' : 'bg-white/5 text-fg/65 hover:bg-white/10 hover:text-fg'}`}>
                                      {s}
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </dl>
                        )}

                        {!collapsedOrders[order._id] && (
                          <div className="px-4 pb-4 flex flex-col gap-3 border-t border-white/5 pt-3">
                            {/logistic/i.test(departmentFilter || '') && ['Preparing', 'Ready'].includes(order.status) && (
                              <button type="button" data-testid="pack-check" onClick={() => setPackOrder(order)}
                                className="w-full bg-white/8 text-fg/90 hover:bg-white/15 px-3 py-2 rounded-lg text-xs font-black uppercase tracking-wider transition">
                                Scan check
                              </button>
                            )}
                            {['Pending', 'Preparing', 'Ready'].includes(order.status) && (
                              <button type="button" data-testid="print-order-qr" onClick={async () => {
                                // One label for each unit in the order (in this view): 3x is three stickers.
                                const byId = new Map((products || []).map(p => [String(p._id), p]));
                                const list = [];
                                for (const i of order.items.filter(x => departmentFilter === 'All' || departmentOf(x) === departmentFilter)) {
                                  const code = String(i.productCode || byId.get(String(i.productId || ''))?.productCode || '').trim();
                                  const n = Math.max(1, Math.ceil(Number(i.quantity) || 1));
                                  if (code) for (let k = 0; k < n; k++) list.push({ productCode: code, name: i.name });
                                }
                                if (!list.length) return ui.alert('No product in this order has an item code.');
                                if (list.length > 100 && !(await ui.confirm({ title: `Print ${list.length} labels?`, message: `One per unit ordered: ${Math.ceil(list.length / 20)} A4 pages.`, confirmLabel: 'Print' }))) return;
                                printQrPdf(list);
                              }}
                                className="w-full bg-white/8 text-fg/90 hover:bg-white/15 px-3 py-2 rounded-lg text-xs font-black uppercase tracking-wider transition">
                                Print QR codes
                              </button>
                            )}
                            {/* Start prep is for the whole order (the lines in this
                                view); each line is then marked ready on its own. */}
                            {(order.status === 'Preparing' || order.status === 'Ready') && (() => {
                              const waiting = order.items
                                .map((item, idx) => ({ item, idx }))
                                .filter(({ item }) => item.itemStatus === 'Received' && (departmentFilter === 'All' || departmentOf(item) === departmentFilter));
                              if (waiting.length === 0) return null;
                              return (
                                <button type="button" data-testid="start-prep-all" onClick={() => startPrepAll(order, waiting.map(w => w.idx))}
                                  className="w-full bg-yellow-500/15 text-warning hover:bg-yellow-500/25 px-3 py-2 rounded-lg text-xs font-black uppercase tracking-wider transition">
                                  Start prep ({waiting.length} {waiting.length === 1 ? 'item' : 'items'})
                                </button>
                              );
                            })()}
                            <div className="space-y-2 max-h-64 overflow-y-auto custom-scrollbar pr-1">
                              {DEPARTMENTS.map(dept => {
                                const deptItems = order.items
                                  .map((item, idx) => ({ ...item, originalIdx: idx }))
                                  .filter(i => departmentOf(i) === dept);
                                if (deptItems.length === 0) return null;
                                if (departmentFilter !== 'All' && departmentFilter !== dept) return null;
                                return (
                                  <div key={dept}>
                                    <h4 className="text-[10px] uppercase text-fg/65 font-bold mb-1 tracking-wider">{dept}</h4>
                                    {deptItems.map(item => (
                                      <div key={item.originalIdx} className="py-1.5 border-b border-white/5 last:border-0">
                                        {/* Name always gets the FULL row width - a long product name
                                            competing side-by-side with the price/discount column was
                                            what squeezed both into an unreadable, overlapping mess on a
                                            narrow (phone-width) POS screen. Price/discount now gets its
                                            own row below instead, same idea as the SC/PWD cards. */}
                                        <span className={`block font-semibold text-sm leading-snug ${(order.status === 'Completed' ? Number(item.refundedQty) > 0 && keptQty(item) === 0 : item.itemStatus === 'Delivered') ? 'text-fg/70 line-through' : 'text-fg'}`}>
                                          {/* After a return: what they kept. All of it back, what was sold, struck out. */}
                                          {Number(item.refundedQty) > 0 && keptQty(item) > 0 ? keptQty(item) : item.quantity}x {item.name}
                                        </span>
                                        {Number(item.refundedQty) > 0 && (
                                          <span className="block text-[10px] font-bold text-warning mt-0.5">
                                            {keptQty(item) > 0 ? `${item.refundedQty} of ${item.quantity} returned` : 'Returned'}
                                          </span>
                                        )}
                                        {(item.fulfilledQty || 0) > 0 && (item.fulfilledQty || 0) < (item.quantity || 0) && (
                                          <span className="block text-[10px] font-black uppercase tracking-wider text-emerald-600 mt-0.5">
                                            {item.fulfilledQty} fulfilled · {Math.max(0, (item.quantity || 0) - (item.fulfilledQty || 0))} remaining
                                          </span>
                                        )}
                                        {(item.fulfilledQty || 0) >= (item.quantity || 0) && (item.quantity || 0) > 0 && order.status === 'Partially Fulfilled' && (
                                          <span className="text-[10px] font-black uppercase tracking-wider text-emerald-600 flex items-center gap-0.5 mt-0.5"><Check size={10} /> Fully fulfilled</span>
                                        )}
                                        <div className="flex items-center justify-end gap-1 mt-0.5">
                                            {(order.status === 'Preparing' || order.status === 'Ready') ? (
                                              <>
                                                {item.itemStatus === 'Received' && (
                                                  <span className="text-fg/60 text-[10px] font-bold uppercase">Waiting</span>
                                                )}
                                                {item.itemStatus === 'Preparing' && (
                                                  <button onClick={() => updateItemStatus(order, item.originalIdx, 'Finished')} className="bg-brand/15 text-brand-text hover:bg-brand/25 px-2.5 py-0.5 rounded-full text-[10px] font-bold transition">Mark ready</button>
                                                )}
                                                {item.itemStatus === 'Finished' && departmentFilter === 'All' && (
                                                  <button onClick={() => updateItemStatus(order, item.originalIdx, 'Delivered')} className="bg-green-500/15 text-success hover:bg-green-500/25 px-2.5 py-0.5 rounded-full text-[10px] font-bold transition flex items-center gap-1">
                                                    <Truck size={10} /> Give
                                                  </button>
                                                )}
                                                {item.itemStatus === 'Finished' && departmentFilter !== 'All' && (
                                                  <span className="text-brand-text text-[10px] font-black uppercase flex items-center gap-0.5"><CheckCircle size={10} /> Done</span>
                                                )}
                                                {item.itemStatus === 'Delivered' && (
                                                  <span className="text-green-500/50 text-[10px] font-black uppercase flex items-center gap-0.5"><Check size={10} /> Given</span>
                                                )}
                                              </>
                                            ) : (
                                              (() => {
                                                // Effective discount = MAX of per-product/per-client discount
                                                // (server-resolved, saved as productDiscountPercent) and the
                                                // per-item cashier override (discountPercent). We show the
                                                // higher one so the customer always gets the better rate.
                                                const lineGross = (item.price + (item.selectedAddOns?.reduce((s, a) => s + Number(a.price), 0) || 0)) * (Number(item.refundedQty) > 0 ? keptQty(item) : item.quantity);
                                                const prodPct  = Number(item.productDiscountPercent || 0);
                                                const itemPct  = Number(item.discountPercent || 0);
                                                const effPct   = Math.max(prodPct, itemPct);
                                                const isClientRate = prodPct > 0 && prodPct >= itemPct;
                                                // Pricing edits stay in the general "All" queue only - a
                                                // department-filtered fulfillment view (Logistics, Warehouse,
                                                // Kitchen, Bar) is meant to be read-only on price, same as the
                                                // Promo/Complimentary controls elsewhere in this card.
                                                const canEditPct = order.status === 'Pending' && departmentFilter === 'All' && (discountsOpen[order._id] || itemPct > 0);
                                                return (
                                                  <div className="flex flex-col items-end gap-1">
                                                    {/* Discount context sits ABOVE the price, only when one
                                                        actually applies - a card with no discounted items
                                                        reads as a plain, quiet price list instead of every
                                                        row carrying a redundant "0%" edit box. */}
                                                    {effPct > 0 && (
                                                      <div className="flex items-center gap-1.5">
                                                        <span className="text-fg/65 line-through text-[10px] font-mono">₱{lineGross.toFixed(2)}</span>
                                                        <span title={isClientRate ? 'Set by a pricing rule: client rate, customer tier, or bulk quantity break' : 'Discount entered at the register'} className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${isClientRate ? 'bg-emerald-500/15 text-success' : 'bg-amber-500/15 text-warning'}`}>
                                                          {isClientRate ? `Price rule −${effPct}%` : `Cashier −${effPct}%`}
                                                        </span>
                                                      </div>
                                                    )}
                                                    <div className="flex items-center gap-1.5">
                                                      <span className={`font-mono font-bold text-sm ${effPct > 0 ? 'text-brand-text' : 'text-fg'}`}>
                                                        ₱{(lineGross * (1 - effPct / 100)).toFixed(2)}
                                                      </span>
                                                      {canEditPct && (
                                                        <LineDiscountInput
                                                          unitPrice={lineGross / (item.quantity || 1)}
                                                          percent={item.discountPercent}
                                                          onPercent={v => applyItemDiscount(order._id, item.originalIdx, v)}
                                                          onPrice={v => applyItemDiscount(order._id, item.originalIdx, v, 'price')}
                                                        />
                                                      )}
                                                    </div>
                                                  </div>
                                                );
                                              })()
                                            )}
                                        </div>
                                        {item.isCombo && (item.comboItems || []).length > 0 && (
                                          <div className="pl-5 mt-1 space-y-0.5">
                                            {item.comboItems.map((c, cIdx) => (
                                              <div key={cIdx} className="flex items-center gap-1 text-[10px] text-brand-text">
                                                <ChevronRight size={8} className="flex-shrink-0" /> {c.quantity > 1 ? `${c.quantity}× ` : ''}{c.name}{c.sizeName ? ` (${c.sizeName})` : ''}
                                              </div>
                                            ))}
                                          </div>
                                        )}
                                        {item.selectedAddOns && item.selectedAddOns.length > 0 && (
                                          <div className="pl-5 mt-1 space-y-0.5">
                                            {item.selectedAddOns.map((addon, aIdx) => (
                                              <div key={aIdx} className="flex justify-between items-center text-[10px] text-fg/70">
                                                <span className="flex items-center gap-1">
                                                  <ChevronRight size={8} className="flex-shrink-0" /> {addon.name} <span className="opacity-70">(+₱{addon.price})</span>
                                                </span>
                                                {order.status === 'Pending' && (
                                                  <button onClick={() => removeAddOnFromOrder(order, item.originalIdx, aIdx)} className="text-fg/70 hover:text-danger transition p-0.5 rounded">
                                                    <X size={10} />
                                                  </button>
                                                )}
                                              </div>
                                            ))}
                                          </div>
                                        )}
                                      </div>
                                    ))}
                                  </div>
                                );
                              })}
                            </div>

                            {order.status === 'Pending' && departmentFilter === 'All' && (() => {
                              const it = cardOpenItem[order._id];
                              return (
                                <div className="border-t border-white/5 pt-2.5">
                                  {!it ? (
                                    <button type="button" onClick={() => setCardItem(order._id, { name: '', price: '', qty: 1, department: departments[0] || '' })}
                                      className="w-full text-[10px] font-bold uppercase tracking-wider text-brand-text border border-dashed border-brand/40 rounded-lg py-1.5 hover:bg-brand/10 transition">
                                      + Item not on the menu
                                    </button>
                                  ) : (
                                    <form onSubmit={e => addOpenItemToOrder(e, order)} className="bg-white/5 border border-white/10 rounded-lg p-2.5 space-y-2">
                                      <input autoFocus value={it.name} onChange={e => setCardItem(order._id, { name: e.target.value })} maxLength={120}
                                        placeholder="What is it?" aria-label="Item name"
                                        className="w-full bg-page-bg border border-white/10 rounded-lg px-2.5 py-2 text-fg text-xs font-bold outline-none focus:border-brand/50" />
                                      <div className="flex gap-2">
                                        <input type="number" min="0" step="0.01" value={it.price} onChange={e => setCardItem(order._id, { price: e.target.value })}
                                          placeholder="Price ₱" aria-label="Price"
                                          className="w-1/2 bg-page-bg border border-white/10 rounded-lg px-2.5 py-2 text-fg text-xs font-bold outline-none focus:border-brand/50" />
                                        <input type="number" min="1" step="1" value={it.qty} onChange={e => setCardItem(order._id, { qty: e.target.value })}
                                          placeholder="Qty" aria-label="Quantity"
                                          className="w-1/4 bg-page-bg border border-white/10 rounded-lg px-2.5 py-2 text-fg text-xs font-bold outline-none focus:border-brand/50" />
                                        {departments.length > 1 && (
                                          <select value={it.department} onChange={e => setCardItem(order._id, { department: e.target.value })} aria-label="Made by"
                                            className="w-1/4 bg-page-bg border border-white/10 rounded-lg px-1.5 py-2 text-fg text-xs font-bold outline-none">
                                            {departments.map(d => <option key={d} value={d}>{d}</option>)}
                                          </select>
                                        )}
                                      </div>
                                      <div className="flex gap-2">
                                        <button type="button" onClick={() => setCardItem(order._id, null)} className="flex-1 bg-white/5 text-fg/80 rounded-lg py-1.5 text-[11px] font-bold uppercase tracking-wider">Cancel</button>
                                        <button type="submit" className="flex-1 bg-brand text-on-brand rounded-lg py-1.5 text-[11px] font-black uppercase tracking-wider">Add to order</button>
                                      </div>
                                      <p className="text-[10px] text-fg/65">Not on the menu, so nothing is taken from stock. Add it in Menu Setup if it is sold often.</p>
                                    </form>
                                  )}
                                </div>
                              );
                            })()}

                            {order.status === 'Pending' && departmentFilter === 'All' && (
                              <div className="flex flex-col gap-1.5 border-t border-white/5 pt-2.5">
                                {isComp ? (
                                  /* ── APPLIED STATE: audit badge ── */
                                  <div className="flex items-start gap-2 bg-white/3 border border-white/10 rounded-lg p-2">
                                    <Gift size={12} className="text-fg/70 flex-shrink-0 mt-0.5" />
                                    <div className="flex-1 min-w-0 space-y-0.5">
                                      <div className="flex items-center gap-2">
                                        <span className="text-fg/70 text-[10px] font-black uppercase tracking-wider">Complimentary</span>
                                        {order.complimentaryReferenceNumber && (
                                          <span className="text-fg/70 text-[10px] font-mono">{order.complimentaryReferenceNumber}</span>
                                        )}
                                      </div>
                                      <div className="text-fg/70 text-[10px]">
                                        <span className="text-fg/70">Reason:</span> {COMP_REASON_LABELS[order.complimentaryReasonType] || '-'}
                                      </div>
                                      {order.complimentaryReasonNote && (
                                        <div className="text-fg/70 text-[10px] italic truncate">&ldquo;{order.complimentaryReasonNote}&rdquo;</div>
                                      )}
                                      <div className="text-fg/70 text-[10px]">
                                        <span className="text-fg/65">For:</span> {compEmpName} &nbsp;·&nbsp; <span className="text-fg/65">By:</span> {order.complimentaryApprovedBy || activeAdmin?.name || '-'}
                                      </div>
                                      {order.complimentaryApprovedAt && (
                                        <div className="text-fg/65 text-[10px]">{formatDateTime(order.complimentaryApprovedAt)}</div>
                                      )}
                                    </div>
                                    {can('orders.comp') && <button onClick={() => removeComplimentary(order._id)} className="flex-shrink-0 bg-red-700 hover:bg-red-800 text-white p-1 rounded font-black transition" title="Remove Complimentary">
                                      <X size={12} />
                                    </button>}
                                  </div>
                                ) : (
                                  /* ── PENDING STATE: collapsed by default - just a toggle
                                      until someone actually needs to comp this order. ── */
                                  !can('orders.comp') ? null : <div className="flex flex-col gap-1.5">
                                    <button
                                      onClick={() => setCompFormOpen(prev => ({ ...prev, [order._id]: !prev[order._id] }))}
                                      className="flex items-center gap-1.5 text-left hover:opacity-80 transition"
                                    >
                                      <Gift size={10} className="text-fg/70 flex-shrink-0" />
                                      <span className="text-fg/65 text-[10px] font-bold uppercase tracking-wider">Mark Complimentary</span>
                                      {compFormOpen[order._id] ? <ChevronUp size={12} className="text-fg/70" /> : <ChevronDown size={12} className="text-fg/70" />}
                                    </button>
                                    {!compFormOpen[order._id] ? null : (
                                    <div className="flex flex-col gap-1.5 bg-white/[0.03] border border-white/10 rounded-lg p-2">
                                    {/* Reason type - REQUIRED */}
                                    <select
                                      className="w-full bg-surface-2 border border-white/10 text-fg text-[10px] rounded p-1.5 outline-none font-semibold"
                                      value={compReasonTypes[order._id] || ''}
                                      onChange={(e) => setCompReasonTypes(prev => ({ ...prev, [order._id]: e.target.value }))}
                                    >
                                      <option value="">- Select Reason Type (required) -</option>
                                      {Object.entries(COMP_REASON_LABELS).map(([key, label]) => (
                                        <option key={key} value={key}>{label}</option>
                                      ))}
                                    </select>
                                    {/* Optional note */}
                                    <input
                                      type="text"
                                      placeholder="Additional note (optional)..."
                                      className="w-full bg-surface-2 border border-white/10 text-fg text-[10px] rounded p-1.5 outline-none"
                                      value={compReasonNotes[order._id] || ''}
                                      onChange={(e) => setCompReasonNotes(prev => ({ ...prev, [order._id]: e.target.value }))}
                                    />
                                    {/* Beneficiary override + apply button */}
                                    <div className="flex items-center gap-1.5">
                                      <select
                                        className="flex-1 min-w-0 bg-surface-2 border border-white/10 text-fg text-[10px] rounded p-1.5 outline-none"
                                        value={compSelections[order._id] || ''}
                                        onChange={(e) => setCompSelections({ ...compSelections, [order._id]: e.target.value })}
                                      >
                                        <option value="">For: {activeAdmin?.name || 'You'} (default)</option>
                                        {users.map(u => <option key={u._id} value={u.name}>For: {u.name}</option>)}
                                      </select>
                                      <button
                                        onClick={() => applyComplimentary(order._id)}
                                        className="flex-shrink-0 bg-yellow-400 hover:bg-yellow-300 text-gray-900 px-2.5 py-1.5 rounded font-black text-[10px] uppercase tracking-wider transition flex items-center gap-1"
                                      >
                                        <Check size={12} /> Apply
                                      </button>
                                    </div>
                                    </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            )}

                            {departmentFilter === 'All' && (<div className="border-t border-white/5 pt-3 space-y-1.5">
                              {(Number(order.refundedAmount) > 0 || order.status === 'Refunded') && (
                                <div className="rounded-lg border border-orange-500/30 bg-orange-500/10 px-2.5 py-2 text-[11px] text-fg space-y-0.5">
                                  <p className="flex justify-between font-bold"><span>{order.status === 'Refunded' ? 'Refunded' : 'Partly refunded'}</span><span className="font-mono">{formatPeso(Number(order.refundedAmount) || 0)}</span></p>
                                  {(order.refundHistory || []).map((r, ri) => (
                                    <p key={ri} className="text-fg/75">
                                      {new Date(r.at).toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} · {(r.items || []).map(i => `${i.qty} × ${i.name}`).join(', ')} · {formatPeso(Number(r.amount) || 0)} · {r.reason}{r.by ? ` (${r.by})` : ''}
                                    </p>
                                  ))}
                                  {!(order.refundHistory || []).length && order.voidReason && <p className="text-fg/75">{order.voidReason}</p>}
                                </div>
                              )}
                              {order.status === 'Completed' && order.paymentMethod && (
                                <div className="flex justify-between text-[11px] text-fg">
                                  <span>Payment</span>
                                  <span className="font-mono text-brand-text font-bold">{order.paymentMethod}</span>
                                </div>
                              )}
                              {/* Gross earns its own line only when something has
                                  come off. Printing it above an identical Total is
                                  two rows saying one thing. */}
                              {Math.abs(order.subtotal - displayTotal) > 0.005 && (
                                <div className="flex justify-between text-[11px] text-fg/65">
                                  <span>Gross</span><span className="font-mono">₱{order.subtotal.toFixed(2)}</span>
                                </div>
                              )}
                              {vatOn && (
                                <div className="flex justify-between items-center text-[11px] text-fg">
                                  <div className="flex items-center gap-2">
                                    {/* Rate comes from the ORDER, not from settings - an order rung
                                        up before VAT was switched on genuinely carries 0%. */}
                                    <span>VAT ({order.vatRate > 0 ? (order.vatRate * 100).toFixed(0) : 0}%)</span>
                                    {/* Read-only. VAT is configured in Settings and exemption comes
                                        from the SC/PWD control below - there is no per-order VAT
                                        switch, because a cashier silently zeroing output VAT on one
                                        sale is exactly what a tax audit looks for. */}
                                    {order.isVatExempt && (
                                      <span className="bg-amber-400/15 border border-amber-400/30 text-warning px-1.5 py-0.5 rounded text-[10px] uppercase font-black">
                                        SC/PWD Exempt
                                      </span>
                                    )}
                                  </div>
                                  <span className="font-mono">₱{order.vatAmount.toFixed(2)}</span>
                                </div>
                              )}
                              {(() => {
                                const promoDiscounts = discounts.filter(d => !d.isSCPWD && !d.name.toLowerCase().match(/pwd|senior/));
                                const scpwdDiscounts = discounts.filter(d => d.name.toLowerCase().match(/pwd|senior/));
                                const hasScpwd = order.items.some(i => i.discountPercent > 0);
                                const hasPromo = order.discountPercent > 0 && order.discountType !== 'SC/PWD';
                                const anyDiscount = hasPromo || hasScpwd || displayDiscount > 0;
                                const open = discountsOpen[order._id] ?? anyDiscount;
                                // Nothing to offer and nothing applied: say so in one
                                // quiet line rather than rendering an empty control.
                                if (order.status !== 'Pending' && !anyDiscount) return null;
                                return (
                                  <>
                                    {order.status === 'Pending' && (
                                      <button
                                        onClick={() => setDiscountsOpen(prev => ({ ...prev, [order._id]: !open }))}
                                        className="w-full flex items-center justify-between text-[10px] uppercase tracking-wider text-fg/65 hover:text-fg transition py-0.5"
                                      >
                                        <span className="flex items-center gap-1.5">
                                          <Tag size={10} />
                                          {anyDiscount ? 'Discount applied' : 'Add a discount'}
                                        </span>
                                        <span className="flex items-center gap-1.5">
                                          {/* Only while shut - the row below shows the
                                              same figure once it is open. */}
                                          {!open && displayDiscount > 0 && (
                                            <span className="text-danger font-mono">-₱{displayDiscount.toFixed(2)}</span>
                                          )}
                                          {open ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                                        </span>
                                      </button>
                                    )}
                                    {(open || order.status !== 'Pending') && (
                                    <div className="flex justify-between items-center text-[11px] text-fg border-b border-white/5 pb-1.5">
                                      <div className="flex items-center gap-2 flex-1 pr-2">
                                        <span className="whitespace-nowrap uppercase tracking-wider text-[10px]">Promo</span>
                                        {order.status === 'Pending' && !hasScpwd && promoHints[order._id] && !(order.discountPercent > 0) && (
                                          <button
                                            type="button"
                                            title={`Eligible: ${promoHints[order._id].name}. Click to select it, then confirm.`}
                                            onClick={() => setDiscountInputs(prev => ({ ...prev, [order._id]: String(promoHints[order._id].percent) }))}
                                            className="shrink-0 text-[10px] font-black uppercase tracking-wider bg-amber-400 text-black rounded px-1.5 h-5"
                                          >
                                            ★ {promoHints[order._id].percent}%
                                          </button>
                                        )}
                                        {order.status === 'Pending' && (
                                          hasScpwd ? (
                                            <span className="text-[10px] text-fg italic ml-auto">SC/PWD active</span>
                                          ) : (
                                            <div className="flex flex-wrap gap-1 items-center flex-1 justify-end min-w-0">
                                              {(() => {
                                                // A preset or a typed percent feed the same value, so the
                                                // picker shows "Manual" once the cashier types their own.
                                                const cur = discountInputs[order._id] || '';
                                                const presets = [...promoDiscounts.map(d => String(d.percentage)), ...(promoHints[order._id] ? [String(promoHints[order._id].percent)] : [])];
                                                const isManual = cur !== '' && !presets.includes(String(cur));
                                                return (
                                              <>
                                              <select
                                                className="basis-full min-w-0 bg-page-bg border border-white/10 rounded px-1 text-[10px] text-fg outline-none h-6"
                                                value={isManual ? '__manual' : cur}
                                                onChange={(e) => { if (e.target.value !== '__manual') setDiscountInputs(prev => ({ ...prev, [order._id]: e.target.value })); }}
                                                aria-label="Promo discount"
                                              >
                                                <option value="">No promo</option>
                                                {isManual && <option value="__manual">Manual ({cur}%)</option>}
                                                {promoHints[order._id] && (
                                                  <option value={promoHints[order._id].percent}>
                                                    ★ {promoHints[order._id].name} ({promoHints[order._id].percent}%)
                                                  </option>
                                                )}
                                                {promoDiscounts.map(d => <option key={d._id} value={d.percentage}>{d.name} ({d.percentage}%)</option>)}
                                              </select>
                                              {/* Order-wide manual discount: the same percent off every
                                                  line, for a deal no preset covers. Confirmed with the
                                                  check button like a preset. */}
                                              <input
                                                type="number" min="0" max="100" step="0.01" inputMode="decimal"
                                                placeholder="%"
                                                value={isManual ? cur : ''}
                                                onChange={(e) => setDiscountInputs(prev => ({ ...prev, [order._id]: e.target.value }))}
                                                onKeyDown={(e) => { if (e.key === 'Enter') applyDiscount(order._id); }}
                                                aria-label="Manual discount percent for the whole order"
                                                title="Manual discount - percent off the whole order"
                                                className="w-12 bg-page-bg border border-white/10 rounded px-1 text-[10px] text-fg tabular-nums outline-none h-6 focus:border-brand"
                                              />
                                              {/* Or the total to charge, when a deal is agreed as a
                                                  price ("make it ₱950") rather than a percent. The
                                                  server works out the percent on the ticked items. */}
                                              {order.isVatInclusive !== false && !order.isVatExempt && (
                                                <input
                                                  type="number" min="0" step="0.01" inputMode="decimal"
                                                  placeholder="₱ off"
                                                  value={totalInputs[order._id] || ''}
                                                  onChange={(e) => setTotalInputs(prev => ({ ...prev, [order._id]: e.target.value }))}
                                                  onKeyDown={(e) => {
                                                    if (e.key === 'Enter' && String(totalInputs[order._id] || '').trim() !== '') {
                                                      applyDiscount(order._id, false, totalInputs[order._id]);
                                                      setTotalInputs(prev => ({ ...prev, [order._id]: '' }));
                                                    }
                                                  }}
                                                  aria-label="Amount off the whole order"
                                                  title="Or the amount in pesos to take off the order"
                                                  className="w-16 bg-page-bg border border-white/10 rounded px-1 text-[10px] text-fg tabular-nums outline-none h-6 focus:border-brand"
                                                />
                                              )}
                                              </>
                                                );
                                              })()}
                                              <button onClick={() => {
                                                  // A ₱ total typed in the second box wins - it used to apply only on Enter, so ✓ applied nothing.
                                                  const t = String(totalInputs[order._id] || '').trim();
                                                  if (t !== '') { applyDiscount(order._id, false, t); setTotalInputs(prev => ({ ...prev, [order._id]: '' })); }
                                                  else applyDiscount(order._id);
                                                }} title="Apply the discount" aria-label="Apply the discount" className="bg-accent hover:bg-accent/80 text-on-brand px-2 rounded font-black transition h-6 flex items-center border border-accent/20"><Check size={12} /></button>
                                              {order.discountPercent > 0 && order.discountType !== 'SC/PWD' && (
                                                <button onClick={() => applyDiscount(order._id, true)} className="bg-red-700 text-white px-2 rounded font-black h-6 border border-red-500 flex items-center"><X size={12} /></button>
                                              )}
                                            </div>
                                          )
                                        )}
                                      </div>
                                      <span className="text-danger whitespace-nowrap font-mono">-₱{displayDiscount.toFixed(2)}</span>
                                    </div>
                                    )}
                                    {open && scpwdDiscounts.length > 0 && order.status === 'Pending' && (
                                      <div className="border-b border-white/5 pb-1.5 space-y-1">
                                        {/* The discount belongs to a named card. Asked for here, while
                                            the customer is still at the counter - the sale will not
                                            complete without it. */}
                                        {hasScpwd && (() => {
                                          const entry = scPwdEntry?.[order._id] || {};
                                          const saved = order.scPwdName && order.scPwdIdNumber;
                                          return (
                                            <div className={`rounded-lg px-2 py-2 mb-1.5 border ${saved ? 'border-green-500/25 bg-green-500/5' : 'border-amber-500/40 bg-amber-500/5'}`}>
                                              {saved ? (
                                                <p className="text-[10px] text-fg/85">
                                                  <span className="font-bold">{order.scPwdKind || 'SC/PWD'}:</span> {order.scPwdName} · {order.scPwdIdNumber}
                                                </p>
                                              ) : (
                                                <>
                                                  <p className="text-[10px] font-bold text-warning mb-1.5">Card details required before payment</p>
                                                  <div className="flex flex-wrap gap-1.5">
                                                    <select value={entry.kind || 'Senior Citizen'}
                                                      onChange={e => setScPwdEntry(prev => ({ ...prev, [order._id]: { ...entry, kind: e.target.value } }))}
                                                      aria-label="Card type"
                                                      className="bg-page-bg border border-white/10 rounded px-1.5 py-1 text-[10px] text-fg outline-none">
                                                      <option>Senior Citizen</option>
                                                      <option>PWD</option>
                                                    </select>
                                                    <input type="text" value={entry.name || ''} placeholder="Cardholder name"
                                                      onChange={e => setScPwdEntry(prev => ({ ...prev, [order._id]: { ...entry, name: e.target.value } }))}
                                                      aria-label="Cardholder name"
                                                      className="flex-1 min-w-[110px] bg-page-bg border border-white/10 rounded px-2 py-1 text-[10px] text-fg outline-none focus:border-brand" />
                                                    <input type="text" value={entry.idNumber || ''} placeholder="ID number"
                                                      onChange={e => setScPwdEntry(prev => ({ ...prev, [order._id]: { ...entry, idNumber: e.target.value } }))}
                                                      aria-label="Card ID number"
                                                      className="w-[110px] bg-page-bg border border-white/10 rounded px-2 py-1 text-[10px] text-fg font-mono outline-none focus:border-brand" />
                                                    <button onClick={() => saveScPwdId?.(order._id)}
                                                      className="bg-brand text-on-brand px-2.5 py-1 rounded text-[10px] font-black uppercase tracking-wider hover:bg-brand/90 transition">
                                                      Save
                                                    </button>
                                                  </div>
                                                </>
                                              )}
                                            </div>
                                          );
                                        })()}
                                        {hasPromo ? (
                                          <span className="text-[10px] uppercase tracking-wider text-fg italic">SC/PWD - Promo active</span>
                                        ) : (
                                          <>
                                            <button
                                              onClick={() => setScpwdOpen(prev => ({ ...prev, [order._id]: !prev[order._id] }))}
                                              className="text-[10px] uppercase tracking-wider text-brand-text font-black flex items-center gap-1 hover:opacity-80 transition"
                                            >
                                              SC/PWD (per item) {scpwdOpen[order._id] ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
                                            </button>
                                            {scpwdOpen[order._id] && (
                                              // Fully stacked, one item per block - name gets the whole
                                              // row's width on its own line, controls sit on the row below.
                                              // A side-by-side layout (name + select sharing one row) left
                                              // almost no room for a real item name on a phone-width POS
                                              // screen: it either truncated into "1x SPEC…" or, worse, wrapped
                                              // one character per line when the available width collapsed.
                                              <div className="max-h-[180px] overflow-y-auto custom-scrollbar space-y-2 pt-1 pr-1">
                                                {order.items.map((item, idx) => (
                                                  <div key={idx} className="bg-white/[0.03] rounded-lg px-2 py-1.5">
                                                    <span className="block text-[11px] text-fg font-semibold leading-snug">{item.quantity}x {item.name}</span>
                                                    <div className="flex items-center justify-end gap-1.5 mt-1">
                                                      {item.discountPercent > 0 && (
                                                        <span className="text-brand-text font-mono text-[10px] whitespace-nowrap font-bold">-{item.discountPercent}%</span>
                                                      )}
                                                      <select
                                                        className="bg-page-bg border border-white/10 rounded text-[10px] text-fg outline-none px-1.5 py-1 h-7 cursor-pointer w-[110px]"
                                                        value={item.discountPercent || ''}
                                                        onChange={(e) => applyItemDiscount(order._id, idx, e.target.value)}
                                                      >
                                                        <option value="">No disc</option>
                                                        {scpwdDiscounts.map(d => (
                                                          <option key={d._id} value={d.percentage}>{d.name} ({d.percentage}%)</option>
                                                        ))}
                                                      </select>
                                                    </div>
                                                  </div>
                                                ))}
                                              </div>
                                            )}
                                          </>
                                        )}
                                      </div>
                                    )}
                                  </>
                                );
                              })()}
                              {refundedOff > 0 && (<>
                                <div className="flex justify-between text-[11px] text-fg/70"><span>Original total</span><span className="font-mono">{formatPeso(displayTotal)}</span></div>
                                <div className="flex justify-between text-[11px] text-warning"><span>Less returned</span><span className="font-mono">-{formatPeso(refundedOff)}</span></div>
                              </>)}
                              <div className="flex justify-between items-baseline font-black text-base pt-2 border-t border-white/5">
                                <span className="text-fg">{refundedOff > 0 ? 'Total after return' : 'Total'}</span>
                                <span className="text-fg tabular-nums">₱{(displayTotal - refundedOff).toFixed(2)}</span>
                              </div>
                            </div>)}

                            <div className={`flex flex-col gap-2 ${isUpdating ? 'opacity-50 pointer-events-none' : ''}`}>
                              {/* Cafe, dine-in, still open: serve in the bar's own cups? */}
                              {BUSINESS_TYPE === 'fb' && departmentFilter === 'All' && isDineInOrder(order)
                                && ['Pending', 'Preparing', 'Ready'].includes(order.status) && (
                                <button type="button" onClick={() => setOrderBarCups(order, !order.useBarCups)} aria-pressed={!!order.useBarCups}
                                  title="Serve in the bar's own cups - take-out cups, lids and straws are not taken from stock when this order is completed."
                                  className={`flex items-center justify-between gap-3 px-3 py-2 rounded-lg border text-left transition ${order.useBarCups ? 'bg-brand/10 border-brand/40' : 'bg-black/20 border-white/10'}`}>
                                  <span>
                                    <span className="text-xs font-bold text-fg block">Bar cups</span>
                                    <span className="text-[10px] text-fg/70 block">{order.useBarCups ? 'No take-out cups will be used' : 'Off - uses take-out cups'}</span>
                                  </span>
                                  <span className={`w-9 h-5 rounded-full shrink-0 relative transition ${order.useBarCups ? 'bg-brand' : 'bg-white/15'}`}>
                                    <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all ${order.useBarCups ? 'left-[18px]' : 'left-0.5'}`} />
                                  </span>
                                </button>
                              )}
                              {/* Completed in bar cups, and they are leaving with it after all. */}
                              {BUSINESS_TYPE === 'fb' && departmentFilter === 'All' && order.status === 'Completed' && barCupLines(order).length > 0 && (
                                takeOut?.orderId === order._id ? (
                                  <div className="flex flex-col gap-2 bg-black/20 border border-white/10 rounded-lg p-3">
                                    <p className="text-[10px] font-black uppercase tracking-widest text-fg/75">Make take-out - how many?</p>
                                    {barCupLines(order).map(l => {
                                      // Ticked = this drink is leaving; unticked stays dine-in.
                                      const picked = Number(takeOut.qty?.[l.index] ?? l.left) > 0;
                                      return (
                                      <div key={l.index} className="flex items-center justify-between gap-2">
                                        <label className="flex items-center gap-2 min-w-0 text-xs font-bold text-fg">
                                          <input type="checkbox" checked={picked} aria-label={`Take out ${l.name}`}
                                            onChange={e => setTakeOut(t => ({ ...t, qty: { ...t.qty, [l.index]: e.target.checked ? l.left : 0 } }))} />
                                          <span className="truncate" title={l.name}>{l.name} <span className="text-fg/65 font-normal">({l.left} dine-in)</span></span>
                                        </label>
                                        {picked && (
                                          <QtyInput value={Math.min(l.left, Number(takeOut.qty?.[l.index] ?? l.left)) || 1} max={l.left} label={`Take-out quantity of ${l.name}`}
                                            onChange={q => setTakeOut(t => ({ ...t, qty: { ...t.qty, [l.index]: q } }))} />
                                        )}
                                      </div>
                                      );
                                    })}
                                    <p className="text-[10px] text-fg/70">Takes the take-out cup, lid and straw for these from stock now.</p>
                                    <div className="flex gap-2">
                                      <button onClick={() => setTakeOut(null)} disabled={takeOut.busy} className="flex-1 border border-white/15 text-fg/80 py-2 rounded-lg font-bold text-xs transition disabled:opacity-50">Cancel</button>
                                      <button onClick={() => submitTakeOut(order)} disabled={takeOut.busy} className="flex-1 bg-brand text-on-brand py-2 rounded-lg font-black text-xs uppercase tracking-widest transition disabled:opacity-50">
                                        {takeOut.busy ? 'Saving…' : 'Confirm take-out'}
                                      </button>
                                    </div>
                                  </div>
                                ) : (
                                  <button onClick={() => setTakeOut({ orderId: order._id, qty: {}, busy: false })}
                                    title="Served in the bar's cups, but they are taking it out: take the take-out cups from stock now."
                                    className="w-full border border-brand/40 bg-brand/10 text-brand-text py-2 rounded-lg hover:bg-brand/20 font-bold text-xs uppercase tracking-widest transition flex items-center justify-center gap-2">
                                    <ShoppingBag size={14} /> Make take-out ({barCupLines(order).reduce((n, l) => n + l.left, 0)} in bar cups)
                                  </button>
                                )
                              )}
                              {/* A dine-in order with nothing in the bar's cups can still leave with
                                  the customer - a drink they did not finish. */}
                              {BUSINESS_TYPE === 'fb' && departmentFilter === 'All' && order.status === 'Completed' && isDineInOrder(order) && order.serviceMode !== 'take-out' && barCupLines(order).length === 0 && (
                                order.takenOutAt ? (
                                  <p className="w-full text-center text-[10px] font-black uppercase tracking-widest text-fg/70 flex items-center justify-center gap-1.5">
                                    <ShoppingBag size={12} /> Taken out{order.takenOutBy ? ` · ${order.takenOutBy}` : ''}
                                  </p>
                                ) : (
                                  <button onClick={() => markTakenOut(order)}
                                    title="The customer did not finish and is taking it out"
                                    className="w-full border border-brand/40 bg-brand/10 text-brand-text py-2 rounded-lg hover:bg-brand/20 font-bold text-xs uppercase tracking-widest transition flex items-center justify-center gap-2">
                                    <ShoppingBag size={14} /> Make take-out
                                  </button>
                                )
                              )}
                              {/* Reserved orders are held with no payment. Unlock promotes them to Pending,
                                  which surfaces the normal Pay & Send / Drop controls below. */}
                              {order.status === 'Reserved' && departmentFilter === 'All' && (
                                <div className="flex flex-col w-full gap-2">
                                  <div className="flex items-center justify-center gap-2 bg-purple-500/10 border border-purple-500/30 rounded-lg py-2.5 px-3">
                                    <Lock size={12} className="text-special" />
                                    <span className="text-special text-[10px] font-black uppercase tracking-widest">Reserved - Payment Locked</span>
                                  </div>
                                  <ReservationInfo order={order} apiFetch={apiFetch} fetchOrders={fetchOrders} paymentMethodGroups={paymentMethodGroups} />
                                  <div className="flex gap-2">
                                    <button
                                      onClick={() => updateStatus(order._id, 'Pending')}
                                      className="flex-1 bg-purple-500 text-fg py-2.5 rounded-lg hover:bg-purple-400 font-black text-xs uppercase tracking-widest transition flex items-center justify-center gap-1.5"
                                      title="Unlock - promote to Pending so payment can be collected"
                                    >
                                      <Unlock size={12} /> Unlock & Take Payment
                                    </button>
                                    <button onClick={() => updateStatus(order._id, 'Cancelled')} className="bg-red-500/10 text-danger py-2.5 px-4 rounded-lg hover:bg-red-500 hover:text-fg font-black text-xs transition uppercase border border-red-500/20">Drop</button>
                                  </div>
                                </div>
                              )}
                              {order.status === 'Pending' && departmentFilter === 'All' && (() => {
                                const isDelivery = DELIVERY_METHODS.includes(order.table);
                                // Payment is always changeable. Default to the order's natural
                                // method (delivery channel for delivery orders, else its set method).
                                const displayPayment = paymentSelections[order._id] || (isDelivery ? order.table : (order.paymentMethod || 'Cash'));
                                if (isComp) {
                                  return (
                                    <div className="flex flex-col w-full gap-2">
                                      <div className="flex items-center justify-center gap-2 bg-yellow-500/10 border border-yellow-500/30 rounded-lg py-2.5 px-3">
                                        <Gift size={12} className="text-warning" />
                                        <span className="text-warning text-[10px] font-black uppercase tracking-widest">No Payment - Complimentary</span>
                                      </div>
                                      <div className="flex gap-2">
                                        <button
                                          onClick={() => updateStatus(order._id, 'Preparing')}
                                          className="flex-1 bg-yellow-500 text-fg py-2.5 rounded-lg hover:bg-yellow-400 font-black text-xs uppercase tracking-widest transition"
                                        >
                                          Send to {SEND_TARGET}
                                        </button>
                                        <button onClick={() => updateStatus(order._id, 'Cancelled')} className="bg-red-500/10 text-danger py-2.5 px-4 rounded-lg hover:bg-red-500 hover:text-fg font-black text-xs transition uppercase border border-red-500/20">Drop</button>
                                      </div>
                                    </div>
                                  );
                                }
                                return (() => {
                                  const isCash = displayPayment === 'Cash';
                                  const isCheck = displayPayment === 'Check';
                                  const isQr = displayPayment === 'QR';
                                  // A check number / QR confirmation number is the only handle on
                                  // that money afterwards, so the sale can't be sent without one.
                                  const ref = (paymentRefs[order._id] || '').trim();
                                  const needsRef = isCheck || isQr;
                                  const missingRef = needsRef && !ref;
                                  // A reservation's deposit is already paid: only the balance is taken now.
                                  const dueTotal = (order.reservationDeposits || []).length ? Math.max(0, Math.round((displayTotal - (Number(order.depositRemaining) || 0)) * 100) / 100) : displayTotal;
                                  const tendered = parseFloat(cashTendered[order._id] || '0') || 0;
                                  const changeDue = isCash && tendered > 0 ? tendered - dueTotal : null;
                                  const isUnderpaid = isCash && tendered > 0 && tendered < dueTotal;
                                  // Paid in parts: the parts typed here, else the ones the order already has.
                                  const isSplitPay = displayPayment === 'Split';
                                  const splitNow = splitParts[order._id]
                                    || ((order.payments || []).length >= 2 ? order.payments.map(p => ({ method: p.method, amount: p.amount, reference: p.reference || '', checkDate: p.checkDate ? String(p.checkDate).slice(0, 10) : '' })) : newSplit(dueTotal));
                                  const splitNotReady = isSplitPay && !splitReady(dueTotal, splitNow);
                                  return (
                                    <div className={`flex flex-col w-full gap-2 ${xferOpen[order._id] ? '[&>*:not([data-xfer])]:hidden' : ''}`}>
                                      {!(order.payments || []).length && !(Number(order.amountPaid) > 0) && (
                                        <ReserveLater order={order} apiFetch={apiFetch} fetchOrders={fetchOrders} paymentMethodGroups={paymentMethodGroups} />
                                      )}
                                      {order.status === 'Pending' && can('orders.transfer') && !(order.payments || []).length && !(Number(order.amountPaid) > 0) && !(order.reservationDeposits || []).length && (
                                        <div data-xfer className="flex flex-col"><SendAsTransfer inventory={ctx.inventory || []} itemDisplay={ctx.itemDisplay} onOpenChange={v => setXferOpen(p => ({ ...p, [order._id]: v }))} order={order} apiFetch={apiFetch} fetchOrders={fetchOrders} pdfDeps={{ loadPdfLibs: ctx.loadPdfLibs, addLogoToPDF: ctx.addLogoToPDF, bizName: ctx.BIZ_NAME }} /></div>
                                      )}
                                      {dueTotal !== displayTotal && (
                                        <div className="flex items-center justify-between rounded-lg bg-purple-500/10 border border-purple-500/30 px-3 py-2 text-xs" data-testid="reservation-balance">
                                          <span className="text-fg/70">Reservation deposit ₱{(displayTotal - dueTotal).toFixed(2)} paid</span>
                                          <span className="font-black text-fg">Balance ₱{dueTotal.toFixed(2)}</span>
                                        </div>
                                      )}
                                      <select
                                        value={displayPayment}
                                        onChange={(e) => setPaymentSelections(prev => ({ ...prev, [order._id]: e.target.value }))}
                                        className="w-full border rounded-lg p-2 text-sm font-bold outline-none transition bg-page-bg text-fg border-white/10 focus:border-accent/50"
                                      >
                                        {/* Canonical payment methods - these stay even when no
                                            sub-accounts have been added so the cashier always has
                                            the standard options. */}
                                        <optgroup label="Paid in parts">
                                          <option value="Split">Split payment (e.g. part cash, part check)</option>
                                        </optgroup>
                                        <optgroup label="In-Store Payments">
                                          <option value="Cash">Cash</option>
                                          <option value="Bank Transfer">Bank Transfer</option>
                                          <option value="Check">Check</option>
                                          <option value="Credit">Credit</option>
                                          {/* Custom sub-accounts under a cash/bank/checks parent -
                                              e.g. "GoTyme" added in Payment Routing - show up here
                                              live via the socket-driven activePaymentMethods list. */}
                                          {(paymentMethodGroups?.['In-Store'] || [])
                                            .filter(m => m.kind === 'custom')
                                            .map(m => <option key={m.code} value={m.name}>{m.name}</option>)}
                                        </optgroup>
                                        <optgroup label="E-Wallets">
                                          <option value="GCash">GCash</option>
                                          <option value="Maya">Maya</option>
                                          <option value="Maribank">Maribank / Seabank</option>
                                          <option value="Other E-Wallet">Other E-Wallet</option>
                                          <option value="QR">QR / Scan to Pay</option>
                                          {(paymentMethodGroups?.['E-Wallets'] || [])
                                            .filter(m => m.kind === 'custom')
                                            .map(m => <option key={m.code} value={m.name}>{m.name}</option>)}
                                        </optgroup>
                                        {(paymentMethodGroups?.['Credit'] || []).some(m => m.kind === 'custom') && (
                                          <optgroup label="On-Account Vendors">
                                            {paymentMethodGroups['Credit'].filter(m => m.kind === 'custom').map(m => (
                                              <option key={m.code} value={m.name}>{m.name}</option>
                                            ))}
                                          </optgroup>
                                        )}
                                        <optgroup label="Delivery Partners">
                                          <option value="Grab Delivery">Grab Delivery</option>
                                          {BUSINESS_TYPE === 'log'
                                            ? <option value="Lalamove">Lalamove</option>
                                            : <option value="Foodpanda">Foodpanda</option>
                                          }
                                          <option value="Manual Delivery">Manual/Direct</option>
                                        </optgroup>
                                        {/* Custom sub-accounts the admin added in COA (Metrobank,
                                            Gotyme, etc.). Grouped by their parent account so the
                                            cashier sees which bucket each one belongs to. */}
                                        {(() => {
                                          // 111000/112000/113000/220000 are already covered above via
                                          // paymentMethodGroups (the live COA-derived list) - only
                                          // Delivery Partners still needs this older per-parent scan.
                                          const PARENT_LABEL = {
                                            '120000': 'Custom Delivery Partners',
                                          };
                                          const STANDARD_NAMES = new Set(['Cash','Bank Transfer','Check','GCash','Maya','Maribank','Other E-Wallet','QR','Grab Delivery','Lalamove','Foodpanda','Manual Delivery','Pickup','On Account','Cash in Bank','E-Wallet']);
                                          const groups = {};
                                          for (const a of (coaAccounts || [])) {
                                            if (!a.custom || !a.parent) continue;
                                            if (!PARENT_LABEL[a.parent]) continue;
                                            if (STANDARD_NAMES.has(a.name)) continue; // already in the canonical optgroups
                                            (groups[a.parent] ||= []).push(a);
                                          }
                                          return Object.keys(PARENT_LABEL).filter(p => groups[p]).map(p => (
                                            <optgroup key={p} label={PARENT_LABEL[p]}>
                                              {groups[p].sort((a,b)=>a.code.localeCompare(b.code)).map(a => (
                                                <option key={a.code} value={a.name}>{a.name}</option>
                                              ))}
                                            </optgroup>
                                          ));
                                        })()}
                                      </select>
                                      {/* Scan to pay, at the moment of paying. Offered for the
                                          tenders the customer actually scans for - QR and the
                                          e-wallets - so the cashier turns the screen round, the
                                          customer scans, and the confirmation number goes in the
                                          box directly below. */}
                                      {isSplitPay && (
                                        <SplitPayEditor compact total={dueTotal} parts={splitNow}
                                          onChange={parts => setSplitParts(prev => ({ ...prev, [order._id]: parts }))} />
                                      )}
                                      {payQrImage && ['QR', 'GCash', 'Maya', 'Maribank', 'Other E-Wallet'].includes(displayPayment) && (
                                        <button
                                          onClick={() => setPayQrOpen(true)}
                                          title="Show the payment QR for the customer to scan"
                                          className="flex items-center justify-center gap-1.5 w-full px-3 py-2 rounded-lg bg-brand/15 text-brand-text hover:bg-brand/25 font-bold text-xs uppercase tracking-wider transition min-h-[38px]"
                                        >
                                          <QrCode size={14} /> Show Pay QR
                                        </button>
                                      )}
                                      {needsRef && (
                                        <div className="flex flex-col gap-1.5">
                                          <div className="flex items-center gap-2">
                                            <span className="text-[10px] text-fg/70 font-bold uppercase tracking-widest whitespace-nowrap">
                                              {isCheck ? 'Check No.' : 'Ref No.'}
                                            </span>
                                            <input
                                              type="text"
                                              placeholder={isCheck ? 'Required' : 'Confirmation no.'}
                                              value={paymentRefs[order._id] || ''}
                                              onChange={(e) => setPaymentRefs(prev => ({ ...prev, [order._id]: e.target.value }))}
                                              className={`flex-1 bg-white/5 border rounded-lg px-2 py-1.5 text-sm font-mono text-fg outline-none ${missingRef ? 'border-red-500/60' : 'border-white/10 focus:border-accent/50'}`}
                                              aria-label={isCheck ? 'Check number' : 'Payment reference number'}
                                            />
                                          </div>
                                          {/* Post-dated checks are normal - this is the earliest
                                              the check can actually be banked. */}
                                          {isCheck && (
                                            <div className="flex items-center gap-2">
                                              <span className="text-[10px] text-fg/70 font-bold uppercase tracking-widest whitespace-nowrap">Check Date</span>
                                              <input
                                                type="date"
                                                value={paymentCheckDates[order._id] || ''}
                                                onChange={(e) => setPaymentCheckDates(prev => ({ ...prev, [order._id]: e.target.value }))}
                                                className="flex-1 bg-white/5 border border-white/10 focus:border-accent/50 rounded-lg px-2 py-1.5 text-sm font-mono text-fg outline-none"
                                                aria-label="Check date"
                                              />
                                            </div>
                                          )}
                                        </div>
                                      )}
                                      {isCash && (
                                        <div className="flex flex-col gap-1">
                                          <div className="flex items-center gap-2">
                                            <span className="text-[10px] text-fg/70 font-bold uppercase tracking-widest whitespace-nowrap">Cash In</span>
                                            <input
                                              type="number"
                                              min="0"
                                              step="0.01"
                                              placeholder={`≥ ₱${dueTotal.toFixed(2)}`}
                                              value={cashTendered[order._id] || ''}
                                              onChange={(e) => setCashTendered(prev => ({ ...prev, [order._id]: e.target.value }))}
                                              className="flex-1 bg-white/5 border border-white/10 focus:border-accent/50 rounded-lg px-2 py-1.5 text-sm font-mono text-fg outline-none"
                                              aria-label="Cash tendered"
                                            />
                                          </div>
                                          {changeDue !== null && (
                                            <div className={`flex justify-between text-xs font-black px-1 ${isUnderpaid ? 'text-danger' : 'text-success'}`}>
                                              <span>{isUnderpaid ? 'SHORT' : 'CHANGE'}</span>
                                              <span className="font-mono">₱{Math.abs(changeDue).toFixed(2)}</span>
                                            </div>
                                          )}
                                        </div>
                                      )}
                                      {/* One thing to press, and two ways out.
                                          Three solid blocks of colour - green, red,
                                          amber - all shouted equally, so the eye had
                                          to read every one to find the ordinary
                                          action. Taking a payment is what happens on
                                          almost every order; dropping it and splitting
                                          it are the exceptions, and now look like it. */}
                                      <button
                                        disabled={isUnderpaid || missingRef || splitNotReady}
                                        onClick={() => {
                                          // Seed the selection with the default so it persists even if untouched.
                                          if (paymentSelections[order._id] === undefined) {
                                            setPaymentSelections(prev => ({ ...prev, [order._id]: displayPayment }));
                                          }
                                          const extra = isSplitPay ? { paymentMethod: 'Split', payments: splitPayload(splitNow) } : {};
                                          setTimeout(() => updateStatus(order._id, 'Preparing', extra), 0);
                                        }}
                                        className={`w-full py-3 rounded-lg font-black text-sm transition ${(isUnderpaid || missingRef || splitNotReady) ? 'bg-white/10 text-fg/65 cursor-not-allowed' : 'bg-accent text-on-brand hover:bg-accentShadow'}`}
                                      >
                                        {splitNotReady ? 'Finish the split payment' : missingRef ? `${isCheck ? 'Check No.' : 'Ref No.'} Required` : `Pay & send to ${SEND_TARGET}`}
                                      </button>
                                      {BUSINESS_TYPE === 'log' && (
                                        <button onClick={() => sendUnpaid(order, dueTotal)}
                                          title="Deliver now and collect the payment later - booked as a receivable"
                                          className="w-full py-2 rounded-lg border border-white/15 text-fg/80 hover:text-fg hover:bg-white/5 font-bold text-xs uppercase tracking-wider transition">
                                          Not paid yet - send &amp; collect later
                                        </button>
                                      )}
                                      <div className="flex gap-2">
                                        {BUSINESS_TYPE === 'log' && (order.items?.length > 0) && (
                                          <button onClick={() => openPartial(order)} className="flex-1 border border-amber-500/30 text-warning py-2 rounded-lg hover:bg-amber-500/10 font-bold text-[11px] transition">
                                            Pay partial / part delivery
                                          </button>
                                        )}
                                        <button onClick={() => updateStatus(order._id, 'Cancelled')} className="flex-1 border border-red-500/30 text-danger py-2 rounded-lg hover:bg-red-500/10 font-bold text-[11px] transition">
                                          Drop
                                        </button>
                                      </div>
                                    </div>
                                  );
                                })();
                              })()}

                              {order.status === 'Partially Fulfilled' && departmentFilter === 'All' && (() => {
                                const totalQty = (order.items || []).reduce((s, it) => s + (it.quantity || 0), 0);
                                const doneQty = (order.items || []).reduce((s, it) => s + (it.fulfilledQty || 0), 0);
                                // Value of what's still outstanding (line price × units not yet fulfilled).
                                const remainingValue = (order.items || []).reduce((s, it) => {
                                  const rem = Math.max(0, (it.quantity || 0) - (it.fulfilledQty || 0));
                                  const addOn = (it.selectedAddOns || []).reduce((a, x) => a + Number(x.price || 0), 0);
                                  return s + rem * ((it.price || 0) + addOn);
                                }, 0);
                                return (
                                  <div className="flex flex-col gap-2">
                                    <div className="flex flex-col gap-1 bg-amber-500/10 border border-amber-500/25 rounded-lg px-3 py-2">
                                      <span className="flex items-center gap-2 text-warning text-[11px] font-bold">
                                        <Package size={12} className="flex-shrink-0" />
                                        Partially fulfilled · {doneQty}/{totalQty} units{order.depositRemaining > 0 ? ' · prepaid' : ''}
                                      </span>
                                      {remainingValue > 0 && (
                                        <span className="text-fg/75 text-[11px]">Remaining to fulfill: ₱{remainingValue.toFixed(2)}</span>
                                      )}
                                    </div>
                                    <button onClick={() => openPartial(order)} className="w-full bg-accent text-on-brand py-2.5 rounded-lg hover:bg-accentShadow font-black text-xs uppercase tracking-widest transition">
                                      Fulfill Remaining
                                    </button>
                                    <button onClick={() => dropRemaining(order)} className="w-full border border-red-500/30 text-danger py-2 rounded-lg hover:bg-red-500/10 font-bold text-[11px] transition">Drop remaining</button>
                                  </div>
                                );
                              })()}

                              {order.status === 'Preparing' && (
                                <div className="flex flex-col gap-2">
                                  {deliveredCount > 0 && (
                                    <div className="flex items-center gap-2 bg-green-500/10 border border-green-500/20 rounded-lg px-3 py-2">
                                      <Truck size={12} className="text-success flex-shrink-0" />
                                      <span className="text-success text-[11px] font-bold">{deliveredCount}/{viewItems.length} given to customer</span>
                                    </div>
                                  )}
                                  {departmentFilter !== 'All' ? (
                                    // Kitchen / Bar view: scope progress to this dept only
                                    allDeptDone ? (
                                      <div className="flex items-center justify-center gap-2 bg-green-500/10 border border-green-500/20 text-success rounded-lg text-[10px] font-bold uppercase tracking-widest py-2.5">
                                        <CheckCircle size={12} /> All {departmentFilter === 'All' ? '' : departmentFilter + ' '}Items Done
                                      </div>
                                    ) : (
                                      <div className="flex items-center justify-center bg-black/20 border border-white/5 text-fg/70 rounded-lg text-[10px] font-bold uppercase tracking-widest py-2.5">
                                        In Preparation... ({deptDoneCount}/{viewItems.length})
                                      </div>
                                    )
                                  ) : allDelivered ? (
                                    <button onClick={() => updateStatus(order._id, 'Completed')} className="w-full bg-green-600 text-white py-2.5 rounded-lg hover:bg-green-500 font-black uppercase tracking-widest text-xs transition flex items-center justify-center gap-2">
                                      <CheckCircle size={14} /> Complete Order
                                    </button>
                                  ) : order.items.every(i => i.itemStatus === 'Finished' || i.itemStatus === 'Delivered') ? (
                                    <div className="flex items-center justify-center gap-2 bg-blue-500/10 border border-blue-500/20 text-info rounded-lg text-[11px] font-bold py-2.5">
                                      <Truck size={12} /> Give items above to complete
                                    </div>
                                  ) : (
                                    <div className="flex items-center justify-center bg-white/[0.03] border border-white/5 text-fg/65 rounded-lg text-[11px] font-semibold py-2.5">
                                      In preparation…
                                    </div>
                                  )}
                                  {/* Hand over part of it now - some lines, or fewer units of a
                                      line - and keep the rest open (Partially Fulfilled). */}
                                  {BUSINESS_TYPE === 'log' && departmentFilter === 'All' && !allDelivered && (order.items?.length > 0) && (
                                    <button onClick={() => openPartial(order)} title="Give some of the units now; the rest stays open on this order"
                                      className="w-full border border-amber-500/40 text-warning py-2.5 rounded-lg hover:bg-amber-500/10 font-black text-xs uppercase tracking-widest transition flex items-center justify-center gap-2">
                                      <Package size={14} /> Give partial
                                    </button>
                                  )}
                                  {departmentFilter === 'All' && !allDelivered && (
                                    <button onClick={() => deleteOrder(order)} className="w-full border border-red-500/30 text-danger py-2 rounded-lg hover:bg-red-500/10 font-bold text-[11px] transition">Drop order</button>
                                  )}
                                </div>
                              )}

                              {order.status === 'Ready' && departmentFilter === 'All' && (
                                <div className="flex flex-col gap-2">
                                  {deliveredCount > 0 && (
                                    <div className="flex items-center gap-2 bg-green-500/10 border border-green-500/20 rounded-lg px-3 py-2">
                                      <Truck size={12} className="text-success flex-shrink-0" />
                                      <span className="text-success text-[10px] font-black uppercase tracking-widest">{deliveredCount}/{order.items.length} Given</span>
                                    </div>
                                  )}
                                  <div className="flex gap-2">
                                    <button onClick={() => updateStatus(order._id, 'Completed')} className="flex-1 bg-green-600 text-white py-2.5 rounded-lg hover:bg-green-500 font-black uppercase tracking-widest text-xs transition">Mark All Delivered</button>
                                    <button onClick={() => updateStatus(order._id, 'Cancelled')} className="bg-red-500/10 text-danger py-2.5 px-3 rounded-lg hover:bg-red-500 hover:text-fg font-black text-xs transition uppercase border border-red-500/20">Drop</button>
                                  </div>
                                  <button
                                    onClick={async () => {
                                      try {
                                        const res = await apiFetch(`/api/orders/${order._id}/partial-delivery`, { method: 'POST' });
                                        const data = await res.json();
                                        if (!data.success) ui.alert(data.error);
                                      } catch (err) { console.error(err); }
                                    }}
                                    className="w-full bg-yellow-500 text-white border border-yellow-500 py-2 rounded-lg hover:bg-yellow-500/20 font-bold text-xs uppercase tracking-widest transition"
                                  >
                                    Give Partial - More Items Coming
                                  </button>
                                </div>
                              )}

                              {order.status === 'Partially Delivered' && departmentFilter === 'All' && (
                                <div className="flex flex-col gap-2">
                                  <div className="flex items-center justify-center gap-2 bg-orange-500/10 border border-orange-500/20 rounded-lg py-2">
                                    <Clock size={14} className="text-warning" />
                                    <span className="text-warning text-[10px] font-black uppercase tracking-widest">Partially Delivered</span>
                                  </div>
                                  <button onClick={() => updateStatus(order._id, 'Completed')} className="w-full bg-green-600 text-white py-2.5 rounded-lg hover:bg-green-500 font-black uppercase tracking-widest text-xs transition">
                                    Deliver Remaining Items
                                  </button>
                                </div>
                              )}

                              {order.status === 'Completed' && isSuperAdmin && !order.isComplimentary && (
                                <button type="button" onClick={() => setPayChange(order)} className="w-full border border-white/15 text-fg/85 py-2 rounded-lg hover:bg-white/5 font-bold text-xs uppercase tracking-wider transition">Change payment</button>
                              )}
                              {order.status === 'Completed' && isSuperAdmin && !order.isComplimentary && (
                                <button type="button" onClick={() => setPriceChange(order)} className="w-full border border-white/15 text-fg/85 py-2 rounded-lg hover:bg-white/5 font-bold text-xs uppercase tracking-wider transition">Change prices / tier</button>
                              )}
                              {/* Void and Refund are separate powers: void follows the
                                  "Void / delete orders" permission, refund the admin role. */}
                              {order.status === 'Completed' && (canVoid || canVoidRefund) && mayUndo(order) && (
                                <div className="flex gap-2">
                                  {mayVoid(order) && (
                                    <button onClick={() => handleVoidOrder(order._id, order)} className="flex-1 bg-red-700 border border-red-700 text-white py-2 rounded-lg hover:bg-red-800 font-bold text-xs uppercase tracking-widest transition">
                                      Void
                                    </button>
                                  )}
                                  {canVoidRefund && (
                                    <button onClick={() => { setRefundModal(order); }} className="flex-1 bg-orange-700 border border-orange-700 text-white py-2 rounded-lg hover:bg-orange-800 font-bold text-xs uppercase tracking-widest transition">
                                      Refund
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}


            {packOrder && <PackCheck order={packOrder} apiFetch={apiFetch} products={products}
              lines={packOrder.items.map((i, idx) => ({ ...i, idx })).filter(i => i.itemStatus !== 'Cancelled' && (departmentFilter === 'All' || departmentOf(i) === departmentFilter))}
              onClose={() => setPackOrder(null)} />}
            {amendModal && (
              <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onClick={() => !amendModal.busy && setAmendModal(null)}>
                <div role="dialog" aria-modal="true" aria-labelledby="amend-title" className="bg-sidebar-bg border border-white/10 rounded-2xl shadow-2xl w-full max-w-md p-6 max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
                  <h2 id="amend-title" className="font-black text-fg text-lg">Amend {amendModal.order.orderNumber}</h2>
                  <p className="text-xs text-fg/70 mt-1 mb-4">Correct the order before it is completed. Set 0 to remove a line, or change a line's price (₱ a new unit price, % off). Quantities re-price the line, so a smaller quantity can lose a bulk discount; a price changed by hand needs a manager's OK. The client sees the change and the reason in their portal.</p>
                  <div className="space-y-2 mb-3">
                    {amendModal.order.items.map((it, i) => {
                      const pv = String(amendModal.price?.[i] ?? '').trim();
                      const pct = amendModal.priceMode?.[i] === 'pct';
                      const newUnit = pv === '' ? null : (pct ? Number(it.price || 0) * (1 - Number(pv) / 100) : Number(pv));
                      const changed = Number(amendModal.qty[i]) !== Number(it.quantity) || newUnit != null || String(amendModal.printName?.[i] ?? '').trim() !== (it.printName || '');
                      return (
                        <div key={i} className={`flex items-center gap-3 rounded-lg border px-3 py-2 ${changed ? 'border-sky-500/40 bg-sky-500/5' : 'border-white/10'}`}>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm text-fg font-bold truncate" title={String((it.name) ?? '')}>{it.name}</p>
                            <p className="text-[10px] text-fg/65">Ordered {it.quantity}{Number(amendModal.qty[i]) !== Number(it.quantity) ? ` → ${amendModal.qty[i] || 0}` : ''} · ₱{unitNow(it).toFixed(2)} each{newUnit != null && Number.isFinite(newUnit) ? ` → ₱${newUnit.toFixed(2)}` : ''}</p>
                            {/* The name this line prints as on the bill / DR. Empty = its real name. */}
                            <input type="text" maxLength={120} value={amendModal.printName?.[i] ?? ''}
                              placeholder="Print as… (optional)" aria-label={`Print name for ${it.name}`}
                              onChange={e => setAmendModal(m => ({ ...m, printName: m.printName.map((x, j) => (j === i ? e.target.value : x)), error: '' }))}
                              className="mt-1 w-full bg-transparent border-0 border-b border-dashed border-white/20 px-0 py-0.5 text-[11px] text-fg/80 placeholder:text-fg/45 outline-none focus:border-brand" />
                            {/* The line's price: a new unit price, or a percent off it. Empty = unchanged. */}
                            <div className="mt-1.5 flex items-center gap-1.5">
                              <div className="inline-flex rounded-md border border-white/10 overflow-hidden" role="radiogroup" aria-label={`How to change the price of ${it.name}`}>
                                {[['price', '₱'], ['pct', '%']].map(([v, lbl]) => (
                                  <button key={v} type="button" role="radio" aria-checked={(amendModal.priceMode?.[i] || 'price') === v}
                                    onClick={() => setAmendModal(m => ({ ...m, priceMode: m.priceMode.map((x, j) => (j === i ? v : x)), price: m.price.map((x, j) => (j === i ? '' : x)), error: '' }))}
                                    className={`px-2 py-0.5 text-[10px] font-black ${(amendModal.priceMode?.[i] || 'price') === v ? 'bg-brand text-on-brand' : 'text-fg/70'}`}>{lbl}</button>
                                ))}
                              </div>
                              <input type="number" min="0" step="0.01" inputMode="decimal" value={amendModal.price?.[i] ?? ''}
                                placeholder={pct ? '% off' : unitNow(it).toFixed(2)} aria-label={pct ? `Percent off ${it.name}` : `New unit price for ${it.name}`}
                                onChange={e => setAmendModal(m => ({ ...m, price: m.price.map((x, j) => (j === i ? e.target.value : x)), error: '' }))}
                                className="w-24 bg-white/5 border border-white/10 rounded-md px-2 py-1 text-xs text-fg text-right tabular-nums outline-none focus:border-brand" />
                            </div>
                          </div>
                          <label htmlFor={`amend-qty-${i}`} className="sr-only">New quantity for {it.name}</label>
                          <input id={`amend-qty-${i}`} type="number" min="0" step={BUSINESS_TYPE === 'log' ? '1' : 'any'} value={amendModal.qty[i]}
                            onChange={e => setAmendModal(m => ({ ...m, qty: m.qty.map((q, j) => (j === i ? e.target.value : q)), error: '' }))}
                            className="w-20 bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-sm text-fg text-right tabular-nums outline-none focus:border-brand" />
                        </div>
                      );
                    })}
                    {amendModal.adds.map((a, k) => (
                      <div key={a.productId} className="flex items-center gap-3 rounded-lg border border-emerald-500/40 bg-emerald-500/5 px-3 py-2">
                        <div className="flex-1 min-w-0">
                          <p className="text-sm text-fg font-bold truncate" title={String((a.name) ?? '')}>{a.name}</p>
                          <p className="text-[10px] text-success">New line · ₱{Number(a.price).toFixed(2)} each</p>
                        </div>
                        <label htmlFor={`amend-add-${k}`} className="sr-only">Quantity for {a.name}</label>
                        <input id={`amend-add-${k}`} type="number" min="1" step={BUSINESS_TYPE === 'log' ? '1' : 'any'} value={a.quantity}
                          onChange={e => setAmendModal(m => ({ ...m, adds: m.adds.map((x, j) => (j === k ? { ...x, quantity: e.target.value } : x)), error: '' }))}
                          className="w-20 bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-sm text-fg text-right tabular-nums outline-none focus:border-brand" />
                        <button onClick={() => setAmendModal(m => ({ ...m, adds: m.adds.filter((_, j) => j !== k) }))} className="p-1 text-fg/65 hover:text-danger" aria-label={`Remove ${a.name}`}>
                          <X size={14} />
                        </button>
                      </div>
                    ))}
                  </div>

                  <div className="relative mb-4">
                    <label htmlFor="amend-search" className="text-[10px] text-fg/70 uppercase tracking-widest font-bold block mb-1.5">Add a product</label>
                    <div className="relative">
                      <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-fg/65 pointer-events-none" />
                      <input id="amend-search" type="text" value={amendModal.search} autoComplete="off"
                        onChange={e => setAmendModal(m => ({ ...m, search: e.target.value }))}
                        placeholder="Search by name or code…"
                        className="w-full bg-white/5 border border-white/10 rounded-lg pl-8 pr-3 py-2 text-sm text-fg outline-none focus:border-brand" />
                    </div>
                    {amendModal.search.trim().length > 0 && (() => {
                      const q = amendModal.search.trim().toLowerCase();
                      const taken = new Set(amendModal.adds.map(a => a.productId));
                      const hits = amendableProducts
                        .filter(p => !taken.has(String(p._id)) && (p.name.toLowerCase().includes(q) || String(p.productCode || '').toLowerCase().includes(q)))
                        .slice(0, 6);
                      return (
                        <div className="absolute z-10 left-0 right-0 mt-1 bg-sidebar-bg border border-white/10 rounded-lg shadow-xl overflow-hidden">
                          {hits.length === 0 ? (
                            <p className="px-3 py-2.5 text-xs text-fg/65">No matching product. Items that need options picked must go on a new order.</p>
                          ) : hits.map(p => {
                            const onOrder = amendModal.order.items.some(it => String(it.productId) === String(p._id));
                            return (
                              <button key={p._id}
                                onClick={() => setAmendModal(m => ({ ...m, search: '', adds: [...m.adds, { productId: String(p._id), name: p.name, price: p.basePrice, quantity: '1' }] }))}
                                className="w-full flex items-center justify-between gap-3 px-3 py-2 text-left hover:bg-white/5 transition">
                                <span className="text-sm text-fg truncate">{p.name}{onOrder && <span className="text-[10px] text-fg/65"> · adds to the existing line</span>}</span>
                                <span className="text-xs text-fg/70 tabular-nums shrink-0">₱{Number(p.basePrice).toFixed(2)}</span>
                              </button>
                            );
                          })}
                        </div>
                      );
                    })()}
                  </div>

                  <label htmlFor="amend-reason" className="text-[10px] text-fg/70 uppercase tracking-widest font-bold block mb-1.5">Reason *</label>
                  <textarea id="amend-reason" rows={2} value={amendModal.reason}
                    onChange={e => setAmendModal(m => ({ ...m, reason: e.target.value, error: '' }))}
                    placeholder="e.g. Client called - only needs 50 sacks"
                    className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-fg outline-none focus:border-brand mb-3" />
                  {(amendModal.order.amendments || []).length > 0 && (
                    <div className="mb-3 text-[11px] text-fg/65 space-y-1">
                      {amendModal.order.amendments.map(a => (
                        <p key={a.revision}>Rev {a.revision} · {a.by} · {a.changes.map(c => `${c.name} ${c.from}→${c.to}`).join(', ')} · “{a.reason}”</p>
                      ))}
                    </div>
                  )}
                  {amendModal.error && <p className="text-xs text-danger mb-3" role="alert">{amendModal.error}</p>}
                  <div className="flex gap-2">
                    <button onClick={() => setAmendModal(null)} disabled={amendModal.busy} className="flex-1 border border-white/10 text-fg/80 py-2.5 rounded-lg text-xs font-bold uppercase tracking-widest hover:bg-white/5">Cancel</button>
                    <button onClick={submitAmend} disabled={amendModal.busy} className="flex-1 bg-brand text-on-brand py-2.5 rounded-lg text-xs font-black uppercase tracking-widest hover:bg-brand/90 disabled:opacity-50">
                      {amendModal.busy ? 'Saving…' : 'Amend Order'}
                    </button>
                  </div>
                </div>
              </div>
            )}
            {historyFor && <OrderHistory order={historyFor} onClose={() => setHistoryFor(null)} />}
          </div>
  );
}

// When a reservation is for, what has been paid on it, and taking a deposit.
function reservationWhen(d) {
  if (!d) return null;
  const at = new Date(d);
  if (Number.isNaN(at.getTime())) return null;
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(at) - day(new Date())) / 86400000);
  const label = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday'
    : at.toLocaleDateString('en-PH', { weekday: 'short', day: 'numeric', month: 'short' });
  return { label, time: at.toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' }), overdue: diff < 0, soon: diff >= 0 && diff <= 1 };
}

function ReservationInfo({ order, apiFetch, fetchOrders, paymentMethodGroups }) {
  const [open, setOpen] = React.useState(false);
  const [amount, setAmount] = React.useState('');
  const [method, setMethod] = React.useState('Cash');
  const [busy, setBusy] = React.useState(false);
  const [editingDate, setEditingDate] = React.useState(false);
  const [newWhen, setNewWhen] = React.useState('');
  const when = reservationWhen(order.reservedFor);
  // datetime-local wants local time, no zone.
  const localValue = (d) => { if (!d) return ''; const x = new Date(d); if (Number.isNaN(x.getTime())) return ''; const p = (n) => String(n).padStart(2, '0'); return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}T${p(x.getHours())}:${p(x.getMinutes())}`; };
  const saveDate = async () => {
    if (!newWhen) return ui.alert('Pick the new date and time.');
    setBusy(true);
    try {
      const d = await (await apiFetch(`/api/orders/${order._id}`, { method: 'PUT', body: JSON.stringify({ reservedFor: new Date(newWhen).toISOString() }) })).json();
      if (!d.success) return ui.alert(d.error || 'The date was not changed.');
      ui.toast('Reservation date changed.', { tone: 'success' });
      setEditingDate(false);
      fetchOrders?.();
    } finally { setBusy(false); }
  };
  const paid = Number(order.depositRemaining) || 0;
  const balance = Math.max(0, Math.round(((Number(order.total) || 0) - paid) * 100) / 100);
  const methods = [...new Set(['Cash', 'GCash', 'Maya', 'Bank Transfer', 'Card',
    ...['In-Store', 'E-Wallets'].flatMap(g => (paymentMethodGroups?.[g] || []).filter(m => m.kind === 'custom').map(m => m.name))])];
  const save = async () => {
    const amt = Math.round((Number(amount) || 0) * 100) / 100;
    if (!(amt > 0)) return ui.alert('Enter the deposit amount.');
    setBusy(true);
    try {
      const d = await (await apiFetch(`/api/orders/${order._id}/reservation-deposit`, { method: 'POST', body: JSON.stringify({ amount: amt, paymentMethod: method }) })).json();
      if (!d.success) return ui.alert(d.error || 'The deposit was not saved.');
      ui.toast(`Deposit of ₱${amt.toFixed(2)} taken.`, { tone: 'success' });
      setOpen(false); setAmount('');
      fetchOrders?.();
    } finally { setBusy(false); }
  };
  return (
    <div className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-xs space-y-1.5" data-testid="reservation-info">
      <div className="flex items-center justify-between gap-2">
        <span className="text-fg/65 font-bold uppercase tracking-wider text-[10px]">For</span>
        <span className="flex items-center gap-2">
          {when
            ? <span className={`font-black ${when.overdue ? 'text-danger' : when.soon ? 'text-warning' : 'text-fg'}`}>{when.label} · {when.time}</span>
            : <span className="text-fg/60">No date set</span>}
          {!editingDate && (
            <button type="button" onClick={() => { setNewWhen(localValue(order.reservedFor)); setEditingDate(true); }} data-testid="change-reservation-date"
              className="text-[10px] font-black uppercase tracking-wider text-special underline">{when ? 'Change date' : 'Set date'}</button>
          )}
        </span>
      </div>
      {editingDate && (
        <div className="flex flex-wrap items-center gap-1.5">
          <input type="datetime-local" value={newWhen} onChange={e => setNewWhen(e.target.value)}
            className="flex-1 min-w-[160px] bg-surface border border-white/10 rounded-lg px-2 py-1.5 text-xs text-fg font-bold outline-none focus:border-brand/60" />
          <button type="button" onClick={saveDate} disabled={busy}
            className="bg-brand text-on-brand px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider disabled:opacity-50">Save</button>
          <button type="button" onClick={() => setEditingDate(false)} className="text-fg/65 px-1 text-[10px] font-bold underline">Cancel</button>
        </div>
      )}
      <div className="flex items-center justify-between gap-2">
        <span className="text-fg/65">Deposit paid</span>
        <span className="font-bold tabular-nums text-success">₱{paid.toFixed(2)}</span>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-fg/65">Balance on the day</span>
        <span className="font-black tabular-nums text-fg">₱{balance.toFixed(2)}</span>
      </div>
      {balance > 0.005 && (open ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <input type="number" min="0" step="0.01" inputMode="decimal" placeholder={`up to ${balance.toFixed(2)}`} value={amount} onChange={e => setAmount(e.target.value)}
            className="flex-1 min-w-[90px] bg-surface border border-white/10 rounded-lg px-2 py-1.5 text-xs text-fg font-bold tabular-nums outline-none focus:border-brand/60" />
          <select value={method} onChange={e => setMethod(e.target.value)}
            className="bg-surface border border-white/10 rounded-lg px-2 py-1.5 text-xs text-fg font-bold outline-none focus:border-brand/60">
            {methods.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
          <button type="button" onClick={save} disabled={busy}
            className="bg-brand text-on-brand px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider disabled:opacity-50">Save</button>
          <button type="button" onClick={() => setOpen(false)} className="text-fg/65 px-1 text-[10px] font-bold underline">Cancel</button>
        </div>
      ) : (
        <button type="button" onClick={() => setOpen(true)}
          className="w-full mt-1 bg-purple-500/15 text-special border border-purple-500/30 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-widest hover:bg-purple-500/25 transition">
          Take deposit
        </button>
      ))}
    </div>
  );
}

// Turning an order already placed into a reservation for a later day, with
// an optional deposit taken now.
function ReserveLater({ order, apiFetch, fetchOrders, paymentMethodGroups }) {
  const [open, setOpen] = React.useState(false);
  const [when, setWhen] = React.useState('');
  const [deposit, setDeposit] = React.useState('');
  const [method, setMethod] = React.useState('Cash');
  const [busy, setBusy] = React.useState(false);
  const methods = [...new Set(['Cash', 'GCash', 'Maya', 'Bank Transfer', 'Card',
    ...['In-Store', 'E-Wallets'].flatMap(g => (paymentMethodGroups?.[g] || []).filter(m => m.kind === 'custom').map(m => m.name))])];
  const total = Number(order.total) || 0;
  const save = async () => {
    if (!when) return ui.alert('Pick the date and time it is for.');
    const dep = Math.round((Number(deposit) || 0) * 100) / 100;
    if (dep > total + 0.005) return ui.alert('The deposit is more than the order total.');
    setBusy(true);
    try {
      const d = await (await apiFetch(`/api/orders/${order._id}`, { method: 'PUT', body: JSON.stringify({ status: 'Reserved', reservedFor: new Date(when).toISOString() }) })).json();
      if (!d.success) return ui.alert(d.error || 'The order was not reserved.');
      if (dep > 0) {
        const dd = await (await apiFetch(`/api/orders/${order._id}/reservation-deposit`, { method: 'POST', body: JSON.stringify({ amount: dep, paymentMethod: method }) })).json();
        if (!dd.success) ui.alert(`Reserved, but the deposit was not taken${dd.error ? `: ${dd.error}` : ''}. Take it on the order.`);
      }
      ui.toast(`${order.orderNumber} reserved${dep > 0 ? ` with a ₱${dep.toFixed(2)} deposit` : ''}.`, { tone: 'success' });
      setOpen(false);
      fetchOrders?.();
    } finally { setBusy(false); }
  };
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} data-testid="reserve-later"
        className="self-end text-[10px] font-black uppercase tracking-wider text-special hover:underline">
        Reserve for a later date
      </button>
    );
  }
  const field = 'mt-1 w-full bg-page-bg border border-white/10 rounded-lg px-2 py-1.5 text-xs text-fg font-bold outline-none focus:border-brand/60 normal-case tracking-normal';
  return (
    <div className="grid grid-cols-2 gap-2 p-3 rounded-lg bg-purple-500/5 border border-purple-500/20" data-testid="reserve-later-form">
      <label className="col-span-2 text-[10px] font-bold uppercase tracking-widest text-fg/70">
        Reserve for (date and time)
        <input type="datetime-local" value={when} onChange={e => setWhen(e.target.value)} className={field} />
      </label>
      <label className="text-[10px] font-bold uppercase tracking-widest text-fg/70">
        Deposit now (₱)
        <input type="number" min="0" step="0.01" inputMode="decimal" placeholder="0" value={deposit} onChange={e => setDeposit(e.target.value)} className={`${field} tabular-nums`} />
      </label>
      <label className="text-[10px] font-bold uppercase tracking-widest text-fg/70">
        Paid by
        <select value={method} onChange={e => setMethod(e.target.value)} className={field}>
          {methods.map(m => <option key={m} value={m}>{m}</option>)}
        </select>
      </label>
      <div className="col-span-2 flex gap-2">
        <button type="button" onClick={save} disabled={busy}
          className="flex-1 bg-purple-500 text-fg py-2 rounded-lg font-black text-xs uppercase tracking-widest disabled:opacity-50">Reserve</button>
        <button type="button" onClick={() => setOpen(false)} className="px-3 text-xs font-bold text-fg/70 underline">Cancel</button>
      </div>
    </div>
  );
}
