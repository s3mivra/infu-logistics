// Products to tap onto a purchase order: the chosen supplier's first, with
// another supplier's products or all stock one choice away.
import { useState } from 'react';
import { Check, Plus } from 'lucide-react';
import { lineId, prefillFor, supplierProducts } from './poPicker.js';

const PAGE = 40;

export default function PoPicker({ suppliers, supplier, inventory, lines, onTap, units, stockText, money }) {
  const [source, setSource] = useState('');   // '' = this supplier (or all stock), 'all', or another supplier's id
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const others = suppliers.filter((s) => s.isActive !== false && String(s._id) !== String(supplier?._id));
  const other = others.find((s) => String(s._id) === source);
  const all = source === 'all' || (!other && !supplier);
  const items = all
    ? inventory.map((i) => ({ id: `inv:${i._id}`, inv: i, name: i.itemName || '' })).sort((a, b) => a.name.localeCompare(b.name))
    : supplierProducts(other || supplier, inventory);
  const n = q.trim().toLowerCase();
  const shown = n ? items.filter((x) => `${x.name} ${x.inv?.itemCode || ''}`.toLowerCase().includes(n)) : items;
  const on = new Set(lines.map(lineId));
  const btn = (active) => `text-xs font-bold px-3 py-2 rounded-lg border ${active ? 'bg-brand text-on-brand border-brand' : 'bg-white/5 text-fg/75 border-white/10 hover:text-fg'}`;
  const choose = (v) => { setSource(v); setLimit(PAGE); };

  return (
    <div className="rounded-xl border border-white/10 p-3 space-y-2 mb-2">
      <div className="flex flex-wrap gap-1.5 items-center">
        {supplier && <button type="button" onClick={() => choose('')} aria-pressed={!all && !other} className={btn(!all && !other)}>{supplier.name}</button>}
        <button type="button" onClick={() => choose('all')} aria-pressed={all} className={btn(all)}>All stock</button>
        {others.length > 0 && (
          <select value={other ? source : ''} onChange={(e) => choose(e.target.value)} aria-label="Another supplier's products"
            className="bg-white/5 border border-white/10 rounded-lg px-2 py-2 text-xs text-fg max-w-[200px]">
            <option value="">Another supplier…</option>
            {others.map((s) => <option key={s._id} value={s._id}>{s.name}</option>)}
          </select>
        )}
        <input type="search" value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }} placeholder="Find a product…" aria-label="Find a product"
          className="bg-white/5 border border-white/10 rounded-lg px-2 py-2 text-xs text-fg outline-none focus:border-brand flex-1 min-w-[140px]" />
      </div>
      {shown.length === 0 && (
        <p className="text-xs text-fg/70">{n ? `No product matches "${q.trim()}" here.` : 'Nothing recorded for this supplier yet - pick from All stock. What you order is added to their products.'}</p>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-64 overflow-y-auto">
        {shown.slice(0, limit).map((x) => {
          const added = on.has(x.id);
          const cost = x.inv ? prefillFor(x.inv, supplier, units).unitCost : x.entry?.unitCost;
          return (
            <button key={x.id} type="button" onClick={() => onTap(x)} aria-pressed={added}
              className={`flex items-center gap-2 text-left rounded-lg border px-3 py-2 min-h-[44px] ${added ? 'bg-brand/15 border-brand/40' : 'bg-white/5 border-white/10 hover:bg-white/10'}`}>
              {added ? <Check size={14} className="shrink-0 text-brand-text" /> : <Plus size={14} className="shrink-0 text-fg/70" />}
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-bold text-fg truncate">{x.name}</span>
                <span className={`block text-[11px] ${x.inv && !(x.inv.stockQty > 0) ? 'text-danger' : 'text-fg/65'}`}>{x.inv ? stockText(x.inv) : 'Not in stock list'}</span>
              </span>
              {Number(cost) > 0 && <span className="text-xs tabular-nums text-fg/80 shrink-0">{money(cost)}</span>}
            </button>
          );
        })}
      </div>
      {shown.length > limit && <button type="button" onClick={() => setLimit((v) => v + PAGE)} className="text-xs font-bold text-brand-text hover:underline">Show more ({shown.length - limit})</button>}
    </div>
  );
}
