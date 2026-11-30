// Stock items to tap into a recipe, under the search box: by category, with
// the ones already in the recipe ticked.
import { useMemo, useState } from 'react';
import { Check, Plus } from 'lucide-react';

const PAGE = 40;
const chip = 'rounded-full border text-xs font-bold transition min-h-[36px] px-3 inline-flex items-center gap-1.5 max-w-full';

export default function StockChips({ inventory = [], used, onTap, stockText }) {
  const [cat, setCat] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const cats = useMemo(() => [...new Set(inventory.map((i) => i.stockCategory).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [inventory]);
  const items = useMemo(() => inventory.filter((i) => !cat || i.stockCategory === cat)
    .sort((a, b) => String(a.itemName || '').localeCompare(String(b.itemName || ''))), [inventory, cat]);
  if (!inventory.length) return null;
  const pickCat = (c) => { setCat(c); setLimit(PAGE); };

  return (
    <div className="rounded-xl border border-white/10 p-2 space-y-2">
      <p className="text-[11px] text-fg/70 px-1">Or tap an item to add it, then type its amount above.</p>
      {cats.length > 0 && (
        <div role="group" aria-label="Stock category" className="flex gap-1.5 overflow-x-auto pb-1">
          {['', ...cats].map((c) => (
            <button key={c || 'all'} type="button" onClick={() => pickCat(c)} aria-pressed={cat === c}
              className={`${chip} shrink-0 ${cat === c ? 'bg-brand text-on-brand border-brand' : 'bg-white/5 text-fg/75 border-white/10 hover:text-fg'}`}>{c || 'All'}</button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-1.5 max-h-56 overflow-y-auto">
        {items.slice(0, limit).map((i) => {
          const on = used.has(`inv:${i._id}`);
          return (
            <button key={i._id} type="button" onClick={() => onTap(String(i._id))} aria-pressed={on} title={i.itemCode || undefined}
              className={`${chip} ${on ? 'bg-brand/15 text-brand-text border-brand/40' : 'bg-white/5 text-fg/85 border-white/10 hover:bg-white/10'}`}>
              {on ? <Check size={12} className="shrink-0" /> : <Plus size={12} className="shrink-0" />}
              <span className="truncate">{i.itemName}</span>
              {stockText && <span className={`shrink-0 font-normal ${i.stockQty > 0 ? 'opacity-70' : 'text-danger'}`}>{stockText(i)}</span>}
            </button>
          );
        })}
        {items.length > limit && (
          <button type="button" onClick={() => setLimit((n) => n + PAGE)} className={`${chip} text-brand-text border-transparent hover:underline`}>
            Show more ({items.length - limit})
          </button>
        )}
      </div>
    </div>
  );
}
