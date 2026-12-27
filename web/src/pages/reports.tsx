import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { post, useApi, type Row } from '../api.ts';
import { cards } from '../cards.ts';
import { Badge, date, DayBars, dt, Empty, Loading, METHODS, Page, qu, Tabs, today, useAction, useSession } from '../ui.tsx';
import { ExpenseForm } from './cash.tsx';
import { Correct, type Fix } from './correct.tsx';

const monthStart = () => today().slice(0, 8) + '01';
export function Reports() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('onglet') ?? 'resultats') as 'resultats' | 'cheques';
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [expense, setExpense] = useState(false);
  const { data: d, error } = useApi(`/reports?from=${from || today()}&to=${to || today()}`);
  const { data: spending } = useApi<Row[]>(`/spending?from=${from || today()}&to=${to || today()}`);
  const { can, remote } = useSession();
  const [fix, setFix] = useState<Fix | null>(null);
  const { data: cheques } = useApi<Row[]>('/payments/pending');
  const range = (a: string, b: string) => { setFrom(a); setTo(b); };
  const spent = d?.expenses.reduce((a: number, e: Row) => a + e.total, 0) ?? 0;
  return <Page title="Rapports" actions={!remote && <button onClick={() => setExpense(true)}>Ajouter une dépense</button>}>
    <Tabs value={tab} onChange={v => setParams({ onglet: v })} items={[['resultats', 'Résultats'], ['cheques', 'Chèques et traites', cheques?.filter(c => c.status === 'pending').length]]} />
    {tab === 'cheques' && <Cheques list={cheques} />}
    {tab === 'resultats' && <><div className="toolbar"><button onClick={() => range(today(), today())}>Aujourd'hui</button><button onClick={() => range(today(-6), today())}>7 jours</button><button onClick={() => range(monthStart(), today())}>Ce mois</button><input type="date" aria-label="Du" value={from} max={to} onChange={e => setFrom(e.target.value)} /><input type="date" aria-label="Au" value={to} onChange={e => setTo(e.target.value)} /></div>
      {!d ? <Loading error={error} /> : <>
        <div className="stats"><div><span>Ventes TTC</span><b>{dt(d.revenueTtc)}</b></div><div><span>Ventes HT</span><b>{dt(d.revenue)}</b></div><div><span>Marge brute HT</span><b>{dt(d.margin)}</b></div><div><span>Taux de marge</span><b>{d.revenue > 0 ? `${((d.margin * 100) / d.revenue).toFixed(1).replace('.', ',')} %` : 'Aucune vente'}</b></div></div>
        {d.unknownCost > 0 && <div className="notice warn">{dt(d.unknownCost)} HT de ventes n'ont pas de coût d'achat connu. La marge réelle est donc plus basse.</div>}
        <div className="cols">
          <section className="sheet"><header><h2>Ventes par jour</h2></header><div className="body">{d.days.length ? <DayBars days={d.days} /> : <span className="sub">Aucune vente sur cette période.</span>}</div></section>
          <section className="sheet"><header><h2>Résultat de la période</h2></header><div className="body"><dl className="kv"><dt>Marge brute HT</dt><dd>{dt(d.margin)}</dd><dt>Pertes de stock</dt><dd>{dt(-d.losses)}</dd>{d.expenses.map((e: Row) => <Pair key={e.category} k={e.category} v={`-${dt(e.total)}`} />)}<dt><b>Reste après dépenses</b></dt><dd><b>{dt(d.margin - d.losses - spent)}</b></dd></dl><p className="sub" style={{ marginTop: 10 }}>Indication de gestion, pas un résultat comptable.</p></div></section>
          <section className="sheet"><header><h2>Argent reçu</h2></header><div className="body"><dl className="kv">{d.payments.map((p: Row) => <Pair key={p.method} k={METHODS[p.method]!} v={dt(p.total)} />)}<Pair k="Vendu à crédit" v={dt(d.creditGiven)} /><Pair k="Retours clients" v={dt(d.returns)} /></dl></div></section>
          <section className="sheet"><header><h2>Stock</h2></header><div className="body"><dl className="kv"><Pair k="Valeur du stock, au coût HT" v={dt(d.stockValue)} /></dl></div></section>
        </div>
        <section className="sheet"><header><h2>Meilleures ventes</h2></header>{d.top.length ? <div className="scroll" ref={cards}><table><thead><tr><th>Article</th><th className="r">Quantité</th><th className="r key">Ventes TTC</th><th className="r">Marge HT</th></tr></thead><tbody>{d.top.map((t: Row, i: number) => <tr key={i}><td>{t.id ? <Link to={`/articles/${t.id}`}>{t.name}</Link> : t.name}</td><td className="r">{qu(t.qty, t.base_unit)}</td><td className="r">{dt(t.total)}</td><td className="r">{dt(t.margin)}</td></tr>)}</tbody></table></div> : <Empty title="Aucune vente" />}</section>
        {!!spending?.length && <section className="sheet"><header><h2>Dépenses et retraits</h2></header><div className="scroll" ref={cards}><table><tbody>{spending.map(x => <tr key={x.kind + x.id}><td>{x.label}<span className="sub">{date(x.at)}, {x.user}</span></td><td className="r">{dt(x.amount)}</td>{can('admin') && <td className="r"><button onClick={() => setFix({ kind: x.kind, target: x.id, label: `${x.label}, ${date(x.at)}`, current: x.amount })}>Corriger</button></td>}</tr>)}</tbody></table></div></section>}
        <div className="cols">
          <section className="sheet"><header><h2>Stock qui dort</h2><span className="sub">Sans vente ni achat depuis 90 jours</span></header>{d.dead.length ? <table><tbody>{d.dead.map((p: Row) => <tr key={p.id}><td><Link to={`/articles/${p.id}`}>{p.name}</Link><span className="sub">{p.last_sale ? `Dernière vente le ${date(p.last_sale)}` : 'Jamais vendu'}</span></td><td className="r">{qu(p.qty, p.base_unit)}</td><td className="r">{dt(p.value)}</td></tr>)}</tbody></table> : <div className="body sub">Aucun article.</div>}</section>
          <section className="sheet"><header><h2>Demandes non servies</h2></header>{d.missed.length ? <table><tbody>{d.missed.map((m: Row) => <tr key={m.label}><td>{m.label}</td><td className="r">{m.n} fois</td></tr>)}</tbody></table> : <div className="body sub">Rien de noté au comptoir.</div>}</section>
        </div></>}</>}
    {fix && <Correct {...fix} onClose={() => setFix(null)} />}
    {expense && <ExpenseForm till={false} onClose={() => setExpense(false)} />}
  </Page>;
}
const Pair = ({ k, v }: { k: string; v: string }) => <><dt>{k}</dt><dd>{v}</dd></>;

function Cheques({ list }: { list?: Row[] }) {
  const { run, busy } = useAction();
  const { toast, remote } = useSession();
  if (!list) return <Loading />;
  const settle = (id: number, ok: boolean) => run(async () => { await post(`/payments/${id}/settle`, { ok }); toast(ok ? 'Paiement confirmé' : 'Impayé : le montant est de nouveau dû'); });
  return <div className="sheet scroll" ref={cards}>{list.length ? <table><thead><tr><th>De ou pour</th><th>Type</th><th>Échéance</th><th className="r key">Montant</th><th /></tr></thead><tbody>{list.map(p => <tr key={p.id}><td>{p.customer ?? p.supplier}<span className="sub">{p.direction === 'in' ? 'À encaisser' : 'À payer'}</span></td><td>{METHODS[p.method]} {p.reference}</td><td className={p.status === 'pending' && p.due_date && p.due_date < today() ? 'bad' : ''}>{p.due_date ? date(p.due_date) : `Reçu le ${date(p.at)}`}</td><td className="r">{dt(p.amount)}</td>
    <td className="r">{p.status === 'pending' ? remote ? <Badge>À régler</Badge> : <><button className="danger" disabled={busy} onClick={() => { if (confirm('Marquer comme impayé ? Le montant sera remis sur le compte.')) settle(p.id, false); }}>Impayé</button> <button disabled={busy} onClick={() => settle(p.id, true)}>{p.direction === 'in' ? 'Encaissé' : 'Payé'}</button></> : <Badge tone={p.status === 'done' ? 'good' : 'bad'}>{p.status === 'done' ? 'Réglé' : p.reference.startsWith('Annulé') ? 'Annulé' : 'Impayé'}</Badge>}</td></tr>)}</tbody></table> : <Empty title="Aucun chèque ni traite" />}</div>;
}
