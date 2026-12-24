import { lazy, Suspense, useMemo, useRef, useState, type PointerEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { post, useApi, useProducts, type Product, type Row } from '../api.ts';
import { LocationTags } from '../print.tsx';
import { Empty, Field, FormModal, Loading, Loc, Page, ProductPicker, qu, Tabs, useSession } from '../ui.tsx';

const View3d = lazy(() => import('../view3d.tsx'));

export interface Rack { id: number; site_id: number; code: string; name: string; x: number; y: number; width: number; depth: number; height: number; rotation: number; bays: number; levels: number }
export interface Place { id: number; siteId: number; code: string; rackId: number | null; bay: number | null; level: number | null }
/** Footprint on the floor, after rotation. All sizes are in centimetres. */
export const footprint = (r: Rack) => (r.rotation === 90 ? { w: r.depth, d: r.width } : { w: r.width, d: r.depth });

export default function Plan() {
  const { can, print } = useSession();
  const { data: plan, error } = useApi<{ sites: Row[]; racks: Rack[]; locations: Place[] }>('/layout');
  const { data: products } = useProducts();
  const [params, setParams] = useSearchParams();
  const [mode, setMode] = useState<'2d' | '3d'>(params.get('vue') === '3d' ? '3d' : '2d');
  const [picked, setPicked] = useState<number | null>(null);
  const [rackId, setRackId] = useState<number | null>(null);
  const [cell, setCell] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<Partial<Rack> | null>(null);
  const [siteForm, setSiteForm] = useState(false);

  const product = products?.find(p => p.id === Number(params.get('article')));
  const contents = useMemo(() => {
    const m = new Map<number, { product: Product; qty: number }[]>();
    for (const p of products ?? []) for (const s of p.stock) m.set(s.locationId, [...(m.get(s.locationId) ?? []), { product: p, qty: s.qty }]);
    return m;
  }, [products]);
  if (!plan || !products) return <Page title="Plan"><Loading error={error} /></Page>;

  const target = plan.locations.find(l => l.id === Number(params.get('emplacement')));
  const hits = new Set(target ? [target.id] : product?.stock.map(s => s.locationId));
  const siteId = picked ?? target?.siteId ?? product?.stock[0]?.siteId ?? plan.sites[0]!.id;
  const site = plan.sites.find(s => s.id === siteId)!;
  const racks = plan.racks.filter(r => r.site_id === siteId);
  const places = plan.locations.filter(l => l.siteId === siteId);
  const hitRacks = new Set(places.filter(l => hits.has(l.id)).map(l => l.rackId));
  const rack = racks.find(r => r.id === rackId) ?? racks.find(r => hitRacks.has(r.id));
  const fill = (r: Rack) => { const own = places.filter(l => l.rackId === r.id); return own.length ? own.filter(l => contents.has(l.id)).length / own.length : 0; };
  const loose = places.filter(l => !l.rackId);
  const free = places.filter(l => l.rackId && !contents.has(l.id)).length;
  const used = places.filter(l => l.rackId).length - free;

  return <Page wide title="Plan" actions={can('layout.write') && <>
    {racks.length > 0 && <button onClick={() => print(<LocationTags codes={places.filter(l => l.rackId && (!rackId || l.rackId === rackId)).map(l => l.code)} />, 'label')}>{rackId ? `Étiquettes du rayon ${rack?.code}` : 'Étiquettes des emplacements'}</button>}
    <button onClick={() => setSiteForm(true)}>Dimensions</button>{mode === '2d' && racks.length > 0 && <button aria-pressed={editing} onClick={() => setEditing(!editing)}>{editing ? 'Terminer' : 'Déplacer les rayons'}</button>}
    <button className="primary" onClick={() => setForm({ site_id: siteId, code: '', name: '', x: 50, y: 50, width: 300, depth: 50, height: 200, rotation: 0, bays: 3, levels: 4 })}>Ajouter un rayon</button></>}>
    <Tabs value={String(siteId)} onChange={v => { setPicked(Number(v)); setRackId(null); setCell(null); }} items={plan.sites.map(s => [String(s.id), s.name])} />
    <div className="toolbar" style={{ maxWidth: 720 }}>{product ? <div className="notice" style={{ margin: 0, flex: 1 }}><b>{product.name}</b> {target ? <>Emplacement indiqué <Loc code={target.code} /></> : product.stock.length ? product.stock.map(s => <span key={s.locationId}><Loc code={s.code} /> {qu(s.qty, product.baseUnit)} </span>) : "n'a pas de stock enregistré"} <button className="link" onClick={() => setParams({})}>Effacer</button></div> : <ProductPicker products={products} placeholder="Où est cet article ?" onPick={p => { setParams({ article: String(p.id) }); setPicked(null); setRackId(null); setCell(null); }} />}
      <div className="actions"><button aria-pressed={mode === '2d'} className={mode === '2d' ? 'primary' : ''} onClick={() => setMode('2d')}>2D</button><button aria-pressed={mode === '3d'} className={mode === '3d' ? 'primary' : ''} onClick={() => { setMode('3d'); setEditing(false); }}>3D</button></div></div>
    <div className="plan">
      <div className="floor">
        {!racks.length ? <Empty title={`Aucun rayon dans « ${site.name} »`}>{can('layout.write') ? 'Indiquez les dimensions, puis ajoutez vos rayons un par un. Un mètre suffit pour les mesurer.' : "L'administrateur doit d'abord dessiner les rayons."}</Empty>
          : mode === '2d' ? <Floor site={site} racks={racks} selected={rack?.id} hits={hitRacks} fill={fill} editing={editing} onSelect={r => { setRackId(r.id); setCell(null); }} />
            : <Suspense fallback={<Loading />}><View3d site={site} racks={racks} places={places} filled={new Set(contents.keys())} hits={hits} selected={rack?.id} onSelect={id => { setRackId(id); setCell(null); }} /></Suspense>}
        {racks.length > 0 && <div className="key"><span><i style={{ background: '#a9c6d2' }} />Occupé ({used})</span><span><i style={{ background: '#eaeef0' }} />Libre ({free})</span><span><i style={{ background: '#f7c948' }} />Article cherché</span></div>}
      </div>
      <aside>
        {rack ? <Face rack={rack} places={places} contents={contents} hits={hits} cell={cell} onCell={setCell} onEdit={can('layout.write') ? () => setForm(rack) : undefined} /> : racks.length > 0 && <div className="sheet"><div className="body sub">Touchez un rayon pour voir ses étagères.</div></div>}
        {loose.map(l => contents.has(l.id) && <section className="sheet" key={l.id}><header><h2><Loc code={l.code} /></h2><span className="sub">Sans rayon précis</span></header><Contents list={contents.get(l.id)!} /></section>)}
      </aside>
    </div>
    {form && <RackForm rack={form} onClose={() => setForm(null)} />}{siteForm && <SiteForm site={site} onClose={() => setSiteForm(false)} />}
  </Page>;
}

function Floor({ site, racks, selected, hits, fill, editing, onSelect }: { site: Row; racks: Rack[]; selected?: number; hits: Set<number | null>; fill: (r: Rack) => number; editing: boolean; onSelect: (r: Rack) => void }) {
  const { toast } = useSession();
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<{ id: number; dx: number; dy: number; x: number; y: number } | null>(null);
  const at = (e: PointerEvent) => { const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.current!.getScreenCTM()!.inverse()); return { x: p.x, y: p.y }; };
  const save = async (r: Rack, x: number, y: number) => { try { await post('/racks', body({ ...r, x, y })); } catch (e) { toast((e as Error).message, true); } setDrag(null); };
  const text = Math.max(site.width / 46, 16);
  return <svg ref={svg} viewBox={`-20 -20 ${site.width + 40} ${site.depth + 40}`} role="group" aria-label={`Plan de ${site.name}`}
    onPointerMove={e => { if (!drag) return; const p = at(e); const r = racks.find(x => x.id === drag.id)!; const f = footprint(r); const snap = (v: number, max: number) => Math.min(Math.max(0, Math.round((v) / 10) * 10), Math.max(0, max)); setDrag({ ...drag, x: snap(p.x - drag.dx, site.width - f.w), y: snap(p.y - drag.dy, site.depth - f.d) }); }}
    onPointerUp={() => { if (!drag) return; const r = racks.find(x => x.id === drag.id)!; if (r.x !== drag.x || r.y !== drag.y) save(r, drag.x, drag.y); else setDrag(null); }}>
    <defs><pattern id="metre" width="100" height="100" patternUnits="userSpaceOnUse"><path d="M100 0H0V100" fill="none" stroke="#dfe6e9" strokeWidth="1.5" /></pattern></defs>
    <rect width={site.width} height={site.depth} fill="url(#metre)" stroke="#17242b" strokeWidth="6" />
    {racks.map(r => { const f = footprint(r); const x = drag?.id === r.id ? drag.x : r.x, y = drag?.id === r.id ? drag.y : r.y; const hit = hits.has(r.id); const tall = f.d > f.w;
      return <g key={r.id} className="rack" role="button" tabIndex={0} aria-label={`Rayon ${r.code} ${r.name}`} transform={`translate(${x} ${y})`} style={editing ? { cursor: 'move' } : undefined}
        onClick={() => onSelect(r)} onKeyDown={e => { if (e.key === 'Enter') onSelect(r); const d: Record<string, [number, number]> = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] }; const m = d[e.key]; if (editing && m) { e.preventDefault(); save(r, Math.max(0, r.x + m[0]), Math.max(0, r.y + m[1])); } }}
        onPointerDown={e => { if (!editing) return; e.currentTarget.setPointerCapture(e.pointerId); const p = at(e); setDrag({ id: r.id, dx: p.x - r.x, dy: p.y - r.y, x: r.x, y: r.y }); }}>
        <rect width={f.w} height={f.d} fill={hit ? '#f7c948' : '#fff'} />
        {!hit && (tall ? <rect width={f.w} height={f.d * fill(r)} y={f.d * (1 - fill(r))} fill="#a9c6d2" /> : <rect width={f.w * fill(r)} height={f.d} fill="#a9c6d2" />)}
        <rect width={f.w} height={f.d} fill="none" stroke={selected === r.id ? '#0a5c7a' : '#55656d'} strokeWidth={selected === r.id ? 9 : 3} />
        <text x={f.w / 2} y={f.d / 2} fontSize={text} fontWeight="680" textAnchor="middle" dominantBaseline="central" fill="#17242b" transform={tall ? `rotate(-90 ${f.w / 2} ${f.d / 2})` : undefined}>{r.code}</text>
      </g>; })}
  </svg>;
}

function Face({ rack, places, contents, hits, cell, onCell, onEdit }: { rack: Rack; places: Place[]; contents: Map<number, { product: Product; qty: number }[]>; hits: Set<number>; cell: number | null; onCell: (id: number) => void; onEdit?: () => void }) {
  const own = places.filter(l => l.rackId === rack.id);
  const shown = own.find(l => l.id === cell) ?? own.find(l => hits.has(l.id));
  return <section className="sheet"><header><h2>Rayon {rack.code}{rack.name && <span className="sub" style={{ fontWeight: 400 }}> {rack.name}</span>}</h2>{onEdit && <button onClick={onEdit}>Modifier</button>}</header>
    <div className="body"><div className="face" style={{ gridTemplateColumns: `28px repeat(${rack.bays}, minmax(34px, 1fr))` }}>{Array.from({ length: rack.levels }, (_, i) => rack.levels - i).flatMap(level => [<span key={`n${level}`} className="sub" style={{ alignSelf: 'center' }}>N{level}</span>, ...Array.from({ length: rack.bays }, (_, b) => { const l = own.find(x => x.bay === b + 1 && x.level === level); return <button key={`${level}-${b}`} aria-label={l?.code} aria-pressed={!!l && l.id === shown?.id} className={`cell ${l && hits.has(l.id) ? 'hit' : l && contents.has(l.id) ? 'full' : ''}`} onClick={() => l && onCell(l.id)}>{l && contents.has(l.id) ? contents.get(l.id)!.length : ''}</button>; })])}
      <span />{Array.from({ length: rack.bays }, (_, b) => <span key={b} className="sub" style={{ textAlign: 'center' }}>{String(b + 1).padStart(2, '0')}</span>)}</div></div>
    {shown ? <><header style={{ borderTop: '1px solid var(--line-soft)' }}><Loc code={shown.code} /></header>{contents.has(shown.id) ? <Contents list={contents.get(shown.id)!} /> : <div className="body sub">Emplacement libre.</div>}</> : <div className="body sub" style={{ paddingTop: 0 }}>Vu de face, le niveau 1 est en bas. Le chiffre indique le nombre d'articles.</div>}</section>;
}
const Contents = ({ list }: { list: { product: Product; qty: number }[] }) => <div style={{ maxHeight: 340, overflowY: 'auto' }}><table><tbody>{list.map(c => <tr key={c.product.id}><td><Link to={`/articles/${c.product.id}`}>{c.product.name}</Link></td><td className={`r ${c.qty < 0 ? 'bad' : ''}`}>{qu(c.qty, c.product.baseUnit)}</td></tr>)}</tbody></table></div>;

const body = (r: Partial<Rack>) => ({ id: r.id, siteId: r.site_id, code: r.code, name: r.name, x: r.x, y: r.y, width: r.width, depth: r.depth, height: r.height, rotation: r.rotation, bays: r.bays, levels: r.levels });
function RackForm({ rack, onClose }: { rack: Partial<Rack>; onClose: () => void }) {
  const { toast } = useSession();
  const [r, setR] = useState(rack);
  const n = (k: keyof Rack, label: string, min: number, max: number, hint?: string) => <Field label={label} hint={hint}><input className="num" type="number" required min={min} max={max} value={r[k] ?? ''} onChange={e => setR({ ...r, [k]: Number(e.target.value) })} /></Field>;
  return <FormModal title={rack.id ? `Modifier le rayon ${rack.code}` : 'Ajouter un rayon'} action="Enregistrer" onClose={onClose} onSubmit={async () => { const { homeless } = await post('/racks', body(r)); toast(homeless ? `Rayon enregistré. ${homeless} article${homeless > 1 ? 's' : ''} sans emplacement habituel : choisissez-en un à la prochaine réception.` : 'Rayon enregistré'); onClose(); }}>
    <Field label="Code" hint="Court : A01, B2"><input required autoFocus maxLength={8} value={r.code} onChange={e => setR({ ...r, code: e.target.value.toUpperCase() })} /></Field><Field label="Nom" hint="Ex. Visserie"><input value={r.name} onChange={e => setR({ ...r, name: e.target.value })} /></Field>
    {n('bays', 'Travées', 1, 40, 'Colonnes, de gauche à droite')}{n('levels', 'Niveaux', 1, 12, 'Étagères, de bas en haut')}{n('width', 'Longueur (cm)', 20, 100000)}{n('depth', 'Profondeur (cm)', 20, 100000)}{n('height', 'Hauteur (cm)', 20, 100000)}
    <Field label="Sens"><select value={r.rotation} onChange={e => setR({ ...r, rotation: Number(e.target.value) })}><option value={0}>Dans la longueur</option><option value={90}>Tourné de 90°</option></select></Field>{n('x', 'Distance du mur gauche (cm)', 0, 100000)}{n('y', 'Distance du mur du fond (cm)', 0, 100000)}
  </FormModal>;
}
function SiteForm({ site, onClose }: { site: Row; onClose: () => void }) {
  const [s, setS] = useState(site);
  return <FormModal title="Dimensions du local" action="Enregistrer" onClose={onClose} onSubmit={async () => { await post('/sites', { id: s.id, name: s.name, width: s.width, depth: s.depth }); onClose(); }}>
    <Field wide label="Nom"><input required value={s.name} onChange={e => setS({ ...s, name: e.target.value })} /></Field><Field label="Largeur (cm)"><input className="num" type="number" min={100} required value={s.width} onChange={e => setS({ ...s, width: Number(e.target.value) })} /></Field><Field label="Profondeur (cm)"><input className="num" type="number" min={100} required value={s.depth} onChange={e => setS({ ...s, depth: Number(e.target.value) })} /></Field>
  </FormModal>;
}
