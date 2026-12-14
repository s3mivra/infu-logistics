import { useState } from 'react';

// #7 - manage Storage Locations and Stock Categories. Pure CRUD over the
// context-provided save/delete handlers; kept in its own component so the small
// add/edit form state doesn't bloat InventoryTab.
export default function StockTaxonomyPanel({
  stockLocations = [], stockCategories = [],
  saveStockLocation, deleteStockLocation, saveStockCategory, deleteStockCategory,
  backfillStockCategoryPrefixes, renumberStockCategory,
}) {
  const [backfilling, setBackfilling] = useState(false);
  const [renumberingId, setRenumberingId] = useState(null);
  const [locName, setLocName] = useState('');
  const [locNote, setLocNote] = useState('');
  const [catName, setCatName] = useState('');
  const [catPrefix, setCatPrefix] = useState('');
  const [busy, setBusy] = useState(false);
  // Inline edit - { id, name, note } for a location or { id, name, prefix } for
  // a category. Only one row editable at a time.
  const [editLoc, setEditLoc] = useState(null);
  const [editCat, setEditCat] = useState(null);

  const addLoc = async () => {
    if (!locName.trim() || busy) return;
    setBusy(true);
    const ok = await saveStockLocation({ name: locName.trim(), note: locNote.trim() });
    setBusy(false);
    if (ok) { setLocName(''); setLocNote(''); }
  };
  const addCat = async () => {
    if (!catName.trim() || busy) return;
    setBusy(true);
    const ok = await saveStockCategory({ name: catName.trim(), prefix: catPrefix.trim() });
    setBusy(false);
    if (ok) { setCatName(''); setCatPrefix(''); }
  };
  const saveEditLoc = async () => {
    if (!editLoc?.name?.trim() || busy) return;
    setBusy(true);
    const ok = await saveStockLocation({ name: editLoc.name.trim(), note: (editLoc.note || '').trim() }, editLoc.id);
    setBusy(false);
    if (ok) setEditLoc(null);
  };
  const saveEditCat = async () => {
    if (!editCat?.name?.trim() || busy) return;
    setBusy(true);
    const ok = await saveStockCategory({ name: editCat.name.trim(), prefix: (editCat.prefix || '').trim() }, editCat.id);
    setBusy(false);
    if (ok) setEditCat(null);
  };

  const card = 'bg-surface border border-white/10 rounded-xl p-4';
  const input = 'w-full bg-page-bg border border-white/10 rounded p-2 text-fg text-sm outline-none focus:border-accent';
  const rowBtn = 'text-[10px] font-bold uppercase tracking-wider px-2.5 py-1.5 rounded transition min-h-[32px]';

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {/* Storage locations */}
      <div className={card}>
        <h3 className="text-white font-black uppercase tracking-wider text-sm mb-3">Storage Locations</h3>
        <div className="flex flex-col sm:flex-row gap-2 mb-3">
          <input value={locName} onChange={e => setLocName(e.target.value)} placeholder="Location name (e.g. Main Warehouse)" className={input} />
          <input value={locNote} onChange={e => setLocNote(e.target.value)} placeholder="Note (optional)" className={input} />
          <button onClick={addLoc} disabled={busy || !locName.trim()} className="bg-accent text-on-brand px-4 py-2 rounded font-bold text-xs uppercase tracking-wider disabled:opacity-40 shrink-0 min-h-[40px]">Add</button>
        </div>
        {stockLocations.length === 0 ? (
          <p className="text-white/70 text-xs py-4 text-center uppercase tracking-widest">No locations yet - add the places you keep stock (store, warehouse, kitchen)</p>
        ) : (
          <ul className="divide-y divide-white/5">
            {stockLocations.map(l => (
              editLoc?.id === l._id ? (
                <li key={l._id} className="py-2.5 flex flex-col sm:flex-row gap-2">
                  <input autoFocus value={editLoc.name} onChange={e => setEditLoc(s => ({ ...s, name: e.target.value }))} placeholder="Location name" className={input} />
                  <input value={editLoc.note} onChange={e => setEditLoc(s => ({ ...s, note: e.target.value }))} placeholder="Note (optional)" className={input} />
                  <div className="flex gap-1.5 shrink-0">
                    <button onClick={saveEditLoc} disabled={busy || !editLoc.name.trim()} className={`${rowBtn} bg-accent text-on-brand disabled:opacity-40`}>Save</button>
                    <button onClick={() => setEditLoc(null)} className={`${rowBtn} bg-white/5 text-white/70 hover:bg-white/10`}>Cancel</button>
                  </div>
                </li>
              ) : (
                <li key={l._id} className="flex items-center justify-between py-2.5 gap-2">
                  <div className="min-w-0">
                    <p className="text-white font-bold text-sm truncate">{l.name}{l.isActive === false && <span className="ml-2 text-[10px] text-danger uppercase">inactive</span>}</p>
                    {l.note && <p className="text-white/50 text-[11px] truncate">{l.note}</p>}
                  </div>
                  <div className="flex gap-1.5 shrink-0">
                    <button onClick={() => setEditLoc({ id: l._id, name: l.name, note: l.note || '' })} className={`${rowBtn} bg-white/5 text-white/70 hover:bg-white/10`}>Edit</button>
                    <button onClick={() => saveStockLocation({ isActive: l.isActive === false }, l._id)} className={`${rowBtn} bg-white/5 text-white/70 hover:bg-white/10`}>{l.isActive === false ? 'Enable' : 'Disable'}</button>
                    <button onClick={() => deleteStockLocation(l._id)} className={`${rowBtn} bg-red-500/10 text-danger hover:bg-red-500/20`}>Del</button>
                  </div>
                </li>
              )
            ))}
          </ul>
        )}
      </div>

      {/* Stock categories */}
      <div className={card}>
        <div className="flex items-start justify-between gap-2 mb-1">
          <h3 className="text-white font-black uppercase tracking-wider text-sm">Stock Categories</h3>
          {backfillStockCategoryPrefixes && (
            <button
              onClick={async () => { setBackfilling(true); try { await backfillStockCategoryPrefixes(); } finally { setBackfilling(false); } }}
              disabled={backfilling}
              title="Fill in the prefix for any category left blank - derives it from that category's own existing item codes. Never touches an already-set prefix."
              className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-1.5 rounded bg-accent/20 text-brand-text hover:bg-accent/30 transition disabled:opacity-50 shrink-0"
            >
              {backfilling ? 'Filling…' : 'Fill In Prefixes'}
            </button>
          )}
        </div>
        <p className="text-white text-[11px] mb-3">
          A prefix only decides the code for the <span className="font-bold text-white/70">next new item</span> added under this category, e.g. prefix <span className="font-bold text-white/70">P1</span> → P10001, P10002. Changing it never renames any item already using this category - existing codes are referenced across orders, recipes, and reports, so they stay exactly as they are.
        </p>
        <div className="flex flex-col sm:flex-row gap-2 mb-3">
          <input value={catName} onChange={e => setCatName(e.target.value)} placeholder="Category name (e.g. Beans)" className={input} />
          <input value={catPrefix} onChange={e => setCatPrefix(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))} placeholder="Prefix" className={`${input} sm:max-w-[110px] uppercase font-mono`} maxLength={4} />
          <button onClick={addCat} disabled={busy || !catName.trim()} className="bg-accent text-on-brand px-4 py-2 rounded font-bold text-xs uppercase tracking-wider disabled:opacity-40 shrink-0 min-h-[40px]">Add</button>
        </div>
        {stockCategories.length === 0 ? (
          <p className="text-white/70 text-xs py-4 text-center uppercase tracking-widest">No categories yet - add groups to sort your stock by</p>
        ) : (
          <ul className="divide-y divide-white/5">
            {stockCategories.map(c => (
              editCat?.id === c._id ? (
                <li key={c._id} className="py-2.5 flex flex-col sm:flex-row gap-2">
                  <input autoFocus value={editCat.name} onChange={e => setEditCat(s => ({ ...s, name: e.target.value }))} placeholder="Category name" className={input} />
                  <input value={editCat.prefix} onChange={e => setEditCat(s => ({ ...s, prefix: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) }))} placeholder="Prefix" className={`${input} sm:max-w-[110px] uppercase font-mono`} maxLength={4} />
                  <div className="flex gap-1.5 shrink-0">
                    <button onClick={saveEditCat} disabled={busy || !editCat.name.trim()} className={`${rowBtn} bg-accent text-on-brand disabled:opacity-40`}>Save</button>
                    <button onClick={() => setEditCat(null)} className={`${rowBtn} bg-white/5 text-white/70 hover:bg-white/10`}>Cancel</button>
                  </div>
                </li>
              ) : (
                <li key={c._id} className="flex items-center justify-between py-2.5 gap-2">
                  <div className="min-w-0">
                    <p className="text-white font-bold text-sm truncate">
                      {c.name}
                      {c.prefix && <span className="ml-2 text-[10px] font-mono bg-brand/20 text-brand-text px-1.5 py-0.5 rounded">{c.prefix}</span>}
                      {c.isActive === false && <span className="ml-2 text-[10px] text-danger uppercase">inactive</span>}
                    </p>
                    {c.note && <p className="text-white/50 text-[11px] truncate">{c.note}</p>}
                  </div>
                  <div className="flex gap-1.5 shrink-0">
                    <button onClick={() => setEditCat({ id: c._id, name: c.name, prefix: c.prefix || '' })} className={`${rowBtn} bg-white/5 text-white/70 hover:bg-white/10`}>Edit</button>
                    {renumberStockCategory && (
                      <button
                        onClick={async () => { setRenumberingId(c._id); try { await renumberStockCategory(c); } finally { setRenumberingId(null); } }}
                        disabled={renumberingId === c._id}
                        title="Rewrite EVERY existing item in this category to a fresh sequential code under its prefix. Permanent - a separate, deliberate action from just editing the prefix."
                        className={`${rowBtn} bg-amber-500/10 text-warning hover:bg-amber-500/20 disabled:opacity-50`}
                      >
                        {renumberingId === c._id ? 'Renumbering…' : 'Renumber'}
                      </button>
                    )}
                    <button onClick={() => saveStockCategory({ isActive: c.isActive === false }, c._id)} className={`${rowBtn} bg-white/5 text-white/70 hover:bg-white/10`}>{c.isActive === false ? 'Enable' : 'Disable'}</button>
                    <button onClick={() => deleteStockCategory(c._id)} className={`${rowBtn} bg-red-500/10 text-danger hover:bg-red-500/20`}>Del</button>
                  </div>
                </li>
              )
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
