import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { lineTotal } from '../../../shared/units.ts';
import type { Permission } from '../../../shared/permissions.ts';
import { post, uid, useApi, useProducts, type Product, type Row } from '../api.ts';
import { cards } from '../cards.ts';
import { LEDGER } from '../print.tsx';
import { Badge, date, dateTime, dt, Empty, Field, FormModal, Loading, Loc, LocationPicker, METHODS, Modal, Num, Page, ProductPicker, qt, qu, Tabs, useAction, useSession } from '../ui.tsx';
import { Correct, type Fix } from './correct.tsx';
import { PaymentForm } from './customers.tsx';
import { DocumentList, PhotoButton } from './documents.tsx';

const STATUS: Record<string, [string, 'good' | 'warn' | undefined]> = { draft: ['À approuver', 'warn'], approved: ['Approuvée', undefined], partial: ['Reçue en partie', 'warn'], received: ['Reçue', 'good'], cancelled: ['Annulée', undefined] };
interface Line { productId: number; name: string; baseUnit: string; units: Product['units']; unitId: number | null; qty: number | null; cost: number | null; locationId: number | null; orderLineId?: number; unitName?: string; left?: number; orderCost?: number | null }
/** Same rule as the server: preparing an order needs its prices, receiving does not. */
export const seesPrices = (can: (p: Permission) => boolean) => can('purchases.write') || can('costs.view') || can('purchases.approve');

export function Purchases() {
  const { can, sees } = useSession();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('onglet') ?? 'commandes') as 'commandes' | 'documents' | 'reappro' | 'fournisseurs';
  const { data: orders, error } = useApi<Row[]>('/orders');
  const { data: suppliers } = useApi<Row[]>('/suppliers');
  const { data: products } = useProducts();
  const [open, setOpen] = useState<Row | null>(null);
  const [form, setForm] = useState<{ kind: 'order' | 'receive'; order?: Row; supplierId?: number; lines?: Line[] } | null>(null);
  const mayPhoto = sees('stock.receive') && seesPrices(sees);
  if (!orders || !suppliers || !products) return <Page title="Achats"><Loading error={error} /></Page>;
  return <Page title="Achats" actions={<>{mayPhoto && can('stock.receive') && <PhotoButton />}{can('stock.receive') && seesPrices(can) && <button onClick={() => setForm({ kind: 'receive' })}>Réceptionner sans commande</button>}{can('purchases.write') && <button className="primary" onClick={() => setForm({ kind: 'order' })}>Nouvelle commande</button>}</>}>
    <Tabs value={tab} onChange={v => setParams({ onglet: v })} items={[['commandes', 'Commandes', orders.filter(o => o.status === 'draft').length], ...(mayPhoto ? [['documents', 'Documents'] as ['documents', string]] : []), ...(sees('purchases.write') ? [['reappro', 'À commander'] as ['reappro', string]] : []), ['fournisseurs', 'Fournisseurs']]} />
    {tab === 'commandes' && sees('stock.receive') && <PendingReceipts />}
    {tab === 'commandes' && <div className="sheet scroll" ref={cards}>{orders.length ? <table><thead><tr><th>Commande</th><th>Fournisseur</th><th>État</th><th className="r key">Total HT</th></tr></thead><tbody>{orders.map(o => <tr key={o.id} className="click" onClick={() => setOpen(o)}><td><button className="link" onClick={e => { e.stopPropagation(); setOpen(o); }}>{o.number}</button><span className="sub">{date(o.at)}, {o.user}</span></td><td>{o.supplier}</td><td><Badge tone={STATUS[o.status]![1]}>{STATUS[o.status]![0]}</Badge></td><td className="r">{o.total != null && dt(o.total)}</td></tr>)}</tbody></table> : <Empty title="Aucune commande">Créez d'abord un fournisseur, puis votre première commande.</Empty>}</div>}
    {tab === 'documents' && mayPhoto && <DocumentList />}
    {tab === 'reappro' && <Reorder products={products} onOrder={(supplierId, lines) => setForm({ kind: 'order', supplierId, lines })} />}
    {tab === 'fournisseurs' && <Suppliers suppliers={suppliers} />}
    {open && !form && <OrderView order={orders.find(o => o.id === open.id) ?? open} onClose={() => setOpen(null)} onReceive={o => { setOpen(null); setForm({ kind: 'receive', order: o }); }} />}
    {form && <Goods {...form} products={products} suppliers={suppliers.filter(s => s.active)} onClose={() => setForm(null)} />}
  </Page>;
}

function OrderView({ order: o, onClose, onReceive }: { order: Row; onClose: () => void; onReceive: (o: Row) => void }) {
  const { can, toast } = useSession();
  const { run, busy } = useAction();
  const status = (s: string, text: string) => run(async () => { await post(`/orders/${o.id}/status`, { status: s }); toast(text); });
  return <Modal size="large" title={`${o.number}, ${o.supplier}`} onClose={onClose}>
    <p style={{ marginBottom: 10 }}><Badge tone={STATUS[o.status]![1]}>{STATUS[o.status]![0]}</Badge> {o.note}</p>
    <div className="scroll" ref={cards}><table><thead><tr><th>Article</th><th className="r">Commandé</th><th className="r">Reçu</th>{o.total != null && <><th className="r">Prix HT</th><th className="r key">Total HT</th></>}</tr></thead><tbody>{o.lines.map((l: Row) => <tr key={l.id}><td>{l.product}</td><td className="r">{qu(l.qty, l.unit_name)}</td><td className={`r ${l.received && l.received < l.qty ? 'warn' : ''}`}>{qt(l.received)}</td>{o.total != null && <><td className="r">{dt(l.unit_cost)}</td><td className="r">{dt(lineTotal(l.qty, l.unit_cost))}</td></>}</tr>)}</tbody></table></div>
    <footer>{can('purchases.approve') && ['draft', 'approved'].includes(o.status) && <button className="danger" disabled={busy} onClick={() => { if (confirm('Annuler cette commande ?')) status('cancelled', 'Commande annulée'); }}>Annuler la commande</button>}
      {can('purchases.approve') && o.status === 'draft' && <button className="primary" disabled={busy} onClick={() => status('approved', 'Commande approuvée')}>Approuver</button>}
      {can('stock.receive') && ['approved', 'partial'].includes(o.status) && <button className="primary" onClick={() => onReceive(o)}>Réceptionner</button>}</footer>
  </Modal>;
}

/** Deliveries that nobody approved: without an order, with charges, or different from the order. They change nothing until someone decides. */
function PendingReceipts() {
  const { can, toast } = useSession();
  const { data } = useApi<Row[]>('/receipts/pending');
  const { run, busy } = useAction();
  const decide = (id: number, approve: boolean) => run(async () => { const r = await post(`/receipts/${id}/decide`, { approve }); toast(approve ? `Réception ${r.number} enregistrée` : 'Réception refusée'); });
  return <>{data?.map(r => <section className="sheet" key={r.id}><header><h2>Réception à valider · {r.order ?? 'Sans commande'}</h2><span className="sub">{r.supplier}, {r.user}, {dateTime(r.at)}{r.doc_number && `, document ${r.doc_number}`}</span></header>
    <div className="body">{r.documentId && <div className="split"><Link to={`/achats/documents/${r.documentId}`}>Vérifier le document original</Link>
      {r.total != null && <strong>À comptabiliser · {dt(r.total)}</strong>}</div>}
      {r.reasons.map((x: string, index: number) => <p key={index} className="warn">{x}</p>)}<p className="sub">Le stock et la dette ne changent pas avant la décision.</p></div>
    <div className="scroll" ref={cards}><table><tbody>{r.lines.map((l: Row, i: number) => <tr key={i}><td>{l.product}</td><td><Loc code={l.location} /></td><td className="r">{qu(l.qty, l.unit)}{l.ordered != null && <span className="sub">commandé {qt(l.ordered)}, déjà reçu {qt(l.received)}</span>}</td>{l.unitCost != null && <td className="r">{dt(l.unitCost)}{l.orderCost != null && l.orderCost !== l.unitCost && <span className="sub">prévu {dt(l.orderCost)}</span>}</td>}</tr>)}</tbody></table></div>
    {can('purchases.approve') && <div className="body actions"><button disabled={busy} onClick={() => { if (confirm('Refuser cette réception ? Les articles livrés ne seront pas ajoutés au stock.')) decide(r.id, false); }}>Refuser</button><button className="primary" disabled={busy} onClick={() => decide(r.id, true)}>Valider la réception</button></div>}</section>)}</>;
}

/** One form for ordering and for receiving: the same lines, plus a location when goods arrive. */
function Goods({ kind, order, supplierId: first, lines: initial, products, suppliers, onClose }: { kind: 'order' | 'receive'; order?: Row; supplierId?: number; lines?: Line[]; products: Product[]; suppliers: Row[]; onClose: () => void }) {
  const { toast, can, settings } = useSession();
  const receiving = kind === 'receive', prices = seesPrices(can);
  const { data: plan } = useApi(receiving ? '/layout' : null);
  const [opId] = useState(uid);
  const [supplierId, setSupplier] = useState(order?.supplier_id ?? first ?? (suppliers.length === 1 ? suppliers[0]!.id : 0));
  const [doc, setDoc] = useState('');
  const [extra, setExtra] = useState<number | null>(null);
  const [lines, setLines] = useState<Line[]>(() => initial ?? order?.lines.filter((l: Row) => l.received < l.qty).map((l: Row) => ({ productId: l.product_id, name: l.product, baseUnit: l.base_unit, units: [], unitId: null, unitName: l.unit_name, qty: l.qty - l.received, cost: l.unit_cost, locationId: l.default_location_id, orderLineId: l.id, left: l.qty - l.received, orderCost: l.unit_cost })) ?? []);
  const up = (i: number, x: Partial<Line>) => setLines(ls => ls.map((l, j) => (j === i ? { ...l, ...x } : l)));
  const add = (p: Product, unitId: number | null) => setLines(ls => [...ls, newLine(p, unitId)]);
  const total = lines.reduce((a, l) => a + lineTotal(l.qty ?? 0, l.cost ?? 0), 0);
  const filled = lines.filter(l => l.qty);
  const differs = filled.filter(l => l.left != null && (l.qty! > l.left || (l.orderCost != null && Math.abs((l.cost ?? 0) - l.orderCost) * 100 > settings.costTolerance * l.orderCost)));
  const waits = receiving && filled.length > 0 && !can('purchases.approve') && (!order || !!extra);
  const missing = receiving && filled.some(l => !l.locationId);
  return <FormModal size="large" title={receiving ? (order ? `Réception de ${order.number}` : 'Réception sans commande') : 'Nouvelle commande'} action={receiving ? 'Enregistrer la réception' : 'Enregistrer la commande'} onClose={onClose} disabled={!supplierId || !filled.length || missing}
    onSubmit={async () => {
      if (receiving) {
        const r = await post<{ number: string; pending: boolean }>('/receipts', { id: opId, supplierId, orderId: order?.id ?? null, docNumber: doc, extraCost: extra ?? 0, lines: filled.map(l => ({ productId: l.productId, unitId: l.unitId, orderLineId: l.orderLineId, qty: l.qty, unitCost: prices ? l.cost ?? 0 : null, locationId: l.locationId })) });
        toast(r.pending ? "Réception envoyée à l'administrateur pour accord." : `Réception ${r.number} enregistrée`);
      } else {
        const r = await post<{ number: string }>('/orders', { id: opId, supplierId, note: doc, lines: filled.map(l => ({ productId: l.productId, unitId: l.unitId, qty: l.qty, unitCost: l.cost ?? 0 })) });
        toast(`Commande ${r.number} créée`);
      }
      onClose();
    }}>
    {!suppliers.length && <div className="notice warn wide" style={{ margin: 0 }}>Ajoutez d'abord un fournisseur dans l'onglet Fournisseurs.</div>}
    <Field label="Fournisseur"><select required disabled={!!order} value={supplierId || ''} onChange={e => setSupplier(Number(e.target.value))}><option value="">Choisir</option>{suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
    <Field label={receiving ? 'Numéro de facture ou de bon' : 'Note'} hint={receiving ? "Évite d'enregistrer deux fois la même livraison" : undefined}><input value={doc} onChange={e => setDoc(e.target.value)} /></Field>
    {!order && <div className="wide"><ProductPicker products={products.filter(p => p.active)} onPick={add} placeholder="Ajouter un article : nom, référence ou code-barres" /></div>}
    {lines.length > 0 && <div className="wide" style={{ display: 'grid', gap: 10 }}>{lines.map((l, i) => <div key={i} className="sheet" style={{ margin: 0 }}><div className="body" style={{ display: 'grid', gap: 10, padding: 12 }}>
      <div className="split"><b>{l.name}</b><button type="button" className="icon" aria-label={`Retirer ${l.name}`} onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 size={16} /></button></div>
      <div className="actions" style={{ alignItems: 'end' }}>
        <Field label="Quantité" hint={l.left != null ? `Reste ${qt(l.left)}` : undefined}><Num small value={l.qty} onChange={qty => up(i, { qty })} /></Field>
        <Field label="Unité">{l.units.length ? <select value={l.unitId ?? ''} onChange={e => up(i, { unitId: Number(e.target.value) || null, cost: null })}><option value="">{l.baseUnit}</option>{l.units.map(u => <option key={u.id} value={u.id}>{u.name} ({qu(u.factor, l.baseUnit)})</option>)}</select> : <span style={{ lineHeight: '40px' }}>{l.unitName ?? l.baseUnit}</span>}</Field>
        {prices && <Field label="Prix HT par unité"><span style={{ width: 130 }}><Num money value={l.cost} onChange={cost => up(i, { cost })} /></span></Field>}
        {receiving && plan && <div className="field" style={{ flex: '1 1 210px' }}><span>Ranger à</span><LocationPicker locations={plan.locations} value={l.locationId} onChange={locationId => up(i, { locationId })} /></div>}
      </div></div></div>)}</div>}
    {receiving && prices && <Field label="Transport payé au fournisseur" hint="Réparti sur le coût des articles"><Num money value={extra} onChange={setExtra} /></Field>}
    {prices && <div className="due wide"><span>Total HT</span><b>{dt(total)}</b></div>}
    {receiving && differs.length > 0 && <div className="notice warn wide" style={{ margin: 0 }}>{differs.map(l => l.name).join(', ')} : quantité ou prix différent de la commande. {can('purchases.approve') ? 'En enregistrant, vous acceptez cette différence.' : "La réception attendra l'accord de l'administrateur."}</div>}
    {waits && !differs.length && <div className="notice warn wide" style={{ margin: 0 }}>{order ? 'Des frais de transport sont ajoutés.' : 'Cette livraison n\'a pas de commande.'} La réception attendra l'accord de l'administrateur.</div>}
    {missing && <div className="wide sub warn">Choisissez où ranger chaque article.</div>}
  </FormModal>;
}
const newLine = (p: Product, unitId: number | null = null, qty: number | null = null): Line => ({ productId: p.id, name: p.name, baseUnit: p.baseUnit, units: p.units, unitId, qty, cost: !unitId && p.avgCost ? Math.round(p.avgCost / 1000) : null, locationId: p.defaultLocationId ?? p.stock[0]?.locationId ?? null });

function Reorder({ products, onOrder }: { products: Product[]; onOrder: (supplierId: number | undefined, lines: Line[]) => void }) {
  const { can } = useSession(), may = can('purchases.write');
  const { data, error } = useApi<Row[]>('/replenishment');
  const [off, setOff] = useState<Set<number>>(new Set());
  if (!data) return <Loading error={error} />;
  const chosen = data.filter(r => !off.has(r.id));
  const byId = new Map(products.map(p => [p.id, p]));
  return <><p className="sub" style={{ marginBottom: 12 }}>Articles passés sous leur stock minimum. La quantité proposée remonte au maximum, en tenant compte des commandes en cours.</p>
    <div className="sheet scroll" ref={cards}>{data.length ? <table><thead><tr>{may && <th></th>}<th>Article</th><th className="r">En stock</th><th className="r">En commande</th><th className="r">Dure encore</th><th className="r key">À commander</th></tr></thead><tbody>{data.map(r => <tr key={r.id}>{may && <td><input type="checkbox" aria-label={`Commander ${r.name}`} checked={!off.has(r.id)} onChange={() => { const s = new Set(off); if (!s.delete(r.id)) s.add(r.id); setOff(s); }} /></td>}<td>{r.name}<span className="sub">{r.sku}</span></td><td className="r bad">{qu(r.qty, r.base_unit)}</td><td className="r">{r.ordered ? qt(r.ordered) : ''}</td><td className="r">{r.daysLeft == null ? 'Aucune vente récente' : `${r.daysLeft} j`}</td><td className="r"><b>{qu(r.suggested, r.base_unit)}</b></td></tr>)}</tbody></table> : <Empty title="Rien à commander">Fixez un stock minimum sur vos articles pour les suivre ici.</Empty>}</div>
    {may && data.length > 0 && <button className="primary" disabled={!chosen.length} onClick={() => onOrder(chosen.find(r => r.supplier_id)?.supplier_id ?? undefined, chosen.flatMap(r => { const p = byId.get(r.id); return p ? [newLine(p, null, r.suggested)] : []; }))}>Préparer une commande ({chosen.length})</button>}</>;
}

function Suppliers({ suppliers }: { suppliers: Row[] }) {
  const { can, sees } = useSession();
  const [edit, setEdit] = useState<Row | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const may = can('suppliers.write'), look = sees('suppliers.write');
  const s = suppliers.find(x => x.id === open);
  return <>{may && <div className="toolbar"><button onClick={() => setEdit({})}>Nouveau fournisseur</button></div>}
    <div className="sheet scroll" ref={cards}>{suppliers.length ? <table><thead><tr><th>Fournisseur</th><th>Téléphone</th>{look && <th className="r key">Nous lui devons</th>}{may && <th />}</tr></thead><tbody>{suppliers.map(x => <tr key={x.id}><td>{look ? <button className="link" onClick={() => setOpen(x.id)}>{x.name}</button> : x.name}{!x.active && <> <Badge>Non autorisé</Badge></>}</td><td>{x.phone}</td>{look && <td className="r">{dt(x.balance)}</td>}{may && <td className="r"><button onClick={() => setEdit(x)}>Modifier</button></td>}</tr>)}</tbody></table> : <Empty title="Aucun fournisseur" />}</div>
    {edit && <SupplierForm supplier={edit} onClose={() => setEdit(null)} />}{s && <SupplierView supplier={s} onClose={() => setOpen(null)} />}</>;
}
export function SupplierForm({ supplier, onClose, onSaved }: { supplier: Row; onClose: () => void; onSaved?: (id: number) => void }) {
  const { toast } = useSession();
  const isNew = !supplier.id;
  const [f, setF] = useState<Record<string, any>>({ name: supplier.name ?? '', phone: supplier.phone ?? '', address: supplier.address ?? '', taxId: supplier.tax_id ?? '', note: supplier.note ?? '', active: supplier.active !== 0 });
  const [opening, setOpening] = useState<number | null>(null);
  const bind = (k: string) => ({ value: f[k], onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }) });
  return <FormModal title={isNew ? 'Nouveau fournisseur' : 'Modifier le fournisseur'} action="Enregistrer" onClose={onClose} onSubmit={async () => { const r = await post<{ id: number }>('/suppliers', { ...f, id: supplier.id, opening: isNew ? opening ?? undefined : undefined }); toast('Fournisseur enregistré'); onSaved?.(r.id); onClose(); }}>
    <Field wide label="Nom"><input required autoFocus {...bind('name')} /></Field><Field label="Téléphone"><input {...bind('phone')} /></Field><Field label="Matricule fiscal"><input {...bind('taxId')} /></Field><Field wide label="Adresse"><input {...bind('address')} /></Field><Field wide label="Note"><input {...bind('note')} /></Field>
    {isNew ? <Field label="Ce que nous lui devons déjà"><Num money value={opening} onChange={setOpening} /></Field> : <label className="check wide"><input type="checkbox" checked={f.active} onChange={e => setF({ ...f, active: e.target.checked })} />Achats autorisés chez ce fournisseur</label>}
  </FormModal>;
}
function SupplierView({ supplier: s, onClose }: { supplier: Row; onClose: () => void }) {
  const { can } = useSession();
  const { data } = useApi(`/suppliers/${s.id}`);
  const [fix, setFix] = useState<Fix | null>(null);
  const [act, setAct] = useState<'pay' | 'return' | null>(null);
  if (fix) return <Correct {...fix} onClose={() => setFix(null)} />;
  if (act === 'pay') return <PaymentForm title={`Payer ${s.name}`} max={s.balance > 0 ? s.balance : undefined} path="/suppliers/pay" tillOption extra={{ supplierId: s.id }} onClose={() => setAct(null)} />;
  if (act === 'return') return <SupplierReturn supplier={s} onClose={() => setAct(null)} />;
  return <Modal size="large" title={s.name} onClose={onClose}><div className="due"><span>Nous lui devons</span><b>{dt(s.balance)}</b></div>
    {!data ? <Loading /> : <div className="scroll" ref={cards}><table><tbody>{data.entries.map((e: Row) => <tr key={e.id}><td>{LEDGER[e.type]} {e.type !== 'correction' && e.ref}<span className="sub">{date(e.at)}{e.type === 'payment' ? `, ${METHODS[e.note] ?? ''}` : e.note && `, ${e.note}`}</span></td><td className={`r ${e.amount < 0 ? 'good' : ''}`}>{dt(e.amount)}</td>{can('admin') && <td className="r">{e.current > 0 && <button onClick={() => setFix({ kind: 'entry', target: e.id, label: `${LEDGER[e.type]} du ${date(e.at)}`, current: e.current, hint: e.type === 'purchase' ? 'Corrige seulement la dette. Le stock et le coût des articles ne changent pas.' : undefined })}>Corriger</button>}</td>}</tr>)}</tbody></table>{!data.entries.length && <Empty title="Aucune opération" />}</div>}
    {can('suppliers.write') && <footer><button onClick={() => setAct('return')}>Retourner un article</button><button className="primary" onClick={() => setAct('pay')}>Enregistrer un paiement</button></footer>}</Modal>;
}
function SupplierReturn({ supplier, onClose }: { supplier: Row; onClose: () => void }) {
  const { toast } = useSession();
  const { data: products } = useProducts();
  const [p, setP] = useState<Product | null>(null);
  const [from, setFrom] = useState(0);
  const [qty, setQty] = useState<number | null>(null);
  const [amount, setAmount] = useState<number | null>(null);
  return <FormModal title={`Retour à ${supplier.name}`} action="Enregistrer le retour" disabled={!p || !from || !qty} onClose={onClose} onSubmit={async () => { const r = await post<{ number: string }>('/suppliers/return', { id: uid(), supplierId: supplier.id, productId: p!.id, locationId: from, qty, amount: amount ?? 0, note: '' }); toast(`Retour ${r.number} enregistré`); onClose(); }}>
    <div className="wide">{p ? <div className="split"><b>{p.name}</b><button type="button" className="link" onClick={() => setP(null)}>Changer</button></div> : <ProductPicker products={products ?? []} onPick={x => { setP(x); setFrom(x.stock[0]?.locationId ?? 0); }} />}</div>
    {p && <><Field label="Depuis"><select value={from} onChange={e => setFrom(Number(e.target.value))}>{p.stock.map(s => <option key={s.locationId} value={s.locationId}>{s.code} ({qt(s.qty)})</option>)}</select></Field><Field label={`Quantité (${p.baseUnit})`}><Num value={qty} onChange={setQty} /></Field><Field label="Montant repris TTC" hint="Déduit de ce que nous lui devons"><Num money value={amount} onChange={setAmount} /></Field></>}
  </FormModal>;
}
