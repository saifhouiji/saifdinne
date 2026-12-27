import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { post, uid, useApi, useProducts, type Product, type Row } from '../api.ts';
import { cards } from '../cards.ts';
import { Badge, dateTime, Empty, Field, FormModal, Loading, Loc, LocationPicker, Num, Page, ProductPicker, qt, qu, Tabs, useAction, useSession } from '../ui.tsx';

export const REASONS: Record<string, string> = { damaged: 'Abîmé', missing: 'Manquant', own_use: 'Usage interne', found: 'Retrouvé (en plus)' };

export function Stock() {
  const { sees, remote } = useSession();
  const [params, setParams] = useSearchParams();
  const tab = (remote && params.get('onglet') !== 'valider' ? 'comptage' : params.get('onglet') ?? 'transfert') as 'transfert' | 'valider' | 'comptage';
  const { data, error } = useApi('/stock/tasks');
  const { data: products } = useProducts();
  const { data: plan } = useApi('/layout');
  if (!data || !products || !plan) return <Page title="Stock"><Loading error={error} /></Page>;
  const pending = data.adjustments.filter((a: Row) => a.status === 'pending').length;
  return <Page title="Stock">
    <Tabs value={tab} onChange={v => setParams({ onglet: v })} items={[...(remote ? [] : [['transfert', 'Déplacer ou signaler'] as ['transfert', string]]), ['comptage', 'Inventaire', data.counts.filter((c: Row) => c.status === 'submitted').length], ['valider', 'Écarts signalés', pending]]} />
    {tab === 'transfert' && !remote && <div className="cols"><Transfer products={products} locations={plan.locations} /><Report products={products} /></div>}
    {tab === 'valider' && <Adjustments list={data.adjustments} />}
    {tab === 'comptage' && (sees('stock.count') || sees('stock.approve') ? <Counts counts={data.counts} products={products} locations={plan.locations} /> : <Empty title="Votre rôle ne permet pas de faire l'inventaire" />)}
  </Page>;
}

function Chosen({ product, onClear }: { product: Product; onClear: () => void }) {
  return <div className="split wide"><div><b>{product.name}</b><div className="sub">{product.stock.length ? product.stock.map(s => <span key={s.locationId}><Loc code={s.code} /> {qu(s.qty, product.baseUnit)} </span>) : 'Aucun stock enregistré'}</div></div><button type="button" className="link" onClick={onClear}>Changer</button></div>;
}
function Transfer({ products, locations }: { products: Product[]; locations: { id: number; code: string }[] }) {
  const { toast } = useSession();
  const { run, busy } = useAction();
  const [id, setId] = useState<number | null>(null);
  const [from, setFrom] = useState<number | null>(null);
  const [to, setTo] = useState<number | null>(null);
  const [qty, setQty] = useState<number | null>(null);
  const p = products.find(x => x.id === id);
  return <section className="sheet"><header><h2>Déplacer un article</h2></header><form className="body grid" onSubmit={e => { e.preventDefault(); run(async () => { await post('/transfers', { id: uid(), productId: id, fromId: from, toId: to, qty, note: '' }); toast('Déplacement enregistré'); setId(null); setTo(null); setQty(null); }); }}>
    {!p ? <div className="wide"><ProductPicker products={products} onPick={x => { setId(x.id); setFrom(x.stock.find(s => s.qty > 0)?.locationId ?? null); }} /></div> : <><Chosen product={p} onClear={() => setId(null)} />
      <Field label="De"><select value={from ?? ''} onChange={e => setFrom(Number(e.target.value))}>{!from && <option value="">Aucun stock</option>}{p.stock.filter(s => s.qty > 0).map(s => <option key={s.locationId} value={s.locationId}>{s.code} ({qt(s.qty)})</option>)}</select></Field>
      <div className="field"><span>Vers</span><LocationPicker locations={locations} value={to} onChange={setTo} /></div>
      <Field label={`Quantité (${p.baseUnit})`}><Num value={qty} onChange={setQty} /></Field>
      <div className="wide"><button className="primary" disabled={busy || !from || !to || !qty}>Déplacer</button></div></>}
  </form></section>;
}
function Report({ products }: { products: Product[] }) {
  const { toast, can } = useSession();
  const { run, busy } = useAction();
  const { data: plan } = useApi('/layout');
  const [id, setId] = useState<number | null>(null);
  const [loc, setLoc] = useState<number | null>(null);
  const [qty, setQty] = useState<number | null>(null);
  const [reason, setReason] = useState('damaged');
  const [note, setNote] = useState('');
  const p = products.find(x => x.id === id);
  return <section className="sheet"><header><h2>Signaler un écart</h2></header><form className="body grid" onSubmit={e => { e.preventDefault(); run(async () => { const r = await post<{ status: string }>('/adjustments', { id: uid(), productId: id, locationId: loc, qty, reason, note }); toast(r.status === 'approved' ? 'Stock corrigé' : "Envoyé à l'administrateur pour validation"); setId(null); setQty(null); setNote(''); }); }}>
    {!p ? <div className="wide"><ProductPicker products={products} onPick={x => { setId(x.id); setLoc(x.stock[0]?.locationId ?? x.defaultLocationId); }} /></div> : <><Chosen product={p} onClear={() => setId(null)} />
      <Field label="Que s'est-il passé ?"><select value={reason} onChange={e => setReason(e.target.value)}>{Object.entries(REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      <Field label={`Quantité (${p.baseUnit})`}><Num value={qty} onChange={setQty} /></Field>
      <div className="field"><span>Emplacement</span><LocationPicker locations={plan?.locations ?? []} value={loc} onChange={setLoc} /></div><Field label="Explication"><input value={note} onChange={e => setNote(e.target.value)} /></Field>
      <div className="wide"><button className="primary" disabled={busy || !loc || !qty}>{can('stock.approve') ? 'Corriger le stock' : 'Envoyer pour validation'}</button></div></>}
  </form></section>;
}
function Adjustments({ list }: { list: Row[] }) {
  const { can, toast } = useSession();
  const { run, busy } = useAction();
  const decide = (id: number, approve: boolean) => run(async () => { await post(`/adjustments/${id}/decide`, { approve }); toast(approve ? 'Écart validé, stock corrigé' : 'Écart refusé'); });
  return <div className="sheet scroll" ref={cards}>{list.length ? <table><thead><tr><th>Article</th><th>Emplacement</th><th>Motif</th><th className="r key">Quantité</th><th /></tr></thead><tbody>{list.map(a => <tr key={a.id}><td>{a.product}<span className="sub">{dateTime(a.at)}, {a.user}</span></td><td><Loc code={a.location} /></td><td>{REASONS[a.reason]}<span className="sub">{a.note}</span></td><td className={`r ${a.qty < 0 ? 'bad' : 'good'}`}>{a.qty > 0 && '+'}{qu(a.qty, a.base_unit)}</td>
    <td className="r">{a.status !== 'pending' ? <Badge tone={a.status === 'approved' ? 'good' : undefined}>{a.status === 'approved' ? 'Validé' : 'Refusé'}</Badge> : can('stock.approve') ? <><button disabled={busy} onClick={() => decide(a.id, false)}>Refuser</button> <button className="primary" disabled={busy} onClick={() => decide(a.id, true)}>Valider</button></> : <Badge tone="warn">En attente</Badge>}</td></tr>)}</tbody></table> : <Empty title="Aucun écart signalé" />}</div>;
}

const COUNT: Record<string, string> = { open: 'En cours', submitted: 'À valider', approved: 'Validé', rejected: 'Refusé' };
function Counts({ counts, products, locations }: { counts: Row[]; products: Product[]; locations: { id: number; code: string }[] }) {
  const { can, sees, remote, toast } = useSession();
  const { run, busy } = useAction();
  const [start, setStart] = useState(false);
  const [loc, setLoc] = useState<number | null>(null);
  const active = counts.filter(c => c.status === 'open' || c.status === 'submitted');
  const past = counts.filter(c => !active.includes(c));
  return <>{!remote && <div className="toolbar"><button className="primary" onClick={() => setStart(true)}>Compter un emplacement</button></div>}
    {active.map(c => c.status === 'open' ? <Counting key={c.id} count={c} products={products} /> : <section className="sheet" key={c.id}><header><h2><Loc code={c.location} /> À valider</h2><span className="sub">{c.user}, {dateTime(c.at)}</span></header>
      <div className="scroll" ref={cards}><table><thead><tr><th>Article</th>{sees('stock.approve') && <th className="r">Attendu</th>}<th className="r">Compté</th>{sees('stock.approve') && <th className="r key">Écart</th>}</tr></thead><tbody>{c.lines.map((l: Row) => <tr key={l.product_id}><td>{l.product}</td>{sees('stock.approve') && <td className="r">{qt(l.expected)}</td>}<td className="r">{qu(l.counted, l.base_unit)}</td>{sees('stock.approve') && <td className={`r ${l.counted === l.expected ? '' : 'bad'}`}>{l.counted === l.expected ? 'Aucun' : `${l.counted > l.expected ? '+' : ''}${qt(l.counted - l.expected)}`}</td>}</tr>)}</tbody></table></div>
      {can('stock.approve') && <div className="body actions"><button className="primary" disabled={busy} onClick={() => run(async () => { await post(`/counts/${c.id}/decide`, { approve: true }); toast('Inventaire validé, stock corrigé'); })}>Valider et corriger le stock</button><button disabled={busy} onClick={() => run(() => post(`/counts/${c.id}/decide`, { approve: false }))}>Refuser</button></div>}</section>)}
    {past.length > 0 && <section className="sheet"><header><h2>Derniers comptages</h2></header><table><tbody>{past.map(c => <tr key={c.id}><td><Loc code={c.location} /></td><td>{c.user}<span className="sub">{dateTime(c.at)}</span></td><td className="r">{c.lines.length} article{c.lines.length > 1 ? 's' : ''}</td><td className="r">{COUNT[c.status]}</td></tr>)}</tbody></table></section>}
    {!counts.length && <div className="sheet"><Empty title="Aucun inventaire en cours">Comptez un emplacement à la fois. Les ventes peuvent continuer pendant ce temps.</Empty></div>}
    {start && <FormModal title="Compter un emplacement" action="Commencer" disabled={!loc} onClose={() => setStart(false)} onSubmit={async () => { await post('/counts', { locationId: loc }); setStart(false); }}><div className="field wide"><span>Emplacement à compter</span><LocationPicker locations={locations} value={loc} onChange={setLoc} /></div></FormModal>}</>;
}
function Counting({ count: c, products }: { count: Row; products: Product[] }) {
  const { run, busy } = useAction();
  const { toast, remote } = useSession();
  const [p, setP] = useState<{ id: number; name: string; unit: string } | null>(null);
  const [n, setN] = useState<number | null>(null);
  return <section className="sheet"><header><h2><Loc code={c.location} /> Comptage en cours</h2>{!remote && <button disabled={busy || !c.lines.length} onClick={() => { if (c.toCount.length && !confirm(`${c.toCount.length} article(s) attendus ici n'ont pas été comptés. Leur stock ne changera pas. Terminer ?`)) return; run(async () => { await post(`/counts/${c.id}/submit`); toast('Comptage terminé, à valider'); }); }}>Terminer</button>}</header>
    {!remote && <div className="body">{p ? <form className="actions" onSubmit={e => { e.preventDefault(); run(async () => { await post(`/counts/${c.id}/lines`, { productId: p.id, counted: n }); setP(null); setN(null); }); }}><b style={{ flex: '1 1 200px' }}>{p.name}</b><Num small autoFocus label="Quantité comptée" value={n} onChange={setN} /><span>{p.unit}</span><button className="primary" disabled={busy || n == null}>Noter</button><button type="button" onClick={() => setP(null)}>Annuler</button></form>
      : <ProductPicker products={products} placeholder="Scanner ou chercher l'article compté" onPick={x => setP({ id: x.id, name: x.name, unit: x.baseUnit })} />}</div>}
    {(c.toCount.length > 0 || c.lines.length > 0) && <table><tbody>{c.toCount.map((l: Row) => <tr key={l.product_id}><td>{l.product}</td><td className="r">{remote ? 'À compter' : <button onClick={() => { setP({ id: l.product_id, name: l.product, unit: l.base_unit }); setN(null); }}>Compter</button>}</td></tr>)}{c.lines.map((l: Row) => <tr key={l.product_id}><td>{l.product}</td><td className="r good">Compté : {qu(l.counted, l.base_unit)}</td></tr>)}</tbody></table>}</section>;
}
