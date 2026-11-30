import { useFormDraft, DraftNote } from '../../shared/useFormDraft';
import LoadingRows from '../../shared/LoadingRows';
import { useSessionState } from '../../shared/useSessionState';
import { formatDate } from '../../shared/dates.js';
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { statusTone } from '../../shared/statusTone';
import ScanBox, { findByCode } from '../../shared/ScanBox';
import { Truck, Plus, Trash2, X, Check, ClipboardList, PackageCheck, ChevronRight, ChevronDown, AlertTriangle, FileText, Loader2, Building2, Pencil, Phone, Mail, MapPin, Download, Sparkles, Box, Upload } from 'lucide-react';
import Attachments from '../../shared/Attachments';
import * as ui from '../../shared/ui';
import { buildBillingDocHTML, printBillingDoc } from '../../shared/billingDocument';

import { dateStr, monthStartStr, todayStr } from '../../shared/businessDay.js';
import SearchSelect from '../../shared/ui/SearchSelect';
import PoPicker from './PoPicker';
import { prefillFor, lineId, isBlankLine } from './poPicker.js';
import { stockLeft } from '../../shared/stockLeft.js';
import { useRefreshTick } from '../../shared/refreshBus';
// A PO line's discounts. unitCost is the net cost paid; listUnitCost (when a
// discount was given) is the price before it.
const listOf = (l) => (l.listUnitCost != null ? Number(l.listUnitCost) : Number(l.unitCost)) || 0;
const pctOf = (l) => Number(l.discountPercent) || 0;
const afterLineDisc = (l, qty) => qty * listOf(l) * (1 - pctOf(l) / 100);

// ── ProcurementTab - Purchase Order workflow ──────────────────────────────────
// Two-stage tracking. LEFT tab ("Purchase Orders") drafts & tracks planned POs
// through Ordered → Processing. RIGHT tab ("Receiving") reconciles a delivery by
// typing the actual received quantities, which flips the PO to Complete or
// Incomplete. Purely a tracking record - it does not post to inventory/ledger.
//
// Self-contained: only pulls apiFetch / peso / inventory / isSuperAdmin from ctx.

// Shared colours (shared/statusTone.js): same meaning, same colour, on every screen.
const STATUS_STYLES = new Proxy({}, { get: (_, k) => statusTone(k) });

const StatusBadge = ({ status }) => (
  <span className={`inline-flex items-center text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full ${STATUS_STYLES[status] || STATUS_STYLES.Cancelled}`}>
    {status}
  </span>
);

const fmtDate = (d) => d ? new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '-';
import { BUSINESS_TYPE } from '../../shared/businessType.js';
import ReorderForecast from '../analytics/ReorderForecast';
import { loadXlsx } from '../../shared/xlsx';

// The stand-in when ctx.can is missing: one function, not a new one per
// render, or every effect that lists `can` would run on every render.
const ALLOW_ALL = () => true;

export default function ProcurementTab({ ctx }) {
  const { apiFetch, peso, inventory = [], isSuperAdmin, packInfo, effectiveDisplay, systemSettings = {}, loadPdfLibs,
    stockLocations = [], stockCategories = [], procurementCreditAccounts = [], activeAdmin,
    expenseAccounts = [], fixedAssetAccounts = [] } = ctx;
  const money = peso || ((n) => `₱${(Number(n) || 0).toFixed(2)}`);

  // Print a PO on the SAME A4 document template the Orders billing statement /
  // order slip uses - only the labels differ ("PURCHASE ORDER" vs "BILLING
  // STATEMENT"). Letterhead/payment/contact and the print size come from the
  // same system settings.
  const printPurchaseOrder = (po) => {
    const items = (po.lines || []).map(l => ({
      code: l.itemCode || '',
      desc: l.itemName + (l.unit ? ` (${l.unit})` : '') + (pctOf(l) ? ` - less ${pctOf(l)}%` : ''),
      qty: l.orderedQty,
      unitPrice: listOf(l),
      total: afterLineDisc(l, Number(l.orderedQty) || 0),
    }));
    const gross = (po.lines || []).reduce((s, l) => s + (Number(l.orderedQty) || 0) * listOf(l), 0);
    const afterLines = items.reduce((s, l) => s + l.total, 0);
    const total = po.estTotal != null ? po.estTotal : afterLines - (Number(po.orderDiscount) || 0);
    const lineDisc = gross - afterLines;
    const orderDisc = Number(po.orderDiscount) || 0;

    const schedRows = [
      po.expectedDate ? { label: 'Expected Delivery:', value: fmtDate(po.expectedDate) } : null,
      po.notes ? { label: 'Notes:', value: po.notes } : null,
    ].filter(Boolean);

    printBillingDoc(buildBillingDocHTML({
      docTitle: 'PURCHASE ORDER',
      dateLabel: 'Date issued',
      dateStr: fmtDate(po.createdAt),
      settings: systemSettings,
      metaFields: [
        { label: 'Supplier', value: po.supplier || '' },
        { label: 'Status', value: po.status || '' },
        { label: 'PO No.', value: po.poNumber || '' },
      ],
      schedRows,
      items,
      totals: [
        ...(lineDisc > 0.004 || orderDisc > 0.004 ? [{ label: 'Gross', value: gross }] : []),
        ...(lineDisc > 0.004 ? [{ label: 'Less line discounts', value: -lineDisc }] : []),
        ...(orderDisc > 0.004 ? [{ label: 'Less order discount', value: -orderDisc }] : []),
        { label: 'ESTIMATED TOTAL', value: total, grand: true },
      ],
      // A PO to a supplier isn't a billed sale - swap the sales T&C for
      // procurement-appropriate terms and signatory roles.
      termsTitle: 'Purchase Terms',
      terms: [
        '1. Please supply the items listed above at the agreed unit costs.',
        '2. Deliver on or before the expected delivery date.',
        '3. Substitutions or backorders must be confirmed before dispatch.',
      ],
      signatures: [
        // preparedBy the PO was actually created under, falling back to
        // whoever's printing it now (legacy POs from before createdBy existed).
        'PREPARED BY: Signature over Printed Name / Date',
        'APPROVED BY: Signature over Printed Name / Date',
        'RECEIVED BY (Supplier): Signature over Printed Name / Date',
      ],
    }));
  };
  // Permission gating (server also enforces). Fall back to role-ish defaults if ctx.can missing.
  const can = ctx.can || ALLOW_ALL;
  const [forecastOpen, setForecastOpen] = useState(false);
  const canManage = can('procurement.manage');
  const canDelete = can('procurement.delete');

  const [supplierImporting, setSupplierImporting] = useState(false);
  const downloadDataset = ctx.downloadDataset;

  // Read the sheet in the browser and hand the rows to the server, same shape
  // the expense and fixed-asset importers use.
  const importSuppliers = async (file) => {
    if (!file) return;
    setSupplierImporting(true);
    try {
      const XLSX = await loadXlsx();
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
      if (rows.length === 0) { ui.alert('That sheet has no rows.'); return; }
      if (!(await ui.confirm(`Import ${rows.length} supplier(s)? Existing names are left alone.`))) return;

      const d = await (await apiFetch('/api/suppliers/import', {
        method: 'POST', body: JSON.stringify({ rows }),
      })).json();
      if (!d.success) { ui.alert(d.error || 'Import failed.'); return; }
      const bad = (d.skipped || []).map(x => `Row ${x.row}: ${x.error}`);
      ui.alert(`Added ${d.created} supplier(s).` + (bad.length ? `\n\nNot added:\n- ${bad.join('\n- ')}` : ''));
      fetchSuppliers?.();
    } catch (err) {
      console.error('supplier import', err);
      ui.alert('Could not read that file. Use the downloaded template.');
    } finally { setSupplierImporting(false); }
  };

  const [subTab, setSubTab] = useSessionState('procurement.tab', 'orders');   // 'orders' | 'receiving' | 'suppliers'
  const [poQuery, setPoQuery] = useSessionState('procurement.poQuery', '');
  const [poSort, setPoSort] = useSessionState('procurement.poSort', 'newest');
  // A page this person may not open is never the one showing.
  useEffect(() => {
    if (can(`screen.procurement.${subTab}`)) return;
    const first = ['orders', 'receiving', 'suppliers'].find(v => can(`screen.procurement.${v}`));
    if (first) setSubTab(first);
  }, [subTab, can, setSubTab]);
  const [pos, setPos] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const fetchPOs = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const res = await apiFetch('/api/purchase-orders?limit=300');
      const d = await res.json();
      if (d.success) setPos(d.purchaseOrders || []);
      else setError(d.error || 'Failed to load purchase orders.');
    } catch { setError('Network error loading purchase orders.'); }
    finally { setLoading(false); }
  }, [apiFetch]);

  const refreshTick = useRefreshTick();
  useEffect(() => { fetchPOs(); }, [fetchPOs, refreshTick]);

  // ── Suppliers ─────────────────────────────────────────────────────────────────
  const [suppliers, setSuppliers] = useState([]);
  const fetchSuppliers = useCallback(async () => {
    try {
      const res = await apiFetch('/api/suppliers');
      const d = await res.json();
      if (d.success) setSuppliers(d.suppliers || []);
    } catch { /* non-fatal */ }
  }, [apiFetch]);
  useEffect(() => { fetchSuppliers(); }, [fetchSuppliers, refreshTick]);

  // ── Excel PO import ───────────────────────────────────────────────────────────
  // Parses a supplier's PO/delivery spreadsheet, finds the header row, groups rows
  // by PO NO into draft POs, and pulls the pack size (e.g. "1L", "2L", "250G") out
  // of the product description into the line's unit.
  const [importPreview, setImportPreview] = useState(null); // { pos: [...], skipped }
  const [importing, setImporting] = useState(false);

  // Downloads a blank template with the exact header row the importer expects,
  // plus one filled-in sample row so the user can see the format at a glance.
  const downloadPoTemplate = async () => {
    const XLSX = await loadXlsx();
    const headers = [
      "SUPPLIER'S CODE", 'SUPPLIER NAME', 'ITEM CODE', 'PRODUCT DESCRIPTION', 'PO NO', 'LEAD TIME',
      'DATE (MMDDYYYY)', 'DR / SI', 'DATE (MMDDYYYY)', 'QTY', 'UNIT PRICE (COST PRICE)',
      'GROSS AMOUNT DUE', 'VAT/ DEL FEE', 'DISCOUNT', 'NET PAYABLE', 'BRIEF DESCRIPTION OF TRANS.',
    ];
    const sample = ['', 'ALLEGRO BEVERAGE CORP.', 'P50001', 'OATSIDE BARISTA EDITION 1L', '2026-06-0132', 20, '06/13/26', 'SI-PAM-0000002319', '07/3/26', 180, 115.00, 20700.00, '', '', 20700.00, ''];
    const ws = XLSX.utils.aoa_to_sheet([headers, sample]);
    ws['!cols'] = headers.map((h) => ({ wch: Math.max(12, Math.min(28, h.length + 2)) }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'PO Import');
    XLSX.writeFile(wb, 'purchase_order_import_template.xlsx');
  };

  // Pack size in a description: "…1L", "…250G", "…2.5KG", "…750ML". orderedQty is
  // the PACKAGE count and unitCost is per-package (QTY × UNIT PRICE = GROSS in the
  // source), so the pack size becomes the unit LABEL ("1L", "2L", "250G") - we do
  // NOT convert quantities, which would break the cost math.
  const PACK_RE = /\b([0-9]+(?:\.[0-9]+)?)\s*(kg|g|l|ml|pcs|pc)\b/i;
  const parseSize = (desc) => {
    const name = String(desc || '').trim();
    const m = name.match(PACK_RE);
    return { name, unit: m ? `${m[1]}${m[2].toUpperCase()}` : 'pcs' };
  };
  const numify = (v) => { const n = parseFloat(String(v ?? '').replace(/[₱,\s]/g, '')); return Number.isFinite(n) ? n : 0; };
  const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

  const parsePoExcel = async (file) => {
    if (!file) return;
    setError(''); setImporting(true);
    try {
      const XLSX = await loadXlsx();
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' }); // array-of-arrays

      // Find the header row: it contains "supplier name" AND "product description".
      let hIdx = -1;
      for (let i = 0; i < Math.min(grid.length, 40); i++) {
        const cells = (grid[i] || []).map(norm);
        if (cells.some(c => c.includes('suppliername')) && cells.some(c => c.includes('productdescription'))) { hIdx = i; break; }
      }
      if (hIdx === -1) { setError('Could not find the header row (needs SUPPLIER NAME and PRODUCT DESCRIPTION).'); setImporting(false); return; }

      // Map each needed field to a column index by matching the header cells.
      const header = (grid[hIdx] || []).map(norm);
      const col = (aliases) => header.findIndex(c => aliases.some(a => c.includes(a)));
      const idx = {
        supplierCode: col(['supplierscode', 'suppliercode']),
        supplier:     col(['suppliername']),
        itemCode:     col(['itemcode']),
        desc:         col(['productdescription']),
        poNo:         col(['pono']),
        leadTime:     col(['leadtime']),
        drsi:         col(['drsi', 'dr/si', 'drsi']),
        qty:          header.findIndex(c => c === 'qty' || c === 'quantity'),
        unitPrice:    col(['unitprice', 'costprice']),
        net:          col(['netpayable']),
        brief:        col(['briefdescription']),
      };

      // Group data rows by PO NO (fallback to supplier) into draft POs.
      const byPo = new Map();
      let skipped = 0;
      for (let i = hIdx + 1; i < grid.length; i++) {
        const row = grid[i] || [];
        const desc = idx.desc >= 0 ? String(row[idx.desc] ?? '').trim() : '';
        const qty  = idx.qty >= 0 ? numify(row[idx.qty]) : 0;
        if (!desc || qty <= 0) { if (desc || qty) skipped++; continue; }
        const supplier = idx.supplier >= 0 ? String(row[idx.supplier] ?? '').trim() : '';
        const poNo = idx.poNo >= 0 ? String(row[idx.poNo] ?? '').trim() : '';
        const key = poNo || supplier || `row-${i}`;
        if (!byPo.has(key)) byPo.set(key, { poNo, supplier, supplierCode: idx.supplierCode >= 0 ? String(row[idx.supplierCode] ?? '').trim() : '', drsi: idx.drsi >= 0 ? String(row[idx.drsi] ?? '').trim() : '', leadTime: idx.leadTime >= 0 ? String(row[idx.leadTime] ?? '').trim() : '', lines: [] });
        const parsed = parseSize(desc);
        byPo.get(key).lines.push({
          itemName: parsed.name,
          itemCode: idx.itemCode >= 0 ? String(row[idx.itemCode] ?? '').trim() : '',
          unit: parsed.unit,
          orderedQty: qty,
          unitCost: idx.unitPrice >= 0 ? numify(row[idx.unitPrice]) : 0,
          invId: null,
        });
      }

      const posOut = [...byPo.values()].filter(p => p.lines.length);
      if (posOut.length === 0) { setError('No item rows found under the header.'); setImporting(false); return; }
      setImportPreview({ pos: posOut, skipped });
    } catch {
      setError('Could not read the file. Make sure it is a valid .xlsx / .csv.');
    } finally { setImporting(false); }
  };

  const confirmImport = async () => {
    if (!importPreview) return;
    setImporting(true); setError('');
    let ok = 0, fail = 0;
    for (const p of importPreview.pos) {
      // Link to an existing supplier by name/code if we have one.
      const match = suppliers.find(s => (p.supplierCode && s.supplierCode === p.supplierCode) || (p.supplier && s.name.toLowerCase() === p.supplier.toLowerCase()));
      const noteBits = [p.poNo && `Supplier PO ${p.poNo}`, p.drsi && `DR/SI ${p.drsi}`, p.leadTime && `Lead time ${p.leadTime}d`].filter(Boolean);
      try {
        const res = await apiFetch('/api/requisition-slips', {
          method: 'POST',
          body: JSON.stringify({ type: 'procurement', supplier: p.supplier, supplierId: match?._id || null, notes: noteBits.join(' · '), lines: p.lines }),
        });
        const d = await res.json();
        if (d.success) ok++; else fail++;
      } catch { fail++; }
    }
    setImporting(false);
    setImportPreview(null);
    await fetchPOs();
    setError(fail ? `Filed ${ok} Requisition Slip(s); ${fail} failed. Approve them under Approvals to create the real POs.` : `Filed ${ok} Requisition Slip(s) - approve them under Approvals to create the real POs.`);
  };

  // ── Draft form state ────────────────────────────────────────────────────────
  const blankLine = () => ({ purchaseType: 'inventory', assetAccountCode: '', expenseAccountCode: '', usefulLifeMonths: '', invId: null, itemName: '', itemCode: '', unit: '', packSize: '', orderedQty: '', unitCost: '', discountPercent: '', expiryDate: '', productionDate: '', expiryWarnDays: '', lowStockThreshold: '', stockLocation: '', stockCategory: '', creditAccount: '' });

  // What a PO line actually buys. Only stock touches inventory: equipment is an
  // asset to depreciate and a service is an expense, and both owe a NON-trade
  // payable. Buying a mixer as "stock" put the machine somewhere a recipe could
  // consume it and booked the wrong kind of debt.
  const LINE_KINDS = [
    { v: 'inventory', label: 'Stock', hint: 'Goods to sell or consume.' },
    { v: 'fixedAsset', label: 'Equipment', hint: 'An asset to depreciate.' },
    { v: 'expense', label: 'Service', hint: 'Charged straight to an expense.' },
  ];
  // Same forced g/mL/pcs display units the inventory uses (see lib/units).
  const UNIT_OPTIONS = ['', 'pcs', 'kg', 'L', 'g', 'ml'];
  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState(null);
  const [form, setForm] = useState({
    supplier: '', supplierId: '', expectedDate: '', notes: '', lines: [blankLine()],
    // Paid before delivery. That is a supplier ADVANCE, not a payable -
    // nothing is owed, the supplier owes us goods - so the server books it
    // to 170200 and receiving clears it instead of crediting A/P.
    prepaid: false, prepaidAmount: '', prepaidDate: '', prepaidFromAccount: '111000',
    payOnDelivery: false, payOnDeliveryAccount: '111000',
  });
  const [saving, setSaving] = useState(false);

  const openNewForm = () => {
    setEditId(null);
    fetchSuppliers();   // prices saved by orders approved since
    setForm({ supplier: '', supplierId: '', expectedDate: '', notes: '', lines: [blankLine()] });
    setSuggestedQueue([]); setSuggestedQueueTotal(0);
    setShowForm(true);
  };
  const openEditForm = (po) => {
    setEditId(po._id);
    setSuggestedQueue([]); setSuggestedQueueTotal(0);
    setForm({
      supplier: po.supplier || '',
      supplierId: po.supplierId || '',
      expectedDate: po.expectedDate ? dateStr(po.expectedDate) : '',
      notes: po.notes || '', orderDiscount: po.orderDiscount || '',
      payOnDelivery: !!po.payOnDelivery, payOnDeliveryAccount: po.payOnDeliveryAccount || '111000',
      lines: (po.lines || []).map(l => ({
        invId: l.invId || null, itemName: l.itemName || '', itemCode: l.itemCode || '',
        unit: l.unit || '', packSize: l.packSize ?? '', orderedQty: l.orderedQty ?? '',
        // Back to the price before discounts, so the form shows what was typed.
        unitCost: l.listUnitCost ?? l.unitCost ?? '', discountPercent: l.discountPercent || '',
        expiryDate: l.expiryDate ? dateStr(l.expiryDate) : '',
        productionDate: l.productionDate ? dateStr(l.productionDate) : '',
      })),
    });
    setShowForm(true);
  };

  // ── Suggested PO ────────────────────────────────────────────────────────────
  // Pulls the velocity-based reorder report (ADU × cover-days − on-hand) and pre-fills
  // a fresh draft with the items that need restocking. The user reviews/edits before
  // saving, so nothing is ordered automatically. Per-display-unit cost is recovered
  // from the report's estCost so the PO line math (qty × unitCost) matches.
  //
  // The report now resolves each item's cheapest supplier from the supplier catalog,
  // so suggestions are grouped into one draft per supplier (plus an "unassigned"
  // group for items with no catalog match) instead of one mixed-supplier draft.
  // suggestedQueue holds the remaining drafts; saveDraft() advances through it so
  // the reviewer still confirms every PO before anything is created.
  const [suggesting, setSuggesting] = useState(false);
  // Lines whose extra fields (dates, storage, payment, alerts) are open. Kept
  // folded by default so a re-order reads as item, qty, unit, cost.
  const [lineDetails, setLineDetails] = useState(() => new Set());
  const toggleLineDetails = (idx) => setLineDetails(prev => { const n = new Set(prev); if (n.has(idx)) n.delete(idx); else n.add(idx); return n; });
  const lineHasDetails = (l) => !!(l.expiryDate || l.productionDate || l.stockLocation || l.stockCategory || l.creditAccount || l.expiryWarnDays || l.lowStockThreshold);
  const [suggestedQueue, setSuggestedQueue] = useState([]);
  const [suggestedQueueTotal, setSuggestedQueueTotal] = useState(0);

  const suggestionToLine = (l) => {
    const inv = inventory.find(i => l.invId && String(i._id) === String(l.invId)) || inventory.find(i => i.itemName === l.itemName);
    const displayQty = Number(l.suggestedOrder) || 0;
    // The report's suggestedOrder is in display units for a cafe (kg, L) and in
    // whole packs for logistics; estCost is the line total either way. LOG
    // prices the line per pack - same convention as pickInventory() / the Edit
    // Inventory modal.
    const packSize = inv?.packSize && inv.packSize > 0 ? inv.packSize : null;
    let orderedQty = displayQty;
    let unitCost = displayQty > 0 ? +((Number(l.estCost) || 0) / displayQty).toFixed(4) : (inv?.unitCost ?? l.unitCost ?? '');
    // For logistics the report already counts in whole packs ("pcs": one
    // bottle, one box) - dividing by the pack size again ordered half a bottle.
    if (BUSINESS_TYPE === 'log' && packSize && packInfo && inv) {
      orderedQty = Math.ceil(displayQty);
      unitCost = +(packInfo(inv).cost).toFixed(4);
    }
    return {
      invId: inv?._id || l.invId || null,
      itemName: l.itemName || '',
      itemCode: inv?.itemCode || l.itemCode || '',
      unit: l.displayUnit || inv?.displayUnit || inv?.unit || l.unit || '',
      packSize: packSize || '',
      orderedQty,
      unitCost,
      expiryDate: '',
    };
  };

  // Sent here from the Reorder Forecast ("Make purchase orders"): draft them
  // straight away, once the suppliers this needs have loaded.
  const cameForSuggestion = useRef((() => { try { return sessionStorage.getItem('proc.suggest') === '1'; } catch { return false; } })());
  useEffect(() => {
    if (!cameForSuggestion.current || loading) return;
    cameForSuggestion.current = false;
    try { sessionStorage.removeItem('proc.suggest'); } catch { /* nothing to clear */ }
    if (can('procurement.manage')) buildSuggestedPo();
  }, [loading]); // eslint-disable-line react-hooks/exhaustive-deps

  const buildSuggestedPo = async () => {
    setSuggesting(true); setError('');
    try {
      const res = await apiFetch('/api/reports/purchase-order?days=14');
      const d = await res.json();
      if (!d.success) { setError(d.error || 'Failed to build a suggested PO.'); return; }
      const suggested = d.lines || [];
      if (suggested.length === 0) { setError('Nothing to reorder - nothing is below its low-stock level or selling out.'); return; }

      const groups = new Map();
      for (const l of suggested) {
        // By supplier: the saved one, else the name the last order was placed under.
        const key = l.supplierId || (l.supplierName ? `name:${String(l.supplierName).trim().toUpperCase()}` : 'unassigned');
        if (!groups.has(key)) groups.set(key, { supplierId: l.supplierId || '', supplier: l.supplierName || '', lines: [] });
        groups.get(key).lines.push(suggestionToLine(l));
      }
      const noteBase = `Suggested restock (${d.coverDays || 7}-day cover) generated ${formatDate(new Date())}`;
      const drafts = [...groups.values()].map(g => ({
        supplier: g.supplier, supplierId: g.supplierId, expectedDate: '',
        notes: g.supplierId ? noteBase : `${noteBase} - no matching supplier found, assign one below`,
        lines: g.lines,
      }));

      setEditId(null);
      setForm(drafts[0]);
      setSuggestedQueue(drafts.slice(1));
      setSuggestedQueueTotal(drafts.length);
      setShowForm(true);
    } catch { setError('Network error building suggested PO.'); }
    finally { setSuggesting(false); }
  };

  // Picking a saved supplier fills the name snapshot; clearing reverts to free-text.
  const pickSupplier = (supplierId) => {
    const s = suppliers.find(x => String(x._id) === String(supplierId));
    setForm(f => ({ ...f, supplierId: supplierId || '', supplier: s ? s.name : f.supplier }));
  };

  // ── Supplier CRUD form ──────────────────────────────────────────────────────
  const blankSupplier = { name: '', contactPerson: '', phone: '', email: '', address: '', notes: '', tin: '', registeredName: '', isVatRegistered: false, paymentTerms: '', leadTimeDays: '' };
  const [showSupplierForm, setShowSupplierForm] = useState(false);
  const [supplierEditId, setSupplierEditId] = useState(null);
  const [supplierForm, setSupplierForm] = useState(blankSupplier);
  const supplierDraft = useFormDraft('supplier.new', supplierForm, setSupplierForm);
  const [savingSupplier, setSavingSupplier] = useState(false);
  // Which supplier's "what they supply / how much we buy" rollup is expanded.
  const [expandedSupplierId, setExpandedSupplierId] = useState(null);

  // ── Vendor statement (opening balance → invoices/payments → closing balance) ──
  const [statementSupplier, setStatementSupplier] = useState(null); // supplier object
  const [statement, setStatement] = useState(null);
  const [statementRange, setStatementRange] = useState({ start: monthStartStr(), end: todayStr() });
  const [loadingStatement, setLoadingStatement] = useState(false);

  const openStatement = async (s, range = statementRange) => {
    setStatementSupplier(s); setStatement(null); setError(''); setLoadingStatement(true);
    try {
      const res = await apiFetch(`/api/finance/vendor-statement/${s._id}?start=${range.start}&end=${range.end}`);
      const d = await res.json();
      if (d.success) setStatement(d); else setError(d.error || 'Failed to load vendor statement.');
    } catch { setError('Network error loading vendor statement.'); }
    finally { setLoadingStatement(false); }
  };
  const closeStatement = () => { setStatementSupplier(null); setStatement(null); };

  // Full procurement history - every PO ever drafted, not just one supplier's
  // statement (that's exportStatementToPDF above).
  const exportProcurementHistoryPDF = async () => {
    if (!pos || pos.length === 0) return ui.alert('No purchase orders to export.');
    const { jsPDF, autoTable } = await loadPdfLibs();
    const doc = new jsPDF();
    doc.setFontSize(14); doc.text('Procurement History', 14, 16);
    doc.setFontSize(9); doc.text(`${pos.length} PO(s) · ${formatDate(new Date())}`, 14, 22);
    autoTable(doc, {
      startY: 28,
      head: [['PO #', 'Date', 'Supplier', 'Status', 'Lines', 'Est. Total', 'Actual Total']],
      body: pos.map(p => [
        p.poNumber, formatDate(p.createdAt), p.supplier || '-', p.status,
        (p.lines || []).length, money(p.estTotal), money(p.actualTotal),
      ]),
      styles: { fontSize: 8 }, headStyles: { fillColor: [30, 30, 30] }, columnStyles: { 5: { halign: 'right' }, 6: { halign: 'right' } },
    });
    doc.save(`Procurement-History-${todayStr()}.pdf`);
  };

  const exportStatementToPDF = async () => {
    if (!statement || !statementSupplier) return;
    const { jsPDF, autoTable } = await loadPdfLibs();
    const doc = new jsPDF();
    doc.setFontSize(14); doc.text(`Vendor Statement - ${statementSupplier.name}`, 14, 16);
    doc.setFontSize(9);
    doc.text(`${fmtDate(statement.period.start)} to ${fmtDate(statement.period.end)}`, 14, 22);
    doc.text(`Opening balance: ${money(statement.openingBalance)}`, 14, 28);
    autoTable(doc, {
      startY: 34,
      head: [['Date', 'Reference', 'Description', 'Invoiced', 'Paid', 'Balance']],
      body: statement.entries.map(e => [fmtDate(e.date), e.reference, e.description, money(e.invoiceAmount), money(e.paymentAmount), money(e.runningBalance)]),
      styles: { fontSize: 8 }, headStyles: { fillColor: [30, 30, 30] },
    });
    const endY = (doc.lastAutoTable?.finalY || 34) + 8;
    doc.setFontSize(10);
    doc.text(`Closing balance: ${money(statement.closingBalance)}`, 14, endY);
    doc.save(`vendor-statement-${statementSupplier.name.replace(/[^a-z0-9]+/gi, '_')}.pdf`);
  };

  // fromPoForm: true when "+ Add new supplier…" was picked inside the New PO
  // modal, so the freshly-created supplier gets auto-selected back into the PO
  // instead of leaving that field blank after the user just filled it in.
  const [supplierFormOrigin, setSupplierFormOrigin] = useState(null); // 'po' | null
  const openSupplierForm = (s = null, fromPoForm = false) => {
    setSupplierEditId(s?._id || null);
    setSupplierFormOrigin(fromPoForm ? 'po' : null);
    setSupplierForm(s ? {
      name: s.name || '', contactPerson: s.contactPerson || '', phone: s.phone || '',
      email: s.email || '', address: s.address || '', notes: s.notes || '',
      tin: s.tin || '', registeredName: s.registeredName || '', isVatRegistered: s.isVatRegistered === true,
      paymentTerms: s.paymentTerms || '', leadTimeDays: s.leadTimeDays ?? '',
    } : blankSupplier);
    setShowSupplierForm(true);
  };

  const saveSupplier = async () => {
    if (!supplierForm.name.trim()) { setError('Supplier name is required.'); return; }
    setSavingSupplier(true); setError('');
    try {
      const url = supplierEditId ? `/api/suppliers/${supplierEditId}` : '/api/suppliers';
      const res = await apiFetch(url, { method: supplierEditId ? 'PATCH' : 'POST', body: JSON.stringify(supplierForm) });
      const d = await res.json();
      if (d.success) {
        setShowSupplierForm(false);
        await fetchSuppliers();
        // Name, TIN, registered name and VAT status wait for an approver.
        if (d.pendingApproval?.length) ui.alert(`Saved. ${d.pendingApproval.join(', ')} will change once an approver signs it off (Ledger → Price Changes).`);
        if (supplierFormOrigin === 'po' && !supplierEditId && d.supplier) {
          setForm(f => ({ ...f, supplierId: d.supplier._id, supplier: d.supplier.name }));
        }
        setSupplierFormOrigin(null);
      } else setError(d.error || 'Failed to save supplier.');
    } catch { setError('Network error saving supplier.'); }
    finally { setSavingSupplier(false); }
  };

  const deleteSupplier = async (s) => {
    if (!(await ui.confirm(`Delete supplier "${s.name}"? Past POs keep their supplier name.`))) return;
    try {
      const res = await apiFetch(`/api/suppliers/${s._id}`, { method: 'DELETE' });
      const d = await res.json();
      if (d.success) fetchSuppliers(); else setError(d.error || 'Failed to delete supplier.');
    } catch { setError('Network error deleting supplier.'); }
  };

  // ── Supplier catalog (what they supply + their quoted price) ───────────────────
  // Independent of purchase history - lets "who's cheaper for X" be answered
  // before ever placing a PO with them.
  const blankCatalogEntry = { itemName: '', itemCode: '', unit: '', packSize: '', unitCost: '', notes: '', invId: null };
  const [catalogFormFor, setCatalogFormFor] = useState(null); // supplierId currently adding/editing a catalog entry
  const [catalogEditId, setCatalogEditId] = useState(null);   // catalog entry _id being edited (null = adding new)
  const [catalogForm, setCatalogForm] = useState(blankCatalogEntry);
  const [savingCatalog, setSavingCatalog] = useState(false);
  const [showPriceCompare, setShowPriceCompare] = useState(false);

  const openCatalogForm = (supplierId, entry = null) => {
    setCatalogFormFor(supplierId);
    setCatalogEditId(entry?._id || null);
    setCatalogForm(entry ? {
      itemName: entry.itemName || '', itemCode: entry.itemCode || '', unit: entry.unit || '',
      packSize: entry.packSize ?? '', unitCost: entry.unitCost ?? '', notes: entry.notes || '',
      invId: entry.invId || null,
    } : blankCatalogEntry);
  };
  const closeCatalogForm = () => { setCatalogFormFor(null); setCatalogEditId(null); setCatalogForm(blankCatalogEntry); };

  // Typing the item name: if it matches an existing inventory item (case-insensitive,
  // exact), link to it (invId) and pull its unit/code across - this is a real stocked
  // product. Otherwise it's a free-text quote for something they sell that we don't
  // stock yet; invId stays null.
  const onCatalogItemNameChange = (typed) => {
    const match = inventory.find(i => i.itemName.toLowerCase() === typed.toLowerCase().trim());
    setCatalogForm(f => ({
      ...f, itemName: typed,
      invId: match ? match._id : null,
      itemCode: match ? (match.itemCode || '') : f.itemCode,
      unit: match ? (match.displayUnit || match.unit || f.unit) : f.unit,
      packSize: match ? (match.packSize && match.packSize > 0 ? match.packSize : f.packSize) : f.packSize,
    }));
  };

  const saveCatalogEntry = async (supplierId) => {
    if (!catalogForm.itemName.trim()) { setError('Item name is required.'); return; }
    if (!(Number(catalogForm.unitCost) > 0)) { setError('A positive price is required.'); return; }
    setSavingCatalog(true); setError('');
    try {
      const url = catalogEditId
        ? `/api/suppliers/${supplierId}/products/${catalogEditId}`
        : `/api/suppliers/${supplierId}/products`;
      const res = await apiFetch(url, { method: catalogEditId ? 'PATCH' : 'POST', body: JSON.stringify(catalogForm) });
      const d = await res.json();
      if (d.success) { closeCatalogForm(); await fetchSuppliers(); }
      else setError(d.error || 'Failed to save catalog item.');
    } catch { setError('Network error saving catalog item.'); }
    finally { setSavingCatalog(false); }
  };

  const deleteCatalogEntry = async (supplierId, entry) => {
    if (!(await ui.holdForUndo(`Removing "${entry.itemName}" from this supplier's catalog…`))) return;
    try {
      const res = await apiFetch(`/api/suppliers/${supplierId}/products/${entry._id}`, { method: 'DELETE' });
      const d = await res.json();
      if (d.success) fetchSuppliers(); else setError(d.error || 'Failed to remove catalog item.');
    } catch { setError('Network error removing catalog item.'); }
  };

  // Flatten every supplier's catalog, grouped by item name (case-insensitive),
  // each group sorted cheapest-first - the actual "who's cheaper" answer.
  const priceComparison = useMemo(() => {
    const groups = new Map();
    for (const s of suppliers) {
      for (const entry of (s.catalog || [])) {
        const key = entry.itemName.trim().toLowerCase();
        if (!groups.has(key)) groups.set(key, { itemName: entry.itemName, offers: [] });
        groups.get(key).offers.push({
          supplierId: s._id, supplierName: s.name, unitCost: entry.unitCost,
          unit: entry.unit, packSize: entry.packSize, notes: entry.notes,
        });
      }
    }
    const rows = Array.from(groups.values()).map(g => ({
      ...g, offers: g.offers.sort((a, b) => a.unitCost - b.unitCost),
    }));
    rows.sort((a, b) => a.itemName.localeCompare(b.itemName));
    return rows;
  }, [suppliers]);

  const updateLine = (idx, patch) => setForm(f => ({ ...f, lines: f.lines.map((l, i) => i === idx ? { ...l, ...patch } : l) }));
  const addLine = () => setForm(f => ({ ...f, lines: [...f.lines, blankLine()] }));
  const removeLine = (idx) => setForm(f => ({ ...f, lines: f.lines.length > 1 ? f.lines.filter((_, i) => i !== idx) : f.lines }));
  // Another batch of the same product - the same delivery, but a different
  // expiry (batch 1 expiring in March, batch 2 in May). A line of its own, so
  // receiving puts each into stock as its own batch with its own date.
  const addBatch = (idx) => setForm(f => {
    const src = f.lines[idx];
    const copy = { ...src, orderedQty: '', expiryDate: '', productionDate: '' };
    return { ...f, lines: [...f.lines.slice(0, idx + 1), copy, ...f.lines.slice(idx + 1)] };
  });
  const sameProduct = (a, b) => (a.purchaseType || 'inventory') === 'inventory' && (b.purchaseType || 'inventory') === 'inventory'
    && ((a.invId && String(a.invId) === String(b.invId)) || (!a.invId && !b.invId && a.itemName.trim() && a.itemName.trim().toLowerCase() === b.itemName.trim().toLowerCase()));
  // "Batch 2 of 3" when the same product sits on more than one line.
  const batchLabel = (idx) => {
    const l = form.lines[idx];
    const all = form.lines.map((x, i) => [x, i]).filter(([x]) => sameProduct(x, l));
    return all.length > 1 ? `Batch ${all.findIndex(([, i]) => i === idx) + 1} of ${all.length}` : '';
  };

  // Autofill a line when an inventory item is picked. item.unitCost is always
  // stored per BASE unit (₱/gram) - never copy it straight across.
  //   LOG: ordering is by the PACK ("10 cans of condensed milk"), so unitCost
  //   here must be the price PER PACK - exactly what the Edit Inventory modal
  //   shows (packInfo().cost = base cost × the pack's base-unit size). Using
  //   the per-display-unit (₱/kg) figure instead was the bug: a 250g cookie
  //   pack costing ₱133.46 showed as ₱533.84 (its ₱/kg price × 4).
  //   FB: per pack too when the item has a pack size (receiving multiplies the
  //   qty by it); otherwise per display unit (kg/L). See prefillFor.
  // Qty prefills from the most recent OTHER PO that ordered this same item (by
  // PLU/invId) - a fast "same as last time" default the user can still retype.
  // `pos` is already sorted newest-first by the server, so the first match found
  // walking it in order is the most recent one. The PO currently being edited is
  // skipped so re-picking an item already on this draft doesn't just echo itself.
  const lastOrderedQtyFor = (invId) => {
    for (const po of pos) {
      if (editId && po._id === editId) continue;
      const line = (po.lines || []).find(l => l.invId && String(l.invId) === String(invId));
      if (line) return line.orderedQty;
    }
    return null;
  };
  const pickInventory = (idx, invId) => {
    const item = inventory.find(i => String(i._id) === String(invId));
    if (!item) { updateLine(idx, { invId: null }); return; }
    updateLine(idx, lineFor(item));
  };
  const poSupplier = suppliers.find(s => String(s._id) === String(form.supplierId)) || null;
  const poUnits = { packInfo, effectiveDisplay, isLog: BUSINESS_TYPE === 'log' };
  // saveCost: this line's cost becomes the supplier's price once ordered.
  const lineFor = (item) => {
    const { unit, packSize, unitCost } = prefillFor(item, poSupplier, poUnits);
    const lastQty = lastOrderedQtyFor(item._id);
    return { invId: item._id, itemName: item.itemName || '', itemCode: item.itemCode || '', unit, packSize, unitCost, saveCost: true,
      ...(lastQty != null ? { orderedQty: lastQty } : {}) };
  };
  // Tapped in the product list: into the first empty line, or a new one. Tapped
  // again: one more.
  const tapProduct = (x) => setForm(f => {
    const at = f.lines.findIndex(l => lineId(l) === x.id);
    if (at >= 0) return { ...f, lines: f.lines.map((l, i) => (i === at ? { ...l, orderedQty: (Number(l.orderedQty) || 0) + 1 } : l)) };
    const line = { ...blankLine(), orderedQty: 1, ...(x.inv ? lineFor(x.inv) : {
      itemName: x.entry?.itemName || x.name, itemCode: x.entry?.itemCode || '', unit: x.entry?.unit || '',
      packSize: x.entry?.packSize || '', unitCost: x.entry?.unitCost || '', saveCost: true,
    }) };
    const empty = f.lines.findIndex(isBlankLine);
    return { ...f, lines: empty >= 0 ? f.lines.map((l, i) => (i === empty ? line : l)) : [...f.lines, line] };
  });

  // Before any discount; after the line discounts; and the order discount on top.
  const lineNet = (l) => (Number(l.orderedQty) || 0) * (Number(l.unitCost) || 0) * (1 - Math.min(100, Math.max(0, Number(l.discountPercent) || 0)) / 100);
  const formGross = useMemo(() => form.lines.reduce((s, l) => s + (Number(l.orderedQty) || 0) * (Number(l.unitCost) || 0), 0), [form.lines]);
  const formAfterLines = useMemo(() => form.lines.reduce((s, l) => s + lineNet(l), 0), [form.lines]);
  const formOrderDiscount = Math.min(formAfterLines, Math.max(0, Number(form.orderDiscount) || 0));
  const formEstTotal = formAfterLines - formOrderDiscount;

  const saveDraft = async () => {
    const cleanLines = form.lines
      .map(l => {
        // unitCost goes to the server NET of the line discount and this line's
        // share of the order discount - that is what stock and the payable are
        // booked at. The list price and discount ride along for the record.
        const list = Number(l.unitCost) || 0;
        const pct = Math.min(100, Math.max(0, Number(l.discountPercent) || 0));
        const share = formAfterLines > 0 ? 1 - formOrderDiscount / formAfterLines : 1;
        const net = +(list * (1 - pct / 100) * share).toFixed(4);
        const discounted = pct > 0 || formOrderDiscount > 0;
        return {
        ...l,
        orderedQty: Number(l.orderedQty) || 0,
        unitCost: net,
        listUnitCost: discounted ? list : null,
        discountPercent: pct,
        packSize: l.packSize === '' || l.packSize == null ? null : Number(l.packSize) || null,
        expiryDate: l.expiryDate || null,
        productionDate: l.expiryDate ? null : (l.productionDate || null),
        expiryWarnDays: l.expiryWarnDays !== '' && l.expiryWarnDays != null ? Number(l.expiryWarnDays) || null : null,
        lowStockThreshold: l.lowStockThreshold !== '' && l.lowStockThreshold != null ? Number(l.lowStockThreshold) || null : null,
        stockLocation: l.stockLocation || null,
        stockCategory: l.stockCategory || null,
        creditAccount: l.creditAccount || null,
      }; })
      .filter(l => l.itemName.trim() && l.orderedQty > 0);
    if (cleanLines.length === 0) { setError('Add at least one line with an item name and quantity.'); return; }
    setSaving(true); setError('');
    try {
      // Editing an existing draft PO stays a direct PATCH - it isn't a new
      // release. Creating a NEW one now files a Requisition Slip instead of
      // creating the PO outright; the real PO only exists once someone
      // approves the slip (Approvals).
      const url = editId ? `/api/purchase-orders/${editId}` : '/api/requisition-slips';
      const body = editId
        ? {
            supplier: form.supplier, supplierId: form.supplierId || null,
            expectedDate: form.expectedDate || null, notes: form.notes, lines: cleanLines,
            orderDiscount: formOrderDiscount,
            prepaid: !!form.prepaid,
            prepaidAmount: form.prepaidAmount === '' ? undefined : Number(form.prepaidAmount),
            prepaidDate: form.prepaidDate || undefined,
            prepaidFromAccount: form.prepaidFromAccount || undefined,
            payOnDelivery: !!form.payOnDelivery, payOnDeliveryAccount: form.payOnDelivery ? form.payOnDeliveryAccount : undefined,
          }
        : { type: 'procurement', supplier: form.supplier, supplierId: form.supplierId || null, expectedDate: form.expectedDate || null, notes: form.notes, lines: cleanLines, orderDiscount: formOrderDiscount,
            payOnDelivery: !!form.payOnDelivery, payOnDeliveryAccount: form.payOnDelivery ? form.payOnDeliveryAccount : undefined };
      const res = await apiFetch(url, { method: editId ? 'PATCH' : 'POST', body: JSON.stringify(body) });
      const d = await res.json();
      if (d.success) {
        if (!editId) ui.alert(`Requisition Slip ${d.slip.slipNumber} filed. It becomes a real PO once approved (Approvals).`);
        await fetchPOs();
        fetchSuppliers();
        if (suggestedQueue.length > 0) {
          const [next, ...rest] = suggestedQueue;
          setEditId(null);
          setForm(next);
          setSuggestedQueue(rest);
        } else {
          setShowForm(false);
          setSuggestedQueueTotal(0);
        }
      }
      else setError(d.error || 'Failed to save.');
    } catch { setError('Network error saving.'); }
    finally { setSaving(false); }
  };

  // Abandoning the form also drops any queued supplier-grouped drafts still
  // waiting for review, rather than silently creating them without confirmation.
  const closeForm = () => { setShowForm(false); setSuggestedQueue([]); setSuggestedQueueTotal(0); };

  const setStatus = async (po, status) => {
    try {
      const res = await apiFetch(`/api/purchase-orders/${po._id}`, { method: 'PATCH', body: JSON.stringify({ status }) });
      const d = await res.json();
      if (d.success) fetchPOs(); else setError(d.error || 'Failed to update status.');
    } catch { setError('Network error updating status.'); }
  };

  const deletePO = async (po) => {
    if (!(await ui.confirm(`Delete ${po.poNumber}? This cannot be undone.`))) return;
    try {
      const res = await apiFetch(`/api/purchase-orders/${po._id}`, { method: 'DELETE' });
      const d = await res.json();
      if (d.success) fetchPOs(); else setError(d.error || 'Failed to delete.');
    } catch { setError('Network error deleting purchase order.'); }
  };

  // ── Receiving / reconciliation ────────────────────────────────────────────────
  const [receiveId, setReceiveId] = useState(null);
  const [receiveQtys, setReceiveQtys] = useState({});
  // True once a delivery is being counted by scanning (boxes start at zero).
  const [scanCounting, setScanCounting] = useState(false);
  const [receiveExpiry, setReceiveExpiry] = useState({});
  const [receiveProduction, setReceiveProduction] = useState({});
  // The supplier's batch / lot number on each line, and any further batches a
  // line arrived in (each with its own quantity, dates and lot number).
  const [receiveBatchNo, setReceiveBatchNo] = useState({});
  const [receiveMore, setReceiveMore] = useState({});   // { [lineKey]: [{ qty, expiryDate, productionDate, batchNo }] }
  const moreOf = (key) => receiveMore[key] || [];
  const setMore = (key, rows) => setReceiveMore(m => ({ ...m, [key]: rows }));
  const lineTotalOf = (key) => (Number(receiveQtys[key]) || 0) + moreOf(key).reduce((t, b) => t + (Number(b.qty) || 0), 0);
  const [receiveNotes, setReceiveNotes] = useState('');
  // Goods going BACK. Opened from a PO that has already been received - the
  // quantities offered are what is still returnable on each line.
  // Taking a supplier's credit back as money. The credit builds up when a bill
  // is overpaid; until now it could only ever be applied to the NEXT bill, so
  // credit against a supplier you have stopped buying from sat there forever.
  const [creditRefund, setCreditRefund] = useState(null);   // the supplier being refunded
  const [creditRefundForm, setCreditRefundForm] = useState({ amount: '', intoAccount: '111000', referenceNumber: '', note: '' });
  const [creditRefundBusy, setCreditRefundBusy] = useState(false);

  const openCreditRefund = (s) => {
    setCreditRefund(s);
    setCreditRefundForm({ amount: String(s.creditBalance || ''), intoAccount: '111000', referenceNumber: '', note: '' });
    setError('');
  };

  const submitCreditRefund = async () => {
    const amt = parseFloat(creditRefundForm.amount);
    if (!amt || amt <= 0) return setError('Enter the amount they returned.');
    if (amt > (creditRefund.creditBalance || 0) + 0.01) return setError('That is more credit than this supplier holds.');
    setCreditRefundBusy(true);
    try {
      const res = await apiFetch(`/api/suppliers/${creditRefund._id}/credit/refund`, {
        method: 'POST',
        body: JSON.stringify({
          amount: amt,
          intoAccount: creditRefundForm.intoAccount,
          referenceNumber: creditRefundForm.referenceNumber.trim(),
          note: creditRefundForm.note.trim(),
        }),
      });
      const d = await res.json();
      if (!d.success) { setError(d.error || 'Could not record the refund.'); return; }
      setCreditRefund(null);
      await fetchSuppliers();
    } catch { setError('Could not record the refund.'); }
    finally { setCreditRefundBusy(false); }
  };

  const [returnPo, setReturnPo] = useState(null);
  const [returnQtys, setReturnQtys] = useState({});
  const [returnReason, setReturnReason] = useState('');
  const [returning, setReturning] = useState(false);
  // Whether this delivery's supplier charged VAT we can credit. Off unless the
  // business is VAT-registered, where it decides how the receipt is costed.
  const [receiveClaimVat, setReceiveClaimVat] = useState(false);
  // Paid on delivery: the account this delivery was paid from, or '' for on account.
  const [receivePaidFrom, setReceivePaidFrom] = useState('');

  // What is still returnable on a line: what arrived, less what already went back.
  const returnableOf = (l) => Math.max(0, (Number(l.receivedQty) || 0) - (Number(l.returnedQty) || 0));

  const openReturn = (po) => {
    setReturnPo(po);
    setReturnQtys({});
    setReturnReason('');
    setError('');
  };

  const submitReturn = async () => {
    if (!returnPo) return;
    setReturning(true);
    try {
      const lines = (returnPo.lines || [])
        .map((l, i) => ({ lineId: l._id, index: i, qty: Number(returnQtys[l._id || i]) || 0 }))
        .filter(r => r.qty > 0);
      const res = await apiFetch(`/api/purchase-orders/${returnPo._id}/return`, {
        method: 'POST', body: JSON.stringify({ lines, reason: returnReason.trim() }),
      });
      const d = await res.json();
      if (d.success) { setReturnPo(null); await fetchPOs(); }
      else setError(d.error || 'Could not record the return.');
    } catch { setError('Could not record the return.'); }
    finally { setReturning(false); }
  };
  const [receiving, setReceiving] = useState(false);

  const openReceive = (po) => {
    setReceiveId(po._id);
    // Prefill with what's still MISSING (ordered minus already received), not
    // the full ordered qty - reopening a partially-received PO only asks about
    // the outstanding balance, and the value entered is submitted as THIS
    // delivery's quantity (a delta), never a replacement total.
    const q = {};
    const exp = {};
    const prod = {};
    (po.lines || []).forEach((l, i) => {
      const rem = remainingOf(l);
      if (rem > 0) {
        q[l._id || i] = String(rem);
        // Default to whatever expiry/production date was planned on the draft -
        // editable, since the actual delivery's date can differ from what was planned.
        exp[l._id || i] = l.expiryDate ? dateStr(l.expiryDate) : '';
        prod[l._id || i] = l.productionDate ? dateStr(l.productionDate) : '';
      }
    });
    setReceiveQtys(q);
    setScanCounting(false);
    setReceiveExpiry(exp);
    setReceiveProduction(prod);
    setReceiveBatchNo({});
    setReceiveMore({});
    setReceiveNotes(po.notes || '');
    setReceivePaidFrom(po.payOnDelivery ? (po.payOnDeliveryAccount || '111000') : '');
  };

  const submitReceive = async (po) => {
    setReceiving(true); setError('');
    try {
      const received = (po.lines || [])
        .map((l, i) => {
          const key = l._id || i;
          const first = {
            qty: Number(receiveQtys[key]) || 0,
            expiryDate: receiveExpiry[key] || null,
            productionDate: receiveExpiry[key] ? null : (receiveProduction[key] || null),
            batchNo: (receiveBatchNo[key] || '').trim(),
          };
          const more = moreOf(key)
            .map(b => ({ qty: Number(b.qty) || 0, expiryDate: b.expiryDate || null, productionDate: b.expiryDate ? null : (b.productionDate || null), batchNo: (b.batchNo || '').trim() }))
            .filter(b => b.qty > 0);
          // Several batches: each goes in with its own dates and lot number.
          if (more.length) return { lineId: l._id, index: i, batches: [first, ...more].filter(b => b.qty > 0), receivedQty: lineTotalOf(key) };
          return { lineId: l._id, index: i, receivedQty: first.qty, expiryDate: first.expiryDate, productionDate: first.productionDate, batchNo: first.batchNo };
        })
        .filter(r => r.receivedQty > 0); // only send lines the user actually entered a delivered qty for
      const send = (acceptOverReceipt) => apiFetch(`/api/purchase-orders/${po._id}/receive`, { method: 'POST', body: JSON.stringify({ received, notes: receiveNotes, claimInputVat: receiveClaimVat, paidOnDelivery: receivePaidFrom ? { account: receivePaidFrom } : false, acceptOverReceipt }) });
      let d = await (await send(false)).json();
      // More arrived than was ordered: the server asks for an explicit yes
      // (the bill it raises is still flagged at three-way match).
      if (!d.success && Array.isArray(d.overReceipt) && d.overReceipt.length) {
        const list = d.overReceipt.map(o => `${o.item}: ${o.received} received, ${o.left} still on order`).join('\n');
        const ok = await ui.confirm({ title: 'Receive more than was ordered?', message: list, detail: 'The supplier bill will be flagged for review at matching.', confirmLabel: 'Receive anyway' });
        if (ok) d = await (await send(true)).json();
        else { setError(d.error); return; }
      }
      if (d.success) { setReceiveId(null); await fetchPOs(); }
      else setError(d.error || 'Failed to reconcile delivery.');
    } catch { setError('Network error reconciling delivery.'); }
    finally { setReceiving(false); }
  };

  // ── Split lists ───────────────────────────────────────────────────────────────
  // Incomplete is NOT terminal - a short delivery stays actionable until every
  // line is fully received, so it belongs with the active/receivable POs, not
  // in History (which is only for genuinely finished records).
  // Find a PO: by number, supplier, an item on it or its notes; and in the
  // order asked for (newest first by default). Applies to Active, History and
  // Receiving alike, so a PO found here is found on every list.
  const poQ = String(poQuery || '').trim().toLowerCase();
  const poTotal = (p) => Number(p.actualTotal) || Number(p.estTotal) || 0;
  const poWhen = (p) => new Date(p.createdAt || p.orderDate || 0).getTime() || 0;
  const poShown = (list) => {
    const hit = !poQ ? list : list.filter(p => [p.poNumber, p.supplier, p.notes, p.status, ...(p.lines || []).map(l => `${l.itemName || ''} ${l.itemCode || ''}`)]
      .some(v => String(v || '').toLowerCase().includes(poQ)));
    const by = {
      newest: (a, b) => poWhen(b) - poWhen(a),
      oldest: (a, b) => poWhen(a) - poWhen(b),
      largest: (a, b) => poTotal(b) - poTotal(a),
      smallest: (a, b) => poTotal(a) - poTotal(b),
      supplier: (a, b) => String(a.supplier || '').localeCompare(String(b.supplier || '')) || poWhen(b) - poWhen(a),
    }[poSort] || ((a, b) => poWhen(b) - poWhen(a));
    return [...hit].sort(by);
  };
  const activePOs = poShown(pos.filter(p => ['Ordered', 'Processing', 'Incomplete'].includes(p.status)));
  const historyPOs = poShown(pos.filter(p => ['Complete', 'Cancelled'].includes(p.status)));
  const activeCount = pos.filter(p => ['Ordered', 'Processing', 'Incomplete'].includes(p.status)).length;
  // Find a PO, and choose the order the lists are in (Orders and Receiving).
  const poFilterBar = (
    <div className="flex flex-wrap items-center gap-2 mb-4" data-testid="po-filters">
      <input type="search" value={poQuery} onChange={e => setPoQuery(e.target.value)} data-testid="po-search"
        placeholder="Search PO no., supplier, item or notes" aria-label="Search purchase orders"
        className="flex-1 min-w-[200px] bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-fg placeholder-fg/60 focus:outline-none focus:border-brand/60" />
      <select value={poSort} onChange={e => setPoSort(e.target.value)} aria-label="Sort purchase orders" data-testid="po-sort"
        className="bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-fg font-bold focus:outline-none focus:border-brand/60">
        <option value="newest">Newest to oldest</option>
        <option value="oldest">Oldest to newest</option>
        <option value="largest">Largest amount first</option>
        <option value="smallest">Smallest amount first</option>
        <option value="supplier">Supplier A-Z</option>
      </select>
      {poQ && (
        <span className="text-xs text-fg/70">
          {activePOs.length + historyPOs.length} found
          <button type="button" onClick={() => setPoQuery('')} className="ml-2 underline hover:text-fg">clear</button>
        </span>
      )}
    </div>
  );
  // Per-line remaining-to-receive, used to show "the missing ones only".
  const remainingOf = (l) => Math.max(0, (Number(l.orderedQty) || 0) - (Number(l.receivedQty) || 0));

  const inputCls = 'w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-sm text-fg placeholder-fg/70 focus:outline-none focus:border-brand/60';

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 mb-5 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-brand/15 border border-brand/30 flex items-center justify-center">
            <Truck size={19} className="text-brand-text" />
          </div>
          <div>
            <h1 className="text-xl font-black text-fg leading-none">Procurement</h1>
            <p className="text-fg/70 text-xs font-bold mt-1">Purchase orders &amp; delivery reconciliation</p>
          </div>
        </div>
        {subTab === 'orders' && canManage && (
          <div className="flex flex-wrap items-center gap-2">
            <button onClick={downloadPoTemplate} title="Download a blank template with the expected headers" className="flex items-center gap-2 bg-white/5 hover:bg-white/10 text-fg/65 hover:text-fg font-bold text-xs uppercase tracking-wider px-4 py-2.5 rounded-xl transition">
              <FileText size={15} /> Template
            </button>
            <button onClick={exportProcurementHistoryPDF} title="Export all purchase orders to PDF" className="flex items-center gap-2 bg-white/5 hover:bg-white/10 text-fg/65 hover:text-fg font-bold text-xs uppercase tracking-wider px-4 py-2.5 rounded-xl transition">
              <Download size={15} /> Export PDF
            </button>
            <label className="flex items-center gap-2 bg-white/5 hover:bg-white/10 text-fg/70 hover:text-fg font-bold text-xs uppercase tracking-wider px-4 py-2.5 rounded-xl transition cursor-pointer">
              <Download size={15} className="rotate-180" /> Import Excel
              <input type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={e => { parsePoExcel(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
            <button onClick={buildSuggestedPo} disabled={suggesting} title="Auto-draft a PO from sales velocity - items below their reorder point" className="flex items-center gap-2 bg-white/5 hover:bg-white/10 disabled:opacity-50 text-brand-text font-bold text-xs uppercase tracking-wider px-4 py-2.5 rounded-xl transition">
              {suggesting ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />} Suggested PO
            </button>
            <button onClick={openNewForm} className="flex items-center gap-2 bg-brand hover:bg-brand/90 text-on-brand font-bold text-xs uppercase tracking-wider px-4 py-2.5 rounded-xl transition shadow-sm">
              <Plus size={16} /> New PO
            </button>
          </div>
        )}
        {subTab === 'suppliers' && canManage && (
          // One group, as on Purchase Orders: loose in the header's
          // justify-between row, each button was spread across the width.
          <div className="flex flex-wrap items-center gap-2">
            {/* The template and the export were already here; there was no way
                to put a filled-in sheet BACK, which makes a template a dead
                end - it invites an evening of typing that nothing can read. */}
            <button onClick={() => downloadDataset?.('suppliers')}
              className="flex items-center gap-2 bg-brand/10 hover:bg-brand/20 text-brand-text font-bold text-sm px-4 py-2.5 rounded-xl transition">
              <Download size={16} /> Export
            </button>
            <button onClick={() => downloadDataset?.('suppliers', { template: true })}
              title="Blank workbook with the same columns, plus a sheet of the accepted values"
              className="flex items-center gap-2 border border-white/15 text-fg/70 hover:text-fg hover:bg-white/5 font-bold text-sm px-4 py-2.5 rounded-xl transition">
              <FileText size={16} /> Template
            </button>
            <label className={`flex items-center gap-2 border border-white/15 text-fg/70 hover:text-fg hover:bg-white/5 font-bold text-sm px-4 py-2.5 rounded-xl transition ${supplierImporting ? 'opacity-40 pointer-events-none' : 'cursor-pointer'}`}>
              <Upload size={16} /> {supplierImporting ? 'Reading…' : 'Import'}
              <input type="file" accept=".xlsx,.xls,.csv" className="hidden"
                onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; importSuppliers(f); }} />
            </label>
            <button onClick={() => openSupplierForm()} className="flex items-center gap-2 bg-brand hover:bg-brand/90 text-on-brand font-bold text-sm px-4 py-2.5 rounded-xl transition shadow-sm">
              <Plus size={16} /> New Supplier
            </button>
          </div>
        )}
      </div>

      {/* Sub-tab switch */}
      {/* max-w-full + overflow-x lets the 3 pills scroll on a narrow phone
          instead of pushing the whole page wider; shrink-0 keeps each pill
          its natural size. */}
      <div className="flex max-w-full overflow-x-auto scrollbar-hide bg-white/5 border border-white/10 rounded-xl p-1 mb-5">
        {[
          { id: 'orders', label: 'Purchase Orders', icon: ClipboardList },
          { id: 'receiving', label: 'Receiving', icon: PackageCheck, badge: activeCount },
          { id: 'suppliers', label: 'Suppliers', icon: Building2 },
        ].filter(({ id }) => can(`screen.procurement.${id}`)).map(({ id, label, icon: Icon, badge }) => (
          <button key={id} onClick={() => setSubTab(id)}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-bold transition shrink-0 ${subTab === id ? 'bg-brand text-on-brand shadow-sm' : 'text-fg/75 hover:text-fg'}`}>
            <Icon size={15} /> {label}
            {badge > 0 && <span className={`text-[10px] font-black px-1.5 py-0.5 rounded-full ${subTab === id ? 'bg-white/20' : 'bg-brand/20 text-brand-text'}`}>{badge}</span>}
          </button>
        ))}
      </div>

      {error && (
        <div className="flex items-center gap-2 bg-red-700 border border-red-700 text-white text-sm font-bold px-4 py-3 rounded-xl mb-4">
          <AlertTriangle size={16} /> {error}
          <button onClick={() => setError('')} className="ml-auto text-white hover:text-danger"><X size={15} /></button>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center gap-2 text-fg/70 py-16 font-bold"><Loader2 size={18} className="animate-spin" /> Loading…</div>
      ) : subTab === 'orders' ? (
        /* ── PURCHASE ORDERS LIST ── */
        <div className="space-y-6">
          {/* What to buy, next to where it is bought. The forecast lived in
              Analytics with a button that brought you here; Suggested PO here
              already drafts from the same figures. Folded until opened. */}
          {can('analytics.view') && (
            <div className="bg-surface border border-white/10 rounded-2xl">
              <button type="button" onClick={() => { const next = !forecastOpen; setForecastOpen(next); if (next && !ctx.analyticsData) ctx.fetchAnalytics?.(); }}
                aria-expanded={forecastOpen}
                className="w-full flex items-center gap-2 px-4 py-3 text-sm font-bold text-fg hover:bg-white/[0.03] rounded-2xl transition">
                {forecastOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                Reorder forecast
                <span className="text-fg/60 font-normal text-xs">how long each item lasts, and how much to order</span>
              </button>
              {forecastOpen && (
                <div className="px-4 pb-4">
                  {!ctx.analyticsData ? <LoadingRows /> : (
                    <ReorderForecast rows={ctx.analyticsData.reorderForecast || []} settings={ctx.analyticsData.forecastSettings || {}}
                      analyticsDisplay={ctx.analyticsDisplay} onMakeOrders={canManage ? buildSuggestedPo : undefined} />
                  )}
                </div>
              )}
            </div>
          )}
          {poFilterBar}
          <PoSection title="Active" empty={poQ ? 'No active PO matches your search.' : 'No active purchase orders. Create one with “New PO”.'} pos={activePOs} money={money} showReceived
            renderActions={(po) => {
              // Incomplete already has a partial delivery reconciled against it -
              // editing/deleting would desync from what's already posted to
              // inventory (the server blocks both). The only edit still allowed
              // is cancelling the OUTSTANDING balance when the rest will never
              // arrive; whatever was already received stays exactly as posted.
              if (po.status === 'Incomplete') return (
                <div className="flex items-center gap-1.5">
                  <button onClick={() => printPurchaseOrder(po)} title="Print purchase order" className="text-[11px] font-bold px-2.5 py-1.5 rounded-lg bg-white/5 text-fg/65 hover:bg-white/10 hover:text-fg transition">Print</button>
                  <span className="text-[10px] font-bold text-warning uppercase tracking-wider">Receive rest in Receiving tab</span>
                  {canManage && po.receivedAt && (
                    <button onClick={() => openReturn(po)} title="Send delivered goods back to the supplier" className="text-[11px] font-bold px-2.5 py-1.5 rounded-lg bg-white/5 text-fg/70 hover:bg-amber-500/20 hover:text-warning transition">Return</button>
                  )}
                  {canManage && (
                    <button onClick={() => setStatus(po, 'Cancelled')} title="Cancel the outstanding balance - already-received stock is unaffected" className="text-[11px] font-bold px-2.5 py-1.5 rounded-lg bg-white/5 text-fg/70 hover:bg-red-500/15 hover:text-danger transition">Cancel rest</button>
                  )}
                </div>
              );
              return (
              <div className="flex items-center gap-1.5 flex-wrap">
                <button onClick={() => printPurchaseOrder(po)} title="Print purchase order" className="text-[11px] font-bold px-2.5 py-1.5 rounded-lg bg-white/5 text-fg/65 hover:bg-white/10 hover:text-fg transition">Print</button>
                {canManage && po.status === 'Ordered' && (
                  <button onClick={() => setStatus(po, 'Processing')} className="text-[11px] font-bold px-2.5 py-1.5 rounded-lg bg-amber-500 text-white hover:bg-amber-500/25 transition">Mark Processing</button>
                )}
                {canManage && <button onClick={() => openEditForm(po)} className="text-[11px] font-bold px-2.5 py-1.5 rounded-lg bg-white/5 text-fg/65 hover:bg-white/10 hover:text-fg transition">Edit</button>}
                {canManage && <button onClick={() => setStatus(po, 'Cancelled')} className="text-[11px] font-bold px-2.5 py-1.5 rounded-lg bg-red-700 text-white hover:bg-red-400 hover:text-white/0 transition">Cancel</button>}
                {canDelete && (
                  <button onClick={() => deletePO(po)} className="p-1.5 rounded-lg text-fg/65 hover:bg-red-500/15 hover:text-danger transition"><Trash2 size={14} /></button>
                )}
              </div>
              );
            }} />
          <PoSection title="History" empty={poQ ? 'No completed or cancelled PO matches your search.' : 'No completed or cancelled POs yet.'} pos={historyPOs} money={money} showReceived
            renderActions={(po) => (
              <div className="flex items-center gap-1.5">
                <button onClick={() => printPurchaseOrder(po)} title="Print purchase order" className="text-[11px] font-bold px-2.5 py-1.5 rounded-lg bg-white/5 text-fg/65 hover:bg-white/10 hover:text-fg transition">Print</button>
                {/* Damage found after the delivery was signed for is normal. The
                    goods go back, the stock leaves, and what the supplier is
                    owed drops with it. */}
                {canManage && po.receivedAt && (po.lines || []).some(l => returnableOf(l) > 0) && (
                  <button onClick={() => openReturn(po)} title="Send delivered goods back to the supplier" className="text-[11px] font-bold px-2.5 py-1.5 rounded-lg bg-white/5 text-fg/65 hover:bg-amber-500/20 hover:text-warning transition">Return</button>
                )}
                {(po.returns || []).length > 0 && (
                  <span className="text-[10px] font-black uppercase tracking-wider text-warning" title={(po.returns || []).map(r => `${r.returnNumber}: ${r.reason}`).join('\n')}>
                    {po.returns.length} return{po.returns.length === 1 ? '' : 's'} · {money((po.returns || []).reduce((t, r) => t + (Number(r.amount) || 0), 0))}
                  </span>
                )}
                {canDelete && ['Cancelled'].includes(po.status) && (
                  <button onClick={() => deletePO(po)} className="p-1.5 rounded-lg text-fg/65 hover:bg-red-500/15 hover:text-danger transition"><Trash2 size={14} /></button>
                )}
              </div>
            )} />
        </div>
      ) : subTab === 'suppliers' ? (
        /* ── SUPPLIERS DIRECTORY ── */
        <div className="space-y-3">
          {priceComparison.length > 0 && (
            <button onClick={() => setShowPriceCompare(v => !v)}
              className="w-full flex items-center justify-between gap-2 bg-white/5 border border-white/10 rounded-2xl px-4 py-3 hover:bg-white/10 transition">
              <span className="flex items-center gap-2 text-sm font-black text-fg">
                <Sparkles size={14} className="text-brand-text" /> Compare Prices - {priceComparison.length} item{priceComparison.length === 1 ? '' : 's'} catalogued
              </span>
              {showPriceCompare ? <ChevronDown size={16} className="text-fg/70" /> : <ChevronRight size={16} className="text-fg/70" />}
            </button>
          )}
          {showPriceCompare && (
            <div className="bg-white/5 border border-white/10 rounded-2xl p-4 space-y-3">
              {priceComparison.map(g => (
                <div key={g.itemName} className="border-b border-white/5 last:border-0 pb-3 last:pb-0">
                  <p className="text-sm font-black text-fg mb-1.5">{g.itemName}</p>
                  <div className="space-y-1">
                    {g.offers.map((o, i) => (
                      <div key={o.supplierId} className={`flex items-center justify-between gap-3 text-xs px-2.5 py-1.5 rounded-lg ${i === 0 ? 'bg-green-500 border border-green-500' : 'bg-white/5'}`}>
                        <span className={`font-bold truncate ${i === 0 ? 'text-white' : 'text-fg/65'}`}>
                          {i === 0 && '✓ '}{o.supplierName}
                        </span>
                        <span className={`whitespace-nowrap font-black ${i === 0 ? 'text-white' : 'text-fg/75'}`}>
                          {money(o.unitCost)}{o.unit ? ` / ${o.unit}` : ''}{o.packSize ? ` (${o.packSize}${o.unit || ''}/pack)` : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {suppliers.length === 0 ? (
            <div className="text-center py-16 text-fg/70 font-bold">
              <Building2 size={32} className="mx-auto mb-3 opacity-40" />
              No suppliers yet.{canManage ? ' Add one with “New Supplier”.' : ''}
            </div>
          ) : suppliers.map(s => {
            const catalog = s.catalog || [];
            const purchaseHistory = s.purchaseHistory || [];
            const isOpen = expandedSupplierId === s._id;
            const isAddingCatalog = catalogFormFor === s._id;
            return (
            <div key={s._id} className={`bg-white/5 border border-white/10 rounded-2xl overflow-hidden ${s.isActive === false ? 'opacity-50' : ''}`}>
              <div className="px-4 py-3.5 flex items-start gap-3">
                <div className="w-9 h-9 rounded-lg bg-brand/15 border border-brand/30 flex items-center justify-center shrink-0">
                  <Building2 size={16} className="text-brand-text" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-black text-fg text-sm">{s.name}</span>
                    {s.isActive === false && <span className="text-[10px] font-black uppercase tracking-wider text-fg/70 bg-white/5 px-1.5 py-0.5 rounded-full">Inactive</span>}
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-0.5 mt-1 text-fg/75 text-xs">
                    {s.contactPerson && <span>{s.contactPerson}</span>}
                    {s.phone && <span className="inline-flex items-center gap-1"><Phone size={11} />{s.phone}</span>}
                    {s.email && <span className="inline-flex items-center gap-1"><Mail size={11} />{s.email}</span>}
                    {s.address && <span className="inline-flex items-center gap-1"><MapPin size={11} />{s.address}</span>}
                    {s.paymentTerms && <span>Terms: {s.paymentTerms}</span>}
                    {s.leadTimeDays != null && <span>Delivers in {s.leadTimeDays} day{s.leadTimeDays === 1 ? '' : 's'}</span>}
                  </div>
                  {s.notes && <p className="text-fg/75 text-xs mt-1">{s.notes}</p>}
                  {/* Money this supplier is holding of ours, from overpaying a
                      bill or sending goods back. It is an asset - worth seeing
                      on the row, not buried in the ledger. */}
                  {s.creditBalance > 0 && (
                    <div className="mt-1.5 inline-flex items-center gap-2 bg-emerald-500/10 border border-emerald-500/25 rounded-lg px-2.5 py-1">
                      <span className="text-[10px] font-black uppercase tracking-wider text-success">Credit with them</span>
                      <span className="text-xs font-black text-fg tabular-nums">{money(s.creditBalance)}</span>
                      {canManage && (
                        <button onClick={() => openCreditRefund(s)}
                          title="Record money this supplier has returned to you"
                          className="text-[10px] font-bold uppercase tracking-wider text-brand-text hover:underline">
                          Refunded to us
                        </button>
                      )}
                    </div>
                  )}
                  <button onClick={() => setExpandedSupplierId(isOpen ? null : s._id)}
                    className="mt-2 inline-flex items-center gap-1 text-[11px] font-bold text-brand-text transition">
                    <Box size={12} />
                    {catalog.length === 0 ? 'No products linked yet' : `Supplies ${catalog.length} item${catalog.length === 1 ? '' : 's'}`}
                    {purchaseHistory.length > 0 && ` · ${money(s.totalSpend)} bought`}
                    {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  </button>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button onClick={() => openStatement(s)} title="Vendor statement" className="p-1.5 rounded-lg text-fg/70 hover:bg-white/10 hover:text-fg transition"><FileText size={14} /></button>
                  {canManage && <button onClick={() => openSupplierForm(s)} className="p-1.5 rounded-lg text-fg/70 hover:bg-white/10 hover:text-fg transition"><Pencil size={14} /></button>}
                  {canManage && canDelete && <button onClick={() => deleteSupplier(s)} className="p-1.5 rounded-lg text-fg/65 hover:bg-red-500/15 hover:text-danger transition"><Trash2 size={14} /></button>}
                </div>
              </div>
              {isOpen && (
                <div className="border-t border-white/10 bg-white/5 px-4 py-3 space-y-3">
                  {/* Catalog - what they supply, at what price (manually maintained) */}
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <p className="text-[10px] font-black uppercase tracking-widest text-fg">Products Supplied</p>
                      {canManage && !isAddingCatalog && (
                        <button onClick={() => openCatalogForm(s._id)} className="text-[11px] font-bold text-fg hover:text-white/100 flex items-center gap-1"><Plus size={12} /> Link Product</button>
                      )}
                    </div>
                    {catalog.length === 0 && !isAddingCatalog && <p className="text-white text-xs py-1">Nothing linked yet.</p>}
                    <div className="space-y-1">
                      {catalog.map(p => (
                        <div key={p._id} className="flex items-center justify-between gap-3 bg-white rounded-lg px-2.5 py-1.5 text-xs">
                          <div className="min-w-0">
                            <span className="text-brand-text font-bold truncate block" title={String((p.itemName) ?? '')}>{p.itemName}</span>
                            {p.notes && <span className="text-black text-[10px] block truncate">{p.notes}</span>}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-black/80 font-black whitespace-nowrap">
                              {money(p.unitCost)}{p.unit ? ` / ${p.unit}` : ''}{p.packSize ? ` (${p.packSize}${p.unit || ''}/pack)` : ''}
                            </span>
                            {canManage && (
                              <div className="flex items-center gap-0.5">
                                <button onClick={() => openCatalogForm(s._id, p)} className="p-1 rounded text-black/60 hover:bg-white/10"><Pencil size={12} /></button>
                                <button onClick={() => deleteCatalogEntry(s._id, p)} className="p-1 rounded text-black/60 hover:text-danger hover:bg-red-500/15"><Trash2 size={12} /></button>
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                    {isAddingCatalog && (
                      <div className="mt-2 bg-white/5 border border-white/10 rounded-xl p-3 space-y-2">
                        <input value={catalogForm.itemName} onChange={e => onCatalogItemNameChange(e.target.value)}
                          list="supplier-catalog-inventory" placeholder="Type or pick an item…" className={inputCls} />
                        <datalist id="supplier-catalog-inventory">
                          {inventory.map(inv => <option key={inv._id} value={inv.itemName} />)}
                        </datalist>
                        <p className="text-[10px] font-bold uppercase tracking-wider">
                          {catalogForm.invId
                            ? <span className="text-brand-text">★ Linked to inventory item</span>
                            : <span className="text-brand-text">New / unstocked item - quote only</span>}
                        </p>
                        <div className="grid grid-cols-3 gap-2">
                          <input value={catalogForm.unit} onChange={e => setCatalogForm(f => ({ ...f, unit: e.target.value }))}
                            placeholder="Unit (kg/L/pcs)" className={inputCls} />
                          <input type="number" min="0" step="any" value={catalogForm.packSize} onChange={e => setCatalogForm(f => ({ ...f, packSize: e.target.value }))}
                            placeholder="Pack size" className={inputCls} />
                          <input type="number" min="0" step="0.01" value={catalogForm.unitCost} onChange={e => setCatalogForm(f => ({ ...f, unitCost: e.target.value }))}
                            placeholder="Price ₱" className={inputCls} />
                        </div>
                        <input value={catalogForm.notes} onChange={e => setCatalogForm(f => ({ ...f, notes: e.target.value }))}
                          placeholder="Notes (optional)" className={inputCls} />
                        <div className="flex gap-2">
                          <button onClick={closeCatalogForm} className="px-4 bg-white/5 text-black/80 font-bold text-xs py-2 rounded-lg hover:bg-white/10 transition">Cancel</button>
                          <button onClick={() => saveCatalogEntry(s._id)} disabled={savingCatalog}
                            className="flex-1 flex items-center justify-center gap-1.5 bg-brand text-on-brand font-bold text-xs py-2 rounded-lg hover:bg-brand-dark transition disabled:opacity-50">
                            {savingCatalog ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} {catalogEditId ? 'Save' : 'Add'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Purchase history - derived from actual POs, read-only */}
                  {purchaseHistory.length > 0 && (
                    <div className="pt-2 border-t border-white/5">
                      <p className="text-[10px] font-black uppercase tracking-widest text-fg/70 mb-1.5">Purchase History</p>
                      <div className="space-y-1">
                        {purchaseHistory.map(p => (
                          <div key={`${p.itemCode || p.itemName}`} className="flex items-center justify-between gap-3 text-xs">
                            <span className="text-fg/65 font-bold truncate" title={String((p.itemName) ?? '')}>{p.itemName}</span>
                            <span className="text-fg/70 whitespace-nowrap">
                              {p.receivedQty}/{p.orderedQty} {p.unit} received · <span className="text-fg/75 font-bold">{money(p.actualSpend)}</span> bought
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );})}
        </div>
      ) : (
        /* ── RECEIVING / RECONCILIATION ── */
        <div className="space-y-3">
          {poFilterBar}
          {activePOs.length === 0 ? (
            <div className="text-center py-16 text-fg font-bold">
              <PackageCheck size={32} className="mx-auto mb-3 opacity-40" />
              {poQ ? 'No PO awaiting delivery matches your search.' : 'Nothing awaiting delivery. Create a PO in the Purchase Orders tab first.'}
            </div>
          ) : activePOs.map(po => (
            <div key={po._id} className="bg-white/5 border border-white/10 rounded-2xl overflow-hidden">
              <button onClick={() => receiveId === po._id ? setReceiveId(null) : openReceive(po)}
                className="w-full flex items-center gap-3 px-4 py-3.5 hover:bg-white/5 transition text-left">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-black text-fg text-sm">{po.poNumber}</span>
                    <StatusBadge status={po.status} />
                  </div>
                  <p className="text-fg/70 text-xs font-bold mt-0.5 truncate">
                    {po.supplier || 'No supplier'} · {po.lines?.length || 0} item(s) · Expected {fmtDate(po.expectedDate)}
                  </p>
                  {(po.payables || []).length > 0 && (
                    <p className="text-fg/70 text-[11px] font-bold mt-0.5" title="This order's bill in Reports → Payables">
                      Payable: {po.payables.map(b => `${b.billNumber} · ${b.status}`).join(', ')}
                    </p>
                  )}
                </div>
                <span className="text-fg/75 font-black text-sm whitespace-nowrap">{money(po.estTotal)}</span>
                <ChevronRight size={16} className={`text-fg/65 transition ${receiveId === po._id ? 'rotate-90' : ''}`} />
              </button>

              {receiveId === po._id && (
                <div className="px-4 pb-3">
                  <Attachments entity="PurchaseOrder" entityId={po._id} apiFetch={apiFetch}
                    canAttach={can('procurement.manage') || can('accounting.manage')}
                    currentUserId={activeAdmin?._id} isSuperAdmin={isSuperAdmin} title="Delivery receipt, supplier documents" />
                </div>
              )}
              {receiveId === po._id && (() => {
                const missingLines = po.lines.map((l, i) => ({ l, i, key: l._id || i, rem: remainingOf(l) })).filter(x => x.rem > 0);
                return (
                <div className="border-t border-brand/40 p-4 space-y-3 bg-brand/10">
                  <p className="text-[11px] font-black uppercase tracking-wider text-brand-text">
                    {po.status === 'Incomplete' ? 'Outstanding items only - enter what just arrived' : 'Enter actual quantities received'}
                  </p>
                  {/* Counting a delivery with a scanner: start from zero and each scan
                      adds one of that item. Without it, the boxes below start at
                      what is still expected and are corrected by hand. */}
                  {missingLines.length > 0 && (
                    <div className="flex items-center gap-3 flex-wrap">
                      <ScanBox placeholder="Scan an item as it arrives" onScan={(code) => {
                        const hit = findByCode(missingLines, code, { codeOf: (x) => x.l.itemCode, nameOf: (x) => x.l.itemName });
                        if (!hit) return { ok: false, text: `"${code}" is not on this order.` };
                        const start = scanCounting ? receiveQtys : Object.fromEntries(missingLines.map(x => [x.key, '0']));
                        const now = (Number(start[hit.key]) || 0) + 1;
                        setScanCounting(true);
                        setReceiveQtys({ ...start, [hit.key]: String(now) });
                        return now > hit.rem
                          ? { ok: false, text: `${hit.l.itemName}: ${now} scanned, but only ${hit.rem} still expected.` }
                          : { ok: true, text: `${hit.l.itemName}: ${now} of ${hit.rem}` };
                      }} />
                      {scanCounting && <span className="text-[11px] text-fg/70 font-bold">Counting by scan - every box started at zero.</span>}
                    </div>
                  )}
                  {missingLines.length === 0 ? (
                    <p className="text-fg text-sm font-bold py-2">Nothing outstanding on this PO.</p>
                  ) : (
                  <div className="space-y-2">
                    {missingLines.map(({ l, key, rem }) => {
                      const recv = lineTotalOf(key);
                      const short = recv > 0 && recv < rem;
                      const alreadyIn = Number(l.receivedQty) || 0;
                      const more = moreOf(key);
                      const fieldCls = 'w-full bg-page-bg border border-white/15 rounded-lg px-2 py-1.5 text-xs text-fg focus:outline-none focus:border-brand/60';
                      const lbl = 'block text-[9px] font-black uppercase tracking-wider text-fg/60 mb-0.5';
                      // One batch's boxes, each labelled: quantity, expiry, production, lot.
                      const batchRow = (b, onChange, idx) => (
                        <div className="grid grid-cols-2 sm:grid-cols-[6.5rem_1fr_1fr_1fr_auto] gap-2 items-end" data-testid="receive-batch">
                          <label>
                            <span className={lbl}>{idx === 0 && more.length === 0 ? 'Qty received' : `Batch ${idx + 1} qty`}</span>
                            <input type="number" min="0" step="any" value={b.qty ?? ''} onChange={e => onChange({ qty: e.target.value })}
                              aria-label={`Quantity received of ${l.itemName}${idx ? `, batch ${idx + 1}` : ''}`}
                              className={`${fieldCls} text-right font-bold text-sm ${short ? 'border-red-500/60' : ''}`} />
                          </label>
                          <label>
                            <span className={lbl}>Expiry date</span>
                            <input type="date" value={b.expiryDate ?? ''} onChange={e => onChange({ expiryDate: e.target.value })}
                              title="The use-by / best-before date on the goods" aria-label={`Expiry date of ${l.itemName}`} className={fieldCls} />
                          </label>
                          <label className={b.expiryDate ? 'opacity-40' : ''}>
                            <span className={lbl}>Production date</span>
                            <input type="date" value={b.productionDate ?? ''} onChange={e => onChange({ productionDate: e.target.value })} disabled={!!b.expiryDate}
                              title={b.expiryDate ? 'Not needed - the expiry date is used' : 'When it was made - for goods with no expiry date, e.g. roasted beans'}
                              aria-label={`Production date of ${l.itemName}`} className={fieldCls} />
                          </label>
                          <label>
                            <span className={lbl}>Batch / lot no.</span>
                            <input type="text" value={b.batchNo ?? ''} onChange={e => onChange({ batchNo: e.target.value })} placeholder="optional"
                              aria-label={`Batch number of ${l.itemName}`} className={fieldCls} />
                          </label>
                          {idx > 0 ? (
                            <button type="button" onClick={() => setMore(key, more.filter((_, k) => k !== idx - 1))}
                              className="text-[10px] font-bold text-danger underline pb-2 justify-self-start" aria-label={`Remove batch ${idx + 1}`}>Remove</button>
                          ) : <span className="hidden sm:block" />}
                        </div>
                      );
                      const first = { qty: receiveQtys[key], expiryDate: receiveExpiry[key], productionDate: receiveProduction[key], batchNo: receiveBatchNo[key] };
                      const setFirst = (patch) => {
                        if ('qty' in patch) setReceiveQtys(q => ({ ...q, [key]: patch.qty }));
                        if ('expiryDate' in patch) setReceiveExpiry(x => ({ ...x, [key]: patch.expiryDate }));
                        if ('productionDate' in patch) setReceiveProduction(x => ({ ...x, [key]: patch.productionDate }));
                        if ('batchNo' in patch) setReceiveBatchNo(x => ({ ...x, [key]: patch.batchNo }));
                      };
                      return (
                        <div key={key} className="bg-surface border border-white/10 rounded-lg px-3 py-2.5 space-y-2">
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-sm font-bold text-brand-text truncate" title={String((l.itemName) ?? '')}>{l.itemName}</p>
                              <p className="text-fg/80 text-xs">
                                Ordered: {l.orderedQty} {l.unit} @ {money(l.unitCost)}
                                {alreadyIn > 0 && <span className="text-success"> · Received so far: {alreadyIn}</span>}
                                <span className="text-warning"> · Missing: {rem} {l.unit}</span>
                              </p>
                            </div>
                            {more.length > 0 && (
                              <span className={`text-xs font-black ${recv > rem ? 'text-warning' : 'text-fg'}`}>{recv} {l.unit} in {more.length + 1} batches</span>
                            )}
                          </div>
                          {batchRow(first, setFirst, 0)}
                          {more.map((b, k) => (
                            <div key={k} className="border-t border-white/5 pt-2">
                              {batchRow(b, (patch) => setMore(key, more.map((x, n) => (n === k ? { ...x, ...patch } : x))), k + 1)}
                            </div>
                          ))}
                          <button type="button" data-testid="add-batch"
                            onClick={() => {
                              // A new batch starts with what is left of the line, if any.
                              const left = Math.max(0, rem - recv);
                              setMore(key, [...more, { qty: left > 0 ? String(left) : '', expiryDate: '', productionDate: '', batchNo: '' }]);
                            }}
                            className="text-[11px] font-black text-brand-text hover:underline">
                            + Add batch (different expiry or lot)
                          </button>
                        </div>
                      );
                    })}
                  </div>
                  )}
                  {systemSettings.vatEnabled === true && (
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input type="checkbox" checked={receiveClaimVat} onChange={e => setReceiveClaimVat(e.target.checked)} className="mt-0.5 accent-brand" />
                      <span>
                        <span className="text-[11px] text-fg font-bold block">Supplier charged VAT (claim input VAT)</span>
                        <span className="text-[10px] text-fg/65 leading-snug block">Splits the VAT out of this amount into Input VAT (Creditable). Tick only for a VAT-registered supplier with an official receipt. The stock is then costed net of VAT.</span>
                      </span>
                    </label>
                  )}
                  <textarea value={receiveNotes} onChange={e => setReceiveNotes(e.target.value)} rows={2}
                    placeholder="Delivery notes (optional): damages, substitutions, backorders…" className="w-full bg-page-bg border border-white/15 rounded-lg px-3 py-2 text-sm text-fg placeholder-fg/65 focus:outline-none focus:border-brand/60" />
                  {/* Paid on delivery - for what arrived, not what was ordered. */}
                  {(() => {
                    const cashAccts = (procurementCreditAccounts || []).filter(a => /^(111|112|113)/.test(String(a.code)));
                    const owe = missingLines.reduce((sum, { l, key }) => sum + (Number(receiveQtys[key]) || 0) * (Number(l.unitCost) || 0), 0);
                    return (
                      <div className="flex flex-wrap items-center gap-3 bg-surface border border-white/10 rounded-lg px-3 py-2">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input type="checkbox" className="accent-brand w-4 h-4" checked={!!receivePaidFrom}
                            onChange={e => setReceivePaidFrom(e.target.checked ? (po.payOnDeliveryAccount || cashAccts[0]?.code || '111000') : '')} />
                          <span className="text-xs font-bold text-fg">Paid on delivery</span>
                        </label>
                        {receivePaidFrom ? (<>
                          <select value={receivePaidFrom} onChange={e => setReceivePaidFrom(e.target.value)} aria-label="Paid from"
                            className="bg-page-bg border border-white/15 rounded-lg px-2 py-1.5 text-xs text-fg font-bold outline-none focus:border-brand/60">
                            {(cashAccts.length ? cashAccts : [{ code: '111000', name: 'Cash on Hand' }]).map(a => <option key={a.code} value={a.code}>{a.name}</option>)}
                          </select>
                          <span className="text-xs text-fg/80">pays <b className="text-fg">{money(owe)}</b> now - for what arrived. No bill.</span>
                        </>) : (
                          <span className="text-xs text-fg/70">Off: what arrived ({money(owe)}) goes on account, with a bill to pay later.</span>
                        )}
                      </div>
                    );
                  })()}
                  <div className="flex items-center justify-end gap-2">
                    <button onClick={() => setReceiveId(null)} className="text-sm font-bold px-4 py-2 rounded-xl text-fg/80 hover:text-fg transition">Cancel</button>
                    <button onClick={() => submitReceive(po)} disabled={receiving || missingLines.length === 0}
                      className="flex items-center gap-2 bg-brand hover:bg-brand-dark disabled:opacity-50 text-on-brand font-bold text-sm px-4 py-2 rounded-xl transition">
                      {receiving ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Confirm Received
                    </button>
                  </div>
                </div>
                );
              })()}
            </div>
          ))}
        </div>
      )}

      {/* -- SUPPLIER CREDIT REFUNDED BACK TO US -- */}
      {creditRefund && (
        <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center p-4 bg-black/60 backdrop-blur-sm overflow-y-auto" onClick={() => !creditRefundBusy && setCreditRefund(null)}>
          <div className="bg-sidebar-bg border border-white/10 rounded-2xl w-full max-w-md my-8 shadow-2xl" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
              <div>
                <h2 className="font-black text-fg text-lg">Credit refunded to us</h2>
                <p className="text-fg/65 text-xs font-bold">{creditRefund.name} &middot; holding {money(creditRefund.creditBalance)}</p>
              </div>
              <button onClick={() => !creditRefundBusy && setCreditRefund(null)} className="text-fg/70 hover:text-fg transition"><X size={20} /></button>
            </div>
            <div className="p-5 space-y-3">
              <p className="text-[11px] text-fg/65 leading-snug">
                Money coming back from the supplier, a returned overpayment. This is a receipt, so no
                check voucher is issued; the credit they hold is cleared by what you record here.
              </p>
              <div>
                <label htmlFor="cr-amount" className="text-[10px] font-black uppercase tracking-wider text-fg/70 mb-1 block">Amount returned</label>
                <input id="cr-amount" type="number" min="0" step="0.01" value={creditRefundForm.amount}
                  onChange={e => setCreditRefundForm(f => ({ ...f, amount: e.target.value }))}
                  className={inputCls} />
              </div>
              <div>
                <label htmlFor="cr-into" className="text-[10px] font-black uppercase tracking-wider text-fg/70 mb-1 block">Into which account</label>
                <select id="cr-into" value={creditRefundForm.intoAccount}
                  onChange={e => setCreditRefundForm(f => ({ ...f, intoAccount: e.target.value }))}
                  className={inputCls}>
                  {(procurementCreditAccounts || []).filter(a => /^(111|112|113)/.test(String(a.code))).map(a => (
                    <option key={a.code} value={a.code}>{a.code} {a.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="cr-ref" className="text-[10px] font-black uppercase tracking-wider text-fg/70 mb-1 block">Their reference (optional)</label>
                <input id="cr-ref" type="text" value={creditRefundForm.referenceNumber}
                  onChange={e => setCreditRefundForm(f => ({ ...f, referenceNumber: e.target.value }))}
                  placeholder="Bank transfer ref, check no." className={inputCls} />
              </div>
              <div>
                <label htmlFor="cr-note" className="text-[10px] font-black uppercase tracking-wider text-fg/70 mb-1 block">Note (optional)</label>
                <input id="cr-note" type="text" value={creditRefundForm.note}
                  onChange={e => setCreditRefundForm(f => ({ ...f, note: e.target.value }))} className={inputCls} />
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-white/10">
              <button onClick={() => setCreditRefund(null)} disabled={creditRefundBusy}
                className="text-sm font-bold px-4 py-2 rounded-xl text-fg/70 hover:text-fg transition">Cancel</button>
              <button onClick={submitCreditRefund} disabled={creditRefundBusy || !creditRefundForm.amount}
                className="flex items-center gap-2 bg-brand text-on-brand disabled:opacity-50 font-bold text-sm px-4 py-2 rounded-xl hover:bg-brand-dark transition">
                {creditRefundBusy ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Record it
              </button>
            </div>
          </div>
        </div>
      )}

      {/* -- RETURN TO SUPPLIER (debit memo) -- */}
      {returnPo && (() => {
        const rows = (returnPo.lines || []).map((l, i) => ({ l, key: l._id || i, left: returnableOf(l) })).filter(x => x.left > 0);
        const total = rows.reduce((t, { l, key }) => t + (Number(returnQtys[key]) || 0) * (Number(l.unitCost) || 0), 0);
        const anyQty = rows.some(({ key }) => (Number(returnQtys[key]) || 0) > 0);
        return (
        <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center p-4 bg-black/60 backdrop-blur-sm overflow-y-auto" onClick={() => !returning && setReturnPo(null)}>
          <div className="bg-sidebar-bg border border-white/10 rounded-2xl w-full max-w-2xl my-8 shadow-2xl" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
              <div>
                <h2 className="font-black text-fg text-lg">Return to supplier</h2>
                <p className="text-fg/65 text-xs font-bold">{returnPo.poNumber} · {returnPo.supplier || 'No supplier'}</p>
              </div>
              <button onClick={() => !returning && setReturnPo(null)} className="text-fg/70 hover:text-fg transition"><X size={20} /></button>
            </div>
            <div className="p-5 space-y-3 max-h-[70vh] overflow-y-auto">
              <p className="text-[11px] text-fg/65 leading-snug">
                The stock leaves at what it was bought for and the supplier&rsquo;s open invoice drops by the same amount. If that invoice is already paid, the balance becomes credit they hold for you.
              </p>
              {rows.length === 0 ? (
                <p className="text-fg/70 text-sm font-bold py-2">Everything received on this PO has already been returned.</p>
              ) : rows.map(({ l, key, left }) => (
                <div key={key} className="flex items-center gap-3 bg-white/5 border border-white/10 rounded-lg px-3 py-2">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-bold text-fg truncate" title={String((l.itemName) ?? '')}>{l.itemName}</p>
                    <p className="text-fg/65 text-xs">Received {l.receivedQty} {l.unit} @ {money(l.unitCost)} · {left} still returnable</p>
                  </div>
                  <input type="number" min="0" max={left} step="any" value={returnQtys[key] ?? ''}
                    onChange={e => setReturnQtys(q => ({ ...q, [key]: e.target.value }))}
                    className="w-24 bg-white/5 border border-white/10 focus:border-brand/60 rounded-lg px-2 py-1.5 text-sm text-right text-fg focus:outline-none" />
                  <span className="text-fg/70 text-xs font-bold w-8">{l.unit}</span>
                </div>
              ))}
              <div>
                <label htmlFor="po-return-reason" className="text-[11px] font-black uppercase tracking-wider text-fg/70 mb-1 block">Why are they going back?</label>
                <input id="po-return-reason" value={returnReason} onChange={e => setReturnReason(e.target.value)}
                  placeholder="Damaged in transit, wrong item, off spec…"
                  className="w-full bg-white/5 border border-white/10 focus:border-brand text-fg px-3 py-2.5 rounded-xl outline-none transition text-sm" />
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 px-5 py-4 border-t border-white/10">
              <span className="text-sm font-black text-fg">{money(total)} <span className="text-fg/65 font-bold text-xs">to credit</span></span>
              <div className="flex items-center gap-2">
                <button onClick={() => setReturnPo(null)} disabled={returning} className="text-sm font-bold px-4 py-2 rounded-xl text-fg/70 hover:text-fg transition">Cancel</button>
                <button onClick={submitReturn} disabled={returning || !anyQty || !returnReason.trim()}
                  className="flex items-center gap-2 bg-brand text-on-brand disabled:opacity-50 font-bold text-sm px-4 py-2 rounded-xl hover:bg-brand-dark transition">
                  {returning ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Record return
                </button>
              </div>
            </div>
          </div>
        </div>
        );
      })()}

      {/* ── DRAFT / EDIT MODAL ── */}
      {showForm && (
        <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center p-4 bg-black/60 backdrop-blur-sm overflow-y-auto" onClick={() => !saving && closeForm()}>
          <div className="bg-sidebar-bg border border-white/10 rounded-2xl w-full max-w-3xl my-8 shadow-2xl" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
              <h2 className="font-black text-fg text-lg">
                {editId ? 'Edit Purchase Order' : 'New Purchase Order'}
                {suggestedQueueTotal > 0 && (
                  <span className="ml-2 text-xs font-bold text-brand-text align-middle">
                    Draft {suggestedQueueTotal - suggestedQueue.length} of {suggestedQueueTotal} (grouped by supplier)
                  </span>
                )}
              </h2>
              <button onClick={() => !saving && closeForm()} className="text-fg/70 hover:text-fg transition"><X size={20} /></button>
            </div>
            <div className="p-5 space-y-4 max-h-[70vh] overflow-y-auto">
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-black uppercase tracking-wider text-fg/70 mb-1 block">Supplier</label>
                  {/* Always visible: pick a saved supplier, add a new one on the fly, or
                      just type the name manually below. Not gated on suppliers existing
                      yet, so the picker is discoverable even before any supplier is saved. */}
                  <SearchSelect value={form.supplierId} onChange={e => { if (e.target.value === '__new__') openSupplierForm(null, true); else pickSupplier(e.target.value); }} className={`${inputCls} mb-1.5`}
                    placeholder={suppliers.length > 0 ? 'Type to find a saved supplier (or type below)' : 'No saved suppliers yet (type below, or add one)'}
                    options={[...suppliers.filter(s => s.isActive !== false).map(s => ({ value: s._id, label: s.name, hint: s.contactPerson || '' })), { value: '__new__', label: '+ Add new supplier…' }]} />
                  <input value={form.supplier} onChange={e => setForm(f => ({ ...f, supplier: e.target.value, supplierId: '' }))} placeholder="Or type supplier name manually" className={inputCls} />
                </div>
                <div>
                  <label className="text-[11px] font-black uppercase tracking-wider text-fg/70 mb-1 block">Expected Delivery</label>
                  <input type="date" value={form.expectedDate} onChange={e => setForm(f => ({ ...f, expectedDate: e.target.value }))} className={inputCls} />
                </div>
              </div>

              {/* Line items */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-[11px] font-black uppercase tracking-wider text-fg/70">Line Items</label>
                  <button onClick={addLine} className="flex items-center gap-1 text-brand-text text-xs font-bold hover:text-brand-text transition"><Plus size={13} /> Add line</button>
                </div>
                <PoPicker key={form.supplierId || 'none'} suppliers={suppliers} supplier={poSupplier} inventory={inventory} lines={form.lines}
                  onTap={tapProduct} units={poUnits} stockText={(i) => stockLeft(ctx.itemDisplay(i))} money={money} />
                {form.supplierId && <p className="text-[11px] text-fg/65 mb-2">Costs are filled in from this supplier&apos;s prices. Change one and it is saved as their price once the order is approved; your stock cost moves when the goods are received.</p>}
                <div className="space-y-2">
                  {form.lines.map((l, idx) => (
                    <div key={idx} className="bg-white/5 border border-white/10 rounded-xl p-3 space-y-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {LINE_KINDS.map(k => (
                          <button key={k.v} type="button" title={k.hint}
                            onClick={() => updateLine(idx, { purchaseType: k.v, invId: k.v === 'inventory' ? l.invId : null })}
                            className={`text-[10px] font-bold uppercase tracking-wider px-2.5 py-1.5 rounded-lg border transition ${
                              (l.purchaseType || 'inventory') === k.v
                                ? 'bg-brand text-on-brand border-brand'
                                : 'bg-white/5 text-fg/65 border-white/10 hover:text-fg hover:bg-white/10'
                            }`}>
                            {k.label}
                          </button>
                        ))}
                        <span className="text-[10px] text-fg/65 ml-1">
                          {LINE_KINDS.find(k => k.v === (l.purchaseType || 'inventory'))?.hint}
                        </span>
                      </div>

                      {l.purchaseType === 'fixedAsset' && (
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <p className="text-[9px] text-fg/65 uppercase font-bold mb-1">Asset account</p>
                            <select value={l.assetAccountCode || ''} onChange={e => updateLine(idx, { assetAccountCode: e.target.value })}
                              className="w-full bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-xs text-fg focus:outline-none focus:border-brand/60">
                              <option value="">- Pick the asset class -</option>
                              {(fixedAssetAccounts || []).map(a => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}
                            </select>
                          </div>
                          <div>
                            <p className="text-[9px] text-fg/65 uppercase font-bold mb-1">Useful life (months)</p>
                            <input type="number" min="1" value={l.usefulLifeMonths || ''} placeholder="60"
                              onChange={e => updateLine(idx, { usefulLifeMonths: e.target.value })}
                              title="How long it will be depreciated over. The asset register is created when the delivery is received."
                              className="w-full bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-xs text-fg placeholder-fg/70 focus:outline-none focus:border-brand/60" />
                          </div>
                        </div>
                      )}

                      {l.purchaseType === 'expense' && (
                        <div>
                          <p className="text-[9px] text-fg/65 uppercase font-bold mb-1">Charge to</p>
                          <select value={l.expenseAccountCode || ''} onChange={e => updateLine(idx, { expenseAccountCode: e.target.value })}
                            className="w-full bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-xs text-fg focus:outline-none focus:border-brand/60">
                            <option value="">- Pick an expense account -</option>
                            {(expenseAccounts || []).filter(a => String(a.code).startsWith('6')).map(a => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}
                          </select>
                        </div>
                      )}

                      <div className="flex items-center gap-2">
                        {(l.purchaseType || 'inventory') === 'inventory' ? (
                          <SearchSelect value={l.invId || ''} onChange={e => pickInventory(idx, e.target.value)}
                            className="flex-1 bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-sm text-fg focus:outline-none focus:border-brand/60"
                            placeholder="Type to find an inventory item (or type below)"
                            options={inventory.map(i => ({ value: i._id, label: i.itemName, hint: i.itemCode || '' }))} />
                        ) : <span className="flex-1" />}
                        {batchLabel(idx) && (
                          <span className="text-[10px] font-black uppercase tracking-wider text-brand-text bg-brand/10 px-2 py-1 rounded-lg whitespace-nowrap">{batchLabel(idx)}</span>
                        )}
                        {form.lines.length > 1 && (
                          <button onClick={() => removeLine(idx)} className="p-1.5 rounded-lg text-fg/65 hover:bg-red-500/15 hover:text-danger transition"><Trash2 size={15} /></button>
                        )}
                      </div>
                      {/* Labelled, not placeholder-only. A placeholder vanishes
                          the moment something is typed, so a half-filled line
                          gave no way to tell qty from unit cost from pack size -
                          and a date input never shows one at all. Same label
                          pattern as the storage block below. */}
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {!l.invId && <div className="col-span-2 sm:col-span-3">
                          <p className="text-[9px] text-fg/65 uppercase font-bold mb-1">Item Name</p>
                          <input value={l.itemName} onChange={e => updateLine(idx, { itemName: e.target.value, invId: null })} placeholder="e.g. Alaska Barista Milk" className="w-full bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-sm text-fg placeholder-fg/70 focus:outline-none focus:border-brand/60" />
                        </div>}
                        <div>
                          <p className="text-[9px] text-fg/65 uppercase font-bold mb-1">Qty (packs)</p>
                          <input type="number" min="0" step="any" value={l.orderedQty} onChange={e => updateLine(idx, { orderedQty: e.target.value })} placeholder="10" className="w-full bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-sm text-fg placeholder-fg/70 focus:outline-none focus:border-brand/60" />
                        </div>
                        <div>
                          <p className="text-[9px] text-fg/65 uppercase font-bold mb-1">Unit</p>
                          <select value={l.unit} onChange={e => updateLine(idx, { unit: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-sm text-fg focus:outline-none focus:border-brand/60">
                            {UNIT_OPTIONS.map(u => <option key={u || 'none'} value={u}>{u || 'Unit'}</option>)}
                          </select>
                        </div>
                        <div>
                          <p className="text-[9px] text-fg/65 uppercase font-bold mb-1">Cost per Pack</p>
                          <input type="number" min="0" step="any" value={l.unitCost} onChange={e => updateLine(idx, { unitCost: e.target.value, saveCost: true })} placeholder="500.00" className="w-full bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-sm text-fg placeholder-fg/70 focus:outline-none focus:border-brand/60" />
                        </div>
                        <div>
                          <p className="text-[9px] text-fg/65 uppercase font-bold mb-1">Discount %</p>
                          <input type="number" min="0" max="100" step="any" inputMode="decimal" value={l.discountPercent ?? ''} onChange={e => updateLine(idx, { discountPercent: e.target.value })} placeholder="0" title="Supplier discount on this line" className="w-full bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-sm text-fg placeholder-fg/70 focus:outline-none focus:border-brand/60" />
                        </div>
                        <div>
                          <p className="text-[9px] text-fg/65 uppercase font-bold mb-1">Size per Pack</p>
                          <input type="number" min="0" step="any" value={l.packSize} onChange={e => updateLine(idx, { packSize: e.target.value })} title="Weight / volume per pack, in the selected unit" placeholder="1000" className="w-full bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-sm text-fg placeholder-fg/70 focus:outline-none focus:border-brand/60" />
                        </div>
                      </div>
                      {(lineDetails.has(idx) || lineHasDetails(l)) ? (<>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2 border-t border-white/8">
                        <div>
                          <p className="text-[9px] text-fg/65 uppercase font-bold mb-1">Expiry Date</p>
                          <input type="date" value={l.expiryDate} onChange={e => updateLine(idx, { expiryDate: e.target.value })} title="Expiry date (optional)" className="w-full bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-sm text-fg/70 focus:outline-none focus:border-brand/60" />
                        </div>
                        {!l.expiryDate && (
                          <div>
                            <p className="text-[9px] text-fg/65 uppercase font-bold mb-1">Production Date</p>
                            <input type="date" value={l.productionDate || ''} onChange={e => updateLine(idx, { productionDate: e.target.value })} title="For goods with no real expiry, e.g. beans" className="w-full bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-sm text-fg/70 focus:outline-none focus:border-brand/60" />
                          </div>
                        )}
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        <div>
                          <p className="text-[9px] text-fg/65 uppercase font-bold mb-1">Storage Location</p>
                          <select value={l.stockLocation || ''} onChange={e => updateLine(idx, { stockLocation: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-xs text-fg focus:outline-none focus:border-brand/60">
                            <option value="">- None -</option>
                            {(stockLocations || []).filter(loc => loc.isActive !== false).map(loc => <option key={loc._id} value={loc.name}>{loc.name}</option>)}
                          </select>
                        </div>
                        <div>
                          <p className="text-[9px] text-fg/65 uppercase font-bold mb-1">Stock Category</p>
                          <select value={l.stockCategory || ''} onChange={e => updateLine(idx, { stockCategory: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-xs text-fg focus:outline-none focus:border-brand/60">
                            <option value="">- None -</option>
                            {(stockCategories || []).filter(c => c.isActive !== false).map(c => <option key={c._id} value={c.name}>{c.name}</option>)}
                          </select>
                        </div>
                        <div>
                          <p className="text-[9px] text-fg/65 uppercase font-bold mb-1">Payment Method</p>
                          <select value={l.creditAccount || ''} onChange={e => updateLine(idx, { creditAccount: e.target.value })} className="w-full bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-xs text-fg focus:outline-none focus:border-brand/60">
                            <option value="">- Select -</option>
                            {(procurementCreditAccounts || []).map(a => <option key={a.code} value={a.code}>{a.name}{String(a.code).startsWith('220') ? ' (Credit)' : ''}</option>)}
                          </select>
                        </div>
                        <div>
                          <p className="text-[9px] text-fg/65 uppercase font-bold mb-1">Warn Days (expiry)</p>
                          <input type="number" min="1" max="365" value={l.expiryWarnDays || ''} onChange={e => updateLine(idx, { expiryWarnDays: e.target.value })} placeholder="e.g. 7" className="w-full bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-xs text-fg placeholder-fg/70 focus:outline-none focus:border-brand/60" />
                        </div>
                        <div>
                          <p className="text-[9px] text-fg/65 uppercase font-bold mb-1">Low Stock Alert</p>
                          <input type="number" min="0" value={l.lowStockThreshold || ''} onChange={e => updateLine(idx, { lowStockThreshold: e.target.value })} placeholder="e.g. 10" className="w-full bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-xs text-fg placeholder-fg/70 focus:outline-none focus:border-brand/60" />
                        </div>
                      </div>
                      </>) : null}
                      <div className="flex items-center justify-between gap-2">
                        {(l.purchaseType || 'inventory') === 'inventory' && (l.invId || l.itemName.trim()) ? (
                          <button type="button" onClick={() => addBatch(idx)}
                            title="Same product, a different quantity and expiry - each batch goes into stock with its own date"
                            className="flex items-center gap-1 text-brand-text text-xs font-bold hover:underline">
                            <Plus size={13} /> Another batch
                          </button>
                        ) : <span />}
                        {!lineHasDetails(l) && (
                          <button type="button" onClick={() => toggleLineDetails(idx)} aria-expanded={lineDetails.has(idx)}
                            className="text-fg/70 hover:text-fg text-xs font-bold">
                            {lineDetails.has(idx) ? 'Fewer details' : 'More details (expiry, storage, payment, alerts)'}
                          </button>
                        )}
                        <p className="text-right text-fg/70 text-xs font-bold">
                          {Number(l.discountPercent) > 0 && <span className="line-through text-fg/45 mr-1.5 font-normal">{money((Number(l.orderedQty) || 0) * (Number(l.unitCost) || 0))}</span>}
                          Line: {money(lineNet(l))}{Number(l.discountPercent) > 0 && <span className="text-success ml-1">(−{Number(l.discountPercent)}%)</span>}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Already paid? Then this is not money owed - it is a
                  prepayment the supplier still has to deliver against. The
                  server books it as a supplier advance and clears it on
                  receipt, so A/P never shows a debt on a settled order. */}
              {/* Paid on delivery (COD): each delivery is paid when it arrives,
                  for what arrived - not what was ordered. No bill. */}
              <div className="border border-white/10 rounded-xl p-3">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={!!form.payOnDelivery}
                    onChange={e => setForm(f => ({ ...f, payOnDelivery: e.target.checked, ...(e.target.checked ? { prepaid: false } : {}) }))} />
                  <span className="text-[11px] font-black uppercase tracking-wider text-fg/70">Pay on delivery</span>
                </label>
                {form.payOnDelivery && (
                  <div className="flex flex-wrap items-center gap-2 mt-2">
                    <span className="text-[10px] text-fg/70">Paid from</span>
                    <select value={form.payOnDeliveryAccount} onChange={e => setForm(f => ({ ...f, payOnDeliveryAccount: e.target.value }))}
                      className="bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-xs text-fg focus:outline-none focus:border-brand/60">
                      {(procurementCreditAccounts || []).filter(a => /^(111|112|113)/.test(String(a.code))).map(a => <option key={a.code} value={a.code}>{a.name}</option>)}
                    </select>
                    <span className="text-[10px] text-fg/70">Paid for what is received, when it is received. You can change it at receiving.</span>
                  </div>
                )}
              </div>
              <div className="border border-white/10 rounded-xl p-3">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={!!form.prepaid}
                    onChange={e => setForm(f => ({ ...f, prepaid: e.target.checked, ...(e.target.checked ? { payOnDelivery: false } : {}) }))} />
                  <span className="text-[11px] font-black uppercase tracking-wider text-fg/70">Already paid this supplier</span>
                </label>
                {form.prepaid && (
                  <>
                    <p className="text-[10px] text-fg/70 mt-1.5">
                      Recorded as an advance to the supplier, not a payable. Receiving the goods clears it.
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mt-2">
                      <div>
                        <p className="text-[9px] text-fg/65 uppercase font-bold mb-1">Amount Paid</p>
                        <input type="number" min="0" step="0.01" value={form.prepaidAmount}
                          onChange={e => setForm(f => ({ ...f, prepaidAmount: e.target.value }))}
                          placeholder={String(formEstTotal ?? '')}
                          className="w-full bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-sm text-fg placeholder-fg/70 focus:outline-none focus:border-brand/60" />
                      </div>
                      <div>
                        <p className="text-[9px] text-fg/65 uppercase font-bold mb-1">Date Paid</p>
                        <input type="date" value={form.prepaidDate}
                          onChange={e => setForm(f => ({ ...f, prepaidDate: e.target.value }))}
                          className="w-full bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-sm text-fg/70 focus:outline-none focus:border-brand/60" />
                      </div>
                      <div>
                        <p className="text-[9px] text-fg/65 uppercase font-bold mb-1">Paid From</p>
                        <select value={form.prepaidFromAccount}
                          onChange={e => setForm(f => ({ ...f, prepaidFromAccount: e.target.value }))}
                          className="w-full bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-sm text-fg focus:outline-none focus:border-brand/60">
                          <option value="111000">Cash on Hand</option>
                          <option value="112000">Cash in Bank</option>
                          <option value="113000">E-Wallet</option>
                          <option value="114000">Petty Cash / Revolving Fund</option>
                        </select>
                      </div>
                    </div>
                    <p className="text-[10px] text-fg/65 mt-1.5">
                      Leave the amount blank to record the full estimated total.
                    </p>
                  </>
                )}
              </div>

              <div>
                <label className="text-[11px] font-black uppercase tracking-wider text-fg/70 mb-1 block">Notes</label>
                <textarea value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} rows={2} placeholder="Optional notes" className={inputCls} />
              </div>
            </div>
            <div className="flex items-center justify-between gap-3 px-5 py-4 border-t border-white/10">
              <div className="flex flex-col gap-1.5 min-w-0">
                <label className="flex items-center gap-2 text-[11px] font-black uppercase tracking-wider text-fg/70">
                  Order discount ₱
                  <input type="number" min="0" step="any" inputMode="decimal" value={form.orderDiscount ?? ''} onChange={e => setForm(f => ({ ...f, orderDiscount: e.target.value }))}
                    placeholder="0.00" aria-label="Discount off the whole order" className="w-28 bg-white/5 border border-white/10 rounded-lg px-2 py-1.5 text-sm text-fg font-bold normal-case tracking-normal focus:outline-none focus:border-brand/60" />
                </label>
                {formGross - formEstTotal > 0.004 && (
                  <span className="text-[11px] text-fg/65">Before discount {money(formGross)} · <span className="text-success">you save {money(formGross - formEstTotal)}</span></span>
                )}
                <span className="text-sm font-black text-fg">Estimated total: <span className="text-brand-text">{money(formEstTotal)}</span></span>
              </div>
              <div className="flex items-center gap-2">
                <button onClick={() => !saving && closeForm()} className="text-sm font-bold px-4 py-2 rounded-xl text-fg/75 hover:text-fg transition">{suggestedQueue.length > 0 ? 'Cancel remaining' : 'Cancel'}</button>
                <button onClick={saveDraft} disabled={saving} className="flex items-center gap-2 bg-brand hover:bg-brand/90 disabled:opacity-50 text-on-brand font-bold text-sm px-5 py-2 rounded-xl transition">
                  {saving ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}
                  {editId ? 'Save Changes' : (suggestedQueue.length > 0 ? 'Create PO & Continue' : 'Create PO')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── SUPPLIER FORM MODAL ── */}
      {showSupplierForm && (
        <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center p-4 bg-black/60 backdrop-blur-sm overflow-y-auto" onClick={() => !savingSupplier && setShowSupplierForm(false)}>
          <div className="bg-sidebar-bg border border-white/10 rounded-2xl w-full max-w-lg my-8 shadow-2xl" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
              <h2 className="font-black text-fg text-lg">{supplierEditId ? 'Edit Supplier' : 'New Supplier'}</h2>
              <button onClick={() => !savingSupplier && setShowSupplierForm(false)} className="text-fg/70 hover:text-fg transition"><X size={20} /></button>
            </div>
            <div className="p-5 space-y-3">
              <div>
                <label className="text-[11px] font-black uppercase tracking-wider text-fg mb-1 block">Name *</label>
                <input value={supplierForm.name} onChange={e => setSupplierForm(f => ({ ...f, name: e.target.value }))} placeholder="Supplier name" className={inputCls} />
              </div>
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-black uppercase tracking-wider text-fg mb-1 block">Contact Person</label>
                  <input value={supplierForm.contactPerson} onChange={e => setSupplierForm(f => ({ ...f, contactPerson: e.target.value }))} placeholder="Contact name" className={inputCls} />
                </div>
                <div>
                  <label className="text-[11px] font-black uppercase tracking-wider text-fg mb-1 block">Phone</label>
                  <input value={supplierForm.phone} onChange={e => setSupplierForm(f => ({ ...f, phone: e.target.value }))} placeholder="Phone" className={inputCls} />
                </div>
              </div>
              <div>
                <label className="text-[11px] font-black uppercase tracking-wider text-fg mb-1 block">Email</label>
                <input value={supplierForm.email} onChange={e => setSupplierForm(f => ({ ...f, email: e.target.value }))} placeholder="Email" className={inputCls} />
              </div>
              <div>
                <label className="text-[11px] font-black uppercase tracking-wider text-fg mb-1 block">Address</label>
                <input value={supplierForm.address} onChange={e => setSupplierForm(f => ({ ...f, address: e.target.value }))} placeholder="Address" className={inputCls} />
              </div>
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="sup-terms" className="text-[11px] font-black uppercase tracking-wider text-fg mb-1 block">Payment Terms</label>
                  <input id="sup-terms" value={supplierForm.paymentTerms} onChange={e => setSupplierForm(f => ({ ...f, paymentTerms: e.target.value }))} placeholder="e.g. 30 days, COD" className={inputCls} />
                </div>
                <div>
                  <label htmlFor="sup-lead" className="text-[11px] font-black uppercase tracking-wider text-fg mb-1 block">Lead Time (days)</label>
                  <input id="sup-lead" type="number" min="0" max="90" step="1" value={supplierForm.leadTimeDays}
                    onChange={e => setSupplierForm(f => ({ ...f, leadTimeDays: e.target.value }))} placeholder="Blank = 7 (default)" className={inputCls} />
                  <p className="text-[10px] text-fg/65 mt-1 leading-snug">Days from ordering to delivery. Used to work out how much to buy of what they supply.</p>
                </div>
              </div>
              {/* What a 2307 is made out to, and what substantiates input VAT on
                  their invoice. Without the TIN the certificate cannot be filed. */}
              <div>
                <label className="flex items-start gap-2 cursor-pointer">
                  <input type="checkbox" checked={supplierForm.isVatRegistered === true}
                    onChange={e => setSupplierForm(f => ({ ...f, isVatRegistered: e.target.checked }))}
                    className="mt-0.5 accent-brand" />
                  <span>
                    <span className="text-[11px] font-black uppercase tracking-wider text-fg block">VAT-registered supplier</span>
                    <span className="text-[10px] text-fg/65 leading-snug block">They charge VAT, so input VAT on their bills is claimable.</span>
                  </span>
                </label>
              </div>
              <div>
                <label className="text-[11px] font-black uppercase tracking-wider text-fg mb-1 block">TIN</label>
                <input value={supplierForm.tin} onChange={e => setSupplierForm(f => ({ ...f, tin: e.target.value }))} placeholder="000-000-000-00000" className={inputCls} />
              </div>
              <div>
                <label className="text-[11px] font-black uppercase tracking-wider text-fg mb-1 block">Registered name</label>
                <input value={supplierForm.registeredName} onChange={e => setSupplierForm(f => ({ ...f, registeredName: e.target.value }))} placeholder="As registered with the BIR" className={inputCls} />
              </div>
              <div>
                <label className="text-[11px] font-black uppercase tracking-wider text-fg mb-1 block">Notes</label>
                <textarea value={supplierForm.notes} onChange={e => setSupplierForm(f => ({ ...f, notes: e.target.value }))} rows={2} placeholder="Optional notes" className={inputCls} />
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-white/10">
              {!supplierEditId && <span className="mr-auto"><DraftNote draft={supplierDraft} /></span>}
              <button onClick={() => !savingSupplier && setShowSupplierForm(false)} className="text-sm font-bold px-4 py-2 rounded-xl text-fg/75 hover:text-fg transition">Cancel</button>
              <button onClick={saveSupplier} disabled={savingSupplier} className="flex items-center gap-2 bg-brand hover:bg-brand/90 disabled:opacity-50 text-on-brand font-bold text-sm px-5 py-2 rounded-xl transition">
                {savingSupplier ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} {supplierEditId ? 'Save Changes' : 'Create Supplier'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── VENDOR STATEMENT MODAL ── */}
      {statementSupplier && (
        <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center p-4 bg-black/60 backdrop-blur-sm overflow-y-auto" onClick={closeStatement}>
          <div className="bg-sidebar-bg border border-white/10 rounded-2xl w-full max-w-2xl my-8 shadow-2xl" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
              <h2 className="font-black text-fg text-lg">Vendor Statement - {statementSupplier.name}</h2>
              <button onClick={closeStatement} className="text-fg/70 hover:text-fg transition"><X size={20} /></button>
            </div>
            <div className="p-5 space-y-3">
              <div className="flex flex-wrap items-end gap-2">
                <div>
                  <label className="text-[11px] font-black uppercase tracking-wider text-fg/70 mb-1 block">From</label>
                  <input type="date" value={statementRange.start} onChange={e => setStatementRange(r => ({ ...r, start: e.target.value }))} className={inputCls} />
                </div>
                <div>
                  <label className="text-[11px] font-black uppercase tracking-wider text-fg/70 mb-1 block">To</label>
                  <input type="date" value={statementRange.end} onChange={e => setStatementRange(r => ({ ...r, end: e.target.value }))} className={inputCls} />
                </div>
                <button onClick={() => openStatement(statementSupplier, statementRange)} disabled={loadingStatement} className="flex items-center gap-2 bg-white/5 hover:bg-white/10 disabled:opacity-50 text-fg font-bold text-sm px-4 py-2 rounded-xl transition">
                  {loadingStatement ? <Loader2 size={15} className="animate-spin" /> : 'Refresh'}
                </button>
                {statement && (
                  <button onClick={exportStatementToPDF} className="flex items-center gap-2 bg-brand hover:bg-brand/90 text-on-brand font-bold text-sm px-4 py-2 rounded-xl transition ml-auto"><Download size={15} /> Export PDF</button>
                )}
              </div>

              {loadingStatement && <div className="text-center py-10 text-fg/70 text-sm"><Loader2 size={20} className="animate-spin mx-auto mb-2" />Loading…</div>}

              {!loadingStatement && statement && (
                <>
                  <p className="text-sm font-bold text-fg">Opening balance: <span className="text-brand-text">{money(statement.openingBalance)}</span></p>
                  <div className="max-h-[45vh] overflow-y-auto border border-white/10 rounded-xl">
                    <table className="w-full text-xs">
                      <thead className="bg-white/5 text-fg/75 sticky top-0">
                        <tr>
                          <th className="text-left px-3 py-2 font-black uppercase tracking-wider">Date</th>
                          <th className="text-left px-3 py-2 font-black uppercase tracking-wider">Reference</th>
                          <th className="text-left px-3 py-2 font-black uppercase tracking-wider">Description</th>
                          <th className="text-right px-3 py-2 font-black uppercase tracking-wider">Invoiced</th>
                          <th className="text-right px-3 py-2 font-black uppercase tracking-wider">Paid</th>
                          <th className="text-right px-3 py-2 font-black uppercase tracking-wider">Balance</th>
                        </tr>
                      </thead>
                      <tbody>
                        {statement.entries.length === 0 && (
                          <tr><td colSpan={6} className="text-center px-3 py-6 text-fg/70">No activity in this period.</td></tr>
                        )}
                        {statement.entries.map((e, i) => (
                          <tr key={i} className="border-t border-white/5">
                            <td className="px-3 py-1.5 text-fg/70">{fmtDate(e.date)}</td>
                            <td className="px-3 py-1.5 text-fg/70">{e.reference}</td>
                            <td className="px-3 py-1.5 text-fg/70">{e.description}</td>
                            <td className="px-3 py-1.5 text-right text-fg/70">{e.invoiceAmount ? money(e.invoiceAmount) : ''}</td>
                            <td className="px-3 py-1.5 text-right text-fg/70">{e.paymentAmount ? money(e.paymentAmount) : ''}</td>
                            <td className="px-3 py-1.5 text-right font-bold text-fg">{money(e.runningBalance)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="text-right text-sm font-black text-fg">Closing balance: <span className="text-brand-text">{money(statement.closingBalance)}</span></p>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── IMPORT PREVIEW MODAL ── */}
      {importPreview && (
        <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center p-4 bg-black/60 backdrop-blur-sm overflow-y-auto" onClick={() => !importing && setImportPreview(null)}>
          <div className="bg-sidebar-bg border border-white/10 rounded-2xl w-full max-w-3xl my-8 shadow-2xl" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-white/10">
              <div>
                <h2 className="font-black text-fg text-lg">Import Purchase Orders</h2>
                <p className="text-fg/70 text-xs mt-0.5">
                  {importPreview.pos.length} PO(s) · {importPreview.pos.reduce((s, p) => s + p.lines.length, 0)} line item(s)
                  {importPreview.skipped > 0 && ` · ${importPreview.skipped} row(s) skipped`}
                </p>
              </div>
              <button onClick={() => !importing && setImportPreview(null)} className="text-fg/70 hover:text-fg transition"><X size={20} /></button>
            </div>
            <div className="p-5 space-y-3 max-h-[60vh] overflow-y-auto">
              {importPreview.pos.map((p, pi) => {
                const total = p.lines.reduce((s, l) => s + (Number(l.orderedQty) || 0) * (Number(l.unitCost) || 0), 0);
                return (
                  <div key={pi} className="bg-white/5 border border-white/10 rounded-xl p-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
                      <span className="font-black text-fg text-sm">{p.supplier || 'Unknown supplier'}</span>
                      <div className="flex items-center gap-2 text-[11px] text-fg/70 font-bold">
                        {p.poNo && <span>PO {p.poNo}</span>}
                        <span className="text-brand-text">{money(total)}</span>
                      </div>
                    </div>
                    <div className="space-y-0.5">
                      {p.lines.map((l, li) => (
                        <div key={li} className="flex items-center justify-between text-xs text-fg/65">
                          <span className="truncate pr-2">{l.itemCode ? `${l.itemCode} · ` : ''}{l.itemName}</span>
                          <span className="whitespace-nowrap font-mono">{l.orderedQty} {l.unit} × {pctOf(l) ? <><span className="line-through text-fg/45">{money(listOf(l))}</span> {money(listOf(l) * (1 - pctOf(l) / 100))} <span className="text-success">−{pctOf(l)}%</span></> : money(listOf(l))}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-white/10">
              <button onClick={() => !importing && setImportPreview(null)} className="text-sm font-bold px-4 py-2 rounded-xl text-fg/75 hover:text-fg transition">Cancel</button>
              <button onClick={confirmImport} disabled={importing} className="flex items-center gap-2 bg-brand hover:bg-brand/90 disabled:opacity-50 text-on-brand font-bold text-sm px-5 py-2 rounded-xl transition">
                {importing ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Import {importPreview.pos.length} PO(s)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── PO list section (card list) ───────────────────────────────────────────────
function PoSection({ title, pos, empty, money, renderActions, showReceived }) {
  const [open, setOpen] = useState({});
  if (!pos.length) {
    return (
      <div>
        <p className="text-[11px] font-black uppercase tracking-wider text-fg/65 mb-2">{title}</p>
        <div className="text-center py-8 text-fg/65 text-sm font-bold border border-dashed border-white/10 rounded-2xl">{empty}</div>
      </div>
    );
  }
  return (
    <div>
      <p className="text-[11px] font-black uppercase tracking-wider text-fg/65 mb-2">{title} <span className="text-fg/65">({pos.length})</span></p>
      <div className="space-y-2">
        {pos.map(po => {
          const isOpen = open[po._id];
          return (
            <div key={po._id} className="bg-white/5 border border-white/10 rounded-2xl overflow-hidden">
              <div className="flex items-center gap-3 px-4 py-3.5">
                <button onClick={() => setOpen(o => ({ ...o, [po._id]: !o[po._id] }))} className="flex-1 min-w-0 flex items-center gap-3 text-left">
                  <ChevronRight size={16} className={`text-fg/65 shrink-0 transition ${isOpen ? 'rotate-90' : ''}`} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-black text-fg text-sm">{po.poNumber}</span>
                      <StatusBadge status={po.status} />
                    </div>
                    <p className="text-fg/70 text-xs font-bold mt-0.5 truncate">
                      {po.supplier || 'No supplier'} · {po.lines?.length || 0} item(s)
                      {showReceived && po.receivedAt ? ` · Received ${fmtDate(po.receivedAt)}` : ` · Expected ${fmtDate(po.expectedDate)}`}
                    </p>
                    {po.closedByBill && (
                      <p className="text-fg/70 text-[11px] font-bold mt-0.5">Closed without a delivery - already in the books as {po.closedByBill}</p>
                    )}
                    {(po.payables || []).length > 0 && (
                      <p className="text-fg/70 text-[11px] font-bold mt-0.5" title="This order's bill in Reports → Payables">
                        Payable: {po.payables.map(b => `${b.billNumber} · ${b.status}`).join(', ')}
                      </p>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-fg/65 font-black text-sm">{money(showReceived && po.actualTotal ? po.actualTotal : po.estTotal)}</p>
                    {showReceived && po.actualTotal > 0 && <p className="text-fg/65 text-[10px] font-bold">est {money(po.estTotal)}</p>}
                  </div>
                </button>
                {renderActions && <div className="shrink-0">{renderActions(po)}</div>}
              </div>
              {isOpen && (
                <div className="border-t border-white/10 px-4 py-3 bg-accent">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-white text-[10px] font-black uppercase tracking-wider text-left">
                        <th className="pb-1.5">Item</th>
                        <th className="pb-1.5 text-right">Ordered</th>
                        {showReceived && <th className="pb-1.5 text-right">Received</th>}
                        <th className="pb-1.5 text-right">Unit Cost</th>
                        <th className="pb-1.5 text-right">Disc.</th>
                        <th className="pb-1.5 text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="text-fg">
                      {po.lines.map((l, i) => {
                        const short = showReceived && l.receivedQty != null && l.receivedQty < l.orderedQty;
                        return (
                          <tr key={l._id || i} className="border-t border-white">
                            <td className="py-1.5 font-bold text-white">{l.itemName}</td>
                            <td className="py-1.5 text-white text-right">{l.orderedQty} {l.unit}</td>
                            {showReceived && <td className={`py-1.5 text-right font-bold ${short ? 'text-danger' : 'text-success'}`}>{l.receivedQty ?? '-'} {l.unit}</td>}
                            <td className="py-1.5 text-white text-right">{money(listOf(l))}</td>
                            <td className="py-1.5 text-right text-success">{pctOf(l) ? `${pctOf(l)}%` : '-'}</td>
                            <td className="py-1.5 text-white text-right">{money(afterLineDisc(l, showReceived && l.receivedQty != null ? l.receivedQty : l.orderedQty))}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                    {(() => {
                      const qtyOf = (l) => (showReceived && l.receivedQty != null ? l.receivedQty : l.orderedQty) || 0;
                      const gross = po.lines.reduce((s, l) => s + qtyOf(l) * listOf(l), 0);
                      const afterLines = po.lines.reduce((s, l) => s + afterLineDisc(l, qtyOf(l)), 0);
                      const net = po.lines.reduce((s, l) => s + qtyOf(l) * (Number(l.unitCost) || 0), 0);
                      if (gross - net < 0.005) return null;
                      const span = showReceived ? 5 : 4;
                      return (
                        <tfoot className="text-white text-xs">
                          <tr className="border-t border-white"><td className="pt-1.5" colSpan={span}>Gross</td><td className="pt-1.5 text-right">{money(gross)}</td></tr>
                          {gross - afterLines > 0.004 && <tr><td colSpan={span}>Less line discounts</td><td className="text-right text-success">−{money(gross - afterLines)}</td></tr>}
                          {afterLines - net > 0.004 && <tr><td colSpan={span}>Less order discount</td><td className="text-right text-success">−{money(afterLines - net)}</td></tr>}
                          <tr className="font-black"><td colSpan={span}>Net</td><td className="text-right">{money(net)}</td></tr>
                        </tfoot>
                      );
                    })()}
                  </table>
                  {po.notes && <p className="text-white text-xs mt-2 pt-2 border-t border-white/5"><span className="font-black uppercase tracking-wider text-[10px] text-fg/65">Notes: </span>{po.notes}</p>}
                  {po.receivedBy && <p className="text-white text-[11px] mt-1.5 font-bold">Received by {po.receivedBy}</p>}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
