// A QR code for every product: inside is the product's item code, which the
// packing check reads with a phone. Each one can be copied or downloaded as a
// labelled PNG to print on a shelf, a box or a sticker.
import { useMemo, useRef, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QRCode } from 'react-qr-code';
import { X, Copy, Download, Search, Printer } from 'lucide-react';
import * as ui from '../../shared/ui';

// The SVG on screen → a PNG with the code and name written under it.
export const qrPng = (svg, code, name) => new Promise((resolve, reject) => {
  const xml = new XMLSerializer().serializeToString(svg);
  const img = new Image();
  img.onload = () => {
    const S = 600, pad = 40, text = 110;
    const c = document.createElement('canvas'); c.width = S + pad * 2; c.height = S + pad * 2 + text;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, pad, pad, S, S);
    g.fillStyle = '#000'; g.textAlign = 'center';
    g.font = 'bold 44px sans-serif'; g.fillText(code, c.width / 2, S + pad + 55);
    g.font = '28px sans-serif'; g.fillText(String(name || '').slice(0, 40), c.width / 2, S + pad + 95);
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('no image'))), 'image/png');
  };
  img.onerror = reject;
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
});

// A QR as a PNG data URL, with no label: the PDF writes the label itself.
const qrDataUrl = (code) => new Promise((resolve, reject) => {
  const xml = renderToStaticMarkup(<QRCode value={code} size={256} />); const svgXml = /xmlns=/.test(xml.slice(0, 200)) ? xml : xml.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  const img = new Image();
  img.onload = () => { const c = document.createElement('canvas'); c.width = 512; c.height = 512; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 512, 512); g.drawImage(img, 0, 0, 512, 512); resolve(c.toDataURL('image/png')); };
  img.onerror = reject;
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgXml)}`;
});

// Every QR listed, on A4: 4 across, 5 down, each with its code and name.
export const printPdf = async (list, setBusy = () => {}) => {
  if (!list.length) return;
  setBusy(true);
  try {
    const { jsPDF } = await import('jspdf');
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    const cols = 4, rows = 5, mx = 10, my = 12, cw = (210 - mx * 2) / cols, ch = (297 - my * 2) / rows, q = 38;
    for (let i = 0; i < list.length; i++) {
      const k = i % (cols * rows);
      if (i && !k) doc.addPage();
      const x = mx + (k % cols) * cw, y = my + Math.floor(k / cols) * ch;
      doc.setDrawColor(200); doc.setLineDashPattern([1, 1], 0); doc.rect(x + 1, y + 1, cw - 2, ch - 2);
      doc.addImage(await qrDataUrl(list[i].productCode), 'PNG', x + (cw - q) / 2, y + 3, q, q);
      doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.text(String(list[i].productCode), x + cw / 2, y + q + 8, { align: 'center' });
      doc.setFont('helvetica', 'normal'); doc.setFontSize(7);
      doc.text(doc.splitTextToSize(String(list[i].name || ''), cw - 6).slice(0, 2), x + cw / 2, y + q + 12, { align: 'center' });
    }
    doc.save(`Product-QR-codes-${new Date().toISOString().slice(0, 10)}.pdf`);
  } catch { ui.alert('Could not make the PDF.'); } finally { setBusy(false); }
};

function Card({ p, onPrint }) {
  const ref = useRef(null);
  const png = () => qrPng(ref.current.querySelector('svg'), p.productCode, p.name);
  const copy = async () => {
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('no clipboard');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png() })]);
      ui.toast(`${p.productCode} QR copied.`, { tone: 'success' });
    } catch { ui.alert('This browser cannot copy images. Use Download instead.'); }
  };
  const download = async () => {
    try {
      const b = await png(); const url = URL.createObjectURL(b);
      const a = document.createElement('a'); a.href = url; a.download = `QR-${p.productCode}.png`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { ui.alert('Could not make the image.'); }
  };
  return (
    <div className="rounded-xl border border-white/10 bg-white/3 p-3 flex flex-col items-center gap-2">
      <div ref={ref} className="bg-white p-2 rounded-lg"><QRCode value={p.productCode} size={132} /></div>
      <p className="text-sm font-black text-fg tabular-nums">{p.productCode}</p>
      <p className="text-[11px] text-fg/70 text-center line-clamp-2 min-h-[2rem]">{p.name}</p>
      <div className="flex gap-1.5 w-full">
        <button type="button" onClick={copy} className="flex-1 flex items-center justify-center gap-1 py-1.5 rounded-lg bg-white/8 hover:bg-white/15 text-fg/85 text-[11px] font-bold"><Copy size={12} /> Copy</button>
        <button type="button" onClick={download} className="flex-1 flex items-center justify-center gap-1 py-1.5 rounded-lg bg-brand/15 hover:bg-brand/25 text-brand-text text-[11px] font-bold"><Download size={12} /> Download</button>
        {onPrint && <button type="button" onClick={onPrint} className="flex-1 flex items-center justify-center gap-1 py-1.5 rounded-lg bg-brand text-on-brand text-[11px] font-bold"><Printer size={12} /> Print</button>}
      </div>
    </div>
  );
}

export default function ProductQrCodes({ products = [], onClose, inline = false }) {
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(60);
  const [busy, setBusy] = useState(false);
  const withCode = useMemo(() => products.filter((p) => p.productCode), [products]);
  const noCode = products.length - withCode.length;
  const list = withCode.filter((p) => !q.trim() || `${p.productCode} ${p.name}`.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => String(a.productCode).localeCompare(String(b.productCode)));
  return (
    <div className={inline ? '' : 'fixed inset-0 z-50 bg-black/60 flex justify-center items-stretch sm:p-4'} role={inline ? 'region' : 'dialog'} aria-modal={inline ? undefined : 'true'} aria-label="Product QR codes">
      <div className={inline ? 'bg-surface w-full rounded-2xl border border-white/10 flex flex-col' : 'bg-surface w-full max-w-6xl sm:rounded-2xl border border-white/10 flex flex-col overflow-hidden'}>
        <div className="flex items-start gap-3 p-4 border-b border-white/10">
          <div className="flex-1 space-y-2">
            <h3 className="text-lg font-black text-fg">Product QR codes</h3>
            <p className="text-[11px] text-fg/70">Each QR holds the product's item code. Print it on the product so the packing check can scan it.{noCode ? ` ${noCode} product(s) have no item code and are not shown.` : ''}</p>
            <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-72">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-fg/60" />
              <input value={q} onChange={(e) => { setQ(e.target.value); setLimit(60); }} placeholder="Search code or name" aria-label="Search products" className="w-full bg-white/5 border border-white/10 rounded-lg pl-8 pr-2 py-2 text-xs text-fg" />
            </div>
            <button type="button" disabled={busy || !list.length} onClick={() => printPdf(list, setBusy)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-brand text-on-brand text-xs font-black disabled:opacity-40"><Printer size={13} /> {busy ? 'Making PDF…' : `Print ${q.trim() ? 'these' : 'all'} as PDF (${list.length})`}</button>
            </div>
          </div>
          {!inline && <button type="button" onClick={onClose} aria-label="Close" className="p-2 rounded-lg hover:bg-white/10 text-fg/80"><X size={18} /></button>}
        </div>
        <div className="flex-1 overflow-auto p-4">
          {!list.length && <p className="text-sm text-fg/75">No products{q ? ' match' : ' with an item code'}.</p>}
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
            {list.slice(0, limit).map((p) => <Card key={p._id} p={p} />)}
          </div>
          {list.length > limit && <button type="button" onClick={() => setLimit((l) => l + 60)} className="mt-3 px-3 py-2 rounded-lg bg-white/8 text-fg/85 text-xs font-bold">Show more ({list.length - limit})</button>}
        </div>
      </div>
    </div>
  );
}

// One product's QR, from its edit screen: copy, download or print it.
export function ProductQrPopup({ product, onClose }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Product QR code" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bg-surface border border-white/10 rounded-2xl w-full max-w-xs p-4 space-y-3">
        <div className="flex items-center justify-between"><h3 className="text-base font-black text-fg">QR code</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg hover:bg-white/10 text-fg/80"><X size={16} /></button></div>
        {product?.productCode
          ? <Card p={product} onPrint={busy ? undefined : () => printPdf([product], setBusy)} />
          : <p className="text-sm text-fg/75">This product has no item code yet, so it has no QR. Give it one and save first.</p>}
      </div>
    </div>
  );
}
