import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { SPECIMEN, SPECIMEN_MARK } from '../../../shared/specimen.ts';
import { post, useApi, useProducts, type Product } from '../api.ts';
import { cards } from '../cards.ts';
import { Badge, dt, Empty, Field, Loading, Num, today, useAction, useSession } from '../ui.tsx';

const monthName = (month: string) => new Date(`${month}-15T12:00:00Z`).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });

/** Only in the demonstration: one test invoice for each day of a month, erased in one go. */
export function Specimens() {
  const { toast } = useSession();
  const { data, error } = useApi<{ month: string; n: number; total: number }[]>('/specimens');
  const { data: products } = useProducts();
  const { run, busy } = useAction();
  const [month, setMonth] = useState(today().slice(0, 7));
  const [total, setTotal] = useState<number | null>(null);
  const [daily, setDaily] = useState(20);
  const [monthly, setMonthly] = useState(10);
  const [some, setSome] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const groups = useMemo(() => [...Map.groupBy((products ?? []).filter(p => p.active && p.price > 0), p => p.category || 'Sans catégorie')].sort(([a], [b]) => a.localeCompare(b, 'fr')), [products]);
  if (!data) return <Loading error={error} />;
  const days = /^\d{4}-\d\d$/.test(month) ? new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate() : 0;
  const toggle = (list: Product[], on: boolean) => setPicked(old => { const next = new Set(old); for (const p of list) if (on) next.add(p.id); else next.delete(p.id); return next; });
  const range = (v: number, percent: number) => `de ${dt(Math.round(v * (1 - percent / 100)))} à ${dt(Math.round(v * (1 + percent / 100)))}`;
  const percent = (label: string, hint: string | undefined, value: number, set: (v: number) => void) => <Field label={label} hint={hint}><input className="num" type="number" required min={1} max={90} value={value || ''} onChange={e => setTo(set, e.target.value)} /></Field>;
  const setTo = (set: (v: number) => void, v: string) => set(Math.trunc(Number(v)));
  return <>
    <div className="notice">Ces factures servent aux essais, dans la démonstration seulement. Chacune porte « {SPECIMEN_MARK} » et ne peut pas servir de vraie facture.</div>
    <form className="sheet" onSubmit={e => { e.preventDefault(); run(async () => {
      const r = await post<{ n: number; total: number }>('/specimens', { month, total, dailyVariation: daily, totalVariation: monthly, productIds: some ? [...picked] : null }, 60_000);
      toast(`${r.n} factures d'essai créées, ${dt(r.total)} au total`);
    }); }}>
      <header><h2>Générer un mois de factures d'essai</h2></header><div className="body"><div className="grid">
        <Field label="Mois" hint={days ? `${days} factures, une par jour` : undefined}><input type="month" required max={today().slice(0, 7)} value={month} onChange={e => setMonth(e.target.value)} /></Field>
        <Field label="Total du mois, TTC"><Num money required allowZero={false} value={total} onChange={setTotal} /></Field>
        {percent('Variation par jour (%)', total && days ? `Chaque facture ${range(total / days, daily)}` : 'Autour du total divisé par les jours', daily, setDaily)}
        {percent('Variation du total (%)', total ? `Le mois ${range(total, monthly)}` : 'Autour du total demandé', monthly, setMonthly)}
        <div className="field wide"><span>Articles tirés au hasard</span>
          <label className="check"><input type="radio" name="articles" checked={!some} onChange={() => setSome(false)} />Tous les articles qui ont un prix</label>
          <label className="check"><input type="radio" name="articles" checked={some} onChange={() => setSome(true)} />Seulement ceux que je choisis{some && ` (${picked.size})`}</label></div>
        {some && <div className="wide choices">{groups.map(([name, list]) => { const n = list.filter(p => picked.has(p.id)).length; return <details key={name}>
          <summary><label className="check" onClick={e => e.stopPropagation()}><input type="checkbox" checked={n === list.length} ref={el => { if (el) el.indeterminate = n > 0 && n < list.length; }} onChange={e => toggle(list, e.target.checked)} />{name}</label><span className="sub">{n} sur {list.length}</span></summary>
          {list.map(p => <label key={p.id} className="check"><input type="checkbox" checked={picked.has(p.id)} onChange={e => toggle([p], e.target.checked)} />{p.name}<span className="sub">{dt(p.price)}</span></label>)}</details>; })}</div>}
      </div>
        <p className="sub" style={{ margin: '14px 0' }}>Les quantités sortent du stock de la démonstration, qui peut passer sous zéro. Supprimer le mois remet tout en place.</p>
        <button className="primary" disabled={busy || !total || (some && !picked.size)}>Générer les factures</button></div></form>
    <section className="sheet scroll" ref={cards}><header><h2>Mois générés</h2></header>{data.length ? <table><tbody>{data.map(m => <tr key={m.month}><td>{monthName(m.month)}<span className="sub">{m.n} factures</span></td><td><Badge tone="warn">{SPECIMEN_MARK}</Badge></td><td className="r">{dt(m.total)}</td>
      <td className="r"><Link className="button" to={`/ventes?du=${m.month}-01&au=${m.month}-${String(m.n).padStart(2, '0')}&q=${SPECIMEN}`}>Voir</Link> <button className="danger" disabled={busy} onClick={() => { if (confirm(`Supprimer les ${m.n} factures d'essai de ${monthName(m.month)} ? Le stock et les rapports redeviennent comme avant.`)) run(async () => { await post(`/specimens/${m.month}/delete`, {}, 60_000); toast("Mois d'essai supprimé, stock et rapports remis en place"); }); }}>Supprimer le mois</button></td></tr>)}</tbody></table>
      : <Empty title="Aucune facture d'essai" />}</section>
  </>;
}
