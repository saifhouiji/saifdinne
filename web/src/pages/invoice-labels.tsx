import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { MapPin, Printer } from 'lucide-react';
import type { DocLine } from '../../../shared/documents.ts';
import type { Product } from '../api.ts';
import { batches, type Layout } from '../putaway.ts';
import { ProductTags, tagCode } from '../print.tsx';
import { readCode } from '../search.ts';
import { listPrice } from '../price.ts';
import { dt, qt, useSession } from '../ui.tsx';

export const onMap = (product: number, location: number) => `/plan?article=${product}&emplacement=${location}&vue=3d`;

/** Only shown for posted stock. A fractional quantity is never a label count. */
export function InvoiceLabels({ lines, products, plan }: { lines: DocLine[]; products: Product[]; plan: Layout }) {
  const { print } = useSession();
  const [qr, setQr] = useState(false);
  const [copies, setCopies] = useState<Record<string, number>>({});
  const rows = useMemo(() => {
    const catalogue = new Map(products.map(p => [p.id, p]));
    const places = new Map(plan.locations.map(l => [l.id, l]));
    return batches(lines).map(b => {
      const p = catalogue.get(b.productId);
      const place = places.get(b.locationId);
      const unit = p?.units.find(u => u.id === b.unitId);
      const code = p && tagCode(p, b.unitId);
      const hit = code && readCode(products, code).hit;
      const issue = !p?.active ? 'Article indisponible' : b.unitId && unit?.factor !== b.factor ? 'Conditionnement modifié'
        : !code ? 'Code de boîte manquant' : !hit || hit.product.id !== p.id || hit.unitId !== b.unitId ? 'Code ambigu'
        : !qr && !/^[ -~]+$/.test(code) ? 'Choisissez QR' : '';
      return { ...b, p, place, code, issue, unit: unit?.name ?? p?.baseUnit };
    }).sort((a, b) => (a.place?.code ?? '').localeCompare(b.place?.code ?? '', 'fr', { numeric: true }));
  }, [products, lines, plan, qr]);
  const count = (r: typeof rows[number]) => r.issue ? 0 : copies[r.key] ?? 1;
  const total = rows.reduce((sum, r) => sum + count(r), 0);
  const invalid = total > 200 || total < 1 || rows.some(r => !Number.isInteger(count(r)) || count(r) < 0);
  const batch = () => print(<>{rows.map(r => count(r) > 0 && r.p && <ProductTags key={r.key} product={r.p} unitId={r.unitId} copies={count(r)} qr={qr} />)}</>, 'label');
  return <section className="sheet label-list">
    <header><h2>Rangement et étiquettes</h2><span className="sub">50 × 30 mm · Prix de vente actuels</span></header>
    <div className="body">
      <div className="actions">
        <select aria-label="Format des codes" value={qr ? 'qr' : 'bar'} onChange={e => setQr(e.target.value === 'qr')}>
          <option value="bar">Code-barres</option><option value="qr">QR code</option>
        </select>
        <button type="button" onClick={() => setCopies({})}>Une par ligne</button>
        <button type="button" onClick={() => setCopies(Object.fromEntries(rows.map(r => [r.key, 0])))}>Tout mettre à zéro</button>
      </div>
      {rows.map(r => <div key={r.key} className="label-item">
        <div><strong>{r.p?.name ?? 'Article indisponible'}</strong>
          <p className="sub">{qt(r.qty)} {r.unit} · {r.code || 'Sans code'} · {r.p && listPrice(r.p, r.unitId, false) ? dt(listPrice(r.p, r.unitId, false)) : 'Prix à définir'}</p>
          {r.issue && <p className="warn">{r.issue} {r.p && <Link to={`/articles/${r.p.id}`}>Voir la fiche</Link>}</p>}
        </div>
        {r.place && r.p && <Link to={onMap(r.productId, r.locationId)}><MapPin size={15} />{r.place.code}</Link>}
        <label>Étiquettes<input aria-label={`Étiquettes · ${r.p?.name} · ${r.unit} · ${r.place?.code ?? ''}`} type="number"  disabled={!!r.issue} min={0} step={1} max={200} value={count(r)} onChange={e => setCopies({ ...copies, [r.key]: Number(e.target.value) })} /></label>
      </div>)}
      <div className="split"><span className={invalid ? 'warn' : 'sub'}>De 1 à 200 étiquettes par impression. 0 pour ignorer.</span>
        <button className="primary" type="button" disabled={invalid} onClick={batch}><Printer size={16} />Imprimer ({total})</button></div>
    </div>
  </section>;
}
