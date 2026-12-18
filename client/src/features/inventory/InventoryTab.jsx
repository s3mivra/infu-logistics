import PagedList from '../../shared/PagedList';
import { DraftNote } from '../../shared/useFormDraft';
import LoadingRows from '../../shared/LoadingRows';
import React, { useState, useEffect } from 'react';
import ScanBox, { findByCode } from '../../shared/ScanBox';
import { dateStr } from '../../shared/businessDay.js';
import { X, Package, AlertTriangle, Download, CheckCircle, Clock, ChevronRight, ChevronLeft, ChevronDown, ChevronUp, Search, MoreVertical } from 'lucide-react';
import * as ui from '../../shared/ui';
import StockTaxonomyPanel from './StockTaxonomyPanel';
import StockTransferPanel from './StockTransferPanel';
import ReservationsPanel from './ReservationsPanel';
import StockControlPanel from './StockControlPanel';
import GoogleSheetModal, { SheetChangedBanner, useInventorySheet, usePull } from './GoogleSheetLink';
import PurchasesImportModal from './PurchasesImportModal';

import { PACK_UNIT } from '../../shared/packUnit.js';
import { BUSINESS_TYPE } from '../../shared/businessType.js';

// Zero-padded MM/DD/YYYY - `.toLocaleDateString()` on its own drops the
// leading zero ("1/26/2027", "9/1/2026"), which reads ambiguously next to
// the app's imports/exports that are always explicit MM/DD/YYYY. This keeps
// on-screen dates in the same unambiguous shape.
const fmtMDY = (d) => {
  const dt = d instanceof Date ? d : new Date(d);
  if (isNaN(dt.getTime())) return '';
  const mo = String(dt.getMonth() + 1).padStart(2, '0');
  const da = String(dt.getDate()).padStart(2, '0');
  return `${mo}/${da}/${dt.getFullYear()}`;
};

// ── InventoryTab - extracted from AdminDashboard.jsx ──
// All state and handlers come in via the `ctx` prop.
export default function InventoryTab({ ctx }) {
  const countScanRef = React.useRef(null);
  // Destructure everything from ctx
  // What this tab reads from ctx - only the names it uses. Add one here when
  // the tab needs it (scripts_temp/fix_tab_destructures.cjs would re-add all ~300).
  const {
    BIZ_NAME, 
    addInventory, busyForms,
    apiFetch,
    cashOnHand, 
    currentInventory, 
    dailyMovement, deleteInventory, 
    downloadImportTemplate, downloadDataset, 
    effectiveDisplay, eodLockedAt, eodStatus, expandedBatchRows, 
    exportInventoryToPDF, 
    exportStockTransfersPDF, exportProductionHistoryPDF, loadPdfLibs, addLogoToPDF, pdfMoney,
    fetchEODData, fetchERPData, 
    fetchRfFunds, 
    fetchStockHistory, 
    invForm, invDraft, invPage, invSubTab,
    invSearch, setInvSearch, invSort, setInvSort, invCategoryFilter, setInvCategoryFilter, invNoCostOnly, setInvNoCostOnly,
    inventory, isSuperAdmin, itemDisplay, packInfo,
    procurementCreditAccounts,
    stockLocations, stockCategories, saveStockLocation, deleteStockLocation, saveStockCategory, deleteStockCategory, backfillStockCategoryPrefixes, renumberStockCategory,
    stockTransfers, locationAnalytics, fetchStockTransfers, requestStockTransfer, actOnStockTransfer,
    openEditInventory, 
    parseImportFile, setImportMode, peso,
    physicalCounts, 
    products, invFilteredSorted,
    rfFunds,
    suppliers, fetchSuppliers,
    setExpandedBatchRows, 
    setInvForm, setInvPage, setInvSubTab,
    setPhysicalCounts,
    countTouched, setCountTouched,
    setSpoilageForm, setSpoilageModal, setVarianceNoteMode, setVarianceReasons,
    submitPhysicalCounts, 
    totalInvPages, 
    varianceNoteMode, varianceReasons, historyLoading,
    systemSettings = {},
    clientAccounts = [], can,
  } = ctx;
  // In log the stock item IS the catalog product: SRP and cost come from it
  // (base price, cost override), per what one catalog unit takes from stock.
  const catalogOf = new Map();
  if (BUSINESS_TYPE === 'log') {
    for (const p of (products || [])) {
      if (p.isArchived) continue;
      const lines = (p.baseRecipe || []).filter(l => !l?.nonStock && l?.invId);
      if (lines.length !== 1 || !(Number(lines[0].qty) > 0)) continue;
      const k = String(lines[0].invId);
      if (!catalogOf.has(k)) catalogOf.set(k, { p, qty: Number(lines[0].qty) });
    }
  }
  const priceOf = (item) => {
    const cat = catalogOf.get(String(item._id));
    const costPerBase = cat && Number(cat.p.costOverride) > 0 ? Number(cat.p.costOverride) / (itemDisplay(item).packBase || 1) : (Number(item.unitCost) || 0);
    const srpPerBase = cat && Number(cat.p.basePrice) > 0
      ? Number(cat.p.basePrice) / (itemDisplay(item).packBase || 1)
      : (Number(item.srp) || 0) / (BUSINESS_TYPE === 'log' ? (itemDisplay(item).packBase || 1) : (effectiveDisplay(item).mult || 1)); // log: SRP is per pc (one pack)
    return { cat, costPerBase, srpPerBase };
  };

  // Which row's action menu is open (by item._id), null = all closed
  const [openActionMenu, setOpenActionMenu] = useState(null);
  const [menuPosition, setMenuPosition] = useState({ top: 0, right: 0 });

  // ── Batch expiry/production date correction (e.g. an import misread the
  // cell and stored the wrong date) - editingBatch = { itemId, batchIdx, value } ──
  const [editingBatch, setEditingBatch] = useState(null);
  const [savingBatch, setSavingBatch] = useState(false);
  const saveBatchDate = async () => {
    if (!editingBatch || !editingBatch.value) return;
    setSavingBatch(true);
    try {
      const body = editingBatch.mode === 'production'
        ? { productionDate: editingBatch.value }
        : { expiryDate: editingBatch.value };
      const r = await apiFetch(`/api/inventory/${editingBatch.itemId}/batches/${editingBatch.batchIdx}`, {
        method: 'PATCH', body: JSON.stringify(body),
      });
      const d = await r.json();
      if (!d.success) return ui.alert(d.error || 'Failed to update batch date.');
      setEditingBatch(null);
      fetchERPData();
    } catch { ui.alert('Failed to update batch date.'); }
    finally { setSavingBatch(false); }
  };

  // ── EOD Variance report (locked days) ──────────────────────────────────────
  // EODRecord itself only ever stored the lock flag, never the variance
  // detail - reconstructed from the StockCard 'Adjustment' entries that
  // locking creates for every item that had a variance (see the
  // /api/inventory/eod-history* routes for how).
  const [eodHistory, setEodHistory] = useState(null); // [{dateString, lockedAt, lockedBy}]
  const [eodHistoryOpen, setEodHistoryOpen] = useState(false);
  const [eodExporting, setEodExporting] = useState(false);
  const loadEodHistory = async () => {
    setEodHistoryOpen(o => !o);
    if (eodHistory) return;
    try { const r = await apiFetch('/api/inventory/eod-history'); const d = await r.json(); if (d.success) setEodHistory(d.records); }
    catch { setEodHistory([]); }
  };
  const exportEodVariancePDF = async (dateString) => {
    setEodExporting(true);
    try {
      const r = await apiFetch(`/api/inventory/eod-history/${dateString}/variance`);
      const d = await r.json();
      if (!d.success) return ui.alert(d.error || 'Could not load that day\'s variance.');
      const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF();
      await addLogoToPDF(doc);
      doc.setFontSize(16); doc.text(BIZ_NAME, 105, 15, { align: 'center' });
      doc.setFontSize(10); doc.text('EOD VARIANCE REPORT', 105, 22, { align: 'center' });
      doc.setFontSize(9); doc.text(`Locked day: ${dateString}`, 105, 28, { align: 'center' });
      if (d.rows.length === 0) {
        doc.setFontSize(10); doc.text('No variance that day - every item counted matched system stock.', 105, 40, { align: 'center' });
      } else {
        autoTable(doc, {
          startY: 34,
          head: [['Item', 'Qty Change', 'Balance After', 'Unit Cost', 'Value Impact', 'Reason']],
          body: d.rows.map(r => [r.itemName, r.qtyChange > 0 ? `+${r.qtyChange}` : r.qtyChange, r.balanceAfter, pdfMoney(r.unitCost), pdfMoney(r.valueImpact), r.reason]),
          foot: [[{ content: 'Total Value Impact', colSpan: 4 }, pdfMoney(d.totalValueImpact), '']],
          styles: { fontSize: 8 }, headStyles: { fillColor: [30, 30, 30] }, footStyles: { fillColor: [70, 70, 70], fontStyle: 'bold', textColor: 255 },
          columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' } },
        });
      }
      doc.save(`EOD-Variance-${dateString}.pdf`);
    } catch { ui.alert('Network error.'); }
    finally { setEodExporting(false); }
  };
  // The receive form's "Paid From" picker offers revolving funds and suppliers,
  // so both lists have to be loaded before it can be used - they are not part
  // of the inventory payload itself.
  useEffect(() => {
    fetchRfFunds?.();
    fetchSuppliers?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!openActionMenu) return;
    const close = () => setOpenActionMenu(null);
    document.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [openActionMenu]);

  // Physical count: default each item's count input to the current SYSTEM ending value
  // (in display units), so EOD starts from "matches system" and the counter only edits
  // discrepancies. Full precision (toFixed 6) keeps the default at exactly 0 variance.
  //
  // The default FOLLOWS the system until someone types over it. It used to be
  // filled once, the first time this tab opened, and never again - so a count
  // box filled in the morning still held the morning figure at closing, and
  // every sale since showed up as stock "found". Submitted untouched, that
  // phantom stock went on the books. A box someone typed into is theirs and is
  // never overwritten.
  React.useEffect(() => {
    if (!Array.isArray(inventory) || inventory.length === 0) return;
    setPhysicalCounts(prev => {
      let changed = false;
      const next = { ...prev };
      for (const item of inventory) {
        if (countTouched?.[item._id]) continue;
        const mult = itemDisplay(item).packBase || 1;
        const system = Number(((item.stockQty || 0) / (mult || 1)).toFixed(6));
        if (next[item._id] !== system) {
          next[item._id] = system;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inventory, countTouched]);

  // Linked Google Sheet - superadmin only, like the stock import it feeds.
  const [sheet, setSheet, reloadSheet] = useInventorySheet(apiFetch, !!isSuperAdmin);
  // A pull imports the way the sheet link says (follow its counts, or add to stock).
  const parseForPull = (f) => { setImportMode?.((['add', 'subtract'].includes(sheet?.stockMode) ? sheet.stockMode : 'follow')); return parseImportFile(f); };
  const [pullSheet, pullingSheet] = usePull(apiFetch, parseForPull, reloadSheet, sheet?.tabs);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [purchasesOpen, setPurchasesOpen] = useState(false);

  return (
        <div className="flex flex-col gap-6">

          {/* FULL-WIDTH: Main Tables */}
          <div className="bg-accent border border-accentShadow rounded-xl p-6 flex flex-col h-fit">
            
            {/* Header & Sub-Tabs */}
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-6 gap-4 border-b border-white/20 pb-4">
              <h3 className="text-xl font-bold text-on-brand">Inventory Hub</h3>
              
              {/* --- NEW: THE SUB-TAB TOGGLE --- */}
              <div className="flex bg-page-bg p-1 rounded-lg shadow-inner max-w-full overflow-x-auto scrollbar-hide">
                {can('screen.inventory.live') && (
                <button 
                  onClick={() => setInvSubTab('live')}
                  className={`shrink-0 whitespace-nowrap px-4 py-2 text-xs font-bold uppercase tracking-wider rounded transition ${invSubTab === 'live' ? 'bg-accent text-on-brand shadow-md' : 'text-fg/70 hover:text-brand-text'}`}
                >
                  Live Stock
                </button>
                )}
                {can('screen.inventory.eod') && can('inventory.count') && (
                <button 
                  onClick={() => { setInvSubTab('eod'); fetchEODData(); }}
                  className={`shrink-0 whitespace-nowrap px-4 py-2 text-xs font-bold uppercase tracking-wider rounded transition flex items-center gap-2 ${invSubTab === 'eod' ? 'bg-red-600 text-on-brand shadow-md shadow-red-500/20' : 'text-fg/70 hover:text-danger'}`}
                >
                  <span className={`w-2 h-2 rounded-full ${invSubTab === 'eod' ? 'bg-white animate-pulse' : 'bg-red-500'}`}></span>
                  End-of-Day Count
                </button>
                )}
                {can('screen.inventory.control') && (
                <button
                  onClick={() => setInvSubTab('control')}
                  className={`shrink-0 whitespace-nowrap px-4 py-2 text-xs font-bold uppercase tracking-wider rounded transition ${invSubTab === 'control' ? 'bg-accent text-on-brand shadow-md' : 'text-fg/70 hover:text-brand-text'}`}
                >
                  Stock Control
                </button>
                )}
                {can('screen.inventory.places') && (
                <button
                  onClick={() => setInvSubTab('places')}
                  className={`shrink-0 whitespace-nowrap px-4 py-2 text-xs font-bold uppercase tracking-wider rounded transition ${invSubTab === 'places' ? 'bg-accent text-on-brand shadow-md' : 'text-fg/70 hover:text-brand-text'}`}
                >
                  Places &amp; Categories
                </button>
                )}
                {can('screen.inventory.reserved') && (
                <button
                  onClick={() => setInvSubTab('reserved')}
                  className={`px-4 py-2 text-xs font-bold uppercase tracking-wider rounded transition ${invSubTab === 'reserved' ? 'bg-accent text-on-brand shadow-md' : 'text-fg/70 hover:text-brand-text'}`}
                >
                  Reserved
                </button>
                )}
                {can('screen.inventory.transfers') && (
                <button
                  onClick={() => { setInvSubTab('transfers'); fetchStockTransfers(); }}
                  className={`shrink-0 whitespace-nowrap px-4 py-2 text-xs font-bold uppercase tracking-wider rounded transition ${invSubTab === 'transfers' ? 'bg-accent text-on-brand shadow-md' : 'text-fg/70 hover:text-brand-text'}`}
                >
                  Transfers
                </button>
                )}
              </div>
              
              {/* Five toolbar buttons beside five tabs ran off the side of the
                  screen, and the ones that fell off the edge could not be
                  reached at all. They are occasional jobs - import a file,
                  print a count sheet - so they belong behind the same three
                  dots the rows already use, leaving the header to the tabs. */}
              <div className="relative">
                <button
                  onClick={e => {
                    e.stopPropagation();
                    if (openActionMenu === 'inv-tools') { setOpenActionMenu(null); return; }
                    const rect = e.currentTarget.getBoundingClientRect();
                    setMenuPosition({ top: rect.bottom + 4, right: window.innerWidth - rect.right });
                    setOpenActionMenu('inv-tools');
                  }}
                  title="Import, template and exports"
                  className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-on-brand transition min-h-[36px] min-w-[36px] flex items-center justify-center"
                >
                  <MoreVertical size={16} />
                </button>
                {openActionMenu === 'inv-tools' && (
                  <div
                    onClick={e => e.stopPropagation()}
                    style={{ top: menuPosition.top, right: menuPosition.right }}
                    className="fixed z-[9999] bg-sidebar-bg border border-white/15 rounded-xl shadow-2xl min-w-[190px] py-1 animate-scale-in origin-top-right"
                  >
                    <p className="px-4 pt-2 pb-1 text-[10px] font-black uppercase tracking-widest text-fg/65">Counting</p>
                    {/* Direct stock import - posts straight to inventory (distinct from the
                        Procurement "Import Excel", which creates a PO record instead). */}
                    <label className="w-full flex items-center gap-2 px-4 py-3 text-xs font-bold text-white/80 hover:bg-white/8 hover:text-brand-text transition cursor-pointer">
                      <Download size={12} className="rotate-180" /> Stock count from a sheet
                      <input type="file" accept=".xlsx,.xls,.csv"
                        onChange={e => { setImportMode?.('follow'); parseImportFile(e.target.files?.[0]); e.target.value = ''; setOpenActionMenu(null); }}
                        className="hidden" />
                    </label>
                    <button onClick={() => { downloadImportTemplate(); setOpenActionMenu(null); }}
                      className="w-full text-left px-4 py-3 text-xs font-bold text-white/80 hover:bg-white/8 hover:text-brand-text transition">
                      Count sheet template
                    </button>
                    {can?.('inventory.manage') && (<>
                      <div className="border-t border-white/8 mx-2 my-1" />
                      <p className="px-4 pt-1 pb-1 text-[10px] font-black uppercase tracking-widest text-fg/65">Purchases</p>
                      {/* Purchases kept in Excel or a Google Sheet: previewed, then
                          added to stock and/or the books (features/purchases.js). */}
                      <button onClick={() => { setPurchasesOpen(true); setOpenActionMenu(null); }}
                        className="w-full text-left px-4 py-3 text-xs font-bold text-white/80 hover:bg-white/8 hover:text-brand-text transition">
                        Purchases from a sheet
                      </button>
                    </>)}
                    <div className="border-t border-white/8 mx-2 my-1" />
                    <p className="px-4 pt-1 pb-1 text-[10px] font-black uppercase tracking-widest text-fg/65">Linked sheet</p>
                    {isSuperAdmin && (
                      <button onClick={() => { setSheetOpen(true); setOpenActionMenu(null); }}
                        className="w-full text-left px-4 py-3 text-xs font-bold text-white/80 hover:bg-white/8 hover:text-brand-text transition">
                        Google Sheet{sheet?.url ? (sheet.changedAt ? ' · changed' : ' · linked') : '…'}
                      </button>
                    )}
                    <div className="border-t border-white/8 mx-2 my-1" />
                    <p className="px-4 pt-1 pb-1 text-[10px] font-black uppercase tracking-widest text-fg/65">Exports</p>
                    {/* PDF is for printing and signing; the spreadsheet is for
                        working with. Both, because they are not the same job. */}
                    <button onClick={() => { downloadDataset?.('inventory'); setOpenActionMenu(null); }}
                      className="w-full text-left px-4 py-3 text-xs font-bold text-white/80 hover:bg-white/8 hover:text-brand-text transition">
                      Export Excel
                    </button>
                    <button onClick={() => { exportInventoryToPDF(); setOpenActionMenu(null); }}
                      className="w-full text-left px-4 py-3 text-xs font-bold text-white/80 hover:bg-white/8 hover:text-brand-text transition">
                      Export PDF
                    </button>
                    <button onClick={() => { exportProductionHistoryPDF(); setOpenActionMenu(null); }}
                      title="Every batch dated by production instead of expiry (beans, etc.), across the whole catalogue"
                      className="w-full text-left px-4 py-3 text-xs font-bold text-white/80 hover:bg-white/8 hover:text-brand-text transition">
                      Production history
                    </button>
                  </div>
                )}
              </div>
            </div>

            {isSuperAdmin && <SheetChangedBanner sheet={sheet} onPull={pullSheet} busy={pullingSheet} />}
            {purchasesOpen && (
              <PurchasesImportModal apiFetch={apiFetch} can={can} onClose={() => setPurchasesOpen(false)}
                onDone={() => { fetchERPData?.(); fetchStockHistory?.(); }} />
            )}
            {sheetOpen && (
              <GoogleSheetModal apiFetch={apiFetch} sheet={sheet} setSheet={setSheet}
                onPull={() => { setSheetOpen(false); pullSheet(); }} pulling={pullingSheet} onClose={() => setSheetOpen(false)} />
            )}

            {invSubTab === 'places' && (
              <StockTaxonomyPanel
                stockLocations={stockLocations}
                stockCategories={stockCategories}
                saveStockLocation={saveStockLocation}
                deleteStockLocation={deleteStockLocation}
                saveStockCategory={saveStockCategory}
                deleteStockCategory={deleteStockCategory}
                backfillStockCategoryPrefixes={backfillStockCategoryPrefixes}
                renumberStockCategory={renumberStockCategory}
              />
            )}

            {invSubTab === 'control' && (
              <StockControlPanel
                apiFetch={apiFetch}
                inventory={inventory}
                itemDisplay={itemDisplay}
                can={can}
                onCounted={fetchERPData}
              />
            )}

            {invSubTab === 'reserved' && (
              <ReservationsPanel
                apiFetch={apiFetch}
                inventory={inventory}
                clientAccounts={clientAccounts}
                itemDisplay={itemDisplay}
                isSuperAdmin={isSuperAdmin}
                can={can}
              />
            )}

            {invSubTab === 'transfers' && (
              <StockTransferPanel
                inventory={inventory}
                stockTransfers={stockTransfers}
                locationAnalytics={locationAnalytics}
                requestStockTransfer={requestStockTransfer}
                actOnStockTransfer={actOnStockTransfer}
                isSuperAdmin={isSuperAdmin}
                canApprove={can('inventory.approve')}
                peso={peso}
                apiFetch={apiFetch}
                exportStockTransfersPDF={exportStockTransfersPDF}
                itemDisplay={itemDisplay}
              />
            )}

            {/* --- SEARCH / FILTER / SORT BAR --- */}
            {invSubTab === 'live' && (() => {
              const codeToCategory = {};
              for (const p of products) { if (p.productCode && p.category) codeToCategory[p.productCode] = p.category; }
              const getInvCat = (i) => i.category || codeToCategory[i.itemCode] || '';
              const invCategories = [...new Set(inventory.map(i => getInvCat(i)).filter(Boolean))].sort();
              return (
                <div className="flex flex-wrap gap-2 mb-4">
                  {/* Search */}
                  <div className="relative flex-1 min-w-[160px]">
                    <Search size={14} className="absolute left-2.5 top-1/3 -translate-y-1/2 text-fg/70 pointer-events-none" />
                    <input
                      type="text"
                      value={invSearch}
                      onChange={e => { setInvSearch(e.target.value); }}
                      placeholder="Search items…"
                      className="w-full bg-surface border border-white/30 rounded-lg pl-8 pr-3 py-2 text-xs text-fg placeholder-fg/70 focus:outline-none focus:border-brand"
                    />
                    {invSearch && (
                      <button onClick={() => setInvSearch('')} className="absolute right-2 top-1/3 -translate-y-1/2 text-on-brand">
                        <X size={12} />
                      </button>
                    )}
                  </div>

                  {/* Category filter */}
                  {invCategories.length > 0 && (
                    <select
                      value={invCategoryFilter}
                      onChange={e => { setInvCategoryFilter(e.target.value); }}
                      className="bg-white/5 border border-on-brand rounded-lg px-3 py-2 text-xs text-on-brand focus:outline-none focus:border-brand"
                    >
                      <option value="">All Categories</option>
                      {invCategories.map(c => <option key={c} value={c}>{c}</option>)}
                    </select>
                  )}

                  {/* Sort */}
                  <select
                    value={invSort}
                    onChange={e => { setInvSort(e.target.value); }}
                    className="bg-white/5 border border-on-brand rounded-lg px-3 py-2 text-xs text-on-brand focus:outline-none focus:border-brand"
                  >
                    <option value="name-asc">Name A → Z</option>
                    <option value="name-desc">Name Z → A</option>
                    <option value="qty-asc">Qty Low → High</option>
                    <option value="qty-desc">Qty High → Low</option>
                    <option value="price-asc">Cost Low → High</option>
                    <option value="price-desc">Cost High → Low</option>
                  </select>

                  {/* Items with no unit cost sell at "no cost", so profit reads
                      too high; this finds them all in one go. */}
                  {(() => {
                    const n = (inventory || []).filter(i => !(Number(i.unitCost) > 0)).length;
                    if (!n && !invNoCostOnly) return null;
                    return (
                      <button type="button" onClick={() => setInvNoCostOnly?.(!invNoCostOnly)} aria-pressed={!!invNoCostOnly}
                        title="Show only the items with no unit cost"
                        className={`px-3 py-2 rounded-lg border text-xs font-bold transition ${invNoCostOnly ? 'bg-white text-gray-900 border-white' : 'bg-white/5 text-on-brand border-on-brand hover:bg-white/10'}`}>
                        No cost ({n})
                      </button>
                    );
                  })()}

                  {/* Active filter chips */}
                  {(invSearch || invCategoryFilter || invNoCostOnly || invSort !== 'name-asc') && (
                    <button
                      onClick={() => { setInvSearch(''); setInvCategoryFilter(''); setInvSort('name-asc'); setInvNoCostOnly?.(false); }}
                      className="px-3 py-2 rounded-lg bg-white hover:bg-accent border hover:border-white text-gray-900 hover:text-on-brand text-xs font-bold transition flex items-center gap-1"
                    >
                      <X size={12} /> Reset
                    </button>
                  )}
                </div>
              );
            })()}

            {/* --- TAB 1: LIVE STOCK (Clean & Read-Only) --- */}
            {invSubTab === 'live' && (
              <div className="overflow-x-auto">
                {/* A floor width, so a phone scrolls the table instead of
                    crushing its columns into each other. */}
                <table className="w-full min-w-[920px] text-left text-sm [&_th]:px-2 [&_td]:px-2">
                  <thead>
                    <tr className="text-on-brand border-b border-white/20">
                      <th className="pb-3">Item Name</th>
                      <th className="pb-3 text-right" title="Everything on the shelf, held stock included">Total</th>
                      <th className="pb-3 text-right" title="Part of the total held for a client order - not sellable to anyone else">Held</th>
                      <th className="pb-3 text-right" title="Total minus held: what can still be sold">Free</th>
                      <th className="pb-3 text-right">Threshold</th>
                      <th className="pb-3">Unit</th>
                      <th className="pb-3 text-right">Unit Cost</th>
                      <th className="pb-3 text-right">Total Value</th>
                      <th className="pb-3 text-right">SRP</th>
                      <th className="pb-3 text-right">SRP Total</th>
                      <th className="pb-3 text-center">Expiry</th>
                      <th className="pb-3 text-center">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {currentInventory.length === 0 && (
                      <tr>
                        <td colSpan={12} className="py-14 text-center">
                          <Package size={26} className="mx-auto mb-3 text-brand-text" />
                          <p className="text-on-brand font-black uppercase tracking-widest text-xs mb-1">No stock items yet</p>
                          <p className="text-on-brand text-xs">Receive your first delivery with the Procurement form to start tracking inventory.</p>
                        </td>
                      </tr>
                    )}
                    {(() => {
                      return currentInventory.map(item => {
                      const { cat, costPerBase, srpPerBase } = priceOf(item);
                      const effThreshold = item.effectiveThreshold != null ? item.effectiveThreshold : (item.lowStockThreshold || 0);
                      const isLow = effThreshold > 0 && item.stockQty <= effThreshold;
                      // Phase Out: out of stock AND no longer worth restocking (it costs more
                      // than its SRP). Compares like-for-like - cost per display unit vs SRP,
                      // which is also stored per display unit. Guarded on srp > 0: a raw
                      // material (no SRP) has nothing to compare against, so it never qualifies.
                      // Like-for-like: cost and SRP both per base unit (SRP is per pc in log).
                      const isPhaseOut = (item.stockQty || 0) <= 0 && srpPerBase > 0 && costPerBase > srpPerBase;
                      // Expiry classification
                      let expBadge = null;
                      let rowExpiredTint = '';
                      if (item.expiryDate) {
                        const exp = new Date(item.expiryDate);
                        const today = new Date(); today.setHours(0,0,0,0);
                        const diffDays = Math.ceil((exp - today) / 86400000);
                        const warn = item.expiryWarnDays || 7;
                        if (diffDays < 0) {
                          expBadge = { text: `EXPIRED ${Math.abs(diffDays)}d`, cls: 'bg-red-500 text-on-brand animate-pulse' };
                          rowExpiredTint = 'bg-red-900/15';
                        } else if (diffDays === 0) {
                          expBadge = { text: 'TODAY', cls: 'bg-red-500 text-on-brand animate-pulse' };
                          rowExpiredTint = 'bg-red-900/10';
                        } else if (diffDays <= warn) {
                          expBadge = { text: `${diffDays}d`, cls: 'bg-yellow-500 text-black' };
                        } else if (diffDays <= 30) {
                          expBadge = { text: `${diffDays}d`, cls: 'bg-orange-400/30 text-caution border border-orange-400/40' };
                        } else {
                          expBadge = { text: exp.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), cls: 'bg-white/10 text-fg/75' };
                        }
                      }
                      return (
                      <React.Fragment key={item._id}>
                      {/* data-notif-id is the jump target for the notification
                          bell - clicking a low-stock/expiry alert scrolls here. */}
                      <tr data-notif-id={item._id} className={`border-b border-white/30 hover:bg-page-bg/30 transition ${rowExpiredTint || (isLow ? 'bg-red-900/10' : '')}`}>
                        <td className="py-3 font-bold text-on-brand uppercase">
                          {item.itemName}
                          {isLow && <span className="ml-2 text-[10px] font-black bg-red-700 text-white px-2 py-1 rounded uppercase animate-pulse">LOW</span>}
                          {isPhaseOut && <span title="Out of stock and costs more than its SRP - not worth restocking" className="ml-2 text-[10px] font-black bg-gray-700 text-white px-2 py-1 rounded uppercase">PHASE OUT</span>}
                          {/* A finished good: made here, from its own recipe in Production. */}
                          {(item.productionRecipe || []).length > 0 && (
                            <span title="Made here - it has a production recipe. Make more from the Production tab." className="ml-2 text-[10px] font-black bg-brand text-on-brand border border-brand px-2 py-1 rounded uppercase">MADE HERE</span>
                          )}
                          {!itemDisplay(item).buysInPacks && !(item.productionRecipe || []).length && (
                            <span title="No pack size in the name - add e.g. 250G / 1L / 500ML so cost shows per package" className="ml-2 text-[10px] font-black bg-amber-400 text-gray-900 border border-amber-500 px-2 py-1 rounded uppercase">SET SIZE</span>
                          )}
                        </td>
                        {(() => { const d = itemDisplay(item); return (<>
                        <td className={`py-3 text-right font-bold tabular-nums ${isLow ? 'text-danger' : 'text-on-brand'}`}>{d.packQty.toLocaleString(undefined, { maximumFractionDigits: 3 })}</td>
                        {/* Stock promised to one client. Still on the shelf and still
                            in Live Qty, but no other order can take it. */}
                        <td className="py-3 text-right tabular-nums text-xs font-mono">
                          {(item.reservedQty || 0) > 0
                            ? <span className="text-warning font-bold" title="Held for a client">{((item.stockQty || 0) > 0 ? d.packQty * ((item.reservedQty || 0) / item.stockQty) : 0).toLocaleString(undefined, { maximumFractionDigits: 3 })}</span>
                            : <span className="text-on-brand">-</span>}
                        </td>
                        <td className="py-3 text-right tabular-nums font-bold text-on-brand" title="Total minus held">
                          {((item.stockQty || 0) > 0 ? d.packQty * Math.max(0, 1 - (item.reservedQty || 0) / item.stockQty) : 0).toLocaleString(undefined, { maximumFractionDigits: 3 })}
                        </td>
                        <td className="py-3 text-right text-on-brand text-xs font-mono tabular-nums">{effThreshold > 0 ? (<>{(() => {
                          const raw = effThreshold / (d.packBase || 1);
                          // pcs are indivisible - round a fractional auto-threshold UP
                          // (never down, or the alert would fire a piece too late) instead
                          // of printing e.g. "11.867 pcs".
                          return d.isPacked ? Math.ceil(raw).toLocaleString() : raw.toLocaleString(undefined, { maximumFractionDigits: 3 });
                        })()}{item.thresholdIsAuto && <span title="Auto-suggested from sales velocity - set your own to override" className="ml-1 text-[10px] font-black text-brand-text align-top">AUTO</span>}</>) : '-'}</td>
                        <td className="py-3 text-on-brand pl-2 font-bold">{d.isPacked ? PACK_UNIT : d.unit}</td>
                        <td className="py-3 text-right text-on-brand font-bold font-mono text-xs tabular-nums">{cat && Number(cat.p.costOverride) > 0 ? <>{peso(costPerBase * (d.packBase || 1))}<span className="text-on-brand font-normal">/{d.isPacked ? PACK_UNIT : d.unit}</span></> : <>{peso(d.packCost)}<span className="text-on-brand font-normal">/{d.packLabel}</span></>}</td>
                        <td className="py-3 text-right text-on-brand font-bold font-mono text-xs tabular-nums">{peso((item.stockQty || 0) * costPerBase)}</td>
                        <td className="py-3 text-right text-on-brand font-bold font-mono text-xs tabular-nums">{srpPerBase > 0 ? <>{peso(srpPerBase * (d.packBase || 1))}<span className="text-on-brand font-normal">/{d.isPacked ? PACK_UNIT : d.unit}</span></> : '-'}</td>
                        <td className="py-3 text-right text-on-brand font-bold font-mono text-xs tabular-nums">{srpPerBase > 0 ? peso((item.stockQty || 0) * srpPerBase) : '-'}</td>
                        </>); })()}
                        <td className="py-3 text-center">
                          {expBadge ? (
                            <div className="inline-flex items-center gap-2">
                              <span title={item.expiryDate ? fmtMDY(item.expiryDate) : ''} className={`text-[10px] font-black px-2 py-1 rounded uppercase tracking-wide ${expBadge.cls}`}>{expBadge.text}</span>
                              {(item.expiryBatches?.length || 0) > 1 && (
                                <button onClick={() => setExpandedBatchRows(s => ({ ...s, [item._id]: !s[item._id] }))}
                                  title={`${item.expiryBatches.length} batches`}
                                  className="text-[10px] font-black px-2 py-1 rounded uppercase tracking-wide bg-white/10 text-on-brand hover:bg-white/20 transition flex items-center gap-1">
                                  {expandedBatchRows[item._id] ? <ChevronUp size={10}/> : <ChevronDown size={10}/>} {item.expiryBatches.length}
                                </button>
                              )}
                            </div>
                          ) : (item.expiryBatches?.length || 0) > 0 ? (
                            // No expiry date (goods dated by when they were made, e.g.
                            // roasted coffee): the batches still open from here.
                            <button onClick={() => setExpandedBatchRows(s => ({ ...s, [item._id]: !s[item._id] }))}
                              title={`${item.expiryBatches.length} batch${item.expiryBatches.length === 1 ? '' : 'es'}`} data-testid="batch-toggle"
                              className="text-[10px] font-black px-2 py-1 rounded uppercase tracking-wide bg-white/10 text-on-brand hover:bg-white/20 transition inline-flex items-center gap-1">
                              {expandedBatchRows[item._id] ? <ChevronUp size={10}/> : <ChevronDown size={10}/>} {item.expiryBatches.length} batch{item.expiryBatches.length === 1 ? '' : 'es'}
                            </button>
                          ) : <span className="text-on-brand text-xs">-</span>}
                        </td>
                        <td className="py-3">
                          {/* Single ⋮ hamburger button → dropdown for all screen sizes */}
                          <div className="flex justify-center">
                            <div className="relative">
                              <button
                                onClick={e => {
                                  e.stopPropagation();
                                  if (openActionMenu === item._id) { setOpenActionMenu(null); return; }
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  setMenuPosition({ top: rect.bottom + 4, right: window.innerWidth - rect.right });
                                  setOpenActionMenu(item._id);
                                }}
                                className="p-2 rounded-lg bg-white/5 hover:bg-white/15 text-on-brand hover:text-white transition min-h-[36px] min-w-[36px] flex items-center justify-center"
                              >
                                <MoreVertical size={16} />
                              </button>
                              {openActionMenu === item._id && (
                                <div
                                  onClick={e => e.stopPropagation()}
                                  style={{ top: menuPosition.top, right: menuPosition.right }}
                                  className="fixed z-[9999] bg-sidebar-bg border border-white/15 rounded-xl shadow-2xl min-w-[150px] py-1 animate-scale-in origin-top-right"
                                >
                                  <button onClick={() => { fetchStockHistory(item); setOpenActionMenu(null); }} disabled={historyLoading} className="w-full text-left px-4 py-3 text-xs font-bold text-white/80 hover:bg-white/8 hover:text-brand-text transition disabled:opacity-50 disabled:cursor-wait">
                                    {historyLoading ? 'Loading…' : 'History'}
                                  </button>
                                  {can('inventory.setup') && (<button onClick={() => { openEditInventory(item); setOpenActionMenu(null); }} className="w-full text-left px-4 py-3 text-xs font-bold text-white/80 hover:bg-white/8 hover:text-info transition">
                                    Edit
                                  </button>)}
                                  {can('inventory.waste') && (<button onClick={() => {
                                    const isExpired = expBadge && (expBadge.text.startsWith('EXPIRED') || expBadge.text === 'TODAY');
                                    setSpoilageModal({ item });
                                    setSpoilageForm({ qty: isExpired ? itemDisplay(item).packQty.toString() : '', reason: isExpired ? 'Spoilage' : '', note: isExpired ? `Auto-flagged expired (${fmtMDY(item.expiryDate)})` : '' });
                                    setOpenActionMenu(null);
                                  }} className="w-full text-left px-4 py-3 text-xs font-bold text-white/80 hover:bg-white/8 hover:text-warning transition">
                                    Waste
                                  </button>)}
                                  {/* A finished good stops being one: it is bought
                                      in now, or the recipe on file is wrong and
                                      the next batch should set a fresh one. */}
                                  {(item.productionRecipe || []).length > 0 && can('production.approve') && (
                                    <button onClick={async () => {
                                      setOpenActionMenu(null);
                                      if (!(await ui.confirm(`Forget how ${item.itemName} is made? Stock and history are untouched - it just stops being offered under "Build from a recipe" in Production.`))) return;
                                      try {
                                        const r = await apiFetch(`/api/inventory/${item._id}/production-recipe`, { method: 'DELETE' });
                                        const d = await r.json();
                                        if (d.success) { ui.toast(`${item.itemName} is no longer made here.`); fetchERPData(); }
                                        else ui.alert(d.error || 'Could not clear the recipe.');
                                      } catch { ui.alert('Could not clear the recipe.'); }
                                    }} className="w-full text-left px-4 py-3 text-xs font-bold text-white/80 hover:bg-white/8 hover:text-warning transition">
                                      Forget recipe
                                    </button>
                                  )}
                                  {can('inventory.delete') && (<>
                                  <div className="border-t border-white/8 mx-2 my-1" />
                                  <button onClick={() => { deleteInventory(item._id); setOpenActionMenu(null); }} className="w-full text-left px-4 py-3 text-xs font-bold text-danger hover:bg-red-500/10 hover:text-danger transition">
                                    Delete
                                  </button>
                                  </>)}
                                </div>
                              )}
                            </div>
                          </div>
                        </td>
                      </tr>
                      {/* Expanded batches sub-row */}
                      {expandedBatchRows[item._id] && (item.expiryBatches?.length || 0) > 0 && (
                        <tr className="bg-white/5">
                          <td colSpan={12} className="px-6 py-3">
                            <p className="text-[10px] uppercase tracking-widest font-black text-on-brand mb-2">Batches (FEFO - oldest used first)</p>
                            <div className="overflow-x-auto">
                              <table className="w-full text-xs">
                                <thead>
                                  <tr className="text-on-brand text-[10px] uppercase tracking-widest">
                                    <th className="text-left pb-2">#</th>
                                    <th className="text-right pb-2">Qty</th>
                                    <th className="text-left pb-2 pl-3">Expiry / Prod</th>
                                    <th className="text-left pb-2 pl-3">Received</th>
                                    <th className="text-right pb-2 pl-3">Unit Cost</th>
                                    <th className="text-left pb-2 pl-3">Ref</th>
                                    <th className="text-right pb-2">Action</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {[...item.expiryBatches]
                                    .map((b, originalIdx) => ({ ...b, _originalIdx: originalIdx }))
                                    .sort((a, b) => {
                                      // Rotation date: expiryDate when known, else productionDate (goods
                                      // with no real expiry - beans, etc. - date freshness by roast/production date).
                                      const ad = a.expiryDate || a.productionDate;
                                      const bd = b.expiryDate || b.productionDate;
                                      return (ad ? new Date(ad) : Infinity) - (bd ? new Date(bd) : Infinity);
                                    })
                                    .map((b, displayIdx) => {
                                      // The same counted unit as the row above it.
                                      const bPackBase = itemDisplay(item).packBase || 1;
                                      const dispQty = (b.qty || 0) / bPackBase;
                                      const bUnit = itemDisplay(item).isPacked ? PACK_UNIT : itemDisplay(item).unit;
                                      const exp = b.expiryDate ? new Date(b.expiryDate) : null;
                                      const prod = !exp && b.productionDate ? new Date(b.productionDate) : null;
                                      const today = new Date(); today.setHours(0,0,0,0);
                                      const diffDays = exp ? Math.ceil((exp - today) / 86400000) : null;
                                      let badge = '';
                                      if (diffDays !== null) {
                                        if (diffDays < 0) badge = 'text-danger font-black';
                                        else if (diffDays === 0) badge = 'text-danger font-black';
                                        else if (diffDays <= (item.expiryWarnDays || 7)) badge = 'text-warning font-bold';
                                        else badge = 'text-white';
                                      }
                                      const isOldest = displayIdx === 0;
                                      return (
                                        <tr key={b._originalIdx} className="border-t border-white/5">
                                          <td className="py-2 text-white font-bold">
                                            {isOldest ? <span className="text-[10px] bg-brand text-on-brand px-2 py-1 rounded font-black uppercase tracking-wider shadow-sm">NEXT</span> : `#${displayIdx + 1}`}
                                          </td>
                                          <td className="py-2 text-right text-white font-bold tabular-nums">{dispQty.toLocaleString(undefined, { maximumFractionDigits: 3 })} {bUnit}</td>
                                          {(() => {
                                            const isEditingThis = editingBatch?.itemId === item._id && editingBatch?.batchIdx === b._originalIdx;
                                            if (isEditingThis) {
                                              return (
                                                <td className="py-2 pl-3" colSpan={3}>
                                                  <div className="flex items-center gap-2">
                                                    <select value={editingBatch.mode} onChange={e => setEditingBatch(s => ({ ...s, mode: e.target.value }))}
                                                      className="bg-page-bg border border-white/20 rounded px-2 py-1 text-[10px] text-white outline-none">
                                                      <option value="expiry">Expiry</option>
                                                      <option value="production">Prod</option>
                                                    </select>
                                                    <input autoFocus type="date" value={editingBatch.value}
                                                      onChange={e => setEditingBatch(s => ({ ...s, value: e.target.value }))}
                                                      onKeyDown={e => { if (e.key === 'Enter') saveBatchDate(); if (e.key === 'Escape') setEditingBatch(null); }}
                                                      className="bg-page-bg border border-brand/50 rounded px-2 py-1 text-[10px] text-white outline-none" />
                                                    <button onClick={saveBatchDate} disabled={savingBatch} className="text-success text-[10px] font-black uppercase disabled:opacity-50">Save</button>
                                                    <button onClick={() => setEditingBatch(null)} className="text-on-brand hover:underline text-[10px] font-black uppercase">Cancel</button>
                                                  </div>
                                                </td>
                                              );
                                            }
                                            return (<>
                                              <td className={`py-2 pl-3 tabular-nums ${badge}`}>
                                                {exp ? (
                                                  <>{fmtMDY(exp)}
                                                    {diffDays !== null && <span className="ml-2 text-[10px] opacity-70">({diffDays < 0 ? `${Math.abs(diffDays)}d ago` : diffDays === 0 ? 'today' : `in ${diffDays}d`})</span>}
                                                  </>
                                                ) : prod ? (
                                                  <><span className="text-white text-[10px] uppercase font-bold mr-1">Prod</span>{fmtMDY(prod)}</>
                                                ) : '-'}
                                              </td>
                                              <td className="py-2 pl-3 text-white text-[10px] tabular-nums">{b.receivedAt ? fmtMDY(b.receivedAt) : '-'}</td>
                                              <td className="py-2 pl-3 text-right text-white text-[10px] tabular-nums">{b.unitCost ? peso(b.unitCost * bPackBase) : '-'}<span className="text-white">/{bUnit}</span></td>
                                            </>);
                                          })()}
                                          <td className="py-2 pl-3 text-white text-[10px]">{b.reference || '-'}{b.batchNo ? <span className="block text-on-brand/80">Lot {b.batchNo}</span> : null}</td>
                                          <td className="py-2 text-right whitespace-nowrap">
                                            <button onClick={() => setEditingBatch({
                                              itemId: item._id, batchIdx: b._originalIdx,
                                              mode: prod ? 'production' : 'expiry',
                                              value: (exp || prod) ? dateStr(exp || prod) : '',
                                            })} title="Correct this batch's expiry/production date"
                                              className="text-info hover:bg-blue-500/10 px-2 py-1 rounded transition text-[10px] font-black uppercase tracking-wider mr-1">
                                              Edit
                                            </button>
                                            <button onClick={async () => {
                                              if (!(await ui.confirm(`Remove this batch (${dispQty} ${bUnit}, expires ${exp ? fmtMDY(exp) : 'n/a'})? This will NOT change stockQty - only the batch record.`))) return;
                                              await apiFetch(`/api/inventory/${item._id}/batches/${b._originalIdx}`, { method: 'DELETE' });
                                              fetchERPData();
                                            }} className="text-danger hover:bg-red-500/10 px-2 py-1 rounded transition text-[10px] font-black uppercase tracking-wider">
                                              Remove
                                            </button>
                                          </td>
                                        </tr>
                                      );
                                    })
                                  }
                                </tbody>
                              </table>
                            </div>
                            <p className="text-[10px] text-white mt-2">
                              Item unit cost <span className="text-white font-bold tabular-nums">{peso((item.unitCost || 0) * (itemDisplay(item).packBase || 1))}/{itemDisplay(item).isPacked ? PACK_UNIT : itemDisplay(item).unit}</span> is the weighted average across all batches (updated on each restock).
                            </p>
                          </td>
                        </tr>
                      )}
                      </React.Fragment>
                      );
                    }); })()}
                  </tbody>
                  {(() => {
                    const all = invFilteredSorted || currentInventory;
                    if (!all.length) return null;
                    let cost = 0, srp = 0;
                    for (const i of all) { const x = priceOf(i); cost += (i.stockQty || 0) * x.costPerBase; srp += (i.stockQty || 0) * x.srpPerBase; }
                    return (
                      <tfoot>
                        <tr className="border-t-2 border-white/40 font-black text-on-brand text-xs">
                          <td className="py-3 uppercase" colSpan={7}>Total{totalInvPages > 1 ? ` (all ${all.length} items)` : ''}</td>
                          <td className="py-3 text-right font-mono tabular-nums">{peso(cost)}</td>
                          <td className="py-3 text-right font-mono tabular-nums text-fg/60" title="Gross margin on stock on hand">{srp > 0 ? `+${peso(srp - cost)}` : ''}</td>
                          <td className="py-3 text-right font-mono tabular-nums">{peso(srp)}</td>
                          <td colSpan={2} />
                        </tr>
                      </tfoot>
                    );
                  })()}
                </table>
                {/* --- INVENTORY PAGINATION CONTROLS --- */}
              {totalInvPages > 1 && (
                <div className="flex justify-between items-center bg-page-bg p-3 rounded-lg border border-white/10 mt-4">
                  <button 
                    onClick={() => setInvPage(prev => Math.max(prev - 1, 1))}
                    disabled={invPage === 1}
                    className={`px-4 py-2 rounded font-bold uppercase tracking-wider text-[10px] transition ${invPage === 1 ? 'bg-white/10 text-fg/70 cursor-not-allowed' : 'bg-surface border border-white/10 text-fg hover:border-accent hover:text-brand-text'}`}
                  >
                    <span className="flex items-center gap-1"><ChevronLeft size={12} /> Prev</span>
                  </button>
                  <span className="text-fg/70 text-xs font-bold tracking-widest">
                    PAGE <span className="text-brand-text text-sm">{invPage}</span> OF {totalInvPages}
                  </span>
                  <button 
                    onClick={() => setInvPage(prev => Math.min(prev + 1, totalInvPages))}
                    disabled={invPage === totalInvPages}
                    className={`px-4 py-2 rounded font-bold uppercase tracking-wider text-[10px] transition ${invPage === totalInvPages ? 'bg-white/10 text-fg/70 cursor-not-allowed' : 'bg-surface border border-white/10 text-fg hover:border-accent hover:text-brand-text'}`}
                  >
                    <span className="flex items-center gap-1">Next <ChevronRight size={12} /></span>
                  </button>
                </div>
              )}
              </div>
            )}

            {/* --- TAB 2: EOD AUDIT (Enterprise Financial Control) --- */}
            {invSubTab === 'eod' && (() => {
              // physicalCounts[id] is in DISPLAY units; convert to base for variance math.
              const countBase = (id) => {
                const v = physicalCounts[id];
                if (v === '' || v === undefined || v === null) return null;
                const item = inventory.find(i => i._id === id);
                const m = item ? effectiveDisplay(item).mult : 1;
                return Number(v) * m;
              };
              const itemsCounted = inventory.filter(i => physicalCounts[i._id] !== undefined && physicalCounts[i._id] !== '').length;
              const isComplete = itemsCounted === inventory.length;
              const itemsWithVariance = inventory.filter(i => {
                const cb = countBase(i._id);
                return cb !== null && cb !== i.stockQty;
              });
              const netVarianceQty = itemsWithVariance.length; // count of items off
              const netImpact = itemsWithVariance.reduce((sum, i) => {
                const cb = countBase(i._id);
                return sum + ((cb - i.stockQty) * (i.unitCost || 0));
              }, 0);

              const isLocked = eodStatus === 'LOCKED';

              return (
                <div className="overflow-x-auto flex flex-col h-full animate-in fade-in duration-300 relative pb-24">

                  {/* --- LOCKED DAY VARIANCE EXPORT --- reconstructed from StockCard, since
                      EODRecord itself never stored the detail (see loadEodHistory above) --- */}
                  <div className="mb-4 relative">
                    <button onClick={loadEodHistory} className="text-[10px] bg-white/5 hover:bg-white/10 text-fg/70 hover:text-fg px-3 py-2 rounded-lg font-bold uppercase tracking-wider transition flex items-center gap-2">
                      Export Variance for a Locked Day {eodHistoryOpen ? '▲' : '▼'}
                    </button>
                    {eodHistoryOpen && (
                      <div className="absolute z-20 mt-1 bg-surface border border-white/10 rounded-lg shadow-2xl w-72 max-h-64 overflow-y-auto">
                        {eodHistory === null ? (
                          <LoadingRows />
                        ) : eodHistory.length === 0 ? (
                          <p className="text-fg/70 text-xs p-4 text-center">No locked days yet.</p>
                        ) : eodHistory.map(r => (
                          <button key={r.dateString} disabled={eodExporting} onClick={() => exportEodVariancePDF(r.dateString)}
                            className="w-full text-left px-4 py-3 text-xs font-bold text-fg/80 hover:bg-white/5 hover:text-brand-text transition disabled:opacity-40 border-b border-white/5 last:border-0">
                            {r.dateString} <span className="text-fg/65 font-normal">· locked by {r.lockedBy || '-'}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* --- INTELLIGENT EOD HEADER --- */}
                  <div className={`flex justify-between items-center p-4 rounded-lg border mb-4 shadow-inner ${isLocked ? 'bg-green-900/10 border-green-900/30' : 'bg-page-bg border-accent'}`}>
                    <div>
                      <h4 className="text-fg font-black uppercase tracking-wider text-sm flex items-center gap-2">
                        {isLocked ? (
                          <>Day count locked</>
                        ) : (
                          <><span className="w-2 h-2 rounded-full bg-red-500 animate-pulse"></span> End-of-Day Count (open)</>
                        )}
                      </h4>
                      <p className={`text-xs mt-1 ${isLocked ? 'text-fg font-bold' : 'text-fg'}`}>
                        {isLocked 
                          ? `Daily inventory was securely locked on ${new Date(eodLockedAt).toLocaleTimeString()}`
                          : `Audit physical stock, assign variance reasons, and lock daily financial impact.`}
                      </p>
                    </div>

                    {/* NEW REOPEN BUTTON */}
                    {isLocked && (
                      <button
                        onClick={async () => {
                          if(await ui.confirm("WARNING: Reopening the day allows new sales, which will alter your ending inventory. Are you sure?")) {
                            await apiFetch(`/api/inventory/eod/reopen`, { method: 'POST' });
                            fetchEODData(); // Refresh the tab
                          }
                        }}
                        className="bg-page-bg border border-gray-600 text-brand-text hover:text-fg hover:border-red-500 px-4 py-2 rounded text-xs font-bold uppercase transition"
                      >
                        Reopen Register
                      </button>
                    )}
                  </div>

                  {/* Counting with a scanner: scan an item and the list narrows to it
                      with the cursor in its count box; type the count, press Enter,
                      and it is ready for the next scan. */}
                  {!isLocked && (
                    <div className="flex items-center gap-3 flex-wrap mb-3">
                      <ScanBox inputRef={countScanRef} onScan={(code) => {
                        const item = findByCode(inventory || [], code);
                        if (!item) return { ok: false, text: `No item with the code "${code}".` };
                        setInvSearch(item.itemCode || item.itemName);
                        setTimeout(() => { const el = document.getElementById(`count-${item._id}`); el?.focus(); el?.select?.(); }, 80);
                        return { ok: true, text: `${item.itemName} - type the count, then Enter.` };
                      }} />
                      {invSearch && <button type="button" onClick={() => { setInvSearch(''); countScanRef.current?.focus(); }} className="text-[11px] font-bold uppercase tracking-wider text-white hover:underline">Show every item</button>}
                    </div>
                  )}
                  <table className="w-full text-left text-sm mb-4">
                    <thead>
                      <tr className="text-white border-b border-white text-xs uppercase tracking-wider">
                        <th className="pb-3 w-1/4">Item & Context</th>
                        <th className="pb-3 text-right">System End</th>
                        <th className="pb-3 text-center">Physical Count</th>
                        <th className="pb-3 text-right">Variance</th>
                        <th className="pb-3 text-right pr-2">Impact (₱)</th>
                      </tr>
                    </thead>
                    <tbody className={isLocked ? 'opacity-50 pointer-events-none' : ''}>
                      {currentInventory.map(item => {
                        // LOG: count in whole packages (pcs); FB: count in kg/L/pcs.
                        const di = itemDisplay(item);
                        const eff = { mult: di.packBase || 1, unit: di.isPacked ? PACK_UNIT : di.unit };
                        const actualInputDisplay = physicalCounts[item._id]; // entered in display units
                        const hasInput = actualInputDisplay !== undefined && actualInputDisplay !== '';
                        // Convert input → base for variance math; everything financial stays in base.
                        const actualBase = hasInput ? Number(actualInputDisplay) * eff.mult : null;
                        const variance = hasInput ? actualBase - item.stockQty : 0;
                        const varianceDisplay = variance / eff.mult;
                        const financialImpact = variance * (item.unitCost || 0);
                        const formattedImpact = financialImpact < 0 ? `-₱${Math.abs(financialImpact).toFixed(2)}` : `₱${financialImpact.toFixed(2)}`;

                        // --- REAL MOVEMENT MATH (in base units, display-converted) ---
                        const realIn  = dailyMovement[item._id]?.in  || 0;
                        const realOut = dailyMovement[item._id]?.out || 0;
                        const calculatedStartDisplay = (item.stockQty - realIn + realOut) / eff.mult;
                        const realInDisplay  = realIn  / eff.mult;
                        const realOutDisplay = realOut / eff.mult;
                        const systemEndDisplay = item.stockQty / eff.mult;
                        const fmt = (n) => n.toLocaleString(undefined, { maximumFractionDigits: 3 });

                        return (
                          <tr key={item._id} className={`border-b border-white/30 hover:bg-page-bg/30 transition ${hasInput && variance !== 0 ? 'bg-red-900/5' : ''}`}>

                            <td className="py-4 w-[40%]">
                              <p className="font-bold text-white">{item.itemName}</p>
                              <p className="text-[15px] text-white font-mono mt-1 tabular-nums">
                                Start: {fmt(calculatedStartDisplay)} {eff.unit}  <span className="p-1 font-bold rounded text-green-600 bg-white whitespace-nowrap">In: +{fmt(realInDisplay)}</span> <span className="p-1 font-bold rounded bg-white font-bold text-red-600 whitespace-nowrap">Out: −{fmt(realOutDisplay)}</span>
                              </p>
                              
                              {hasInput && variance !== 0 && !isLocked && (
                                <div className="mt-2 space-y-2">
                                  {varianceNoteMode[item._id] ? (
                                    <div className="flex flex-col gap-1">
                                      <div className="flex items-center gap-1">
                                        <span className="text-[10px] text-white uppercase font-bold tracking-wider">Note</span>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setVarianceNoteMode({...varianceNoteMode, [item._id]: false});
                                            setVarianceReasons({...varianceReasons, [item._id]: ''});
                                          }}
                                          className="text-[10px] text-white hover:text-fg ml-auto"
                                        >← back</button>
                                      </div>
                                      <textarea
                                        rows={2}
                                        placeholder="Describe reason..."
                                        value={varianceReasons[item._id] || ''}
                                        onChange={(e) => setVarianceReasons({...varianceReasons, [item._id]: e.target.value})}
                                        className="w-full max-w-[220px] bg-page-bg border border-gray-600 text-fg text-[10px] rounded p-2 outline-none focus:border-accent resize-none"
                                      />
                                    </div>
                                  ) : (
                                    <select
                                      value={varianceReasons[item._id] || ''}
                                      onChange={(e) => {
                                        if (e.target.value === '__note__') {
                                          setVarianceNoteMode({...varianceNoteMode, [item._id]: true});
                                          setVarianceReasons({...varianceReasons, [item._id]: ''});
                                        } else {
                                          setVarianceReasons({...varianceReasons, [item._id]: e.target.value});
                                        }
                                      }}
                                      className={`w-full max-w-[200px] bg-page-bg border text-[10px] rounded p-1 outline-none ${variance > 0 ? 'border-green-700/60 text-green-700 focus:border-green-500' : 'border-red-900/60 text-danger focus:border-red-500'}`}
                                    >
                                      <option value="" disabled>Select Reason...</option>
                                      {variance > 0 ? (
                                        <>
                                          <option value="Previous Miscount">Previous Miscount</option>
                                          <option value="__note__">Add Note...</option>
                                        </>
                                      ) : (
                                        <>
                                          <option value="Damaged/Spoiled">Damaged / Spoiled</option>
                                          <option value="Prep Waste">Preparation Waste</option>
                                          <option value="Previous Miscount">Previous Miscount</option>
                                          <option value="Unaccounted Loss">Unaccounted / Suspected Theft</option>
                                          <option value="__note__">Add Note...</option>
                                        </>
                                      )}
                                    </select>
                                  )}
                                </div>
                              )}
                            </td>

                            <td className="py-4 text-right text-white font-mono text-sm tabular-nums w-[15%]">
                              {fmt(systemEndDisplay)} <span className="text-[11px] text-white">{eff.unit}</span>
                            </td>

                            <td className="py-4 text-center align-top pt-5 w-[20%]">
                              <div className="inline-flex items-center gap-2">
                                <input
                                  id={`count-${item._id}`}
                                  onKeyDown={(e) => {
                                    // Enter after a scanned item: back to every item, cursor in the scan box.
                                    if (e.key !== 'Enter') return;
                                    e.preventDefault();
                                    setInvSearch('');
                                    countScanRef.current?.focus();
                                  }}
                                  type="number"
                                  step="0.001"
                                  placeholder={isLocked ? "LOCKED" : "Count…"}
                                  disabled={isLocked}
                                  className={`w-24 bg-page-bg border rounded p-2 outline-none text-center text-sm font-mono tabular-nums transition
                                    ${isLocked ? 'border-white/10 text-fg/70 bg-gray-900/20' :
                                      hasInput && variance < 0 ? 'border-red-500 text-fg shadow-[0_0_10px_rgba(239,68,68,0.1)]' :
                                      hasInput && variance > 0 ? 'border-green-500 text-fg' :
                                      hasInput && variance === 0 ? 'border-gray-600 text-fg' :
                                      'border-white/10 text-fg focus:border-accent'}`
                                  }
                                  value={hasInput ? actualInputDisplay : ''}
                                  onChange={(e) => {
                                    setPhysicalCounts({...physicalCounts, [item._id]: e.target.value});
                                    setCountTouched?.(t => ({ ...t, [item._id]: true }));
                                  }}
                                />
                                <span className="text-[10px] text-white font-bold">{eff.unit}</span>
                              </div>
                            </td>

                            <td className={`py-4 text-right font-black font-mono text-sm w-[12.5%] align-top pt-6 tabular-nums ${variance < 0 ? 'text-danger' : variance > 0 ? 'text-success' : 'text-white'}`}>
                              {hasInput ? `${varianceDisplay > 0 ? '+' : ''}${fmt(varianceDisplay)} ${eff.unit}` : '-'}
                            </td>

                            <td className={`py-4 text-right font-mono text-xs pr-2 font-bold w-[12.5%] align-top pt-6 ${financialImpact < 0 ? 'text-danger' : financialImpact > 0 ? 'text-success' : 'text-white'}`}>
                              {hasInput ? formattedImpact : '-'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  {/* --- INVENTORY PAGINATION CONTROLS --- */}
                  {totalInvPages > 1 && (
                    <div className="flex justify-between items-center bg-page-bg p-3 rounded-lg border border-white/10 mt-4">
                      <button 
                        onClick={() => setInvPage(prev => Math.max(prev - 1, 1))}
                        disabled={invPage === 1}
                        className={`px-4 py-2 rounded font-bold uppercase tracking-wider text-[10px] transition ${invPage === 1 ? 'bg-white/10 text-fg/70 cursor-not-allowed' : 'bg-surface border border-white/10 text-fg hover:border-accent hover:text-brand-text'}`}
                      >
                        <span className="flex items-center gap-1"><ChevronLeft size={12} /> Prev</span>
                      </button>
                      <span className="text-fg/70 text-xs font-bold tracking-widest">
                        PAGE <span className="text-brand-text text-sm">{invPage}</span> OF {totalInvPages}
                      </span>
                      <button 
                        onClick={() => setInvPage(prev => Math.min(prev + 1, totalInvPages))}
                        disabled={invPage === totalInvPages}
                        className={`px-4 py-2 rounded font-bold uppercase tracking-wider text-[10px] transition ${invPage === totalInvPages ? 'bg-white/10 text-fg/70 cursor-not-allowed' : 'bg-surface border border-white/10 text-fg hover:border-accent hover:text-brand-text'}`}
                      >
                        <span className="flex items-center gap-1">Next <ChevronRight size={12} /></span>
                      </button>
                    </div>
                  )}

                  {/* SUMMARY FOOTER */}
                  {!isLocked && (
                    <div className="absolute bottom-0 left-0 right-0 bg-surface border-t border-white/10 p-4 flex justify-between items-center rounded-b-xl">
                      <div className="flex gap-6">
                        <div>
                          <p className="text-[10px] text-fg/70 uppercase font-bold tracking-widest mb-1">Audit Status</p>
                          <p className={`text-sm font-black flex items-center gap-1 ${isComplete ? 'text-success' : 'text-warning'}`}>
                            {isComplete ? <><CheckCircle size={14} /> All Items Counted</> : <><AlertTriangle size={14} /> {itemsCounted} / {inventory.length} Counted</>}
                          </p>
                        </div>
                        <div className="border-l borderwhite/10 pl-6">
                          <p className="text-[10px] text-fg/70 uppercase font-bold tracking-widest mb-1">Items With Variance</p>
                          <p className="text-sm font-black text-fg/70 tabular-nums">
                            {netVarianceQty} {netVarianceQty === 1 ? 'item' : 'items'}
                          </p>
                        </div>
                        <div className="border-l border-white/10 pl-6">
                          <p className="text-[10px] text-fg/70 uppercase font-bold tracking-widest mb-1">Total Financial Impact</p>
                          <p className={`text-sm font-black ${netImpact < 0 ? 'text-danger' : netImpact > 0 ? 'text-success' : 'text-fg/75'}`}>
                            {netImpact < 0 ? `-₱${Math.abs(netImpact).toFixed(2)}` : `₱${netImpact.toFixed(2)}`}
                          </p>
                        </div>
                      </div>
                      
                      <button 
                        disabled={!isComplete}
                        onClick={async () => {
                          const missingReasons = itemsWithVariance.filter(i => !varianceReasons[i._id]);
                          if (missingReasons.length > 0) return ui.alert("Please assign a reason for all items with variances before submitting.");
                          const ok = await ui.confirm({
                            title: 'Lock end of day?',
                            message: `Items with variance: ${itemsWithVariance.length}\nTotal financial impact: ${netImpact < 0 ? '-' : ''}₱${Math.abs(netImpact).toFixed(2)}`,
                            detail: 'This will update your permanent system stock to match your physical counts.',
                            confirmLabel: 'Lock EOD',
                            tone: 'danger',
                          });
                          if (ok) submitPhysicalCounts();
                        }}
                        className={`px-8 py-3 rounded font-black uppercase tracking-wider text-xs shadow-lg transition
                          ${!isComplete ? 'bg-white/10 text-fg/70 cursor-not-allowed' : 'bg-red-600 text-white hover:bg-red-500 shadow-red-500/20'}`}
                      >
                        {isComplete ? 'Submit & Lock EOD' : 'Incomplete Audit'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
          {invSubTab === 'live' && (<>
          {/* ALERTS ROW - full width, only shown when items exist */}
          {(() => {
            const lowItems = inventory.filter(i => { const t = i.effectiveThreshold != null ? i.effectiveThreshold : (i.lowStockThreshold || 0); return t > 0 && i.stockQty <= t; });
            const today = new Date(); today.setHours(0,0,0,0);
            // One row per EXPIRING BATCH, not per item - an item can hold several
            // lots at once (e.g. Gunpowder Green Tea: 6 pcs expiring in 5 days,
            // 11 pcs from a fresher lot not due for weeks). Rolling those up to
            // the item's total stockQty against just its soonest expiryDate used
            // to show "17 pcs · in 5d", implying the WHOLE 17 was about to turn -
            // only 6 actually are.
            const watch = inventory.flatMap(i => {
              const liveBatches = (i.expiryBatches || []).filter(b => (b.qty || 0) > 0 && b.expiryDate);
              if (liveBatches.length > 0) {
                return liveBatches.map(b => ({ ...i, stockQty: b.qty, expiryDate: b.expiryDate, _days: Math.ceil((new Date(b.expiryDate) - today) / 86400000) }));
              }
              // Legacy / non-batched item: fall back to its own single expiryDate + total stockQty.
              if (i.expiryDate && i.stockQty > 0) {
                return [{ ...i, _days: Math.ceil((new Date(i.expiryDate) - today) / 86400000) }];
              }
              return [];
            }).filter(i => i._days <= 30).sort((a, b) => a._days - b._days);
            if (lowItems.length === 0 && watch.length === 0) return null;
            return (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
                {lowItems.length > 0 && (
                  <div className="bg-red-900/5 border border-red-500/30 rounded-xl p-4">
                    <h4 className="text-danger font-black uppercase tracking-wider text-xs mb-2 flex items-center gap-2"><AlertTriangle size={14} /> Low Stock Alerts</h4>
                    <div className="space-y-1">
                      <PagedList items={lowItems} size={10} label="items" render={i => {
                        const d = itemDisplay(i);
                        const eff = i.effectiveThreshold != null ? i.effectiveThreshold : (i.lowStockThreshold || 0);
                        // Same pack-count basis as the qty beside it (packBase, not the
                        // raw unit mult) - pcs are indivisible, so round a fractional
                        // auto-threshold UP instead of printing e.g. "min: 11.867".
                        const rawMin = eff / (d.packBase || 1);
                        const minDisp = d.isPacked ? Math.ceil(rawMin).toLocaleString() : rawMin.toLocaleString(undefined, { maximumFractionDigits: 3 });
                        return (
                          <div key={i._id} className="flex justify-between text-xs">
                            <span className="text-danger font-bold">{i.itemName}</span>
                            <span className="text-danger font-mono tabular-nums">{d.packQty.toLocaleString(undefined, { maximumFractionDigits: 3 })} {d.isPacked ? PACK_UNIT : d.unit} (min: {minDisp})</span>
                          </div>
                        );
                      }} />
                    </div>
                  </div>
                )}
                {watch.length > 0 && (
                  <div className="bg-orange-900/5 border border-orange-500/30 rounded-xl p-4 space-y-2">
                    <h4 className="text-caution font-black uppercase tracking-wider text-xs flex items-center gap-2">
                      <Clock size={14} /> Expiry Watch
                      <span className="ml-auto text-[10px] bg-orange-500 text-white px-2 py-1 rounded">{watch.length}</span>
                    </h4>
                    {watch.filter(i => i._days < 0).length > 0 && <p className="text-[10px] text-danger font-black uppercase tracking-wider">{watch.filter(i => i._days < 0).length} Expired - log spoilage</p>}
                    <div className="space-y-1">
                      <PagedList items={watch} size={10} label="items" render={(i, wi) => {
                        const txt = i._days < 0 ? `${Math.abs(i._days)}d ago` : i._days === 0 ? 'today' : `in ${i._days}d`;
                        const color = i._days < 0 ? 'text-danger' : i._days <= (i.expiryWarnDays || 7) ? 'text-warning' : 'text-caution';
                        const d = itemDisplay(i);
                        return (
                          <div key={`${i._id}-${i.expiryDate}-${wi}`} className="flex justify-between text-xs items-center">
                            <span className={`font-bold ${color}`}>{i.itemName}</span>
                            <span className={`tabular-nums ${color}`}>{d.packQty.toLocaleString(undefined, { maximumFractionDigits: 3 })} {d.isPacked ? PACK_UNIT : d.unit} · <span className="font-black">{txt}</span></span>
                          </div>
                        );
                      }} />
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {/* RECEIVE INVENTORY - full width, bento grid inside */}
          {can('inventory.manage') && (
          <div className="bg-surface border border-white/10 rounded-2xl overflow-hidden">

            {/* Header */}
            <div className="border-b border-white/8 px-4 py-3 flex items-center gap-2">
              <Package size={14} className="text-brand-text flex-shrink-0" />
              <h3 className="font-black text-fg tracking-widest text-xs uppercase">Receive Inventory</h3>
              {invDraft && <span className="ml-auto"><DraftNote draft={invDraft} /></span>}
            </div>

            <div className="p-3">
              {/* ── BENTO GRID ── */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-2 mb-2">

                {/* ══ TILE 1 · ITEM ══ */}
                <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-3 space-y-2">
                  <div className="flex items-center gap-2">
                    <div className="w-[3px] h-4 rounded-full bg-accent" />
                    <span className="text-[10px] font-black uppercase tracking-widest text-fg/70">Item</span>
                  </div>

                  <div>
                    <label className="text-[10px] text-fg/70 font-bold uppercase tracking-wider block mb-1">Item Name *</label>
                    <input
                      type="text"
                      list="inventory-names"
                      placeholder="e.g., Condensed Milk"
                      value={invForm.itemName}
                      onChange={e => {
                        const typed = e.target.value.toUpperCase();
                        const match = inventory.find(i => String(i.itemName || '').toLowerCase() === typed.toLowerCase());
                        setInvForm({...invForm, itemName: typed, unit: match ? match.unit : invForm.unit});
                      }}
                      className="w-full bg-page-bg border border-white/10 rounded-lg px-3 py-3 text-fg text-sm uppercase outline-none focus:border-accent/50 focus:ring-1 focus:ring-accent/15 transition placeholder:text-fg/65"
                    />
                    <datalist id="inventory-names">
                      {inventory.map(inv => <option key={inv._id} value={inv.itemName} />)}
                    </datalist>
                    {inventory.some(i => String(i.itemName || '').toLowerCase() === String(invForm.itemName || '').toLowerCase().trim()) && (
                      <div className="mt-2 flex items-center gap-2 bg-accent/10 border border-accent/20 rounded-md px-2 py-1">
                        <div className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse flex-shrink-0" />
                        <p className="text-[10px] text-brand-text font-black uppercase tracking-wide">Restock - existing item</p>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-5 gap-2">
                    <div className="col-span-2">
                      <label className="text-[10px] text-fg/70 font-bold uppercase tracking-wider block mb-1">Qty</label>
                      <input type="number" placeholder="0" value={invForm.packQty} onChange={e => setInvForm({...invForm, packQty: e.target.value})} className="w-full bg-page-bg border border-white/10 rounded-lg px-3 py-3 text-fg text-sm outline-none focus:border-accent/50 focus:ring-1 focus:ring-accent/15 transition placeholder:text-fg/65" />
                    </div>
                    <div className="col-span-3">
                      <label className="text-[10px] text-fg/70 font-bold uppercase tracking-wider block mb-1">Unit</label>
                      <select value={invForm.unit} onChange={e => setInvForm({...invForm, unit: e.target.value})} className="w-full bg-page-bg border border-white/10 rounded-lg px-3 py-3 text-fg text-sm outline-none focus:border-accent/50 transition">
                        <option value="" disabled>Select…</option>
                        <option value="L">Liters (L)</option>
                        <option value="kg">Kilograms (kg)</option>
                        <option value="pcs">Pieces (pcs)</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="text-[10px] text-fg/70 font-bold uppercase tracking-wider block mb-1">
                      Per-Pack Size <span className="text-fg/65 normal-case font-normal">· {invForm.unit || 'unit'}/pack</span>
                    </label>
                    <input type="number" placeholder="e.g., 1" value={invForm.unitPerPack} onChange={e => setInvForm({...invForm, unitPerPack: e.target.value})} className="w-full bg-page-bg border border-white/10 rounded-lg px-3 py-3 text-fg text-sm outline-none focus:border-accent/50 focus:ring-1 focus:ring-accent/15 transition placeholder:text-fg/65" />
                    <p className="text-[10px] text-fg/65 mt-1">{BUSINESS_TYPE === 'log' ? 'Appended to item name, e.g. "Milk 1L".' : 'How much one pack holds in the selected unit.'}</p>
                  </div>
                </div>

                {/* ══ TILE 2 · PRICING ══ */}
                <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-3 space-y-2">
                  <div className="flex items-center gap-2">
                    <div className="w-[3px] h-4 rounded-full bg-yellow-400/70" />
                    <span className="text-[10px] font-black uppercase tracking-widest text-fg/70">Pricing</span>
                  </div>
                  {(() => {
                    const totalPurchaseCost = (parseFloat(invForm.packQty) || 0) * (parseFloat(invForm.costPerPack) || 0);
                    const isOverBudget = cashOnHand < totalPurchaseCost;
                    return (
                      <>
                        <div>
                          <div className="flex justify-between items-center mb-1">
                            <label className={`text-[10px] font-bold uppercase tracking-wider transition-colors ${isOverBudget ? 'text-danger' : 'text-fg/70'}`}>Price / Pack (₱)</label>
                            <span className={`text-[10px] font-bold px-2 py-1 rounded-full tabular-nums ${isOverBudget ? 'bg-red-500/15 text-danger animate-pulse' : 'bg-green-500/10 text-success'}`}>
                              Cash ₱{cashOnHand.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </span>
                          </div>
                          <input
                            type="number"
                            placeholder="e.g., 45.00"
                            value={invForm.costPerPack}
                            onChange={e => setInvForm({...invForm, costPerPack: e.target.value})}
                            className={`w-full bg-page-bg border rounded-lg px-3 py-3 text-sm outline-none transition-all ${isOverBudget ? 'border-red-500/50 text-danger focus:border-red-400 shadow-[0_0_10px_rgba(239,68,68,0.12)]' : 'border-white/10 text-fg focus:border-accent/50 focus:ring-1 focus:ring-accent/15'}`}
                          />
                          {(() => {
                            const existingItem = inventory.find(i => String(i.itemName || '').toLowerCase() === String(invForm.itemName || '').toLowerCase().trim());
                            if (!existingItem || !invForm.costPerPack) return null;
                            const pack = packInfo(existingItem);
                            const packBase = pack.packBase || 1;
                            const oldCostPerPack = (existingItem.unitCost || 0) * packBase;
                            const newCostPerPack = parseFloat(invForm.costPerPack);
                            if (!oldCostPerPack && !newCostPerPack) return null;
                            const isUp = newCostPerPack > oldCostPerPack;
                            const isSame = Math.abs(newCostPerPack - oldCostPerPack) < 0.005;
                            const addedStockBase = (parseFloat(invForm.packQty) || 0) * packBase;
                            const addedCost = (parseFloat(invForm.packQty) || 0) * newCostPerPack;
                            const wacBase = (existingItem.stockQty + addedStockBase) > 0 ? (existingItem.stockQty * existingItem.unitCost + addedCost) / (existingItem.stockQty + addedStockBase) : 0;
                            const wacPerPack = wacBase * packBase;
                            return (
                              <div className={`mt-2 rounded-lg px-3 py-2 text-[10px] font-bold flex flex-col gap-1 ${isSame ? 'bg-white/5 border border-white/8' : isUp ? 'bg-red-500/8 border border-red-500/15' : 'bg-green-500/8 border border-green-500/15'}`}>
                                <div className="flex justify-between text-fg/75"><span>Prev cost/pack</span><span className="font-mono">₱{oldCostPerPack.toFixed(2)}</span></div>
                                {!isSame && <div className="flex justify-between"><span className={isUp ? 'text-danger' : 'text-success'}>{isUp ? '▲ Up' : '▼ Down'}</span><span className={`font-mono ${isUp ? 'text-danger' : 'text-success'}`}>{isUp ? '+' : ''}{(newCostPerPack - oldCostPerPack).toFixed(2)}</span></div>}
                                {invForm.packQty && <div className="flex justify-between border-t border-white/8 pt-1 mt-1 text-brand-text"><span>New WAC/pack</span><span className="font-mono">₱{wacPerPack.toFixed(2)}</span></div>}
                              </div>
                            );
                          })()}
                        </div>
                        {(invForm.packQty && invForm.unitPerPack && invForm.costPerPack && invForm.unit) && (
                          <div className="bg-accent/8 border border-accent/15 rounded-lg px-4 py-3 space-y-2">
                            <p className="text-[10px] font-black uppercase tracking-widest text-brand-text mb-2">Summary</p>
                            <div className="flex justify-between text-[11px]"><span className="text-fg/75">Stock added</span><span className="font-bold text-fg tabular-nums">{(invForm.packQty * invForm.unitPerPack).toLocaleString()} {invForm.unit}</span></div>
                            <div className="flex justify-between text-[11px]"><span className="text-fg/75">Cost per {invForm.unit}</span><span className="font-bold text-fg tabular-nums">₱{(invForm.costPerPack / invForm.unitPerPack).toFixed(4)}</span></div>
                            <div className="flex justify-between text-[13px] font-black border-t border-accent/15 pt-2 mt-1">
                              <span className="text-fg/65">Total cost</span>
                              <span className={`tabular-nums ${cashOnHand < (invForm.packQty * invForm.costPerPack) ? 'text-danger' : 'text-brand-text'}`}>₱{(invForm.packQty * invForm.costPerPack).toFixed(2)}</span>
                            </div>
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>

                {/* ══ TILE 3 · STORAGE & EXPIRY ══ */}
                <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-3 space-y-2">
                  <div className="flex items-center gap-2">
                    <div className="w-[3px] h-4 rounded-full bg-blue-400/70" />
                    <span className="text-[10px] font-black uppercase tracking-widest text-fg/70">Storage & Expiry</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[10px] text-fg/70 font-bold uppercase tracking-wider block mb-1">Location</label>
                      <select value={invForm.stockLocation || ''} onChange={e => setInvForm({ ...invForm, stockLocation: e.target.value })} className="w-full bg-page-bg border border-white/10 rounded-lg px-3 py-3 text-fg text-sm outline-none focus:border-accent/50 transition">
                        <option value="">None</option>
                        {(stockLocations || []).filter(l => l.isActive !== false).map(l => <option key={l._id} value={l.name}>{l.name}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="text-[10px] text-fg/70 font-bold uppercase tracking-wider block mb-1">Category</label>
                      <select value={invForm.stockCategory || ''} onChange={e => setInvForm({ ...invForm, stockCategory: e.target.value })} className="w-full bg-page-bg border border-white/10 rounded-lg px-3 py-3 text-fg text-sm outline-none focus:border-accent/50 transition">
                        <option value="">None</option>
                        {(stockCategories || []).filter(c => c.isActive !== false).map(c => <option key={c._id} value={c.name}>{c.name}{c.prefix ? ` (${c.prefix})` : ''}</option>)}
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[10px] text-fg/70 font-bold uppercase tracking-wider block mb-1">Low Stock Alert <span className="text-fg/65 font-normal normal-case">({invForm.unit || 'unit'})</span></label>
                      <input type="number" min="0" placeholder="0 = off" value={invForm.lowStockThreshold || ''} onChange={e => setInvForm({...invForm, lowStockThreshold: e.target.value})} className="w-full bg-page-bg border border-white/10 rounded-lg px-3 py-3 text-fg text-sm outline-none focus:border-accent/50 focus:ring-1 focus:ring-accent/15 transition placeholder:text-fg/65" />
                    </div>
                    <div>
                      <label className="text-[10px] text-fg/70 font-bold uppercase tracking-wider block mb-1">Expiry Date</label>
                      <input type="date" value={invForm.expiryDate || ''} onChange={e => setInvForm({...invForm, expiryDate: e.target.value})} className="w-full bg-page-bg border border-white/10 rounded-lg px-3 py-3 text-fg text-sm outline-none focus:border-accent/50 transition" />
                    </div>
                  </div>
                  {invForm.expiryDate ? (
                    <div>
                      <label className="text-[10px] text-fg/70 font-bold uppercase tracking-wider block mb-1">Warn days before expiry</label>
                      <input type="number" min="1" max="365" value={invForm.expiryWarnDays} onChange={e => setInvForm({...invForm, expiryWarnDays: e.target.value})} className="w-full bg-page-bg border border-white/10 rounded-lg px-3 py-3 text-fg text-sm outline-none focus:border-accent/50 transition" />
                      <p className="text-[10px] text-fg/65 mt-1">FEFO: oldest expiry consumed first.</p>
                    </div>
                  ) : (
                    <div>
                      <label className="text-[10px] text-fg/70 font-bold uppercase tracking-wider block mb-1">Production Date <span className="text-fg/65 font-normal normal-case">(goods with no real expiry, e.g. beans)</span></label>
                      <input type="date" value={invForm.productionDate || ''} onChange={e => setInvForm({...invForm, productionDate: e.target.value})} className="w-full bg-page-bg border border-white/10 rounded-lg px-3 py-3 text-fg text-sm outline-none focus:border-accent/50 transition" />
                      <p className="text-[10px] text-fg/65 mt-1">FPFO: oldest produced consumed first.</p>
                    </div>
                  )}
                </div>

                {/* ══ TILE 4 · PAYMENT ══ */}
                <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-3 space-y-2">
                  <div className="flex items-center gap-2">
                    <div className="w-[3px] h-4 rounded-full bg-green-400/70" />
                    <span className="text-[10px] font-black uppercase tracking-widest text-fg/70">Payment</span>
                  </div>
                  <div>
                    <label className="text-[10px] text-fg/70 font-bold uppercase tracking-wider block mb-1">Paid From / Charge To</label>
                    <select
                      value={invForm.revolvingFundId ? `fund:${invForm.revolvingFundId}` : (invForm.creditAccount || '')}
                      onChange={e => {
                        const v = e.target.value;
                        // A fund is not a COA account - picking one routes the
                        // credit to Petty Cash / Revolving Fund server-side AND
                        // draws down that fund's own balance.
                        if (v.startsWith('fund:')) setInvForm({ ...invForm, revolvingFundId: v.slice(5), creditAccount: '114000', supplierId: '', supplierName: '' });
                        else setInvForm({ ...invForm, revolvingFundId: '', creditAccount: v });
                      }}
                      className="w-full bg-page-bg border border-white/10 rounded-lg px-3 py-3 text-fg text-sm outline-none focus:border-accent/50 transition"
                    >
                      <option value="" disabled>Select payment source</option>
                      {(procurementCreditAccounts || []).map(a => (
                        <option key={a.code} value={a.code}>{a.name} ({a.code}){String(a.code).startsWith('220') ? ' · On Credit' : ''}</option>
                      ))}
                      {(rfFunds || []).filter(f => f.isActive !== false).length > 0 && (
                        <optgroup label="Revolving Funds">
                          {(rfFunds || []).filter(f => f.isActive !== false).map(f => (
                            <option key={f._id} value={`fund:${f._id}`}>{f.name} · ₱{(f.currentBalance || 0).toLocaleString('en-PH', { minimumFractionDigits: 2 })} available</option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                    {systemSettings.vatEnabled === true && (
                      <label className="flex items-start gap-2 cursor-pointer mt-2">
                        <input type="checkbox" checked={invForm.claimInputVat === true}
                          onChange={e => setInvForm({ ...invForm, claimInputVat: e.target.checked })}
                          className="mt-1 accent-brand" />
                        <span>
                          <span className="text-[11px] text-fg font-bold block">Supplier charged VAT (claim input VAT)</span>
                          <span className="text-[10px] text-fg/65 leading-snug block">Splits the VAT out of this amount into Input VAT (Creditable). Tick only for a VAT-registered supplier with an official receipt. The stock is then costed net of VAT.</span>
                        </span>
                      </label>
                    )}
                    {/* On credit, the liability needs a name against it or
                        "how much do we owe X" can't be answered later. */}
                    {String(invForm.creditAccount || '').startsWith('220') && !invForm.revolvingFundId && (
                      <>
                        <p className="text-[10px] text-warning mt-2 bg-yellow-500/8 border border-yellow-500/15 rounded-md px-2 py-1">
                          Goods on credit - settle later via AP payment.
                        </p>
                        <select
                          value={invForm.supplierId || ''}
                          onChange={e => {
                            const sup = (suppliers || []).find(x => String(x._id) === e.target.value);
                            setInvForm({ ...invForm, supplierId: e.target.value, supplierName: sup?.name || '' });
                          }}
                          className="w-full bg-page-bg border border-white/10 rounded-lg px-3 py-3 text-fg text-sm outline-none focus:border-accent/50 transition mt-2"
                        >
                          <option value="">Supplier (optional)</option>
                          {(suppliers || []).map(sup => (
                            <option key={sup._id} value={sup._id}>{sup.name}</option>
                          ))}
                        </select>
                      </>
                    )}
                    {invForm.revolvingFundId && (() => {
                      const f = (rfFunds || []).find(x => String(x._id) === String(invForm.revolvingFundId));
                      const cost = (parseFloat(invForm.packQty) || 0) * (parseFloat(invForm.costPerPack) || 0);
                      const short = f && cost > (f.currentBalance || 0);
                      return (
                        <p className={`text-[10px] mt-2 rounded-md px-2 py-1 border ${short ? 'text-danger bg-red-500/8 border-red-500/20' : 'text-fg/75 bg-white/[0.03] border-white/10'}`}>
                          {short
                            ? `Cost ₱${cost.toFixed(2)} exceeds the ₱${(f.currentBalance || 0).toFixed(2)} left in ${f.name}.`
                            : `Draws ₱${cost.toFixed(2)} from ${f?.name || 'the fund'} - its balance and its own transaction log both move.`}
                        </p>
                      );
                    })()}
                  </div>
                </div>

              </div>{/* end bento grid */}

              {/* ══ SUBMIT ══ */}
              {(() => {
                const isApAccount = String(invForm.creditAccount || '').startsWith('220');
                const totalCost = (parseFloat(invForm.packQty) || 0) * (parseFloat(invForm.costPerPack) || 0);
                // A fund-funded receipt is checked against the FUND's balance,
                // not Cash on Hand - they are different pots of money.
                const fund = invForm.revolvingFundId ? (rfFunds || []).find(x => String(x._id) === String(invForm.revolvingFundId)) : null;
                const blocked = fund
                  ? totalCost > (fund.currentBalance || 0)
                  : (!isApAccount && cashOnHand < totalCost);
                return (
                  <button
                    onClick={addInventory}
                    disabled={blocked || !!busyForms?.inventory}
                    className={`w-full disabled:opacity-60 font-black py-4 rounded-xl transition-all text-sm tracking-widest uppercase ${blocked ? 'bg-white/5 text-fg/65 cursor-not-allowed border border-white/8' : 'bg-accent text-on-brand hover:brightness-110 active:scale-[0.99] shadow-xl shadow-accent/25'}`}
                  >
                    {blocked ? 'Insufficient Funds' : 'Add to Stock'}
                  </button>
                );
              })()}
            </div>
          </div>
          )}
          </>)}
        </div>
  );
}
