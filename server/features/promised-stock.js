// Which open orders are keeping stock from clients, item by item. Reads only.
import { captureError } from '../lib/errorLog.js';
import { requireAnyPermission as permitAny } from '../lib/authz.js';
import { committedStock, freeStock, payState, UNPAID_HOURS } from '../lib/clientStock.js';

export default function registerPromisedStock(ctx) {
  const { app, mongoose, IS_PROD, BUSINESS_TYPE, tenantScope, verifyToken, requireStaff, baseUnitsPerSale } = ctx;
  app.get('/api/stock/promised', verifyToken, requireStaff, permitAny('orders.view', 'orders.manage'), async (req, res) => {
    try {
      const scope = { businessType: BUSINESS_TYPE, ...tenantScope(req) };
      const lines = [];
      const taken = await committedStock({ mongoose, scope, unitsPerSale: baseUnitsPerSale, lines });
      const inv = await mongoose.model('Inventory').find({ _id: { $in: [...taken.keys()] } }).lean();
      const items = inv.map((i) => {
        const id = String(i._id);
        const per = baseUnitsPerSale({ name: i.itemName }, i) || 1;   // shown in what is sold, not grams
        const units = (n) => Math.round((n / per) * 100) / 100;
        const orders = lines.filter((l) => l.invId === id).map(({ qty, order: o }) => ({
          _id: o._id, orderNumber: o.orderNumber, billingNumber: o.billingNumber || '', customerName: o.customerName || 'Walk-in', status: o.status, createdAt: o.createdAt, total: o.total, paymentMethod: o.paymentMethod, byClient: !!o.placedByClient,
          state: payState(o), qty: units(qty), freesAt: o.status === 'Pending' ? new Date(new Date(o.createdAt).getTime() + UNPAID_HOURS * 3600000) : null,
        })).sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
        const of = (...s) => Math.round(orders.filter((o) => s.includes(o.state)).reduce((t, o) => t + o.qty, 0) * 100) / 100;
        return { invId: id, itemName: i.itemName, itemCode: i.itemCode || '', stock: units(Number(i.stockQty) || 0), held: units(Number(i.reservedQty) || 0), promised: units(taken.get(id)), left: Math.floor(Math.max(0, freeStock(i) - taken.get(id)) / per + 1e-9),
          unpaid: of('unpaid'), sentUnpaid: of('sent unpaid'), paid: of('paid'), orders };
      }).sort((a, b) => a.left - b.left || String(a.itemName).localeCompare(String(b.itemName)));
      res.json({ success: true, items, hours: UNPAID_HOURS });
    } catch (err) { captureError(req, err); res.status(500).json({ success: false, error: IS_PROD ? 'Internal server error' : err.message }); }
  });
}
