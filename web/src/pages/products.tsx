import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { post, touch, useApi, useProducts, type Product, type Row } from '../api.ts';
import { cards } from '../cards.ts';
import { ProductTags, tagCode } from '../print.tsx';
import { ScanButton } from '../scan.tsx';
import { codeOwners, readCode, searchProducts, sharedCode, withSharedCodes } from '../search.ts';
import { listPrice } from '../price.ts';
import { Badge, date, dateTime, dt, Empty, Field, FormModal, Loading, Loc, LocationPicker, Num, Page, qt, qu, useAction, useSession } from '../ui.tsx';
import { Correct } from './correct.tsx';
import { EMPTY_TILE, ShowroomTile, tileInput, type TileForm, type TileInfo } from './showroom-tile.tsx';

export function Products() {
  const { can, sees } = useSession();
  const { data, error } = useProducts();
  const [params] = useSearchParams();
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [filter, setFilter] = useState(params.get('filtre') ?? '');
  const [limit, setLimit] = useState(100);
  const navigate = useNavigate();
  const cats = useMemo(() => [...new Set((data ?? []).map(p => p.category).filter(Boolean))].sort(), [data]);
  const list = useMemo(() => {
    let l = data ?? [];
    l = filter === 'inactifs' ? l.filter(p => !p.active) : q ? searchProducts(l, q, 10_000) : l.filter(p => p.active);
    if (cat) l = l.filter(p => p.category === cat);
    if (filter === 'prix') l = l.filter(p => !p.price);
    if (filter === 'bas') l = l.filter(p => p.qty < p.minStock);
    if (filter === 'codes') { const shared = withSharedCodes(data ?? []); l = l.filter(p => shared.has(p.id)); }
    if (filter === 'place') l = l.filter(p => !p.stock.length);
    return l;
  }, [data, q, cat, filter]);
  return <Page title="Articles" actions={<>{sees('admin') && <a className="button" href="/api/export/products.csv" download>Exporter</a>}{can('admin') && <Link className="button" to="/articles/import">Importer</Link>}{can('products.write') && <Link className="button primary" to="/articles/nouveau">Nouvel article</Link>}</>}>
    <div className="toolbar"><input type="search" aria-label="Chercher un article" placeholder="Nom, taille, marque, référence ou code-barres" value={q} autoFocus={!touch} onChange={e => { setQ(e.target.value); setLimit(100); }} />
      <ScanButton onCode={code => { const r = readCode(data ?? [], code); if (!r.hit) return { ok: false, text: r.problem }; navigate(`/articles/${r.hit.product.id}`); return { ok: true, text: r.hit.product.name, done: true }; }} />
      <select aria-label="Catégorie" value={cat} onChange={e => setCat(e.target.value)}><option value="">Toutes les catégories</option>{cats.map(c => <option key={c}>{c}</option>)}</select>
      <select aria-label="Filtre" value={filter} onChange={e => setFilter(e.target.value)}><option value="">Tous les articles</option><option value="bas">Stock bas</option><option value="prix">Prix à définir</option><option value="place">Sans stock</option><option value="codes">Codes en double</option><option value="inactifs">Inactifs</option></select></div>
    {!data ? <Loading error={error} /> : <div className="sheet scroll" ref={cards}>{list.length ? <table><thead><tr><th>Article</th><th>Emplacement</th><th className="r">Stock</th><th className="r key">Prix TTC</th></tr></thead>
      <tbody>{list.slice(0, limit).map(p => <tr key={p.id} className="click" onClick={() => navigate(`/articles/${p.id}`)}><td><Link to={`/articles/${p.id}`} onClick={e => e.stopPropagation()}>{p.name}</Link><span className="sub">{[p.sku, p.brand, p.category].filter(Boolean).join(' · ')}</span></td><td>{p.stock.slice(0, 3).map(s => <span key={s.locationId}><Loc code={s.code} /> </span>)}</td><td className={`r ${p.qty < p.minStock || p.qty < 0 ? 'bad' : ''}`}>{qu(p.qty, p.baseUnit)}</td><td className="r">{p.price ? dt(p.price) : <Badge tone="warn">À définir</Badge>}</td></tr>)}</tbody></table>
      : <Empty title={data.length ? 'Aucun article ne correspond' : 'Votre catalogue est vide'}>{data.length ? 'Changez la recherche ou les filtres.' : 'Commencez par les articles que vous vendez le plus.'}</Empty>}
      {list.length > limit && <div className="body"><button onClick={() => setLimit(limit + 200)}>Afficher plus ({list.length - limit} restants)</button></div>}</div>}
  </Page>;
}

const UNITS = ['pièce', 'm', 'kg', 'litre', 'm²', 'sac', 'rouleau', 'paire'];
type Form = Omit<Product, 'id' | 'stock' | 'qty' | 'search' | 'avgCost' | 'price' | 'units' | 'barcodes'> & { price: number | null; units: { id?: number; name: string; factor: number | null; price: number | null; proPrice: number | null }[]; barcodes: { code: string; unitName: string | null }[] };
const MOVES: Record<string, string> = { purchase: 'Réception', sale: 'Vente', return: 'Retour client', transfer: 'Transfert', count: 'Inventaire', opening: 'Stock de départ', damaged: 'Abîmé', missing: 'Manquant', found: 'Retrouvé', own_use: 'Usage interne', supplier_return: 'Retour fournisseur' };
const FIELD: Record<string, string> = { price: 'Prix de vente', pro_price: 'Prix pro' };

export function ProductPage() {
  const { id } = useParams();
  const isNew = id === 'nouveau';
  const { can, sees, settings, toast, print } = useSession();
  const { data: products, error } = useProducts();
  const { data: plan } = useApi('/layout');
  const { data: history } = useApi(isNew ? null : `/products/${id}/history`);
  const p = products?.find(x => x.id === Number(id));
  const [f, setF] = useState<Form | null>(null);
  const { data: info } = useApi<TileInfo>(sees('showroom.write') ? `/showroom/articles/${isNew ? 0 : id}` : null);
  const [tile, setTile] = useState<TileForm | null>(null);
  const [tags, setTags] = useState(false);
  const [fix, setFix] = useState(false);
  const { run, busy } = useAction();
  const navigate = useNavigate();
  useEffect(() => {
    if (isNew) setF({ sku: '', name: '', category: '', brand: '', specs: '', synonyms: '', baseUnit: 'pièce', price: null, proPrice: null, vatRate: settings.vatRate, minStock: 0, maxStock: 0, defaultLocationId: null, active: true, units: [], barcodes: [] });
    else if (p) setF({ ...p, barcodes: p.barcodes.map(b => ({ code: b.code, unitName: p.units.find(u => u.id === b.unitId)?.name ?? null })) });
  }, [p?.id, isNew]);
  // Once for each article: a change made elsewhere does not erase what is being typed.
  useEffect(() => { setTile(null); }, [id]);
  useEffect(() => { if (info && !tile) setTile(info.article ? { ...info.article, cut: null } : EMPTY_TILE); }, [info, tile]);
  if (!products || !plan || !f || (!isNew && !p)) return <Page title="Article"><Loading error={error ?? (products && !p && !isNew ? 'Article introuvable.' : undefined)} /></Page>;
  const set = (patch: Partial<Form>) => setF({ ...f, ...patch });
  const bind = (k: 'sku' | 'name' | 'category' | 'brand' | 'specs' | 'synonyms') => ({ value: f[k], onChange: (e: { target: { value: string } }) => set({ [k]: e.target.value }) });
  const write = can('products.write'), pricing = can('prices.write');
  const cats = [...new Set(products.map(x => x.category).filter(Boolean))];
  const margin = p?.avgCost && f.price ? f.price * 100 / (100 + f.vatRate) - p.avgCost / 1000 : null;
  const save = () => run(async () => {
    const r = await post<{ id: number }>('/products', { ...f, price: f.price ?? 0, minStock: f.minStock ?? 0, maxStock: f.maxStock ?? 0, units: f.units.filter(u => u.name.trim() && u.factor), barcodes: f.barcodes.filter(b => b.code.trim()),
      ...(tile && (tile.shown || info?.article) ? { showroom: tileInput(tile) } : {}) });
    if (tile?.cut) setTile({ ...tile, cut: null });
    toast('Article enregistré');
    if (isNew) navigate(`/articles/${r.id}`, { replace: true });
  });
  return <Page title={isNew ? 'Nouvel article' : p!.name} actions={!isNew && <><Link className="button" to={`/plan?article=${p!.id}`}>Voir sur le plan</Link><button onClick={() => setTags(true)}>Imprimer des étiquettes</button></>}>
    {!isNew && <div className="stats"><div><span>Stock total</span><b className={p!.qty < 0 ? 'bad' : ''}>{qu(p!.qty, p!.baseUnit)}</b></div><div><span>Emplacements</span>{p!.stock.length ? p!.stock.map(s => <div key={s.locationId}><Loc code={s.code} /> {qt(s.qty)}</div>) : <b>Aucun</b>}</div>
      {p!.avgCost !== undefined && <><div><span>Coût moyen HT</span><b>{p!.avgCost ? dt(Math.round(p!.avgCost / 1000)) : 'Inconnu'}</b>{can('admin') && <> <button className="link" onClick={() => setFix(true)}>Corriger</button></>}</div><div><span>Marge HT par {p!.baseUnit}</span><b>{margin != null ? `${dt(Math.round(margin))}` : 'Inconnue'}</b></div></>}</div>}
    <form onSubmit={e => { e.preventDefault(); save(); }}><fieldset disabled={!write} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <div className="cols">
        <section className="sheet"><header><h2>Fiche</h2></header><div className="body grid">
          <Field wide label="Désignation" hint="Type, taille, matière : « Vis à bois 4x40 zinguée »"><input required autoFocus={isNew} {...bind('name')} /></Field>
          <Field label="Référence" hint={isNew ? 'Créée automatiquement si vide' : undefined}><input {...bind('sku')} /></Field><Field label="Marque"><input {...bind('brand')} /></Field>
          <Field label="Catégorie"><input list="cats" {...bind('category')} /><datalist id="cats">{cats.map(c => <option key={c} value={c} />)}</datalist></Field>
          <Field label="Unité de base" hint="La plus petite unité vendue"><input list="units" required value={f.baseUnit} onChange={e => set({ baseUnit: e.target.value })} /><datalist id="units">{UNITS.map(u => <option key={u} value={u} />)}</datalist></Field>
          <Field wide label="Caractéristiques"><input {...bind('specs')} /></Field>
          <Field wide label="Autres noms" hint="Mots que disent les clients, en français, en arabe ou en tunisien. La recherche les trouve."><input {...bind('synonyms')} /></Field>
        </div></section>
        <section className="sheet"><header><h2>Prix et stock</h2></header><div className="body grid">
          <Field label={`Prix TTC par ${f.baseUnit}`} hint={!sees('prices.write') ? "Fixé par l'administrateur" : undefined}><Num money readOnly={!pricing} value={f.price} onChange={price => set({ price })} /></Field>
          <Field label="Prix pro TTC" hint="Vide = même prix"><Num money readOnly={!pricing} value={f.proPrice} onChange={proPrice => set({ proPrice })} /></Field>
          <Field label="Stock minimum" hint="En dessous, l'article est à commander"><Num value={f.minStock} onChange={v => set({ minStock: v ?? 0 })} /></Field><Field label="Stock maximum" hint="Quantité visée en commandant"><Num value={f.maxStock} onChange={v => set({ maxStock: v ?? 0 })} /></Field>
          <Field label="TVA (%)"><input className="num" type="number" min={0} max={100} value={f.vatRate} onChange={e => set({ vatRate: Number(e.target.value) })} /></Field>
          <div className="field"><span>Emplacement habituel</span><LocationPicker locations={plan.locations} value={f.defaultLocationId} onChange={defaultLocationId => set({ defaultLocationId })} /></div>
          {!isNew && <label className="check wide"><input type="checkbox" checked={f.active} onChange={e => set({ active: e.target.checked })} />Article actif</label>}
        </div></section>
        <section className="sheet"><header><h2>Autres unités</h2>{write && <button type="button" onClick={() => set({ units: [...f.units, { name: '', factor: null, price: null, proPrice: null }] })}><Plus size={16} />Ajouter</button>}</header>
          {f.units.length ? <div className="scroll" ref={cards}><table><thead><tr><th>Nom</th><th className="r">Contient</th><th className="r key">Prix TTC</th><th /></tr></thead><tbody>{f.units.map((u, i) => { const up = (x: Partial<typeof u>) => set({ units: f.units.map((v, j) => (j === i ? { ...v, ...x } : v)) }); return <tr key={i}><td><input aria-label="Nom de l'unité" placeholder="boîte" required style={{ minWidth: 100 }} value={u.name} onChange={e => up({ name: e.target.value })} /></td><td className="r"><Num small required allowZero={false} label={`Contenu en ${f.baseUnit}`} value={u.factor} onChange={factor => up({ factor })} /></td><td><Num money label="Prix de l'unité" readOnly={!pricing} placeholder={f.price && u.factor ? dt(Math.round((f.price * u.factor) / 1000), false) : ''} value={u.price} onChange={price => up({ price })} /></td><td>{write && <button type="button" className="icon" aria-label="Retirer" onClick={() => set({ units: f.units.filter((_, j) => j !== i) })}><Trash2 size={16} /></button>}</td></tr>; })}</tbody></table></div>
            : <div className="body sub">Pour acheter ou vendre par boîte, carton ou rouleau. Exemple : une boîte contient 200 pièces.</div>}</section>
        <section className="sheet"><header><h2>Codes-barres</h2>{write && <button type="button" onClick={() => set({ barcodes: [...f.barcodes, { code: '', unitName: null }] })}><Plus size={16} />Ajouter</button>}</header>
          {f.barcodes.length ? <div className="scroll" ref={cards}><table><tbody>{f.barcodes.map((b, i) => { const up = (x: Partial<typeof b>) => set({ barcodes: f.barcodes.map((v, j) => (j === i ? { ...v, ...x } : v)) }); return <tr key={i}><td><input aria-label="Code-barres" placeholder="Scannez le code" value={b.code} onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} onChange={e => up({ code: e.target.value })} /></td><td><ScanButton small label="Scanner le code-barres" onCode={code => { up({ code }); return { ok: true, text: code, done: true }; }} /></td><td><select aria-label="Unité du code" value={b.unitName ?? ''} onChange={e => up({ unitName: e.target.value || null })}><option value="">{f.baseUnit}</option>{f.units.filter(u => u.name).map(u => <option key={u.name}>{u.name}</option>)}</select></td><td>{write && <button type="button" className="icon" aria-label="Retirer" onClick={() => set({ barcodes: f.barcodes.filter((_, j) => j !== i) })}><Trash2 size={16} /></button>}</td></tr>; })}</tbody></table></div>
            : <div className="body sub">Ajoutez le code du fabricant. Sans code, l'étiquette HouijiStore utilise la référence.</div>}</section>
        {tile && info && <ShowroomTile value={tile} onChange={setTile} info={info} baseUnit={f.baseUnit} />}
      </div>
      {write && <div className="actions save"><button className="primary" disabled={busy}>Enregistrer l'article</button></div>}
    </fieldset></form>
    {history && <><div className="cols" style={{ marginTop: 26 }}>
      <section className="sheet"><header><h2>Mouvements de stock</h2></header>{history.movements.length ? <div className="scroll" ref={cards} style={{ maxHeight: 420 }}><table><tbody>{history.movements.map((m: Row) => <tr key={m.id}><td>{MOVES[m.type]}<span className="sub">{dateTime(m.at)}, {m.user}</span></td><td><Loc code={m.location} /></td><td className={`r ${m.qty < 0 ? 'bad' : 'good'}`}>{m.qty > 0 && '+'}{qt(m.qty)}</td></tr>)}</tbody></table></div> : <div className="body sub">Aucun mouvement.</div>}</section>
      {history.purchases.length > 0 && <section className="sheet"><header><h2>Derniers achats</h2></header><table><tbody>{history.purchases.map((m: Row, i: number) => <tr key={i}><td>{m.supplier}<span className="sub">{date(m.at)}, {m.number}</span></td><td className="r">{qu(m.qty, m.unit_name)}</td><td className="r">{dt(m.unit_cost)} HT</td></tr>)}</tbody></table></section>}
      <section className="sheet"><header><h2>Historique des prix</h2></header>{history.prices.length ? <table><tbody>{history.prices.map((h: Row) => <tr key={h.id}><td>{FIELD[h.field] ?? h.field.replace('price:', 'Prix ')}<span className="sub">{date(h.at)}, {h.user}</span></td><td className="r">{h.old_value != null && `${dt(h.old_value)} → `}{h.new_value != null ? dt(h.new_value) : 'retiré'}</td></tr>)}</tbody></table> : <div className="body sub">Aucun changement.</div>}</section>
    </div></>}
    {fix && <Correct kind="cost" target={p!.id} label={`Coût moyen HT par ${p!.baseUnit}`} current={Math.round((p!.avgCost ?? 0) / 1000)} hint="Les ventes déjà faites gardent leur coût." onClose={() => setFix(false)} />}
    {tags && <TagForm product={p!} products={products} onClose={() => setTags(false)} onPrint={(unitId, n) => { setTags(false); print(<ProductTags product={p!} unitId={unitId} copies={n} />, 'label'); }} />}
  </Page>;
}
function TagForm({ product: p, products, onClose, onPrint }: { product: Product; products: Product[]; onClose: () => void; onPrint: (unitId: number | null, n: number) => void }) {
  const [unitId, setUnit] = useState<number | null>(null);
  const code = tagCode(p, unitId), owners = code ? codeOwners(products, code) : [], price = listPrice(p, unitId, false);
  const [n, setN] = useState(1);
  return <FormModal title="Étiquettes de l'article" action="Imprimer" disabled={!code || owners.length > 1} onClose={onClose} onSubmit={async () => onPrint(unitId, n)}>
    <Field label="Vendu par"><select value={unitId ?? ''} onChange={e => setUnit(Number(e.target.value) || null)}><option value="">{p.baseUnit}</option>{p.units.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
    <div className="wide">{!code ? <div className="notice warn" style={{ margin: 0 }}>Cette unité n'a pas de code-barres. Ajoutez-en un sur la fiche, sinon l'étiquette vendrait une seule {p.baseUnit}.</div> : owners.length > 1 ? <div className="notice bad" style={{ margin: 0 }}>{sharedCode(owners)}</div> : <>Code <b>{code}</b>, prix affiché : <b>{price ? dt(price) : 'à définir'}</b></>}</div>
    <Field label="Nombre d'étiquettes" hint="Format 50 × 30 mm"><input type="number" min={1} max={200} autoFocus value={n} onChange={e => setN(Math.min(200, Math.max(1, Number(e.target.value))))} /></Field></FormModal>;
}

export function ImportPage() {
  const { can, toast } = useSession();
  const { run, busy } = useAction();
  const [csv, setCsv] = useState('');
  const [name, setName] = useState('');
  const [result, setResult] = useState<Row | null>(null);
  const navigate = useNavigate();
  if (!can('admin')) return <Page title="Importer"><Loading error="Réservé à l'administrateur." /></Page>;
  const read = async (file: File) => {
    const bytes = await file.arrayBuffer();
    let text: string;
    // Excel on Windows often saves CSV in Windows-1252 rather than UTF-8.
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = new TextDecoder('windows-1252').decode(bytes); }
    setCsv(text); setName(file.name);
    run(async () => setResult(await post('/products/import', { csv: text, dryRun: true })));
  };
  const template = 'data:text/csv;charset=utf-8,' + encodeURIComponent("\ufeffRéférence;Désignation;Catégorie;Marque;Caractéristiques;Synonymes;Unité;Prix;Prix pro;Prix d'achat;TVA;Code-barres;Stock min;Stock max;Stock;Emplacement\r\n;Vis à bois 4x40;Visserie;;Zinguée;vis bois;pièce;0,150;0,120;0,080;19;;500;3000;1200;MAGASIN\r\n");
  return <Page title="Importer des articles">
    <section className="sheet"><header><h2>1. Préparez le fichier</h2><a className="button" href={template} download="modele-articles.csv">Télécharger le modèle</a></header><div className="body">Remplissez le modèle dans Excel, puis enregistrez-le au format CSV. Seule la colonne « Désignation » est obligatoire. Les prix de vente sont TTC, le prix d'achat est hors taxe, la TVA est un taux comme 19 ou 7. Une référence déjà connue met l'article à jour, sans toucher à son stock.</div></section>
    <section className="sheet"><header><h2>2. Choisissez le fichier</h2></header><div className="body"><input type="file" aria-label="Fichier CSV" accept=".csv,text/csv,text/plain" onChange={e => { const file = e.target.files?.[0]; if (file) read(file); }} /></div></section>
    {result && <section className="sheet"><header><h2>3. Vérifiez</h2><span className="sub">{name}</span></header><div className="body">
      {result.warnings.map((w: string) => <div key={w} className="notice warn">{w}</div>)}
      {result.errors.length ? <><div className="notice bad">{result.errors.length} ligne{result.errors.length > 1 ? 's' : ''} à corriger. Rien n'a été enregistré.</div><table><tbody>{result.errors.slice(0, 50).map((e: Row) => <tr key={e.row}><td className="nowrap">Ligne {e.row}</td><td>{e.message}</td></tr>)}</tbody></table></>
        : <><div className="notice good">Le fichier est correct : {result.created} à créer, {result.updated} à mettre à jour.</div><button className="primary" disabled={busy} onClick={() => run(async () => { const r = await post('/products/import', { csv, dryRun: false }); if (r.saved) { toast(`${r.created} créés, ${r.updated} mis à jour`); navigate('/articles'); } else setResult(r); })}>Importer</button></>}
    </div></section>}
  </Page>;
}
