import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { dropSale, isOwn, post, touch, sendWaiting, uid, useApi, useWaiting, type Row } from '../api.ts';
import { isSpecimen, SPECIMEN_MARK } from '../../../shared/specimen.ts';
import { cards } from '../cards.ts';
import { Invoice, SpecimenMark, Ticket } from '../print.tsx';
import { Badge, dateTime, dt, Empty, Field, FormModal, Loading, Loc, LocationPicker, METHODS, Num, Page, qt, qu, Tabs, today, useAction, useSession } from '../ui.tsx';
import { useShopPrint } from './printing.tsx';

export function Sales() {
  const { user, can, settings, toast, projects, remote } = useSession();
  const waiting = useWaiting();
  const [params] = useSearchParams();
  const [tab, setTab] = useState<'sales' | 'quotes' | 'waiting'>(params.get('onglet') === 'devis' ? 'quotes' : waiting.length ? 'waiting' : 'sales');
  const [from, setFrom] = useState(params.get('du') ?? today(-6));
  const [to, setTo] = useState(params.get('au') ?? today());
  const [q, setQ] = useState(params.get('q') ?? '');
  const { data, error } = useApi<Row[]>(`/sales?from=${from || today()}&to=${to || today()}&q=${encodeURIComponent(q)}`);
  const { data: drafts } = useApi<Row[]>('/drafts');
  const navigate = useNavigate();
  const { run } = useAction();
  const quotes = drafts?.filter(d => d.kind === 'quote') ?? [];
  return <Page title="Ventes">
    <Tabs value={tab} onChange={setTab} items={[['sales', 'Ventes'], ['quotes', 'Devis', quotes.length], ...(remote ? [] : [['waiting', "En attente d'envoi", waiting.length] as ['waiting', string, number]])]} />
    {tab === 'sales' && <><div className="toolbar"><input type="search" aria-label="Chercher une vente" placeholder="Numéro, client ou chantier" value={q} onChange={e => setQ(e.target.value)} /><input type="date" aria-label="Du" value={from} max={to} onChange={e => setFrom(e.target.value)} /><input type="date" aria-label="Au" value={to} onChange={e => setTo(e.target.value)} /></div>
      {!data ? <Loading error={error} /> : <div className="sheet scroll" ref={cards}>{data.length ? <table><thead><tr><th>Numéro</th><th>Client</th><th>Vendeur</th><th className="r key">Total</th><th className="r">À crédit</th></tr></thead>
        <tbody>{data.map(s => <tr key={s.id} className="click" onClick={() => navigate(`/ventes/${s.id}`)}><td><Link className="nowrap" to={`/ventes/${s.id}`}>{s.number}</Link>{isSpecimen(s.number) && <> <Badge tone="warn">{SPECIMEN_MARK}</Badge></>}<span className="sub">{dateTime(s.at)}</span></td><td>{s.customer ?? 'Client de passage'}{s.project && <span className="sub">{s.project}</span>}</td><td>{s.user}</td><td className="r">{dt(s.total)}{s.returned > 0 && <span className="sub">Repris {dt(s.returned)}</span>}</td><td className="r">{s.credit ? dt(s.credit) : ''}</td></tr>)}</tbody></table>
        : <Empty title="Aucune vente sur cette période" />}</div>}</>}
    {tab === 'quotes' && <div className="sheet scroll" ref={cards}>{quotes.length ? <table><tbody>{quotes.map(d => <tr key={d.id}><td>{d.number}<span className="sub">{dateTime(d.at)}, {d.user}</span>{d.showroom && projects && !remote && <Link to={`/showroom/projets/${d.showroom}?devis=${d.number}`}>Voir le projet</Link>}</td><td>{d.customer ?? 'Client de passage'}</td><td className="r">{dt(d.total)}</td>{!remote && <td className="r"><button onClick={() => navigate('/vente', { state: { draft: { ...d, back: '/ventes?onglet=devis' } } })}>Transformer en vente</button> <button className="danger" onClick={() => run(() => post(`/drafts/${d.id}/close`))}>Classer</button></td>}</tr>)}</tbody></table> : <Empty title="Aucun devis en cours">Un devis se prépare au comptoir, comme une vente.</Empty>}</div>}
    {tab === 'waiting' && <div className="sheet scroll" ref={cards}>{waiting.length ? <table><tbody>{waiting.map(w => <tr key={w.sale.id}><td>{dateTime(w.at)}<span className="sub">{w.sale.lines.map(l => l.label).join(', ')}</span>{w.error && <span className="sub bad">{w.error}</span>}{!isOwn(w, user.id, settings.shopId) && <span className="sub">{w.userId !== user.id ? "Faite par un autre utilisateur, qui doit se connecter pour l'envoyer." : 'Faite dans une autre base, par exemple la démonstration. Elle ne sera pas envoyée ici.'}</span>}</td><td className="r">{dt(w.total)}</td>
      <td className="r">{isOwn(w, user.id, settings.shopId) && <button onClick={() => run(() => sendWaiting(user.id, settings.shopId))}>Envoyer</button>}{(w.error || (w.shop && w.shop !== settings.shopId)) && can('admin') && <> <button className="danger" onClick={() => { if (confirm('Supprimer cette vente ? Elle ne sera jamais enregistrée.')) dropSale(w.sale.id).catch((e: Error) => toast(e.message, true)); }}>Supprimer</button></>}</td></tr>)}</tbody></table> : <Empty title="Tout est envoyé" />}</div>}
  </Page>;
}

export function SalePage() {
  const { id } = useParams();
  const { can, print, remote } = useSession();
  const { data: s, error } = useApi(`/sales/${id}`);
  const [returning, setReturning] = useState(false);
  const { run, busy } = useAction();
  const sendPrint = useShopPrint();
  if (!s) return <Page title="Vente"><Loading error={error} /></Page>;
  const specimen = isSpecimen(s.number), returnable = !specimen && s.lines.some((l: Row) => l.returned < l.qty);
  return <Page title={s.number} actions={<><button disabled={busy} onClick={() => run(() => touch && !remote ? sendPrint(s.id, 'ticket') : print(<Ticket sale={s} shop={s.shop} />, 'ticket'))}>Ticket</button>{s.doc_type === 'invoice' && <button disabled={busy} onClick={() => run(() => touch && !remote ? sendPrint(s.id, 'invoice') : print(<Invoice sale={s} shop={s.shop} title="Facture" />, 'a4'))}>Imprimer la facture</button>}{can('sales.return') && returnable && <button className="primary" onClick={() => setReturning(true)}>Faire un retour</button>}</>}>
    {specimen && <><SpecimenMark /><div className="notice warn"><b>{SPECIMEN_MARK}.</b> Facture d'essai générée dans la démonstration.</div></>}
    <p style={{ marginBottom: 16 }}>{dateTime(s.at)}, par {s.user}. {s.customer_id ? <Link to={`/clients/${s.customer_id}`}>{s.customer}</Link> : s.customer ?? 'Client de passage'}{s.project && `, chantier ${s.project}`}. {s.offline === 1 && <Badge tone="warn">Faite hors connexion</Badge>}{s.recorded_at && <span className="sub"> Reçue par le serveur le {dateTime(s.recorded_at)}.</span>}</p>
    {s.restated === 1 && s.doc_type === 'invoice' && <div className="notice">Cette facture date d'avant la mise à jour qui conserve les coordonnées. Le client et le magasin sont ceux connus le jour de la mise à jour : comparez avec l'original papier avant de la réimprimer.</div>}
    <div className="sheet scroll" ref={cards}><table><thead><tr><th>Article</th><th className="r">Quantité</th><th className="r">Prix</th><th className="r key">Total</th></tr></thead><tbody>{s.lines.map((l: Row) => <tr key={l.id}><td>{l.product_id ? <Link to={`/articles/${l.product_id}`}>{l.label}</Link> : l.label}{l.returned > 0 && <span className="sub warn">Repris : {qt(l.returned)}</span>}</td><td className="r">{qu(l.qty, l.unit_name)}</td><td className="r">{dt(l.unit_price)}{l.unit_price < l.list_price && <span className="sub">au lieu de {dt(l.list_price)}</span>}</td><td className="r">{dt(l.total)}</td></tr>)}</tbody></table></div>
    <div className="cols"><section className="sheet"><header><h2>Montants</h2></header><div className="body"><dl className="kv">{s.vat.map((v: Row) => <Vat key={v.rate} v={v} />)}{s.stamp > 0 && <><dt>Timbre fiscal</dt><dd>{dt(s.stamp)}</dd></>}<dt><b>Total TTC</b></dt><dd><b>{dt(s.total)}</b></dd></dl></div></section>
      <section className="sheet"><header><h2>Paiement</h2></header><div className="body"><dl className="kv">{s.payments.map((p: Row) => <span key={p.id} style={{ display: 'contents' }}><dt>{METHODS[p.method]} {p.reference}{p.status === 'bounced' && ' (impayé)'}</dt><dd>{dt(p.amount)}</dd></span>)}{s.credit > 0 && <><dt>À crédit</dt><dd>{dt(s.credit)}</dd></>}{s.returns.map((r: Row) => <span key={r.id} style={{ display: 'contents' }}><dt>Retour {r.number}, {r.refund === 'cash' ? 'remboursé' : 'déduit du compte'}</dt><dd>-{dt(r.total)}</dd></span>)}</dl></div></section></div>
    {returning && <ReturnForm sale={s} onClose={() => setReturning(false)} />}
  </Page>;
}
function Vat({ v }: { v: Row }) { return <><dt>HT à {v.rate} %</dt><dd>{dt(v.ht)}</dd><dt>TVA {v.rate} %</dt><dd>{dt(v.vat)}</dd></>; }

function ReturnForm({ sale, onClose }: { sale: Row; onClose: () => void }) {
  const { toast, settings } = useSession();
  const [qty, setQty] = useState<Record<number, number | null>>({});
  const [damaged, setDamaged] = useState<Record<number, boolean>>({});
  const [place, setPlace] = useState<Record<number, number>>({});
  const [wanted, setRefund] = useState<'cash' | 'credit' | null>(null);
  const { data: plan } = useApi('/layout');
  const lines = sale.lines.filter((l: Row) => l.returned < l.qty);
  const chosen = lines.filter((l: Row) => qty[l.id]);
  const total = chosen.reduce((a: number, l: Row) => a + Math.round((l.total * qty[l.id]!) / l.qty), 0);
  // Cash only for what was really paid; the rest comes off the customer's account.
  const cash = total <= sale.refundable && sale.refundable > 0;
  const refund = !sale.customer_id ? 'cash' : !cash ? 'credit' : wanted ?? 'cash';
  const usual = plan?.locations.find((l: Row) => l.id === settings.returnLocationId);
  return <FormModal size="large" title={`Retour sur ${sale.number}`} action={`Rembourser ${dt(total)}`} disabled={!chosen.length} onClose={onClose} onSubmit={async () => {
    const r = await post<{ number: string }>('/returns', { id: uid(), saleId: sale.id, refund, lines: chosen.map((l: Row) => ({ saleLineId: l.id, qty: qty[l.id], restock: !damaged[l.id], locationId: place[l.id] ?? null })) });
    toast(`Retour ${r.number} enregistré`);
    onClose();
  }}>
    <div className="wide scroll" ref={cards}><table><thead><tr><th>Article</th><th className="r">Vendu</th><th className="r">Repris maintenant</th><th>État</th><th>Ranger à</th></tr></thead><tbody>{lines.map((l: Row) => <tr key={l.id}><td>{l.label}</td><td className="r">{qu(l.qty - l.returned, l.unit_name)}</td><td className="r"><Num small label={`Quantité reprise de ${l.label}`} value={qty[l.id] ?? null} onChange={v => setQty({ ...qty, [l.id]: v })} /></td><td><label className="check"><input type="checkbox" checked={!!damaged[l.id]} onChange={e => setDamaged({ ...damaged, [l.id]: e.target.checked })} />Abîmé, ne pas remettre en stock</label></td>
      <td>{damaged[l.id] || !l.product_id ? <span className="sub">Pas de stock</span> : <>{!place[l.id] && (usual ? <Loc code={usual.code} /> : sale.origins[l.product_id]?.map((o: Row) => <span key={o.id}><Loc code={o.code} /> </span>))}<LocationPicker label={`Emplacement du retour de ${l.label}`} locations={plan?.locations ?? []} value={place[l.id] ?? null} onChange={v => setPlace({ ...place, [l.id]: v })} /></>}</td></tr>)}</tbody></table></div>
    <Field label="Remboursement" hint={sale.customer_id && sale.refundable < sale.total ? `En espèces, au plus ${dt(sale.refundable)} : le reste n'est pas payé ou a déjà été rendu` : undefined}><select value={refund} onChange={e => setRefund(e.target.value as 'cash' | 'credit')}><option value="cash" disabled={!!sale.customer_id && !cash}>En espèces, depuis ma caisse</option>{sale.customer_id && <option value="credit">Déduire du compte client</option>}</select></Field>
  </FormModal>;
}
