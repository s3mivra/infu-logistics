import { formatDate, formatDateTime } from '../../shared/dates.js';
import { arParty, accountNote, arAgeingOf } from '../../shared/arParty.js';
import { } from 'lucide-react';
import * as ui from '../../shared/ui';
import { todayStr } from '../../shared/businessDay.js';

// Reports as PDF and Excel.
// Moved out of AdminDashboard.jsx as it was. The dashboard calls this once per
// render and hands in what these functions read, so each one still sees
// that render's values exactly as it did inline.
export default function makeReportExports(deps) {
  const {
    arOutstanding, loadPdfLibs, addLogoToPDF, BIZ_NAME, pdfMoney, arAgeing, apData, salesByPayment,
    sbpRange, profitByCategory, menuEngineering, cashierVariance, commissions, bills, billsFilter, auditLogEntries,
    expenseList, stockTransfers, inventory, apiFetch, products, BUSINESS_TYPE, rfFunds, rfTxs,
    rfActiveFund, calcRecipeCost, pricingTable, getEstimatedStock,
  } = deps;

  // ── Reports that previously had no export - same jsPDF/autoTable/addLogoToPDF
  // pattern as every export above, just matching each report's own on-screen columns.
  // (Trial Balance and Percentage Tax export locally in LedgerTab.jsx instead -
  // their source state (tb/ptax/ptaxRange) lives there, not here.)
  const exportArVoidedPDF = async (q) => {
    let d;
    try { d = await (await apiFetch(`/api/finance/ar-voided?all=1&q=${encodeURIComponent(q)}`)).json(); } catch { return ui.alert('Network error.'); }
    if (!d.success) return ui.alert(d.error || 'Could not load the voided list.');
    if (!d.rows.length) return ui.alert(q ? `Nothing to print: nothing voided matches "${q}".` : 'Nothing to print: nothing has been voided.');
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF('landscape');
    await addLogoToPDF(doc);
    doc.setFontSize(16); doc.text(BIZ_NAME, 148, 15, { align: 'center' });
    doc.setFontSize(10); doc.text('VOIDED RECEIVABLES', 148, 22, { align: 'center' });
    const cut = d.rows.length < d.total ? ` Only the newest ${d.rows.length} of ${d.total} are printed.` : '';
    doc.setFontSize(9);
    doc.text(`${d.rows.length} voided, ${pdfMoney(d.rows.reduce((t, o) => t + (Number(o.total) || 0), 0))}. Not owed.${cut}`, 148, 28, { align: 'center' });
    let y = 34;
    if (q) { const lines = doc.splitTextToSize(`Only search "${q}"`, 260); doc.text(lines, 148, 33, { align: 'center' }); y = 35 + lines.length * 4; }
    autoTable(doc, {
      startY: y,
      head: [['Order #', 'Client account', 'Payment', 'Sale date', 'Voided', 'Voided by', 'Reason', 'Amount']],
      body: d.rows.map(o => [[o.billingNumber || o.orderNumber, o.opening ? '(opening balance)' : ''].filter(Boolean).join(' '), [arParty(o).name, accountNote(o)].filter(Boolean).join(' '), o.paymentMethod, formatDate(o.createdAt), o.voidedAt ? formatDateTime(o.voidedAt) : '-', o.voidedBy || '-', o.reason || '-', pdfMoney(o.total)]),
      styles: { fontSize: 8 }, headStyles: { fillColor: [30, 30, 30] }, columnStyles: { 7: { halign: 'right' } },
    });
    doc.save(`AR-Voided-${todayStr()}.pdf`);
  };
  // `picked` is what the screen shows: { orders, filters: ['Search: x', ...] }.
  // On the Voided tab it is { voided: true, q }: what was voided, every page of it.
  const exportArPDF = async (picked) => {
    if (picked?.voided) return exportArVoidedPDF(picked.q || '');
    if (!arOutstanding?.orders) return ui.alert('Load AR first.');
    const orders = Array.isArray(picked?.orders) ? picked.orders : arOutstanding.orders;
    const filters = picked?.filters || [];
    if (!orders.length) return ui.alert('Nothing to print: no unpaid sales match what you picked.');
    const owed = orders.reduce((t, o) => t + (Number(o.balance ?? o.total) || 0), 0);
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF();
    await addLogoToPDF(doc);
    doc.setFontSize(16); doc.text(BIZ_NAME, 105, 15, { align: 'center' });
    doc.setFontSize(10); doc.text('ACCOUNTS RECEIVABLE', 105, 22, { align: 'center' });
    doc.setFontSize(9); doc.text(filters.length ? `Owed on these ${orders.length}: ${pdfMoney(owed)}` : `Total outstanding: ${pdfMoney(arOutstanding.totalOutstanding)}`, 105, 28, { align: 'center' });
    let y = 34;
    if (filters.length) {
      const lines = doc.splitTextToSize(`Only ${filters.join('  ·  ')}  (${orders.length} of ${arOutstanding.orders.length} unpaid sales)`, 180);
      doc.text(lines, 105, 33, { align: 'center' });
      y = 35 + lines.length * 4;
      autoTable(doc, {
        startY: y,
        head: [['Client', 'Current', '31-60', '61-90', '91+', 'Total']],
        body: arAgeingOf(orders).map(r => [r.client, pdfMoney(r.current), pdfMoney(r.d31_60), pdfMoney(r.d61_90), pdfMoney(r.d90_plus), pdfMoney(r.total)]),
        styles: { fontSize: 7 }, headStyles: { fillColor: [30, 30, 30] },
        columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' } },
      });
      y = doc.lastAutoTable.finalY + 6;
    } else if (arAgeing?.clients?.length) {
      autoTable(doc, {
        startY: y,
        head: [['Client', 'Current', '31-60', '61-90', '91+', 'Total', 'Committed']],
        body: arAgeing.clients.map(r => [r.client, pdfMoney(r.current), pdfMoney(r.d31_60), pdfMoney(r.d61_90), pdfMoney(r.d90_plus), pdfMoney(r.total), pdfMoney(r.exposure)]),
        styles: { fontSize: 7 }, headStyles: { fillColor: [30, 30, 30] },
        columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' } },
      });
      y = doc.lastAutoTable.finalY + 6;
    }
    autoTable(doc, {
      startY: y,
      head: [['Order #', 'Client account', 'Channel', 'Date', 'Due', 'Invoiced', 'Owed']],
      body: orders.map(o => [o.orderNumber, [arParty(o).name, accountNote(o)].filter(Boolean).join('\n'), o.paymentMethod, formatDate(o.createdAt), o.arDueDate ? formatDate(o.arDueDate) : '-', pdfMoney(o.total), pdfMoney(o.balance ?? o.total)]),
      styles: { fontSize: 8 }, headStyles: { fillColor: [30, 30, 30] }, columnStyles: { 5: { halign: 'right' }, 6: { halign: 'right' } },
    });
    doc.save(`AR-Outstanding-${todayStr()}.pdf`);
  };

  const exportApPDF = async () => {
    if (!apData) return ui.alert('Load AP first.');
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF();
    await addLogoToPDF(doc);
    doc.setFontSize(16); doc.text(BIZ_NAME, 105, 15, { align: 'center' });
    doc.setFontSize(10); doc.text('ACCOUNTS PAYABLE', 105, 22, { align: 'center' });
    doc.setFontSize(9); doc.text(`Outstanding: ${pdfMoney(apData.outstandingBalance)}  ·  Purchased on credit: ${pdfMoney(apData.totalCredit)}  ·  Paid: ${pdfMoney(apData.totalDebit)}`, 105, 28, { align: 'center' });
    let y = 34;
    if ((apData.bySupplier || []).length) {
      autoTable(doc, {
        startY: y,
        head: [['Supplier', 'Purchased', 'Paid', 'Balance']],
        body: apData.bySupplier.map(s => [s.supplier, pdfMoney(s.incurred), pdfMoney(s.paid), pdfMoney(s.balance)]),
        styles: { fontSize: 8 }, headStyles: { fillColor: [30, 30, 30] },
        columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' } },
      });
      y = doc.lastAutoTable.finalY + 6;
    }
    autoTable(doc, {
      startY: y,
      head: [['Date', 'Reference', 'Supplier', 'Description', 'Incurred', 'Paid']],
      body: (apData.recent || []).map(e => [formatDate(e.date), e.reference, e.supplierName || '-', e.description, e.credit ? pdfMoney(e.credit) : '', e.debit ? pdfMoney(e.debit) : '']),
      styles: { fontSize: 7 }, headStyles: { fillColor: [30, 30, 30] }, columnStyles: { 4: { halign: 'right' }, 5: { halign: 'right' } },
    });
    doc.save(`AP-${todayStr()}.pdf`);
  };

  const exportPaymentsPDF = async () => {
    if (!salesByPayment) return ui.alert('Load the Payments report first.');
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF();
    await addLogoToPDF(doc);
    doc.setFontSize(16); doc.text(BIZ_NAME, 105, 15, { align: 'center' });
    doc.setFontSize(10); doc.text('SALES BY PAYMENT METHOD', 105, 22, { align: 'center' });
    doc.setFontSize(9); doc.text(`${sbpRange.start} to ${sbpRange.end}  ·  Total: ${pdfMoney(salesByPayment.grandTotal)}`, 105, 28, { align: 'center' });
    autoTable(doc, {
      startY: 34,
      head: [['Payment Method', 'Orders', 'Amount', '% Share']],
      body: (salesByPayment.breakdown || []).map(r => [r.method || 'Unknown', r.count, pdfMoney(r.total), `${(r.pct || 0).toFixed(1)}%`]),
      styles: { fontSize: 9 }, headStyles: { fillColor: [30, 30, 30] }, columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' } },
    });
    doc.save(`Sales-By-Payment-${sbpRange.start}_to_${sbpRange.end}.pdf`);
  };

  const exportProfitByCategoryPDF = async () => {
    if (!profitByCategory) return ui.alert('Refresh Profit by Category first.');
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF();
    await addLogoToPDF(doc);
    doc.setFontSize(16); doc.text(BIZ_NAME, 105, 15, { align: 'center' });
    doc.setFontSize(10); doc.text('PROFIT BY CATEGORY', 105, 22, { align: 'center' });
    doc.setFontSize(9); doc.text(formatDate(new Date()), 105, 28, { align: 'center' });
    autoTable(doc, {
      startY: 34,
      head: [['Category', 'Revenue', 'Est. COGS', 'Gross Profit', 'Margin']],
      body: (profitByCategory.categories || profitByCategory || []).map(c => [c.category, pdfMoney(c.revenue), pdfMoney(c.estimatedCOGS), pdfMoney(c.grossProfit), `${c.margin.toFixed(1)}%`]),
      styles: { fontSize: 9 }, headStyles: { fillColor: [30, 30, 30] }, columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' } },
    });
    doc.save(`Profit-By-Category-${todayStr()}.pdf`);
  };

  // `opts.rows` / `opts.subtitle`: what the screen is showing (its range and
  // filters) - the PDF prints exactly that.
  const exportMenuEngineeringPDF = async (opts = {}) => {
    if (!menuEngineering) return ui.alert(`Refresh ${BUSINESS_TYPE === 'log' ? 'Product Mix' : 'Menu Engineering'} first.`);
    const rows = Array.isArray(opts.rows) ? opts.rows : (menuEngineering.items || menuEngineering || []);
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF();
    await addLogoToPDF(doc);
    doc.setFontSize(16); doc.text(BIZ_NAME, 105, 15, { align: 'center' });
    doc.setFontSize(10); doc.text(BUSINESS_TYPE === 'log' ? 'PRODUCT MIX' : 'MENU ENGINEERING', 105, 22, { align: 'center' });
    doc.setFontSize(9); doc.text(opts.subtitle || formatDate(new Date()), 105, 28, { align: 'center' });
    autoTable(doc, {
      startY: 34,
      head: [['Item', 'Category', 'Qty', 'Revenue', 'Margin', 'Class']],
      body: rows.map(r => [r.name, r.category || '-', r.qty, pdfMoney(r.revenue), `${r.margin.toFixed(1)}%`, r.quadrant]),
      foot: [['Total', '', rows.reduce((t, r) => t + (Number(r.qty) || 0), 0), pdfMoney(rows.reduce((t, r) => t + (Number(r.revenue) || 0), 0)), '', '']],
      footStyles: { fillColor: [45, 45, 45], textColor: 255 },
      styles: { fontSize: 9 }, headStyles: { fillColor: [30, 30, 30] }, columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' } },
    });
    doc.save(`Menu-Engineering-${todayStr()}.pdf`);
  };

  const exportVariancePDF = async () => {
    if (!cashierVariance) return ui.alert('Refresh Cashier Variance first.');
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF();
    await addLogoToPDF(doc);
    doc.setFontSize(16); doc.text(BIZ_NAME, 105, 15, { align: 'center' });
    doc.setFontSize(10); doc.text('CASHIER VARIANCE', 105, 22, { align: 'center' });
    doc.setFontSize(9); doc.text(formatDate(new Date()), 105, 28, { align: 'center' });
    autoTable(doc, {
      startY: 34,
      head: [['Cashier', 'Shifts', 'Avg Variance', 'Times Short', 'Worst']],
      body: (cashierVariance.cashiers || []).map(c => [c.cashierName, c.shifts, pdfMoney(c.avgVariance), c.shortCount, pdfMoney(c.worstShort)]),
      styles: { fontSize: 9 }, headStyles: { fillColor: [30, 30, 30] }, columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' } },
    });
    doc.save(`Cashier-Variance-${todayStr()}.pdf`);
  };

  const exportCommissionsPDF = async () => {
    if (!commissions) return ui.alert('Refresh Commissions first.');
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF();
    await addLogoToPDF(doc);
    doc.setFontSize(16); doc.text(BIZ_NAME, 105, 15, { align: 'center' });
    doc.setFontSize(10); doc.text('COMMISSIONS', 105, 22, { align: 'center' });
    doc.setFontSize(9); doc.text(formatDate(new Date()), 105, 28, { align: 'center' });
    autoTable(doc, {
      startY: 34,
      head: [['Cashier', 'Orders', 'Sales', 'Effective rate', 'Commission']],
      body: (commissions.sellers || []).map(c => [c.name, c.orderCount, pdfMoney(c.salesTotal), `${c.effectiveRate ?? c.commissionRate}%`, pdfMoney(c.commissionEarned)]),
      foot: [[{ content: 'Total', colSpan: 4 }, pdfMoney(commissions.totalCommission)]],
      styles: { fontSize: 9 }, headStyles: { fillColor: [30, 30, 30] }, footStyles: { fillColor: [70, 70, 70], fontStyle: 'bold', textColor: 255 },
      columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 4: { halign: 'right' } },
    });
    doc.save(`Commissions-${todayStr()}.pdf`);
  };

  const exportBillsPDF = async () => {
    if (!bills || bills.length === 0) return ui.alert('No bills to export.');
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF();
    await addLogoToPDF(doc);
    doc.setFontSize(16); doc.text(BIZ_NAME, 105, 15, { align: 'center' });
    doc.setFontSize(10); doc.text('BILLS (ACCOUNTS PAYABLE)', 105, 22, { align: 'center' });
    doc.setFontSize(9); doc.text(`Filter: ${billsFilter}  ·  ${formatDate(new Date())}`, 105, 28, { align: 'center' });
    autoTable(doc, {
      startY: 34,
      head: [['Bill #', 'Supplier', 'Source', 'Description', 'Amount', 'Status']],
      body: bills.map(b => [b.billNumber, b.supplierName || '-', b.source, b.description || b.poNumber || '-', pdfMoney(b.amount), b.status]),
      styles: { fontSize: 8 }, headStyles: { fillColor: [30, 30, 30] }, columnStyles: { 4: { halign: 'right' } },
    });
    doc.save(`Bills-${billsFilter}-${todayStr()}.pdf`);
  };

  const exportAuditLogPDF = async () => {
    if (!auditLogEntries || auditLogEntries.length === 0) return ui.alert('No audit entries loaded - run a query first.');
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF('landscape');
    await addLogoToPDF(doc);
    doc.setFontSize(16); doc.text(BIZ_NAME, 148, 15, { align: 'center' });
    doc.setFontSize(10); doc.text('AUDIT LOG', 148, 22, { align: 'center' });
    doc.setFontSize(9); doc.text(formatDateTime(new Date()), 148, 28, { align: 'center' });
    autoTable(doc, {
      startY: 34,
      head: [['When', 'Actor', 'Action', 'Reference', 'Details']],
      body: auditLogEntries.map(e => [formatDateTime(e.timestamp), e.userId, e.action, e.targetReference, e.details ? JSON.stringify(e.details).slice(0, 120) : '-']),
      styles: { fontSize: 7 }, headStyles: { fillColor: [30, 30, 30] }, columnStyles: { 4: { cellWidth: 120 } },
    });
    doc.save(`Audit-Log-${todayStr()}.pdf`);
  };

  const exportExpensesPDF = async () => {
    if (!expenseList || (expenseList.expenses || []).length === 0) return ui.alert('No expenses to export.');
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF();
    await addLogoToPDF(doc);
    doc.setFontSize(16); doc.text(BIZ_NAME, 105, 15, { align: 'center' });
    doc.setFontSize(10); doc.text('EXPENSES', 105, 22, { align: 'center' });
    doc.setFontSize(9); doc.text(`Total: ${pdfMoney(expenseList.total)}`, 105, 28, { align: 'center' });
    autoTable(doc, {
      startY: 34,
      head: [['Date', 'Reference', 'Category', 'Description', 'Amount']],
      body: expenseList.expenses.map(e => [formatDate(e.date), e.reference, e.categoryName, e.description, pdfMoney(e.amount)]),
      styles: { fontSize: 8 }, headStyles: { fillColor: [30, 30, 30] }, columnStyles: { 4: { halign: 'right' } },
    });
    doc.save(`Expenses-${todayStr()}.pdf`);
  };

  // ── Newly-added report exports ─────────────────────────────────────────────

  const exportStockTransfersPDF = async () => {
    if (!stockTransfers || stockTransfers.length === 0) return ui.alert('No transfers to export - load Inventory → Transfers first.');
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF();
    await addLogoToPDF(doc);
    doc.setFontSize(16); doc.text(BIZ_NAME, 105, 15, { align: 'center' });
    doc.setFontSize(10); doc.text('STOCK TRANSFER HISTORY', 105, 22, { align: 'center' });
    doc.setFontSize(9); doc.text(formatDateTime(new Date()), 105, 28, { align: 'center' });
    autoTable(doc, {
      startY: 34,
      head: [['Date', 'Reference', 'Item', 'From', 'To', 'Qty', 'Status', 'By']],
      body: stockTransfers.map(t => [
        formatDate(t.createdAt), t.reference || '-', t.itemName || '-',
        t.fromLocation || '-', t.toLocation || '-', `${t.qtyBase ?? 0} ${t.unit || ''}`.trim(),
        t.status, t.releasedBy || t.approvedBy || t.requestedBy || '-',
      ]),
      styles: { fontSize: 8 }, headStyles: { fillColor: [30, 30, 30] },
    });
    doc.save(`Stock-Transfer-History-${todayStr()}.pdf`);
  };

  // Batches dated by production (goods with no real expiry - beans, etc, FPFO
  // instead of FEFO) flattened out of every inventory item's expiryBatches -
  // a full roast/production log across the whole catalogue, not just one item.
  const exportProductionHistoryPDF = async () => {
    const rows = [];
    for (const item of (inventory || [])) {
      for (const b of (item.expiryBatches || [])) {
        if (!b.productionDate) continue;
        rows.push({ item: item.itemName, date: b.productionDate, qty: b.qty, unit: item.unit, ref: b.reference || '-', received: b.receivedAt });
      }
    }
    if (rows.length === 0) return ui.alert('No batches with a production date recorded yet.');
    rows.sort((a, b) => new Date(b.date) - new Date(a.date));
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF();
    await addLogoToPDF(doc);
    doc.setFontSize(16); doc.text(BIZ_NAME, 105, 15, { align: 'center' });
    doc.setFontSize(10); doc.text('PRODUCTION HISTORY', 105, 22, { align: 'center' });
    doc.setFontSize(9); doc.text(`${rows.length} batch(es) · ${formatDate(new Date())}`, 105, 28, { align: 'center' });
    autoTable(doc, {
      startY: 34,
      head: [['Production Date', 'Item', 'Qty', 'Received', 'Reference']],
      body: rows.map(r => [formatDate(r.date), r.item, `${r.qty} ${r.unit}`, r.received ? formatDate(r.received) : '-', r.ref]),
      styles: { fontSize: 8 }, headStyles: { fillColor: [30, 30, 30] },
    });
    doc.save(`Production-History-${todayStr()}.pdf`);
  };

  // Production Report - reconciled Production Orders (batchNumber, planned vs
  // actual output, and the moisture/variance between them), distinct from
  // exportProductionHistoryPDF above (that one reads Inventory's raw
  // production-dated batches; this one reads the Production Orders
  // themselves, so it's the only report that can show moisture at all).
  const exportProductionOrdersPDF = async () => {
    try {
      const res = await apiFetch('/api/production-orders?fulfillmentStatus=Complete');
      const res2 = await apiFetch('/api/production-orders?fulfillmentStatus=Partial');
      const [d1, d2] = await Promise.all([res.json(), res2.json()]);
      const rows = [...(d1.success ? d1.orders : []), ...(d2.success ? d2.orders : [])];
      if (rows.length === 0) return ui.alert('No reconciled production batches yet - approve and reconcile a batch first.');
      rows.sort((a, b) => new Date(b.reconciledAt) - new Date(a.reconciledAt));
      const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF();
      await addLogoToPDF(doc);
      doc.setFontSize(16); doc.text(BIZ_NAME, 105, 15, { align: 'center' });
      doc.setFontSize(10); doc.text('PRODUCTION REPORT', 105, 22, { align: 'center' });
      doc.setFontSize(9); doc.text(`${rows.length} batch(es) · ${formatDate(new Date())}`, 105, 28, { align: 'center' });
      autoTable(doc, {
        startY: 34,
        head: [['Batch', 'Product', 'Expected', 'Actual', 'Moisture / Variance', 'Status', 'Reconciled']],
        body: rows.map(r => [
          r.batchNumber, r.outputName,
          r.outputQty != null ? `${r.outputQty}${r.outputUnit}` : '-', `${r.actualOutputQty}${r.outputUnit}`,
          r.moistureLossPercent == null ? '-' : r.moistureLossPercent > 0 ? `-${r.moistureLossPercent}% loss${r.moistureBasis === 'input' ? ' (vs materials)' : ''}` : r.moistureLossPercent < 0 ? `+${Math.abs(r.moistureLossPercent)}% over` : '0%',
          r.fulfillmentStatus, r.reconciledAt ? formatDate(r.reconciledAt) : '-',
        ]),
        styles: { fontSize: 8 }, headStyles: { fillColor: [30, 30, 30] },
      });
      doc.save(`Production-Report-${todayStr()}.pdf`);
    } catch { ui.alert('Failed to load production orders for the report.'); }
  };

  // Catalog stock-link audit (log): every product must sell exactly 1 pc of
  // its stock item. A run is a snapshot (rows already worded), so a saved run
  // prints again exactly as it was.
  const renderStockLinkAuditPDF = async (run) => {
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF();
    await addLogoToPDF(doc);
    const applied = run.kind === 'apply';
    doc.setFontSize(16); doc.text(BIZ_NAME, 105, 15, { align: 'center' });
    doc.setFontSize(11); doc.text(applied ? 'CATALOG STOCK LINKS APPLIED' : 'CATALOG STOCK LINK AUDIT', 105, 22, { align: 'center' });
    doc.setFontSize(9);
    doc.text(`1 pc sold must take exactly 1 pc of stock · ${formatDateTime(run.createdAt ? new Date(run.createdAt) : new Date())}${run.by ? ` · ${run.by}` : ''}`, 105, 28, { align: 'center' });
    const rows = run.rows || [];
    autoTable(doc, {
      startY: 34, theme: 'grid', tableWidth: 90, headStyles: { fillColor: [30, 30, 30] }, styles: { fontSize: 9 },
      head: [['Summary', '']],
      body: applied
        ? [['Products linked', String(rows.length)]]
        : [
          ['Products checked', String(run.checked || 0)],
          ['Linked 1 pc = 1 pc', String(run.ok || 0)],
          ['Need attention', String(rows.length)],
          ['With a stock item to link', String(rows.filter(x => x.item).length)],
        ],
      columnStyles: { 1: { halign: 'right', fontStyle: 'bold' } },
    });
    autoTable(doc, {
      startY: (doc.lastAutoTable?.finalY || 34) + 8, theme: 'grid', headStyles: { fillColor: [30, 30, 30] }, styles: { fontSize: 8 },
      head: [['#', 'Product', 'Code', 'Problem', 'Details', 'Link to stock item', 'Status']],
      body: rows.length
        ? rows.map((x, n) => [n + 1, x.product || '-', x.code || '-', x.problem || '-', x.details || '', x.item || '-', x.status || ''])
        : [[{ content: 'No problems found - every catalog product sells exactly 1 pc of its stock.', colSpan: 7, styles: { halign: 'center' } }]],
      columnStyles: { 0: { cellWidth: 7 }, 4: { cellWidth: 62 }, 5: { cellWidth: 34 } },
    });
    const stamp = run.createdAt ? String(run.createdAt).slice(0, 10) : todayStr();
    doc.save(`stock-link-${applied ? 'applied' : 'audit'}-${stamp}.pdf`);
  };

  // review (from the review tab): { pick: productId -> invId, checked: productId -> bool }.
  const exportStockLinkAuditPDF = async (review = null) => {
    const invName = (id) => { const it = (inventory || []).find(x => String(x._id) === String(id)); return it ? `${it.itemName}${it.itemCode ? ` (${it.itemCode})` : ''}` : ''; };
    const res = await apiFetch('/api/products/stock-link-audit');
    const r = await res.json();
    if (!res.ok || !r.success) return ui.alert(r.error || 'Could not run the audit.');
    const KIND = { qty: 'Wrong quantity', 'no-link': 'Not linked', multi: 'Several stock items', missing: 'Stock item not in inventory', relink: 'Stock item not in inventory', shared: 'Shared stock item' };
    const run = {
      kind: 'pdf', checked: r.checked, ok: r.ok,
      rows: r.issues.map(i => {
        const chosen = i.productId ? (review?.pick?.[i.productId] ?? i.itemId) : null;
        const status = !i.productId ? 'By hand' : review ? (review.checked?.[i.productId] && chosen ? 'Ticked to apply' : chosen ? 'Not ticked' : 'Pick one') : (chosen ? 'Suggested' : 'Pick one');
        return { product: i.product || '', code: i.code || '', problem: KIND[i.kind] || i.kind, details: i.message, item: chosen ? (invName(chosen) || i.item || '') : '', status };
      }),
    };
    await renderStockLinkAuditPDF(run);
    // Kept in the review tab's history; a failed save never blocks the PDF.
    try { await apiFetch('/api/products/stock-link-audit/history', { method: 'POST', body: JSON.stringify(run) }); } catch { /* best effort */ }
  };

  const exportMenuItemsPDF = async () => {
    if (!products || products.length === 0) return ui.alert('No menu items to export.');
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF();
    await addLogoToPDF(doc);
    doc.setFontSize(16); doc.text(BIZ_NAME, 105, 15, { align: 'center' });
    doc.setFontSize(10); doc.text(BUSINESS_TYPE === 'log' ? 'CATALOG ITEMS' : 'MENU ITEMS', 105, 22, { align: 'center' });
    // How many can still be made or sold, worked out the same way as the
    // screen's "12 left" / "Out of stock" (from the recipe and the stock on
    // hand). null = nothing in it is counted (no recipe, or only non-stock lines).
    const stockOf = (p) => (typeof getEstimatedStock === 'function' ? getEstimatedStock(p.baseRecipe) : null);
    const rows = products.map(p => ({ p, est: stockOf(p) }));
    const outCount = rows.filter(r => r.est !== null && r.est <= 0).length;
    const lowCount = rows.filter(r => r.est !== null && r.est > 0 && r.est <= 5).length;
    doc.setFontSize(9); doc.text(`${products.length} item(s) · ${formatDate(new Date())}`, 105, 28, { align: 'center' });
    doc.setTextColor(outCount ? 180 : 90, outCount ? 40 : 90, outCount ? 40 : 90);
    doc.text(`${outCount} out of stock · ${lowCount} low (5 or fewer)`, 105, 33, { align: 'center' });
    doc.setTextColor(0);
    // Sizes (small/medium/large) is an fb menu concept - a log item has no
    // sizes at all (always "-"), it has a unit/pack instead (e.g. "1kg",
    // "pcs"). Show whichever actually applies to this business type.
    const lastCol = BUSINESS_TYPE === 'log' ? 'Unit' : 'Sizes';
    const stockText = (est) => (est === null ? '-' : est <= 0 ? 'Out of stock' : String(Math.floor(est)));
    autoTable(doc, {
      startY: 38,
      head: [['Name', 'Category', 'Code', 'Price', 'Stock', 'Available', lastCol]],
      body: rows.map(({ p, est }) => [
        p.name, p.category || '-', p.productCode || '-', pdfMoney(p.basePrice), stockText(est),
        p.isAvailable === false ? 'Removed' : ((est !== null && est <= 0) || p.isOutOfStock || p.stockAvailable === false ? 'No' : 'Yes'),
        BUSINESS_TYPE === 'log' ? (p.baseSize || 'pcs') : ((p.sizes || []).map(s => s.name).join(', ') || '-'),
      ]),
      styles: { fontSize: 8 }, headStyles: { fillColor: [30, 30, 30] },
      columnStyles: { 3: { halign: 'right' }, 4: { halign: 'right', fontStyle: 'bold' } },
      // Out of stock in red, running low in amber - as on the screen.
      didParseCell: (d) => {
        if (d.section === 'head' && (d.column.index === 3 || d.column.index === 4)) d.cell.styles.halign = 'right';
        if (d.section !== 'body') return;
        const est = rows[d.row.index]?.est;
        if (est !== null && est !== undefined && est <= 0) d.cell.styles.textColor = [185, 35, 35];
        else if (est !== null && est !== undefined && est <= 5 && d.column.index === 4) d.cell.styles.textColor = [170, 110, 0];
      },
    });
    doc.save(`Menu-Items-${todayStr()}.pdf`);
  };

  const exportRevolvingFundsPDF = async () => {
    if (!rfFunds || rfFunds.length === 0) return ui.alert('No revolving funds to export.');
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF();
    await addLogoToPDF(doc);
    doc.setFontSize(16); doc.text(BIZ_NAME, 105, 15, { align: 'center' });
    doc.setFontSize(10); doc.text('REVOLVING FUNDS', 105, 22, { align: 'center' });
    doc.setFontSize(9); doc.text(formatDateTime(new Date()), 105, 28, { align: 'center' });
    autoTable(doc, {
      startY: 34,
      head: [['Fund', 'Initial Amount', 'Current Balance', 'Used', 'Status']],
      body: rfFunds.map(f => [f.name, pdfMoney(f.initialAmount), pdfMoney(f.currentBalance), pdfMoney(f.initialAmount - f.currentBalance), f.isActive === false ? 'Closed' : 'Active']),
      styles: { fontSize: 9 }, headStyles: { fillColor: [30, 30, 30] }, columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' } },
    });
    // If one fund's transactions happen to be loaded (drilled into), append them.
    if (rfTxs && rfTxs.length > 0 && rfActiveFund) {
      doc.addPage();
      doc.setFontSize(12); doc.text(`${rfActiveFund.name} - Transactions`, 105, 15, { align: 'center' });
      autoTable(doc, {
        startY: 22,
        head: [['Date', 'Type', 'Description', 'Amount', 'Balance After', 'By']],
        body: rfTxs.map(t => [formatDate(t.date), t.type, t.description, pdfMoney(t.amount), pdfMoney(t.balanceAfter), t.performedBy || '-']),
        styles: { fontSize: 8 }, headStyles: { fillColor: [30, 30, 30] }, columnStyles: { 3: { halign: 'right' }, 4: { halign: 'right' } },
      });
    }
    doc.save(`Revolving-Funds-${todayStr()}.pdf`);
  };

  // One fund's report: a summary on top, then every transaction (oldest first).
  const exportFundPDF = async (fund) => {
    if (!fund?._id) return;
    const all = [];
    for (let page = 1; page <= 200; page++) {
      const d = await (await apiFetch(`/api/revolving-funds/${fund._id}/transactions?page=${page}&limit=50`)).json();
      if (!d.success) return ui.alert(d.error || 'Could not load the fund\'s transactions.');
      all.push(...(d.txs || []));
      if (page >= (d.pages || 1)) break;
    }
    const txs = all.sort((a, b) => new Date(a.date) - new Date(b.date));
    const sum = (f) => txs.filter(f).reduce((s, t) => s + (Number(t.amount) || 0), 0);
    const isOut = (t) => t.type === 'disbursement';
    const live = (t) => t.validation?.status !== 'Rejected';
    const totalOut = sum(t => isOut(t) && live(t));
    const totalIn = sum(t => t.type === 'replenishment');
    const pending = txs.filter(t => isOut(t) && t.validation?.status === 'Unvalidated');
    const rejected = txs.filter(t => isOut(t) && t.validation?.status === 'Rejected');
    const byAcct = {};
    for (const t of txs) if (isOut(t) && live(t)) byAcct[t.categoryCode || '-'] = (byAcct[t.categoryCode || '-'] || 0) + (Number(t.amount) || 0);
    const pct = fund.initialAmount > 0 ? (fund.currentBalance / fund.initialAmount) * 100 : 0;
    const first = txs[0]?.date, last = txs[txs.length - 1]?.date;

    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF();
    await addLogoToPDF(doc);
    doc.setFontSize(16); doc.text(BIZ_NAME, 105, 15, { align: 'center' });
    doc.setFontSize(11); doc.text(`REVOLVING FUND REPORT - ${String(fund.name || '').toUpperCase()}`, 105, 22, { align: 'center', maxWidth: 180 });
    doc.setFontSize(8.5); doc.setTextColor(110);
    doc.text(`${fund.description ? `${fund.description}  ·  ` : ''}${first ? `${formatDate(first)} to ${formatDate(last)}  ·  ` : ''}Printed ${formatDateTime(new Date())}`, 105, 28, { align: 'center', maxWidth: 180 });
    doc.setTextColor(0);

    // ── Summary
    doc.setFontSize(11); doc.setFont(undefined, 'bold'); doc.text('Summary', 14, 37); doc.setFont(undefined, 'normal');
    autoTable(doc, {
      startY: 40, theme: 'plain', styles: { fontSize: 9, cellPadding: 1.6 }, columnStyles: { 0: { cellWidth: 70, textColor: 90 }, 1: { halign: 'right', fontStyle: 'bold' } },
      body: [
        ['Initial amount', pdfMoney(fund.initialAmount)],
        ['Total spent (out)', pdfMoney(totalOut)],
        ['Total replenished (in)', pdfMoney(totalIn)],
        ['Current balance', `${pdfMoney(fund.currentBalance)}  (${pct.toFixed(0)}% remaining)`],
        ['To replenish to full', pdfMoney(Math.max(0, fund.initialAmount - fund.currentBalance))],
        ['Transactions', `${txs.length}  (${txs.filter(isOut).length} out, ${txs.filter(t => t.type === 'replenishment').length} in)`],
        ['Receipts not yet validated', pending.length ? `${pending.length}  ·  ${pdfMoney(sum(t => pending.includes(t)))}` : 'None'],
        ...(rejected.length ? [['Rejected spends (owed back)', `${rejected.length}  ·  ${pdfMoney(sum(t => rejected.includes(t)))}`]] : []),
        ['Status', fund.isActive === false ? 'Closed' : 'Active'],
      ],
      margin: { left: 14, right: 14 },
    });
    if (Object.keys(byAcct).length) {
      autoTable(doc, {
        startY: (doc.lastAutoTable?.finalY || 40) + 4,
        head: [['Spent by account', 'Amount', 'Share']],
        body: Object.entries(byAcct).sort((a, b) => b[1] - a[1]).map(([code, amt]) => [code, pdfMoney(amt), totalOut ? `${((amt / totalOut) * 100).toFixed(1)}%` : '-']),
        foot: [['Total', pdfMoney(totalOut), '100%']],
        styles: { fontSize: 8.5 }, headStyles: { fillColor: [30, 30, 30] }, footStyles: { fillColor: [70, 70, 70], textColor: 255 },
        columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' } }, margin: { left: 14, right: 14 },
      });
    }

    // ── Detail
    let y = (doc.lastAutoTable?.finalY || 60) + 10;
    if (y > doc.internal.pageSize.getHeight() - 30) { doc.addPage(); y = 18; }
    doc.setFontSize(11); doc.setFont(undefined, 'bold'); doc.text('Transactions', 14, y); doc.setFont(undefined, 'normal');
    autoTable(doc, {
      startY: y + 3,
      head: [['Date', 'Type', 'Description', 'Payee / Ref', 'By', 'Receipt', 'Out', 'In', 'Balance']],
      body: txs.length ? txs.map(t => [
        formatDate(t.date),
        isOut(t) ? 'Out' : t.type === 'replenishment' ? 'In' : 'Adj.',
        t.description || '',
        [t.payee, t.refNo].filter(Boolean).join(' · ') || '-',
        t.performedBy || '-',
        isOut(t) ? (t.validation?.status || 'Validated') : '',
        isOut(t) ? pdfMoney(t.amount) : '',
        isOut(t) ? '' : pdfMoney(t.amount),
        pdfMoney(t.balanceAfter ?? 0),
      ]) : [[{ content: 'No transactions yet.', colSpan: 9 }]],
      foot: [['', '', '', '', '', 'Totals', pdfMoney(totalOut), pdfMoney(totalIn), pdfMoney(fund.currentBalance)]],
      styles: { fontSize: 7.5, cellPadding: 1.5 }, headStyles: { fillColor: [30, 30, 30] }, footStyles: { fillColor: [70, 70, 70], textColor: 255 },
      columnStyles: { 2: { cellWidth: 42 }, 6: { halign: 'right' }, 7: { halign: 'right' }, 8: { halign: 'right' } },
      margin: { left: 10, right: 10 },
    });
    const pages = doc.internal.getNumberOfPages();
    for (let i = 1; i <= pages; i++) { doc.setPage(i); doc.setFontSize(7.5); doc.setTextColor(130); doc.text(`Page ${i} of ${pages}`, 200, 290, { align: 'right' }); }
    doc.save(`Revolving-Fund_${String(fund.name || 'fund').replace(/[^A-Za-z0-9-]+/g, '-')}_${todayStr()}.pdf`);
  };

  const exportPricingMasterlistPDF = async () => {
    if (!products || products.length === 0) return ui.alert('No products to export.');
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF();
    await addLogoToPDF(doc);
    doc.setFontSize(16); doc.text(BIZ_NAME, 105, 15, { align: 'center' });
    doc.setFontSize(10); doc.text('PRODUCT PRICING MASTERLIST', 105, 22, { align: 'center' });
    doc.setFontSize(9); doc.text(`${products.length} item(s) · ${formatDate(new Date())}`, 105, 28, { align: 'center' });
    autoTable(doc, {
      startY: 34,
      head: [['Name', 'Category', 'Price', 'Cost', 'Margin']],
      body: products.map(p => {
        const cost = p.costOverride != null ? p.costOverride : (calcRecipeCost(p.baseRecipe) || 0);
        const margin = p.basePrice > 0 ? ((p.basePrice - cost) / p.basePrice) * 100 : 0;
        return [p.name, p.category || '-', pdfMoney(p.basePrice), pdfMoney(cost), `${margin.toFixed(1)}%`];
      }),
      styles: { fontSize: 8 }, headStyles: { fillColor: [30, 30, 30] }, columnStyles: { 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' } },
    });
    doc.save(`Pricing-Masterlist-${todayStr()}.pdf`);
  };

  const exportPriceTiersPDF = async () => {
    if (!pricingTable.tiers || pricingTable.tiers.length === 0) return ui.alert('No price tiers set up yet - open Pricing Control first (or Super Admin → Price Tiers) so this can load.');
    const { jsPDF, autoTable } = await loadPdfLibs(); const doc = new jsPDF('landscape');
    await addLogoToPDF(doc);
    doc.setFontSize(16); doc.text(BIZ_NAME, 148, 15, { align: 'center' });
    doc.setFontSize(10); doc.text('MARKET SEGMENT PRICING', 148, 22, { align: 'center' });
    doc.setFontSize(9); doc.text(`${pricingTable.tiers.length} tier(s) · ${formatDate(new Date())}`, 148, 28, { align: 'center' });
    autoTable(doc, {
      startY: 34,
      head: [['Product', 'List Price', ...pricingTable.tiers.map(t => t.name)]],
      body: (pricingTable.products || []).map(p => [
        p.name, pdfMoney(p.basePrice),
        ...pricingTable.tiers.map(t => pdfMoney(t.prices?.[String(p._id)] ?? p.basePrice)),
      ]),
      styles: { fontSize: 8 }, headStyles: { fillColor: [30, 30, 30] },
    });
    doc.save(`Market-Segment-Pricing-${todayStr()}.pdf`);
  };

  return {
    exportArPDF, exportApPDF, exportPaymentsPDF, exportProfitByCategoryPDF, exportMenuEngineeringPDF, exportVariancePDF, exportCommissionsPDF, exportBillsPDF,
    exportAuditLogPDF, exportExpensesPDF, exportStockTransfersPDF, exportProductionHistoryPDF, exportProductionOrdersPDF, exportMenuItemsPDF, exportStockLinkAuditPDF, renderStockLinkAuditPDF, exportRevolvingFundsPDF, exportPricingMasterlistPDF,
    exportPriceTiersPDF, exportFundPDF,
  };
}
