import { inventorySoldTable } from '../../shared/inventorySoldTable.js';
import { inventorySoldSection, inventoryTransferredSection, rangeReport, rollforwardSections } from '../../shared/rangeReport.js';
import { loadXlsx } from '../../shared/xlsx';
import { dateStr } from '../../shared/businessDay.js';
import { formatDate, formatDateTime } from '../../shared/dates.js';
import { } from 'lucide-react';
import { } from '../../shared/receiptTemplate';
import * as ui from '../../shared/ui';
import { todayStr } from '../../shared/businessDay.js';
import { tallyMovements, movementLines } from '../../shared/inventoryMovement.js';
import { BUSINESS_TYPE, DEFAULT_DEPARTMENT, DELIVERY_METHODS } from '../../shared/businessType.js';

// The PDF exports: the shared page furniture (logo, money format) and the reports printed with it.
// Moved out of AdminDashboard.jsx as it was. The dashboard calls this once per
// render and hands in what these functions read, so each one still sees
// that render's values exactly as it did inline.
export default function makePdfExports(deps) {
  const {
    systemSettings, inventory, apiFetch, loadPdfLibs, BIZ_NAME, itemDisplay, effectiveDisplay, journalEntries,
    archivedOrders, activeAdmin, archiveTotal, archiveSearch, archiveDateRange, orders, analyticsData, analyticsDisplay,
    pdfMoney, onceAtATime, catForm, editingCategory, setEditingCategory, setCatForm, fetchData, setFormData,
    formData, editingProduct, resetProductForm, packInfo, products,
  } = deps;

  // ==========================================

  const formatMoney = (val) => `P${(val || 0).toFixed(2)}`;

  // Stamps the business logo in the top-right corner of any jsPDF doc.
  // Converts via canvas so any format (PNG/JPEG/WebP/etc.) renders crisply.
  const addLogoToPDF = async (doc) => {
    // Same priority as the shared receipt/billing-doc letterhead (resolveLetterhead
    // in shared/receiptTemplate.js): a dedicated Print Logo wins when it's toggled
    // on, else fall back to the regular business logo. This function was always
    // using businessLogo unconditionally, so Settings → Printer Settings → Print
    // Logo had zero effect on any of these tabular PDF exports - the print-specific
    // logo the user uploaded (usually plain black line art, made to read on white
    // paper) never showed, only the app's own logo (often styled for a dark UI,
    // so it can render as a barely-visible wash on a white page).
    const logo = (systemSettings.printLogoEnabled && systemSettings.printLogo) ? systemSettings.printLogo : systemSettings.businessLogo;
    if (!logo) return;
    try {
      const img = new Image();
      img.src = logo;
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext('2d').drawImage(img, 0, 0);
      const pngData = canvas.toDataURL('image/png');
      const pw = doc.internal.pageSize.getWidth();
      // Fit the logo INSIDE a 30×18 box, preserving its real aspect ratio -
      // passing mismatched w/h straight to addImage stretches/squishes it to
      // fill that exact box instead.
      const maxW = 30, maxH = 18;
      const ratio = img.naturalWidth / img.naturalHeight;
      let logoW = maxW, logoH = maxW / ratio;
      if (logoH > maxH) { logoH = maxH; logoW = maxH * ratio; }
      doc.addImage(pngData, 'PNG', pw - logoW - 8, 4, logoW, logoH);
    } catch { /* unsupported image - skip */ }
  };

  // 1. Daily Inventory & Movement Report: per item, with purchases and
  // transfers in their own columns, then the day's purchase and transfer lines.
  const soldOpts = () => ({ products, isLog: BUSINESS_TYPE === 'log', itemDisplay, effectiveDisplay });
  const soldQuery = ({ start, end, source, search }) => new URLSearchParams({ start, end, ...(source ? { source } : {}), ...(search ? { q: search } : {}) });
  // A section as an Excel sheet: amounts stay numbers.
  const sectionRows = (s) => [s.columns.map(c => c.label), ...s.rows, ...(s.total ? [[], s.total] : []), ...((s.notes || []).length ? [[], ...s.notes.map(n => [n])] : [])];
  const appendSheet = (XLSX, wb, s) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sectionRows(s)), s.sheet.slice(0, 31));
  // The roll-forward of a range (beginning to ending), or null if it cannot load.
  const loadRollforward = async ({ start, end }) => {
    try { const d = await (await apiFetch(`/api/reports/inventory-rollforward?start=${start}&end=${end}`)).json(); return d.success ? rollforwardSections(d, inventory, soldOpts()) : null; } catch { return null; }
  };
  // A section on its own page, under a coloured band.
  const pdfSectionPage = (doc, autoTable, s, sub) => {
    const show = (v, k) => (v === null || v === undefined || v === '' ? (k === 't' ? '' : '-') : k === 'm' ? pdfMoney(v) : k === 'n' ? Number(v).toLocaleString(undefined, { maximumFractionDigits: 3 }) : String(v));
    doc.addPage();
    doc.setFillColor(30, 64, 120); doc.rect(10, 7, doc.internal.pageSize.getWidth() - 20, 10, 'F');
    doc.setFont(undefined, 'bold'); doc.setFontSize(13); doc.setTextColor(255); doc.text(s.title, 14, 14); doc.setTextColor(0); doc.setFont(undefined, 'normal');
    doc.setFontSize(8); doc.text(sub, 14, 21);
    const cells = (row) => row.map((v, i) => ({ content: show(v, s.columns[i].kind), styles: s.columns[i].kind === 't' ? {} : { halign: 'right' } }));
    autoTable(doc, { startY: 25, theme: 'grid', headStyles: { fillColor: [30, 30, 30], textColor: 255 }, footStyles: { fillColor: [70, 70, 70], textColor: 255, fontStyle: 'bold' }, showFoot: 'lastPage', rowPageBreak: 'avoid', styles: { fontSize: 7, cellPadding: 1.2 },
      head: [s.columns.map(c => ({ content: c.label, styles: c.kind === 't' ? {} : { halign: 'right' } }))], body: s.rows.map(cells),
      ...(s.total ? { foot: [[{ content: String(s.total[0]), colSpan: 2 }, ...cells(s.total).slice(2)]] } : {}) });
    if ((s.notes || []).length) { doc.setFontSize(8); doc.setTextColor(90); doc.text(doc.splitTextToSize(s.notes.join(' '), doc.internal.pageSize.getWidth() - 28), 14, doc.lastAutoTable.finalY + 5); doc.setTextColor(0); }
  };
  // The Inventory Sold sheet, for the Sales page's Excel files. If it cannot be
  // loaded the file says so rather than going without it unnoticed.
  const addInventorySoldSheet = async (XLSX, wb, range) => {
    try {
      const d = await (await apiFetch(`/api/reports/inventory-sold?${soldQuery(range)}`)).json();
      if (!d.success) throw new Error(d.error);
      appendSheet(XLSX, wb, inventorySoldSection(d, inventory, soldOpts()));
      const tr = inventoryTransferredSection(d, inventory, soldOpts());
      if (tr) appendSheet(XLSX, wb, tr);
      const roll = await loadRollforward(range);
      if (roll) { XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Inventory: beginning to ending'], ...roll.summary.slice(1)]), 'Roll-forward'); for (const x of roll.sections) appendSheet(XLSX, wb, x); }
    } catch (err) { XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Inventory Sold could not be loaded', err?.message || 'Network error']]), 'Inventory Sold'); }
  };

  // ── ALL-IN-ONE ── sales, inventory sold, collections, A/R, A/P, expenses and
  // purchases of a range in one file. Every part must load: a report missing a
  // section would read as if there were none.
  const exportRangeReport = async (kind, { start, end }) => {
    try {
      const get = async (what, url) => {
        const res = await apiFetch(url); const d = await res.json().catch(() => ({}));
        if (!res.ok || !d.success) throw Object.assign(new Error(`${what}: ${d.error || `failed (${res.status})`}`), { shown: true });
        return d;
      };
      const range = `start=${start}&end=${end}`;
      const [sales, sold, expenses, money] = await Promise.all([
        get('Sales', `/api/reports/sales-summary?${range}`), get('Inventory sold', `/api/reports/inventory-sold?${range}`),
        get('Expenses', `/api/expenses?${range}&limit=5000`), get('A/R, A/P and purchases', `/api/reports/range-money?${range}`),
      ]);
      const rollforward = await get('Inventory roll-forward', `/api/reports/inventory-rollforward?${range}`);
      const byId = new Map(inventory.map(i => [String(i._id), i]));
      const unitOf = (p) => { const i = byId.get(p.invId); return !i ? { mult: 1, unit: p.unit } : BUSINESS_TYPE === 'log' ? { mult: itemDisplay(i).packBase || 1, unit: 'pcs' } : effectiveDisplay(i); };
      const r = rangeReport({ sales, sold, expenses, money, inventory, date: kind === 'excel' ? (d) => dateStr(new Date(d)) : formatDate, unitOf, soldOpts: soldOpts(), rollforward });
      const name = `Gross-Sales-Profit-Summary_${start}_to_${end}`;
      if (kind === 'excel') {
        const XLSX = await loadXlsx(); const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[`${BIZ_NAME} - Gross Sales Profit Summary`], [`${start} to ${end}`], [], ...r.summary.map(([l, v]) => (v === null ? [l.toUpperCase()] : [l, v])), [], ...r.notes.map(n => [n])]), 'Summary');
        for (const s of r.sections) appendSheet(XLSX, wb, s);
        XLSX.writeFile(wb, `${name}.xlsx`);
        return;
      }
      const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF('landscape');
      await addLogoToPDF(doc);
      const headStyles = { fillColor: [30, 30, 30], textColor: 255 }; const footStyles = { fillColor: [70, 70, 70], textColor: 255, fontStyle: 'bold' };
      const width = doc.internal.pageSize.getWidth() - 28; const height = doc.internal.pageSize.getHeight();
      doc.setFontSize(16); doc.text(`${BIZ_NAME} - Gross Sales Profit Summary`, 14, 14);
      doc.setFontSize(9); doc.text(`${start} to ${end}`, 14, 20);
      autoTable(doc, {
        startY: 25, theme: 'plain', tableWidth: 150, styles: { fontSize: 9, cellPadding: 1 }, columnStyles: { 1: { halign: 'right' } },
        body: r.summary.map(([l, v]) => (v === null ? [{ content: l.toUpperCase(), colSpan: 2, styles: { fontStyle: 'bold', fillColor: [30, 64, 120], textColor: 255, fontSize: 10 } }] : [l, pdfMoney(v)])),
      });
      const note = (lines) => {
        for (const line of lines.flatMap(n => doc.splitTextToSize(n, width))) {
          let y = (doc.lastNoteY || doc.lastAutoTable.finalY) + 5;
          if (y > height - 12) { doc.addPage(); y = 16; }
          doc.setFontSize(8); doc.setTextColor(90); doc.text(line, 14, y); doc.setTextColor(0);
          doc.lastNoteY = y;
        }
      };
      note(r.notes);
      const show = (v, k) => (v === null || v === undefined || v === '' ? (k === 't' ? '' : '-') : k === 'm' ? pdfMoney(v) : k === 'n' ? Number(v).toLocaleString(undefined, { maximumFractionDigits: 3 }) : String(v));
      for (const s of r.sections) {
        doc.addPage(); doc.lastNoteY = 0;
        doc.setFillColor(30, 64, 120); doc.rect(10, 7, doc.internal.pageSize.getWidth() - 20, 10, 'F');
        doc.setFont(undefined, 'bold'); doc.setFontSize(13); doc.setTextColor(255); doc.text(s.title, 14, 14); doc.setTextColor(0); doc.setFont(undefined, 'normal');
        doc.setFontSize(8); doc.text(`${start} to ${end}`, 14, 21);
        const cells = (row) => row.map((v, i) => ({ content: show(v, s.columns[i].kind), styles: s.columns[i].kind === 't' ? {} : { halign: 'right' } }));
        // A total spans its leading blank columns, so its label is never squeezed.
        const foot = s.total && cells(s.total);
        if (foot) { let span = 1; while (span < foot.length && s.columns[span].kind === 't' && !s.total[span]) span++; foot.splice(0, span, { content: String(s.total[0]), colSpan: span }); }
        autoTable(doc, {
          startY: 25, theme: 'grid', headStyles, footStyles, showFoot: 'lastPage', rowPageBreak: 'avoid', styles: { fontSize: 7, cellPadding: 1.2, valign: 'middle' },
          head: [s.columns.map(c => ({ content: c.label, styles: c.kind === 't' ? {} : { halign: 'right' } }))],
          body: s.rows.length ? s.rows.map(cells) : [[{ content: 'None in this range.', colSpan: s.columns.length, styles: { halign: 'center' } }]],
          ...(foot && s.rows.length ? { foot: [foot] } : {}),
          columnStyles: Object.fromEntries(s.columns.map((c, i) => [i, c.kind === 'm' ? { cellWidth: 22 } : c.kind === 'n' ? { cellWidth: 18 } : {}])),
        });
        note(s.notes || []);
      }
      doc.save(`${name}.pdf`);
    } catch (err) { console.error('exportRangeReport', err); ui.alert(err?.shown ? `The report was not made. ${err.message}` : 'Could not make the report.'); }
  };

  // Inventory sold: the stock behind the sales of a range, its cost and SRP - the
  // Inventory tab's report, for what was sold instead of what is on hand.
  const exportInventorySoldPDF = async ({ start, end, source = '', search = '' }) => {
    try {
      const qs = soldQuery({ start, end, source, search });
      const d = await (await apiFetch(`/api/reports/inventory-sold?${qs}`)).json();
      if (!d.success) return ui.alert(d.error || 'Could not load the report.');
      if (!d.rows.length && !d.unmatched.length && !d.transfers?.rows?.length) return ui.alert(search ? `No sales match "${search}" in this range.` : 'Nothing was sold in this range.');
      const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF('landscape');
      await addLogoToPDF(doc);
      doc.setFontSize(16); doc.text(`${BIZ_NAME} - Inventory Sold`, 14, 14);
      doc.setFontSize(9);
      doc.text(`${start} to ${end}${source ? `  ·  ${source === 'backdated' ? 'Backdated sales only' : 'Live sales only'}` : ''}${search ? `  ·  Search: ${search}` : ''}`, 14, 20);
      const t = inventorySoldTable(d.rows, inventory, { products, isLog: BUSINESS_TYPE === 'log', itemDisplay, effectiveDisplay, money: pdfMoney });
      const headStyles = { fillColor: [30, 30, 30], textColor: 255 };
      const right = Object.fromEntries([3, 4, 5, 6, 7, 8, 9].map(i => [i, { halign: 'right', cellWidth: i < 5 ? 22 : 25 }]));
      autoTable(doc, {
        startY: 24, head: t.head, body: t.body, theme: 'grid', headStyles, styles: { fontSize: 7.5, cellPadding: 1.4 }, rowPageBreak: 'avoid',
        columnStyles: { 0: { cellWidth: 22 }, 2: { cellWidth: 14 }, ...right },
        foot: [[{ content: `TOTAL (${t.body.length} items)`, colSpan: 7 }, ...[t.cost, t.srp, t.margin].map(v => ({ content: pdfMoney(v), styles: { halign: 'right' } }))]],
        footStyles: { fillColor: [70, 70, 70], textColor: 255, fontStyle: 'bold' }, showFoot: 'lastPage',
        didParseCell: (c) => { if (c.section === 'head' && c.column.index >= 3) c.cell.styles.halign = 'right'; },
      });
      const below = (need) => { let y = doc.lastAutoTable.finalY + 6; if (y > doc.internal.pageSize.getHeight() - need) { doc.addPage(); y = 20; } return y; };
      autoTable(doc, {
        startY: below(50), theme: 'grid', tableWidth: 110, margin: { left: doc.internal.pageSize.getWidth() - 124 }, headStyles, styles: { fontSize: 9 },
        head: [['Inventory sold', 'Amount']],
        body: [['Cost Total', pdfMoney(t.cost)], ['SRP Total', pdfMoney(t.srp)], ['Margin (SRP - Cost)', pdfMoney(t.margin)],
          ...(t.noSrpCost > 0.004 ? [['Cost of items with no SRP (not in the margin)', pdfMoney(t.noSrpCost)]] : [])],
        columnStyles: { 1: { halign: 'right', fontStyle: 'bold' } },
      });
      const notes = ['Net of refunds. SRP is today\'s price, before any client price or discount - what was charged is on the Sales Summary.',
        ...(t.estimated ? ['* Some of these sales took no stock (backdated): worked out from the product, at what the item costs now.'] : [])];
      doc.setFontSize(8); doc.setTextColor(90); doc.text(notes, 14, below(24)); doc.setTextColor(0);
      if (d.unmatched.length) {
        const y = below(50) + 12;
        doc.setFontSize(11); doc.text('Sold with no stock item behind it (not counted above)', 14, y);
        autoTable(doc, { startY: y + 3, theme: 'grid', headStyles, styles: { fontSize: 7.5 }, tableWidth: 150,
          head: [['Product', 'Qty', 'Amount']], body: d.unmatched.map(u => [u.name, u.qty.toLocaleString(), pdfMoney(u.amount)]), columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' } } });
      }
      // Stock sent to branches on Stock Transfer sales: apart, never in what was sold.
      if (d.transfers?.rows?.length) {
        const x = inventorySoldTable(d.transfers.rows, inventory, { products, isLog: BUSINESS_TYPE === 'log', itemDisplay, effectiveDisplay, money: pdfMoney });
        doc.addPage();
        doc.setFontSize(13); doc.text('Stock transferred out (not sold)', 14, 16);
        doc.setFontSize(8.5); doc.setTextColor(90);
        doc.text(`${d.transfers.orders} transfer order(s) paid by Stock Transfer. Owed back at cost by the branch (Due from Affiliates); not in the inventory sold above.`, 14, 21); doc.setTextColor(0);
        const right2 = Object.fromEntries([3, 4, 5, 6, 7, 8, 9].map(i => [i, { halign: 'right', cellWidth: i < 5 ? 22 : 25 }]));
        autoTable(doc, {
          startY: 25, head: [x.head[0].map((h, i) => (i === 3 ? 'Transferred' : h))], body: x.body, theme: 'grid', headStyles: { fillColor: [40, 70, 110], textColor: 255 }, styles: { fontSize: 7.5, cellPadding: 1.4 }, rowPageBreak: 'avoid',
          columnStyles: { 0: { cellWidth: 22 }, 2: { cellWidth: 14 }, ...right2 },
          foot: [[{ content: `TOTAL TRANSFERRED (${x.body.length} items)`, colSpan: 7 }, ...[x.cost, x.srp, x.margin].map(v => ({ content: pdfMoney(v), styles: { halign: 'right' } }))]],
          footStyles: { fillColor: [70, 70, 70], textColor: 255, fontStyle: 'bold' }, showFoot: 'lastPage',
          didParseCell: (c) => { if (c.section === 'head' && c.column.index >= 3) c.cell.styles.halign = 'right'; },
        });
      }
      const roll = await loadRollforward({ start, end });
      if (roll) {
        doc.addPage(); doc.setFillColor(30, 64, 120); doc.rect(10, 7, doc.internal.pageSize.getWidth() - 20, 10, 'F');
        doc.setFont(undefined, 'bold'); doc.setFontSize(13); doc.setTextColor(255); doc.text('Inventory: beginning to ending', 14, 14); doc.setTextColor(0); doc.setFont(undefined, 'normal');
        autoTable(doc, { startY: 22, theme: 'grid', tableWidth: 150, styles: { fontSize: 9 }, columnStyles: { 1: { halign: 'right' } }, body: roll.summary.slice(1).map(([l, v]) => [l, pdfMoney(v)]) });
        for (const x of roll.sections) pdfSectionPage(doc, autoTable, x, `${start} to ${end}`);
      }
      doc.save(`Inventory-Sold_${start}_to_${end}${search ? `_${search.replace(/[^A-Za-z0-9-]+/g, '-')}` : ''}.pdf`);
    } catch (err) { console.error('exportInventorySoldPDF', err); ui.alert('Could not make the report.'); }
  };

  const exportInventoryToPDF = async () => {
    if (inventory.length === 0) return ui.alert("No inventory to export.");
    try {
      // Ask for the day this report covers, not the whole trading history.
      // The filter below used to run in the browser over every stock movement
      // ever recorded, which grows without bound.
      const dayKey = todayStr();
      const res = await apiFetch(`/api/inventory/history?start=${dayKey}&end=${dayKey}`);
      const data = await res.json();
      const allHistory = data.success ? data.history : [];
      if (data.truncated) {
        ui.alert(`Showing the most recent ${data.limit} movements for today - there were more than that, so the report is clipped.`);
      }
      const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF('landscape');
      await addLogoToPDF(doc);
      doc.setFontSize(18); doc.text(`${BIZ_NAME} - Daily Inventory & Movement Report`, 14, 15);
      const printedDate = formatDate(new Date());
      doc.setFontSize(10); doc.text(`Date: ${printedDate} | Generated: ${formatDateTime(new Date())}`, 14, 22);
      
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      const todayHistory = allHistory.filter(h => new Date(h.date) >= startOfDay);
      
      // Show quantities in the item's DISPLAY unit (e.g. 1 L, not 1000 ml). LOG counts
      // in packages (pcs); FB in kg/L/pcs - same conversion the inventory table uses.
      const unitOf = (item) => (BUSINESS_TYPE === 'log'
        ? { mult: itemDisplay(item).packBase || 1, unit: 'pcs' }
        : effectiveDisplay(item));
      const qtyText = (n, eff) => (n / eff.mult).toLocaleString(undefined, { maximumFractionDigits: 3 });
      const signed = (n, eff) => (n > 0 ? '+' : '') + qtyText(n, eff);
      const byId = new Map(inventory.map(i => [String(i._id), i]));

      // Money columns, per the unit shown: cost (unitCost is per BASE unit) and
      // SRP (stored per DISPLAY unit). Totals are on the ending balance.
      const money2 = (n) => (Number(n) || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      // In log the stock item IS the catalog product: its price and cost are
      // the catalog's (Product basePrice / cost override), per what one
      // catalog unit takes from stock.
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
      let costSum = 0, srpSum = 0;
      const stockBody = inventory.map(item => {
        const t = tallyMovements(todayHistory.filter(h => String(h.inventoryId) === String(item._id)), item.stockQty);
        const eff = unitOf(item);
        const cat = catalogOf.get(String(item._id));
        const costPerBase = cat && Number(cat.p.costOverride) > 0 ? Number(cat.p.costOverride) / (itemDisplay(item).packBase || 1) : (Number(item.unitCost) || 0);
        const srpPerBase = cat && Number(cat.p.basePrice) > 0
          ? Number(cat.p.basePrice) / (itemDisplay(item).packBase || 1)
          : (Number(item.srp) || 0) / (BUSINESS_TYPE === 'log' ? (itemDisplay(item).packBase || 1) : (effectiveDisplay(item).mult || 1)); // log: SRP is per pc (one pack)
        const unitCost = costPerBase * (eff.mult || 1);
        const srp = srpPerBase * (eff.mult || 1);
        const costTotal = costPerBase * (Number(t.ending) || 0);
        const srpTotal = srpPerBase * (Number(t.ending) || 0);
        costSum += costTotal; srpSum += srpTotal;
        return [
          item.itemName, eff.unit, qtyText(t.beginning, eff), qtyText(t.purchases, eff),
          qtyText(t.transfersIn, eff), qtyText(t.transfersOut, eff), qtyText(t.sales, eff),
          signed(t.other, eff), qtyText(t.ending, eff),
          money2(unitCost), srp ? money2(srp) : '-', money2(costTotal), srp ? money2(srpTotal) : '-',
        ];
      });
      const headStyles = { fillColor: [30, 30, 30], textColor: [255, 255, 255] };
      const right = (from, to) => Object.fromEntries(Array.from({ length: to - from + 1 }, (_, k) => [from + k, { halign: 'right' }]));
      autoTable(doc, {
        startY: 30,
        head: [['Item Name', 'Unit', 'Beginning Bal.', 'Purchases (In)', 'Transfers In', 'Transfers Out', 'Sales (Out)', 'Adjustments & Other', 'Ending Bal.', 'Unit Cost', 'SRP', 'Cost Total', 'SRP Total']],
        body: stockBody, theme: 'grid', headStyles, styles: { fontSize: 7 }, columnStyles: right(2, 12),
        foot: [[{ content: 'TOTAL (ending balance)', colSpan: 11 }, money2(costSum), money2(srpSum)]],
        footStyles: { fillColor: [70, 70, 70], textColor: 255, halign: 'right', fontStyle: 'bold' },
        showFoot: 'lastPage',
      });
      // The same totals as the bottom of the inventory table, as a summary.
      {
        let y = (doc.lastAutoTable?.finalY || 30) + 6;
        if (y > doc.internal.pageSize.getHeight() - 30) { doc.addPage(); y = 20; }
        autoTable(doc, {
          startY: y, theme: 'grid', tableWidth: 110, margin: { left: doc.internal.pageSize.getWidth() - 124 },
          head: [['Stock on hand', 'Amount']], headStyles,
          body: [
            ['Cost Total', money2(costSum)],
            ['SRP Total', money2(srpSum)],
            ['Margin (SRP - Cost)', money2(srpSum - costSum)],
          ],
          styles: { fontSize: 9 }, columnStyles: { 1: { halign: 'right', fontStyle: 'bold' } },
        });
      }

      // What came in and what moved, line by line. "Adjustments & Other" covers
      // spoilage, production, stock takes and manual corrections.
      const lines = movementLines(todayHistory);
      const timeOf = (h) => new Date(h.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const section = (title, head, body, emptyText, extra = {}) => {
        let y = (doc.lastAutoTable?.finalY || 30) + 10;
        if (y > doc.internal.pageSize.getHeight() - 30) { doc.addPage(); y = 20; }
        doc.setFontSize(12); doc.text(title, 14, y);
        if (!body.length) { doc.setFontSize(9); doc.text(emptyText, 14, y + 6); doc.lastAutoTable.finalY = y + 6; return; }
        autoTable(doc, { startY: y + 3, head: [head], body, theme: 'grid', headStyles, styles: { fontSize: 8 }, ...extra });
      };
      let purchaseValue = 0;
      section('Purchases',
        ['Time', 'Item', 'Qty', 'Unit', 'Unit Cost', 'Value', 'Reference', 'Note'],
        lines.purchases.map(h => {
          const item = byId.get(String(h.inventoryId)) || {};
          const eff = item._id ? unitOf(item) : { mult: 1, unit: '' };
          const value = (Number(h.qtyChange) || 0) * (Number(h.unitCost) || 0);
          purchaseValue += value;
          return [timeOf(h), h.itemName, qtyText(h.qtyChange, eff), eff.unit,
            pdfMoney((Number(h.unitCost) || 0) * eff.mult), pdfMoney(value), h.reference || '', h.remarks || ''];
        }),
        'No purchases received today.',
        { columnStyles: { 2: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' } } },
      );
      if (lines.purchases.length) {
        doc.setFontSize(9);
        doc.text(`Total purchases received: ${pdfMoney(purchaseValue)}`, 14, doc.lastAutoTable.finalY + 6);
        doc.lastAutoTable.finalY += 6;
      }
      section('Transfers',
        ['Time', 'Item', 'Direction', 'Qty', 'Unit', 'From / To', 'Reference'],
        lines.transfers.map(h => {
          const item = byId.get(String(h.inventoryId)) || {};
          const eff = item._id ? unitOf(item) : { mult: 1, unit: '' };
          return [timeOf(h), h.itemName, h.type === 'Transfer In' ? 'In' : 'Out',
            qtyText(Math.abs(Number(h.qtyChange) || 0), eff), eff.unit, h.remarks || '', h.reference || ''];
        }),
        'No transfers today.',
        { columnStyles: { 3: { halign: 'right' } } },
      );
      doc.save(`Inventory_Movement_${todayStr()}.pdf`);
    } catch (err) { ui.alert("Failed to generate PDF: " + err.message); }
  };

  const exportLedgerToPDF = async () => {
    if (journalEntries.length === 0) return ui.alert("No entries to export.");
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF();
    await addLogoToPDF(doc);
    doc.setFontSize(18); doc.text(`${BIZ_NAME} - General Ledger Report`, 14, 15);
    doc.setFontSize(10); doc.text(`Generated: ${formatDateTime(new Date())}`, 14, 22);
    let currentY = 30;
    journalEntries.forEach(entry => {
      if (currentY > doc.internal.pageSize.getHeight() - 40) { doc.addPage(); currentY = 20; }
      doc.setFontSize(11); doc.setFont(undefined, 'bold');
      doc.text(`Ref: ${entry.reference}  |  Date: ${formatDate(entry.date)}`, 14, currentY);
      doc.setFontSize(10); doc.setFont(undefined, 'normal');
      doc.text(`Memo: ${entry.description}`, 14, currentY + 6);
      const rows = entry.lines.map(line => [`${line.accountCode} - ${line.accountName}`, line.debit ? line.debit.toFixed(2) : '', line.credit ? line.credit.toFixed(2) : '']);
      rows.push(['TOTAL', entry.totalDebit ? entry.totalDebit.toFixed(2) : '0.00', entry.totalCredit ? entry.totalCredit.toFixed(2) : '0.00']);
      autoTable(doc, {
        startY: currentY + 10, head: [['Account', 'Debit (P)', 'Credit (P)']], body: rows,
        theme: 'grid', headStyles: { fillColor: [40, 40, 40] }, styles: { fontSize: 9 }
      });
      currentY = doc.lastAutoTable.finalY + 15;
    });
    doc.save(`General_Ledger_${todayStr()}.pdf`);
  };

  // 1. COMPLETE SALES HISTORY (Master Summary + Daily Breakdown)
  const exportAllToPDF = async () => {
    // The screen holds only the newest 200 past sales; "Export All" means all
    // of them (within the search / dates set on the screen), so read every page.
    // Backdated sales sit among the past sales, and were what went missing.
    let past = archivedOrders;
    if (activeAdmin?.role === 'superadmin' && archiveTotal > archivedOrders.length) {
      try {
        past = [];
        for (let page = 1; page <= 200; page++) {
          const q = new URLSearchParams({ page: String(page), limit: '500' });
          if (archiveSearch) q.set('search', archiveSearch);
          if (archiveDateRange.start) q.set('start', archiveDateRange.start);
          if (archiveDateRange.end) q.set('end', archiveDateRange.end);
          const d = await (await apiFetch(`/api/orders/archives?${q.toString()}`, { cache: 'no-store' })).json();
          if (!d.success) throw new Error(d.error || 'failed');
          past.push(...(d.archives || []));
          if (!(d.archives || []).length || past.length >= (d.total || 0)) break;
        }
      } catch { return ui.alert('Could not load all past sales for the export - check the connection and try again.'); }
    }
    // A cancelled order was never a sale: it is left out of the report altogether.
    const allOrders = [...orders.filter(o => o.status !== 'Pending' && o.status !== 'Preparing' && o.status !== 'Ready'), ...past].filter(o => o.status !== 'Cancelled').sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    if (allOrders.length === 0) return ui.alert("No orders to export.");
    
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF('landscape');
    await addLogoToPDF(doc);
    doc.setFontSize(18); doc.text(`${BIZ_NAME} - Complete Sales History`, 14, 15);
    const timeGenerated = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    doc.setFontSize(10); doc.text(`Generated: ${formatDate(new Date())} at ${timeGenerated}`, 14, 22);

    const grouped = {};
    allOrders.forEach(o => {
      const date = formatDate(o.createdAt);
      if (!grouped[date]) grouped[date] = { orders: [], ordersCount: 0, gross: 0, vatable: 0, vatExempt: 0, vat: 0, discount: 0, netSales: 0 };
      grouped[date].orders.push(o);
      
      // ONLY calculate revenue if the order is officially 'Completed'
      if (o.status === 'Completed') {
        grouped[date].ordersCount++;
        grouped[date].gross += o.subtotal;
        if (o.isVatExempt) { grouped[date].vatExempt += (o.subtotal / 1.12); }
        else { grouped[date].vatable += (o.total / 1.12); }
        grouped[date].vat += o.vatAmount || 0;
        grouped[date].discount += o.isComplimentary ? o.subtotal : (o.discount || 0); // comp = 100% discount
        grouped[date].netSales += o.total;
      }
    });

    // MASTER SUMMARY TABLE
    const summaryBody = Object.keys(grouped).map(date => [
      date, grouped[date].ordersCount.toString(), formatMoney(grouped[date].gross), formatMoney(grouped[date].vatable),
      formatMoney(grouped[date].vatExempt), formatMoney(grouped[date].vat), formatMoney(grouped[date].discount), formatMoney(grouped[date].netSales)
    ]);
    autoTable(doc, {
      startY: 28, head: [['Date', 'Completed Orders', 'Gross Sales (VAT-Inc)', 'VATable Sales', 'VAT-Exempt (PWD)', 'VAT (12%)', 'Discounts', 'Net Sales']],
      body: summaryBody, theme: 'grid', headStyles: { fillColor: [40, 40, 40] }
    });

    let currentY = doc.lastAutoTable.finalY + 15;

    // INDIVIDUAL DAILY BREAKDOWN TABLES
    Object.keys(grouped).forEach(date => {
      if (currentY > doc.internal.pageSize.getHeight() - 40) { doc.addPage(); currentY = 20; }
      doc.setFontSize(14); doc.setTextColor(0, 0, 0); doc.text(`Sales Breakdown: ${date}`, 14, currentY);
      
      const dayRows = [];
      let dayTotals = { cash: 0, bank: 0, ewallet: 0, grand: 0 };
      
      grouped[date].orders.forEach(order => {
        const time = new Date(order.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        // --- NEW PAYMENT CLASSIFICATION LOGIC ---
        const pm = order.paymentMethod || 'Cash';
        const isCash = pm === 'Cash';
        const isBank = pm === 'Bank Transfer';
        const isEwallet = ['E-Wallet', 'GCash', 'Maya', 'Maribank', 'Other E-Wallet'].includes(pm);
        const isDelivery = DELIVERY_METHODS.includes(pm);
        const isCompleted = order.status === 'Completed';

        // Protect Daily Totals from Voided/Cancelled Orders
        if (isCompleted) {
          if (dayTotals.delivery === undefined) dayTotals.delivery = 0; // Ensure delivery exists
          dayTotals.cash += isCash ? order.total : 0;
          dayTotals.bank += isBank ? order.total : 0;
          dayTotals.ewallet += isEwallet ? order.total : 0;
          dayTotals.delivery += isDelivery ? order.total : 0;
          dayTotals.grand += order.total;
        }

        let discType = '-';
        if (order.isComplimentary || order.transactionType === 'COMPLIMENTARY' || order.discountType === 'Complimentary') {
          discType = 'COMPLIMENTARY';
        } else if (order.discountPercent > 0) {
          discType = order.isVatExempt ? `SC/PWD (${order.discountPercent}%)` : `Promo (${order.discountPercent}%)`;
        }

        // Update the array pushing logic to include Delivery
        order.items.forEach((item, index) => {
          const isLastItem = index === order.items.length - 1;
          dayRows.push([
            time, order.orderNumber, order.status, `${item.quantity}x ${item.name}`,
            formatMoney(item.price * item.quantity),
            isLastItem && isCompleted ? formatMoney(order.vatAmount) : '-',
            isLastItem && isCompleted ? formatMoney(order.discount) : '-', 
            isLastItem ? discType : '-',
            isLastItem && isCash && isCompleted ? formatMoney(order.total) : '-',
            isLastItem && isBank && isCompleted ? formatMoney(order.total) : '-',
            isLastItem && isEwallet && isCompleted ? formatMoney(order.total) : '-',
            isLastItem && isDelivery && isCompleted ? formatMoney(order.total) : '-', // <-- NEW DELIVERY COLUMN
            isLastItem ? (isCompleted ? formatMoney(order.total) : 'VOID') : '-'
          ]);
        });
      });

      // Daily Footer
      dayRows.push(['', '', '', '', '', '', '', 'DAILY TOTAL:', formatMoney(dayTotals.cash), formatMoney(dayTotals.bank), formatMoney(dayTotals.ewallet), formatMoney(dayTotals.delivery), formatMoney(dayTotals.grand)]);
      autoTable(doc, {
        startY: currentY + 5, // Use 28 for exportDayToPDF
        // ADDED 'Delivery' to the Headers!
        head: [['Time', 'Order #', 'Status', 'Item', 'Gross', 'VAT', 'Discount', 'Type', 'Cash', 'Bank', 'E-Wallet', 'Delivery', 'Total']],
        body: dayRows, theme: 'striped', styles: { fontSize: 7 }, columnStyles: { 3: { cellWidth: 40 } },
        willDrawCell: function(data) {
          if (data.row.index === dayRows.length - 1) { doc.setFont(undefined, 'bold'); doc.setTextColor(0, 0, 0); }
        }
      });
      currentY = doc.lastAutoTable.finalY + 15;
    });
    doc.save(`Complete_Sales_History_${todayStr()}.pdf`);
  };

  // 2. EXPORT SPECIFIC DAY 
  const exportDayToPDF = async (dateString, dayOrdersIn) => {
    // A cancelled order was never a sale: it is left out of the report altogether.
    const dayOrders = (dayOrdersIn || []).filter(o => o.status !== 'Cancelled');
    if (dayOrders.length === 0) return ui.alert("No orders to export.");
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF('landscape');
    await addLogoToPDF(doc);
    doc.setFontSize(18); doc.text(`${BIZ_NAME} - Sales Report: ${dateString}`, 14, 15);
    const timeGenerated = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    doc.setFontSize(10); doc.text(`Generated: ${formatDate(new Date())} at ${timeGenerated}`, 14, 22);
    
    const dayRows = [];
    let dayTotals = { cash: 0, bank: 0, ewallet: 0, grand: 0 };
    
    dayOrders.forEach(order => {
      const time = new Date(order.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      // --- NEW PAYMENT CLASSIFICATION LOGIC ---
      const pm = order.paymentMethod || 'Cash';
      const isCash = pm === 'Cash';
      const isBank = pm === 'Bank Transfer';
      const isEwallet = ['E-Wallet', 'GCash', 'Maya', 'Maribank', 'Other E-Wallet'].includes(pm);
      const isDelivery = DELIVERY_METHODS.includes(pm);
      const isCompleted = order.status === 'Completed';

      // Protect Daily Totals from Voided/Cancelled Orders
      if (isCompleted) {
        if (dayTotals.delivery === undefined) dayTotals.delivery = 0; // Ensure delivery exists
        dayTotals.cash += isCash ? order.total : 0;
        dayTotals.bank += isBank ? order.total : 0;
        dayTotals.ewallet += isEwallet ? order.total : 0;
        dayTotals.delivery += isDelivery ? order.total : 0;
        dayTotals.grand += order.total;
      }

      let discType = '-';
      if (order.discountPercent > 0) discType = order.isVatExempt ? `SC/PWD (${order.discountPercent}%)` : `Promo (${order.discountPercent}%)`;
      if (order.isComplimentary) discType = 'COMPLIMENTARY';

      // Update the array pushing logic to include Delivery
        order.items.forEach((item, index) => {
          const isLastItem = index === order.items.length - 1;
          dayRows.push([
            time, order.orderNumber, order.status, `${item.quantity}x ${item.name}`,
            formatMoney(item.price * item.quantity),
            isLastItem && isCompleted ? formatMoney(order.vatAmount) : '-',
            isLastItem && isCompleted ? formatMoney(order.discount) : '-', 
            isLastItem ? discType : '-',
            isLastItem && isCash && isCompleted ? formatMoney(order.total) : '-',
            isLastItem && isBank && isCompleted ? formatMoney(order.total) : '-',
            isLastItem && isEwallet && isCompleted ? formatMoney(order.total) : '-',
            isLastItem && isDelivery && isCompleted ? formatMoney(order.total) : '-', // <-- NEW DELIVERY COLUMN
            isLastItem ? (isCompleted ? formatMoney(order.total) : 'VOID') : '-'
          ]);
        });
      });

      // Daily Footer
      dayRows.push(['', '', '', '', '', '', '', 'DAILY TOTAL:', formatMoney(dayTotals.cash), formatMoney(dayTotals.bank), formatMoney(dayTotals.ewallet), formatMoney(dayTotals.delivery), formatMoney(dayTotals.grand)]);
      autoTable(doc, {
        startY: 28,
        // ADDED 'Delivery' to the Headers!
        head: [['Time', 'Order #', 'Status', 'Item', 'Gross', 'VAT', 'Discount', 'Type', 'Cash', 'Bank', 'E-Wallet', 'Delivery', 'Total']],
        body: dayRows, theme: 'striped', styles: { fontSize: 7 }, columnStyles: { 3: { cellWidth: 40 } },
        willDrawCell: function(data) {
          if (data.row.index === dayRows.length - 1) { doc.setFont(undefined, 'bold'); doc.setTextColor(0, 0, 0); }
        }
      });
    doc.save(`Sales_${dateString.replace(/,/g, '').replace(/ /g, '_')}.pdf`);
  };

  // 3. DAILY SALES SUMMARY (Analytics Trend Export)
  const exportAnalyticsToPDF = async () => {
    // STRICT FILTER: Analytics must ONLY track Completed orders. Voided orders must never touch analytics.
    const allCompletedOrders = [...orders.filter(o => o.status === 'Completed'), ...archivedOrders.filter(o => o.status === 'Completed')].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    if (allCompletedOrders.length === 0) return ui.alert("No analytics data to export.");
    
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF('landscape');
    await addLogoToPDF(doc);
    doc.setFontSize(18); doc.text(`${BIZ_NAME} - Analytics Report`, 14, 15);
    const timeGenerated = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    doc.setFontSize(10); doc.text(`Generated: ${formatDate(new Date())} at ${timeGenerated}`, 14, 22);

    const grouped = {};
    allCompletedOrders.forEach(o => {
      const date = formatDate(o.createdAt);
      if (!grouped[date]) grouped[date] = { ordersCount: 0, gross: 0, vatable: 0, vatExempt: 0, vat: 0, discount: 0, netSales: 0 };
      grouped[date].ordersCount++;
      grouped[date].gross += o.subtotal;
      // Prefer the figures the server stamped on the order. The /1.12 fallback
      // is for legacy rows written before VAT was configurable - it assumes the
      // 12% standard rate, which is all those rows can tell us.
      if (o.isVatExempt) { grouped[date].vatExempt += (o.vatExemptSales ?? (o.subtotal / 1.12)); }
      else { grouped[date].vatable += (o.vatableSales ?? (o.total / 1.12)); }
      grouped[date].vat += o.vatAmount || 0;
      grouped[date].discount += o.isComplimentary ? o.subtotal : (o.discount || 0); // comp = 100% discount
      grouped[date].netSales += o.total;
    });

    const summaryBody = Object.keys(grouped).map(date => [
      date, grouped[date].ordersCount.toString(), formatMoney(grouped[date].gross), formatMoney(grouped[date].vatable),
      formatMoney(grouped[date].vatExempt), formatMoney(grouped[date].vat), formatMoney(grouped[date].discount), formatMoney(grouped[date].netSales)
    ]);
    autoTable(doc, {
      startY: 28, head: [['Date', 'Orders', 'Gross Sales (VAT-Inc)', 'VATable Sales', 'VAT-Exempt (PWD/SC)', 'VAT (12%)', 'Discounts', 'Net Sales']],
      body: summaryBody, theme: 'grid', headStyles: { fillColor: [40, 40, 40] }
    });

    // ── Inventory analytics sections (display units: pcs for log, kg/L/pcs for fb) ──
    const ad = analyticsData || {};
    const du = (item) => analyticsDisplay(item || {});
    const sect = (title, head, body, fill) => {
      if (!body.length) return;
      doc.setFontSize(12); doc.text(title, 14, doc.lastAutoTable.finalY + 8);
      autoTable(doc, { startY: doc.lastAutoTable.finalY + 11, head: [head], body, theme: 'grid', styles: { fontSize: 8 }, headStyles: { fillColor: fill } });
    };

    // High Velocity & Forecast
    sect('High Velocity & Forecast', ['Item', 'Daily Burn', 'Lasts', 'Buy 1wk', 'Buy 1mo', 'Trend'],
      (ad.mostUsedStock || []).map(i => { const d = du(i); return [
        i.name, `${((i.dailyAvg||0)/d.mult).toFixed(2)} ${d.unit}`,
        (!isFinite(i.daysLeft) ? '∞' : `${i.daysLeft}d`),
        `${((i.weeklyNeed||0)/d.mult).toFixed(2)} ${d.unit}`,
        `${((i.monthlyNeed||0)/d.mult).toFixed(2)} ${d.unit}`,
        `${i.trend > 0.1 ? 'rising' : i.trend < -0.1 ? 'easing' : 'stable'} ${Math.abs((i.trend||0)*100).toFixed(0)}%`,
      ]; }), [50, 50, 50]);

    // Low Stock (Risk)
    sect('Low Stock (Risk)', ['Item', 'On Hand', 'Days of Supply'],
      (ad.lowestStock || []).map(i => { const d = du(i); return [
        i.itemName, `${(Number(i.stockQty||0)/d.mult).toFixed(2)} ${d.unit}`,
        (i.daysOfSupply <= 0 ? 'OUT' : `~${Math.floor(i.daysOfSupply)}d`),
      ]; }), [30, 30, 30]);

    // Overstock Watch
    sect('Overstock Watch', ['Item', 'On Hand', 'Days of Supply', 'Tied-up Capital (PHP)'],
      (ad.highestStock || []).map(i => { const d = du(i); return [
        i.itemName, `${(Number(i.stockQty||0)/d.mult).toFixed(2)} ${d.unit}`,
        (isFinite(i.daysOfSupply) ? `~${Math.floor(i.daysOfSupply)}d` : '∞'),
        pdfMoney(i.tiedUpCapital || 0),
      ]; }), [90, 90, 90]);

    doc.save(`Analytics_Report_${todayStr()}.pdf`);
  };

  // 4. Sales History PDF Helper
  const handleSaveCategory = onceAtATime('category', async (e) => {
    e.preventDefault(); 
    if(!catForm.name.trim()) return; 

    if (editingCategory) {
      await apiFetch(`/api/categories/${editingCategory._id}`, { 
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, 
        body: JSON.stringify(catForm) 
      });
      setEditingCategory(null);
    } else {
      await apiFetch(`/api/categories`, { 
        method: 'POST', headers: { 'Content-Type': 'application/json' }, 
        body: JSON.stringify(catForm) 
      });
    }
    setCatForm({ name: '', department: DEFAULT_DEPARTMENT });
    fetchData();
  });

  const deleteCategory = async (id) => { if(await ui.confirm('Delete category?')) await apiFetch(`/api/categories/${id}`, { method: 'DELETE' }); };

  const handleImageUpload = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = (event) => {
      const img = new Image(); img.src = event.target.result;
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const scaleSize = 600 / img.width;
        canvas.width = 600; canvas.height = img.height * scaleSize;
        const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        setFormData({ ...formData, image: canvas.toDataURL('image/webp', 0.8) });
      };
    };
  };

  const handleSaveProduct = onceAtATime('product', async (e) => {
    e.preventDefault();
    const method = editingProduct ? 'PUT' : 'POST';
    const url = editingProduct ? `/api/products/${editingProduct._id}` : `/api/products`;
    // Normalize modifierGroups to just IDs before sending
    const payload = {
      ...formData,
      modifierGroups: (formData.modifierGroups||[]).map(id => (id && id._id) ? id._id : id),
      image: formData.imageUrl?.trim() || formData.image, // URL overrides uploaded base64
    };
    const res = await apiFetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const data = await res.json();
    if (!data.success) { ui.alert(data.error || 'Failed to save product.'); return false; }
    resetProductForm();
    fetchData();
    return true;
  });
  const deleteProduct = async (id) => {
    if(await ui.confirm("Delete this product permanently?")) {
      await apiFetch(`/api/products/${id}`, { method: 'DELETE' });
      if (editingProduct && editingProduct._id === id) resetProductForm();
    }
  };
  
  const addSize = () => setFormData({ ...formData, sizes: [...formData.sizes, { name: '', price: 0 }] });
  const updateSize = (index, field, value) => { const newSizes = [...formData.sizes]; newSizes[index][field] = field === 'price' ? parseFloat(value) || 0 : value; setFormData({ ...formData, sizes: newSizes }); };
  const removeSize = (index) => setFormData({ ...formData, sizes: formData.sizes.filter((_, i) => i !== index) });

  const addMaterialToRecipe = (invId, sizeIndex = null) => {
    if (!invId) return;
    const invItem = inventory.find(i => i._id === invId);
    if (!invItem) return;
    // A cafe writes recipes in the real measure - 20 g, 150 ml, 1 pc - the
    // same way the stock card reports what a sale took. Starting a new line at
    // one whole PACK put a kilo of beans into a coffee until someone noticed.
    if (BUSINESS_TYPE !== 'log') {
      const material = {
        invId: invItem._id, name: invItem.itemName,
        qty: 1, cost: invItem.unitCost, unit: invItem.unit || 'pcs', packBase: 1,
      };
      if (sizeIndex === null) setFormData({ ...formData, baseRecipe: [...(formData.baseRecipe || []), material] });
      else { const newSizes = [...formData.sizes]; newSizes[sizeIndex].recipe = [...(newSizes[sizeIndex].recipe || []), material]; setFormData({ ...formData, sizes: newSizes }); }
      return;
    }
    const pack = packInfo(invItem);
    const packBase = pack.packBase || 1;         // base units per display unit (e.g. 377 for a 377g can)
    // Logistics sells per piece - always label ingredients as "pcs" so qty=1 means 1 package/unit.
    // qty below is ONE PACK in base units, so the label has to be the pack's
    // own label ("377g"), not the raw display unit - otherwise a 377g can
    // reads as "1 kg".
    const displayUnit = BUSINESS_TYPE === 'log' ? 'pcs' : pack.label;
    const material = {
      invId: invItem._id, name: invItem.itemName,
      qty: packBase,           // stored in BASE units; 1 pack's worth by default
      cost: invItem.unitCost,  // ₱ per BASE unit (for calcRecipeCost)
      unit: displayUnit,       // display unit shown in UI (pcs, kg, L)
      packBase,                // conversion factor; 1 = no conversion (legacy/pcs)
    };
    if (sizeIndex === null) { setFormData({ ...formData, baseRecipe: [...(formData.baseRecipe || []), material] });
    } else { const newSizes = [...formData.sizes]; newSizes[sizeIndex].recipe = [...(newSizes[sizeIndex].recipe || []), material]; setFormData({ ...formData, sizes: newSizes }); }
  };
  // A recipe line that is measured but is not stock - filtered water is the
  // case this exists for. It has no inventory item behind it, so nothing is
  // deducted when the drink sells and nothing can run out; it is there so the
  // recipe records how much goes in, which is what makes two baristas produce
  // the same cold brew. Cost stays at zero deliberately: see the zRecipe note
  // in server.js for why an invented cost has nowhere to balance.
  const addNonStockToRecipe = (name, unit, sizeIndex = null) => {
    const clean = String(name || '').trim();
    if (!clean) return;
    const material = { name: clean, qty: 0, cost: 0, unit: String(unit || '').trim() || 'ml', packBase: 1, nonStock: true };
    if (sizeIndex === null) { setFormData({ ...formData, baseRecipe: [...(formData.baseRecipe || []), material] });
    } else { const newSizes = [...formData.sizes]; newSizes[sizeIndex].recipe = [...(newSizes[sizeIndex].recipe || []), material]; setFormData({ ...formData, sizes: newSizes }); }
  };
  const updateMaterialQty = (val, matIndex, sizeIndex = null) => {
    const newQty = parseFloat(val) || 0;
    if (sizeIndex === null) { const newRecipe = [...formData.baseRecipe]; newRecipe[matIndex].qty = newQty; setFormData({ ...formData, baseRecipe: newRecipe });
    } else { const newSizes = [...formData.sizes]; newSizes[sizeIndex].recipe[matIndex].qty = newQty; setFormData({ ...formData, sizes: newSizes }); }
  };
  const removeMaterial = (matIndex, sizeIndex = null) => {
    if (sizeIndex === null) { setFormData({ ...formData, baseRecipe: formData.baseRecipe.filter((_, i) => i !== matIndex) });
    } else { const newSizes = [...formData.sizes]; newSizes[sizeIndex].recipe = newSizes[sizeIndex].recipe.filter((_, i) => i !== matIndex); setFormData({ ...formData, sizes: newSizes }); }
  };
  // Non-stock lines are excluded, so this preview matches the COGS the server
  // actually books (orders.js skips any ingredient that resolves to no
  // inventory item). Counting them here would quietly overstate the cost of
  // every drink containing one.
  //
  // Priced on the ingredient's cost as it is NOW, not the cost copied onto the
  // recipe line the day it was added. The till books cost of sale at the live
  // cost and the menu export does too; this screen alone used the snapshot, so
  // after a supplier raised a price the margin shown here - and the "Set 30%
  // Margin" suggestion built on it - stayed flattering while real COGS rose.
  // Same resolution as a sale: stock link first, then name, and the snapshot
  // only when the stock item no longer exists.
  const calcRecipeCost = (recipe) => (recipe || [])
    .filter(item => !item.nonStock)
    .reduce((sum, item) => {
      const live = (item.invId && inventory.find(i => String(i._id) === String(item.invId)))
        || (item.name && inventory.find(i => String(i.itemName || '').toUpperCase() === String(item.name).toUpperCase()));
      const perBase = live ? (Number(live.unitCost) || 0) : (Number(item.cost) || 0);
      return sum + (Number(item.qty) || 0) * perBase;
    }, 0);

  // --- ESTIMATED MENU STOCK CALCULATOR ---
  const getEstimatedStock = (recipe) => {
    if (!recipe || recipe.length === 0) return null;
    // A recipe made only of non-stock ingredients has nothing that can run out,
    // so it has no stock estimate at all - `null` (not applicable), the same
    // answer an empty recipe gives. Reporting 0 would read as "cannot make any".
    if ((recipe || []).every(m => m.nonStock)) return null;
    let minServings = Infinity;
    for (let mat of recipe) {
      // A non-stock ingredient never limits how many you can make - there is no
      // quantity of it to run out. Without this skip it would fall through to
      // the `return 0` below and report every drink containing filtered water
      // as unmakeable.
      if (mat.nonStock) continue;
      const invItem = inventory.find(i => i._id === mat.invId);
      if (!invItem) return 0;
      let possibleServings;
      if (BUSINESS_TYPE === 'log') {
        // Work in BASE units so stale recipe rows (saved before packBase was
        // tracked) are handled correctly.  If mat.packBase is stored we can
        // derive how many packs the recipe calls for; otherwise assume 1 pack.
        const currentPackBase = packInfo(invItem).packBase || 1;
        let qtyBase;
        if (mat.packBase > 1) {
          const packCount = mat.qty / mat.packBase;  // e.g. 377/377 = 1 pack
          qtyBase = packCount * currentPackBase;      // re-express in current base
        } else if (mat.packBase === 1) {
          // Already in base units - an imported line is written in the unit
          // stock is counted in, one unit to one base unit. Re-expressing it
          // against the pack would multiply it by the pack size.
          qtyBase = mat.qty;
        } else {
          qtyBase = currentPackBase;                  // legacy: treat as 1 pack per serving
        }
        possibleServings = Math.floor(invItem.stockQty / (qtyBase || 1));
      } else {
        // FB: qty stored in base units; direct division gives servings.
        possibleServings = Math.floor(invItem.stockQty / (mat.qty || 1));
      }
      if (possibleServings < minServings) minServings = possibleServings;
    }
    return minServings === Infinity ? 0 : minServings;
  };

  return {
    addLogoToPDF, calcRecipeCost, exportAnalyticsToPDF, exportDayToPDF, exportInventoryToPDF, exportInventorySoldPDF, addInventorySoldSheet, exportRangeReport, exportLedgerToPDF, exportAllToPDF, handleSaveProduct,
    handleSaveCategory, deleteProduct, deleteCategory, updateSize, removeSize, addSize, addMaterialToRecipe, addNonStockToRecipe,
    updateMaterialQty, removeMaterial, getEstimatedStock, handleImageUpload,
  };
}
