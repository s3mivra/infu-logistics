// One export/template endpoint for every dataset, driven by lib/dataSets.js.
//
// Rather than a bespoke route per screen, the registry says which columns a
// dataset has and how to turn a document into a row. Two consequences worth
// having:
//
//   * the TEMPLATE is the export with no rows, so the two can never disagree
//     about columns - the usual cause of "downloaded the template, filled it
//     in, every row rejected";
//   * a new dataset is a registry entry, not a new route to secure, paginate
//     and get wrong.
//
// Rows are returned as JSON (headers + arrays) and the client turns them into
// a workbook, which keeps xlsx off the server entirely.
import { businessDateStr } from '../lib/businessTime.js';
import { captureError } from '../lib/errorLog.js';
import {
  DATASETS, accountBalanceRows, ACCOUNT_BALANCE_COLUMNS,
  buildValidValues, VALID_VALUE_COLUMNS,
} from '../lib/dataSets.js';
import { dayStart, dayEnd } from '../lib/reportRange.js';

export default function registerDataExport(ctx) {
  const {
    app, mongoose, IS_PROD, BUSINESS_TYPE, tenantScope,
    verifyToken, requireStaff, requirePermission,
    ACCOUNTS, CUSTOM_META, acctMeta, EXPENSE_CATEGORIES,
    JournalEntry, Supplier, StockCategory,
    BILL_STATUSES, PO_STATUSES, ADVANCE_STATUSES, ADVANCE_TYPES,
    FIXED_ASSET_STATUSES, FIXED_ASSET_CLASSES,
  } = ctx;

  // Exports carry costs, margins and client terms, so they sit behind the same
  // gate as the reports they duplicate - not merely "is staff".
  const canExport = [requireStaff, requirePermission('accounting.view')];

  const MAX_ROWS = 20000;

  // Only these models are scoped by businessType; the rest are global to the
  // deployment (see the menu-backup notes - scoping them returns nothing).
  const SCOPED = new Set(['Inventory', 'Product', 'Order', 'Category', 'Bill', 'CheckVoucher', 'Advance', 'PurchaseOrder', 'FixedAsset', 'Reservation']);

  const scopeFor = (modelName, req) =>
    (SCOPED.has(modelName) ? { businessType: BUSINESS_TYPE, ...tenantScope(req) } : {});

  // ── What can be exported ───────────────────────────────────────────────────
  app.get('/api/export/datasets', verifyToken, ...canExport, async (req, res) => {
    res.json({
      success: true,
      // Template-only sets (the setup workbook's accounting sheets) carry data
      // in; there is nothing of theirs to export on its own.
      datasets: Object.entries(DATASETS).filter(([, d]) => !d.templateOnly).map(([key, d]) => ({
        key, label: d.label, importable: !!d.importable, dateFiltered: !!d.dateField,
        columns: d.columns,
      })),
    });
  });

  // ── Valid values: the reference sheet that ships with a template ───────────
  app.get('/api/export/valid-values', verifyToken, ...canExport, async (req, res) => {
    try {
      const [suppliers, stockCats] = await Promise.all([
        Supplier.find({}, { name: 1 }).sort({ name: 1 }).lean().catch(() => []),
        StockCategory ? StockCategory.find({}, { name: 1 }).sort({ name: 1 }).lean().catch(() => []) : [],
      ]);
      // Every non-parent, non-COGS expense account, custom ones included - the
      // same set the expense picker offers, so the sheet cannot list a value
      // the importer would then reject.
      const expenseCategories = [];
      const consider = (code, meta) => {
        if (!meta || meta.type !== 'expense' || meta.isParent || meta.cogs) return;
        if (meta.isActive === false) return;
        const friendly = EXPENSE_CATEGORIES.find(c => c.code === code);
        expenseCategories.push({ code, label: friendly?.label || meta.name });
      };
      for (const [code, meta] of Object.entries(ACCOUNTS)) consider(code, meta);
      for (const [code, meta] of CUSTOM_META.entries()) if (!ACCOUNTS[code]) consider(code, meta);
      expenseCategories.sort((a, b) => a.code.localeCompare(b.code));

      const table = buildValidValues({
        expenseCategories,
        // Exactly what the expense form offers, so the sheet cannot list a
        // tender the importer would reject.
        paymentMethods: ['Cash on Hand', 'Bank Transfer', 'GCash', 'Maya', 'Maribank', 'On Account'],
        stockCategories: stockCats.map(c => c.name).filter(Boolean),
        suppliers: suppliers.map(s => s.name).filter(Boolean),
        units: ['g', 'kg', 'ml', 'L', 'pcs'],
        statuses: {
          bill: BILL_STATUSES, po: PO_STATUSES,
          advance: ADVANCE_STATUSES, advanceType: ADVANCE_TYPES,
          voucher: ['Issued', 'Voided'],
          assetStatus: FIXED_ASSET_STATUSES,
          assetClasses: Object.entries(FIXED_ASSET_CLASSES).map(([c, v]) => `${c} - ${v.name}`),
        },
      });

      res.json({
        success: true,
        columns: VALID_VALUE_COLUMNS,
        rows: table.map(t => [t.dataset, t.column, t.values.join(' | '), t.note]),
        table,
      });
    } catch (err) {
      (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
    }
  });

  // ── The value table: every account with its balance ───────────────────────
  app.get('/api/export/account-balances', verifyToken, ...canExport, async (req, res) => {
    try {
      const match = {};
      if (req.query.asOf) match.date = { $lte: dayEnd(req.query.asOf) };
      const agg = await JournalEntry.aggregate([
        ...(Object.keys(match).length ? [{ $match: match }] : []),
        { $unwind: '$lines' },
        { $group: {
          _id: '$lines.accountCode',
          debit: { $sum: { $ifNull: ['$lines.debit', 0] } },
          credit: { $sum: { $ifNull: ['$lines.credit', 0] } },
        } },
      ]);
      const totals = Object.fromEntries(agg.map(a => [a._id, { debit: a.debit, credit: a.credit }]));
      const rows = accountBalanceRows(totals, acctMeta);
      res.json({
        success: true,
        columns: ACCOUNT_BALANCE_COLUMNS,
        rows: rows.map(r => [r.code, r.name, r.type, r.debit, r.credit, r.balance, r.side]),
        accounts: rows,
      });
    } catch (err) {
      (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
    }
  });

  // ── Export one dataset (or its empty template) ────────────────────────────
  app.get('/api/export/:dataset', verifyToken, ...canExport, async (req, res) => {
    try {
      const key = req.params.dataset;
      const def = DATASETS[key];
      if (!def) return res.status(404).json({ success: false, error: `Unknown dataset "${key}".` });

      // template=1 returns the sheet to FILL IN, which is not the same list
      // as the sheet that comes OUT. An export carries codes the system
      // assigned and balances it derived; a template has to carry what a
      // person must supply. Handing someone the export columns meant they
      // filled in fields nothing reads and never saw the ones that are
      // required - see the note at the top of lib/dataSets.js.
      if (req.query.template === '1') {
        const spec = def.importSpec;
        if (!spec) {
          // Export-only dataset. Still answer, so a caller that asks gets the
          // headers rather than an error, but say plainly there is no import.
          return res.json({
            success: true, dataset: key, label: def.label, columns: def.columns,
            rows: [], template: true, importable: false,
            note: `${def.label} is export-only - there is no import for it.`,
          });
        }
        return res.json({
          success: true, dataset: key, label: def.label, template: true, importable: true,
          columns: spec.columns.map(c => c.name),
          // One filled-in row, so the shape of a real entry is visible rather
          // than described. The client writes it as an example and says so.
          example: spec.columns.map(c => c.example ?? ''),
          intro: spec.intro || '',
          endpoint: spec.endpoint,
          fields: spec.columns.map(c => ({
            name: c.name, required: !!c.required, note: c.note || '', example: c.example ?? '',
          })),
          rows: [],
        });
      }

      let Model;
      try { Model = mongoose.model(def.model); }
      catch { return res.json({ success: true, dataset: key, label: def.label, columns: def.columns, rows: [] }); }

      const q = scopeFor(def.model, req);
      if (def.dateField && (req.query.start || req.query.end)) {
        q[def.dateField] = {};
        if (req.query.start) q[def.dateField].$gte = dayStart(req.query.start);
        if (req.query.end) q[def.dateField].$lte = dayEnd(req.query.end);
      }

      const limit = Math.min(MAX_ROWS, Math.max(1, parseInt(req.query.limit) || 5000));
      const docs = await Model.find(q).sort(def.sort || { _id: -1 }).limit(limit).lean();

      // Opt-in: datasets that cost recipes read ingredient costs as they are
      // NOW. A recipe line carries a cost snapshot from the day the ingredient
      // was added, and pricing a menu on stale snapshots is how a margin looks
      // healthy for months after the supplier raised the price. Loaded once
      // per export, not per product.
      let inv = null;
      if (def.withInventory) {
        const items = await mongoose.model('Inventory')
          .find(scopeFor('Inventory', req), { itemName: 1, unitCost: 1, unit: 1, packSize: 1, unitMultiplier: 1, displayUnit: 1 })
          .lean();
        inv = {
          byId: new Map(items.map(i => [String(i._id), i])),
          // Name fallback mirrors how a sale resolves an ingredient with no
          // stock link (resolveIngInvId in orders.js), so the export costs a
          // recipe the same way the till will.
          byName: new Map(items.map(i => [String(i.itemName || '').toUpperCase(), i])),
        };
      }

      // Stock categories are linked to item codes: a category's prefix is the
      // code with its 4-digit sequence removed (G10001 -> G1), the same rule
      // the "next code" generator uses. An fb import never stores a category
      // on the item, so without this every row exported a blank Category even
      // though the code already says which section it belongs to.
      // Both business types group stock into stock categories. The difference
      // is what they are shared with: in log the stock item IS the catalogue
      // entry, so stock and menu share one set of categories; in fb the menu
      // has its own product categories and stock keeps a separate set. Either
      // way the inventory export carries the stock category.
      if (def.withStockCategories && StockCategory) {
        const cats = await StockCategory
          .find({ businessType: BUSINESS_TYPE, isActive: { $ne: false } }, { name: 1, prefix: 1 })
          .lean().catch(() => []);
        const withPrefix = cats
          .filter(c => c.prefix)
          .map(c => ({ name: c.name, prefix: String(c.prefix).toUpperCase().trim() }))
          // Longest first, so G10 wins over G1 for a code that matches both.
          .sort((a, b) => b.prefix.length - a.prefix.length);
        const categoryForCode = (code) => {
          const c = String(code || '').toUpperCase().trim();
          if (!c || !withPrefix.length) return '';
          const derived = c.length > 4 && /^\d{4}$/.test(c.slice(-4)) ? c.slice(0, -4) : '';
          const exact = derived && withPrefix.find(x => x.prefix === derived);
          if (exact) return exact.name;
          const hit = withPrefix.find(x => c.startsWith(x.prefix));
          return hit ? hit.name : '';
        };
        inv = { ...(inv || {}), categoryForCode, useCategories: true };
      }

      // In log the stock item IS the catalog product, so the inventory
      // sheet's SRP and cost are the catalog's.
      if (def.withCatalog && BUSINESS_TYPE === 'log') {
        const prods = await mongoose.model('Product')
          .find({ ...scopeFor('Product', req), isArchived: { $ne: true } }, { basePrice: 1, costOverride: 1, baseRecipe: 1 })
          .lean().catch(() => []);
        const catalogOf = new Map();
        for (const p of prods) {
          const lines = (p.baseRecipe || []).filter(l => !l?.nonStock && l?.invId);
          if (lines.length !== 1 || !(Number(lines[0].qty) > 0)) continue;
          const k = String(lines[0].invId);
          // 1 pc of the product is 1 pc (one pack) of its stock item.
          if (!catalogOf.has(k)) catalogOf.set(k, { price: Number(p.basePrice) || 0, cost: Number(p.costOverride) || 0 });
        }
        inv = { ...(inv || {}), catalogOf, perPcSrp: true };
      }

      let rows;
      if (key === 'expenses') {
        // Expenses are journal entries whose debit side is an expense account,
        // so they are filtered and flattened here rather than mapped 1:1.
        const isExpense = (code) => {
          const m = acctMeta(code);
          return m && m.type === 'expense' && !m.isParent && !m.cogs;
        };
        rows = [];
        for (const e of docs) {
          const debitLine = (e.lines || []).find(l => (l.debit || 0) > 0 && isExpense(l.accountCode));
          if (!debitLine) continue;
          const credLine = (e.lines || []).find(l => (l.credit || 0) > 0);
          rows.push([
            businessDateStr(e.date), e.reference || '',
            debitLine.accountCode, debitLine.accountName || '',
            Math.round((debitLine.debit || 0) * 100) / 100,
            credLine?.accountName || '', e.description || '',
          ]);
        }
      } else if (def.buildRows) {
        // Whole-list builder, for a sheet whose rows depend on each other -
        // the inventory export puts a category header row before each group,
        // which no per-item row function can know to do.
        rows = def.buildRows(docs, inv);
      } else if (def.expand) {
        // Called explicitly rather than passed straight to flatMap/map, which
        // would hand the array index in as the second argument.
        rows = docs.flatMap(d => def.expand(d, inv));
      } else {
        rows = docs.map(d => def.toRow(d, inv));
      }

      res.json({
        success: true, dataset: key, label: def.label,
        // A dataset may drop columns that mean nothing for this business type,
        // so an fb sheet is not padded with a category that never exists.
        columns: def.columnsFor ? def.columnsFor(inv) : def.columns, rows,
        ...(def.sheetName ? { sheetName: def.sheetName } : {}),
        ...(def.extraSheets ? { extraSheets: def.extraSheets(docs) } : {}),
        // Said plainly: a clipped export must never be mistaken for the whole set.
        truncated: docs.length === limit, limit,
      });
    } catch (err) {
      (captureError(req, err), res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }));
    }
  });
}
