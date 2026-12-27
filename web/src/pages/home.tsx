import { Link } from 'react-router-dom';
import { post, useApi } from '../api.ts';
import { DayBars, dateTime, dt, Loading, Loc, Page, qt, qu, useAction, useSession } from '../ui.tsx';
import { ACTIONS } from './admin.tsx';

export function HomePage() {
  const { user, can, sees, remote } = useSession();
  const { data: d, error } = useApi('/home');
  const { run, busy } = useAction();
  if (!d) return <Page title={`Bonjour ${user.name}`}><Loading error={error} /></Page>;
  const today = d.days?.at(-1);
  const tasks: [number, string, string][] = ([
    [d.pendingAdjustments, 'Écarts de stock à valider', '/stock?onglet=valider'], [d.pendingCounts, 'Comptages à valider', '/stock?onglet=comptage'], [d.draftOrders, 'Commandes à approuver', '/achats'], [d.pendingReceipts, 'Réceptions à valider', '/achats?onglet=commandes'], [d.openDocuments, 'Documents photographiés à vérifier', '/achats?onglet=documents'],
    [d.sharedCodes, 'Codes utilisés par plusieurs articles', '/articles?filtre=codes'],
    [d.noPrice, 'Articles sans prix de vente', '/articles?filtre=prix'], [d.dueSoon ?? 0, 'Traites à échéance sous 7 jours', '/rapports?onglet=cheques'],
  ] as [number, string, string][]).filter(([n]) => n > 0);
  return <Page title={`Bonjour ${user.name}`} actions={can('sales.sell') && <Link className="button primary" to="/vente">Ouvrir le comptoir</Link>}>
    {d.backupProblems?.map((p: string) => <div key={p} className="notice bad" role="alert">{p}</div>)}
    {d.products === 0 && !remote && <div className="notice">Votre catalogue est vide. <Link to="/articles/import">Importez une liste depuis Excel</Link> ou <Link to="/articles/nouveau">créez un premier article</Link>.</div>}
    {today ? <div className="stats">
      <div><span>Ventes du jour</span><b>{dt(today.total)}</b></div><div><span>Tickets du jour</span><b>{today.n}</b></div>
      <div><span>Dû par les clients</span><b>{dt(d.receivables)}</b></div><div><span>Dû aux fournisseurs</span><b>{dt(d.payables)}</b></div>
    </div> : <div className="stats"><div><span>Mes ventes du jour</span><b>{d.mySales}</b></div><div><span>Articles actifs</span><b>{d.products}</b></div></div>}
    <div className="cols">
      <section className="sheet"><header><h2>À faire</h2></header>{tasks.length ? <ul className="todo">{tasks.map(([n, label, to]) => <li key={to}><Link to={to}>{label}<span className="count">{n}</span></Link></li>)}</ul> : <div className="body sub">Rien en attente.</div>}</section>
      <section className="sheet"><header><h2>Stock bas</h2>{can('purchases.write') && <Link to="/achats?onglet=reappro">Préparer une commande</Link>}</header>
        {d.low.length ? <table><tbody>{d.low.map((p: any) => <tr key={p.id}><td><Link to={`/articles/${p.id}`}>{p.name}</Link></td><td className="r">{qt(p.qty)} / {qu(p.min_stock, p.base_unit)}</td></tr>)}</tbody></table> : <div className="body sub">Aucun article sous son minimum.</div>}</section>
      {d.negative.length > 0 && <section className="sheet"><header><h2>Stock négatif</h2></header><div className="body sub" style={{ paddingBottom: 4 }}>Vendu alors que le stock enregistré était vide. Comptez ces emplacements.</div>
        <table><tbody>{d.negative.map((p: any, i: number) => <tr key={i}><td><Link to={`/articles/${p.id}`}>{p.name}</Link></td><td><Loc code={p.code} /></td><td className="r bad">{qu(p.qty, p.base_unit)}</td></tr>)}</tbody></table></section>}
      {d.days && <section className="sheet"><header><h2>Ventes des 14 derniers jours</h2></header><div className="body"><DayBars days={d.days} /></div></section>}
      {d.review?.length > 0 && <section className="sheet"><header><h2>À vérifier{d.toReview > d.review.length && ` (${d.toReview})`}</h2>{sees('admin') && <Link to="/reglages?onglet=journal">Voir le journal</Link>}</header>
        <table><tbody>{d.review.map((r: any) => <tr key={r.id}><td>{describe(r)}<span className="sub">{r.user ?? 'Poste principal'}, {dateTime(r.at)}</span></td>{!remote && <td className="r"><button disabled={busy} onClick={() => run(() => post(`/audit/${r.id}/reviewed`))}>Vu</button></td>}</tr>)}</tbody></table></section>}
    </div>
  </Page>;
}

function describe(r: any) {
  const x = JSON.parse(r.detail ?? '{}');
  if (r.entity === 'cash') return `Écart de caisse : ${dt(x.difference)}`;
  if (r.entity === 'sale') return <Link to={`/ventes/${r.entity_id}`}>{x.number} : {x.flags?.join(' ')}</Link>;
  if (r.entity === 'receipt') return `Réception sans commande : ${x.number}, ${dt(x.total)}`;
  if (r.entity === 'document') return <Link to={`/achats/documents/${r.entity_id}`}>Document {x.number} : {x.flags?.join(' ')}</Link>;
  if (r.entity === 'payment') return `Paiement impayé : ${dt(x.amount)}`;
  if (r.entity === 'product') return <Link to={`/articles/${r.entity_id}`}>{x.name} : {x.flags?.join(' ')}</Link>;
  if (x.flags) return `${x.name} : ${x.flags.join(' ')}`;
  return `${ACTIONS[r.action] ?? r.action}`;
}
