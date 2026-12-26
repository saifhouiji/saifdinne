import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { normalize } from '../../../shared/units.ts';
import { post, uid, useApi, useCustomers, type Customer } from '../api.ts';
import { cards } from '../cards.ts';
import { Correct, type Fix } from './correct.tsx';
import { LEDGER, Statement } from '../print.tsx';
import { Badge, date, dt, Empty, Field, FormModal, Loading, METHODS, Num, Page, useSession } from '../ui.tsx';

export function Customers() {
  const { can } = useSession();
  const { data, error } = useCustomers();
  const [q, setQ] = useState('');
  const [debt, setDebt] = useState(false);
  const [adding, setAdding] = useState(false);
  const navigate = useNavigate();
  const list = (data ?? []).filter(c => (!debt || c.balance > 0) && normalize(`${c.name} ${c.phone}`).includes(normalize(q)));
  if (debt) list.sort((a, b) => b.balance - a.balance);
  return <Page title="Clients" actions={can('customers.write') && <button className="primary" onClick={() => setAdding(true)}>Nouveau client</button>}>
    <div className="toolbar"><input type="search" aria-label="Chercher un client" placeholder="Nom ou téléphone" value={q} onChange={e => setQ(e.target.value)} /><label className="check"><input type="checkbox" checked={debt} onChange={e => setDebt(e.target.checked)} />Seulement ceux qui doivent de l'argent</label></div>
    {!data ? <Loading error={error} /> : <div className="sheet scroll" ref={cards}>{list.length ? <table><thead><tr><th>Client</th><th>Type</th><th className="r">Plafond</th><th className="r key">Doit</th></tr></thead>
      <tbody>{list.map(c => <tr key={c.id} className="click" onClick={() => navigate(`/clients/${c.id}`)}><td><Link to={`/clients/${c.id}`}>{c.name}</Link>{!c.active && <> <Badge>Inactif</Badge></>}<span className="sub">{c.phone}</span></td><td>{c.kind === 'pro' ? 'Professionnel' : 'Particulier'}</td><td className="r">{c.creditLimit ? dt(c.creditLimit) : 'Pas de crédit'}</td>
        <td className={`r ${c.balance > c.creditLimit ? 'bad' : ''}`}>{c.balance < 0 ? `Avoir ${dt(-c.balance)}` : dt(c.balance)}</td></tr>)}</tbody></table> : <Empty title="Aucun client">{q || debt ? 'Changez la recherche.' : 'Ajoutez vos clients réguliers et vos professionnels.'}</Empty>}</div>}
    {adding && <CustomerForm onClose={() => setAdding(false)} />}
  </Page>;
}

export function CustomerForm({ customer, onClose }: { customer?: Customer; onClose: () => void }) {
  const { can, toast } = useSession();
  const [f, setF] = useState({ name: '', phone: '', address: '', taxId: '', kind: 'individual', creditLimit: 0 as number | null, note: '', active: true, opening: null as number | null, ...customer });
  const bind = (k: 'name' | 'phone' | 'address' | 'taxId' | 'note') => ({ value: f[k], onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }) });
  return <FormModal title={customer ? 'Modifier le client' : 'Nouveau client'} action="Enregistrer" onClose={onClose} onSubmit={async () => { await post('/customers', { ...f, creditLimit: f.creditLimit ?? 0, opening: customer ? undefined : f.opening ?? undefined }); toast('Client enregistré'); onClose(); }}>
    <Field wide label="Nom"><input required autoFocus {...bind('name')} /></Field><Field label="Téléphone"><input type="tel" {...bind('phone')} /></Field><Field label="Matricule fiscal"><input {...bind('taxId')} /></Field><Field wide label="Adresse"><input {...bind('address')} /></Field>
    {can('customers.credit') && <><Field label="Type" hint="Un professionnel paie le prix pro quand il existe."><select value={f.kind} onChange={e => setF({ ...f, kind: e.target.value })}><option value="individual">Particulier</option><option value="pro">Professionnel</option></select></Field>
      <Field label="Plafond de crédit" hint="0 = pas de crédit"><Num money value={f.creditLimit} onChange={creditLimit => setF({ ...f, creditLimit })} /></Field>
      {!customer && <Field label="Ce qu'il doit déjà" hint="Repris de votre ancien cahier"><Num money value={f.opening} onChange={opening => setF({ ...f, opening })} /></Field>}</>}
    <Field wide label="Note"><input {...bind('note')} /></Field>
    {customer && <label className="check"><input type="checkbox" checked={f.active} onChange={e => setF({ ...f, active: e.target.checked })} />Client actif</label>}
  </FormModal>;
}

export function PaymentForm({ title, max, path, extra, tillOption, onClose }: { title: string; max?: number; path: string; extra: object; tillOption?: boolean; onClose: () => void }) {
  const { toast } = useSession();
  const [method, setMethod] = useState('cash');
  const [amount, setAmount] = useState<number | null>(null);
  const [reference, setReference] = useState('');
  const [dueDate, setDue] = useState('');
  const [fromTill, setTill] = useState(false);
  return <FormModal title={title} action="Enregistrer le paiement" disabled={!amount} onClose={onClose} onSubmit={async () => { await post(path, { id: uid(), method, amount, reference, dueDate: method === 'bill' ? dueDate : null, ...(tillOption ? { fromTill: method === 'cash' && fromTill } : {}), ...extra }); toast('Paiement enregistré'); onClose(); }}>
    <Field label="Montant" hint={max ? `Reste à payer : ${dt(max)}` : undefined}><Num money autoFocus value={amount} onChange={setAmount} /></Field>
    <Field label="Mode"><select value={method} onChange={e => setMethod(e.target.value)}>{Object.entries(METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
    {method !== 'cash' && <Field label="Numéro ou référence"><input value={reference} onChange={e => setReference(e.target.value)} /></Field>}
    {method === 'bill' && <Field label="Échéance"><input type="date" required value={dueDate} onChange={e => setDue(e.target.value)} /></Field>}
    {tillOption && method === 'cash' && <label className="check wide"><input type="checkbox" checked={fromTill} onChange={e => setTill(e.target.checked)} />L'argent sort de ma caisse ouverte</label>}
  </FormModal>;
}

export function CustomerPage() {
  const id = Number(useParams().id);
  const { can, settings, print } = useSession();
  const { data: customers, error } = useCustomers();
  const { data: d } = useApi(`/customers/${id}`);
  const [modal, setModal] = useState<'edit' | 'pay' | null>(null);
  const [fix, setFix] = useState<Fix | null>(null);
  const c = customers?.find(x => x.id === id);
  if (!c || !d) return <Page title="Client"><Loading error={error ?? (customers && !c ? 'Client introuvable.' : undefined)} /></Page>;
  return <Page title={c.name} actions={<>{can('customers.write') && <button onClick={() => setModal('edit')}>Modifier</button>}<button onClick={() => print(<Statement customer={c} entries={d.entries} shop={settings} />, 'a4')}>Imprimer le relevé</button>{c.balance > 0 && can('sales.sell') && <button className="primary" onClick={() => setModal('pay')}>Recevoir un paiement</button>}</>}>
    <div className="stats"><div><span>{c.balance < 0 ? 'Avoir du client' : 'Reste à payer'}</span><b>{dt(Math.abs(c.balance))}</b></div><div><span>Plafond de crédit</span><b>{dt(c.creditLimit)}</b></div><div><span>Téléphone</span><b>{c.phone || 'Non renseigné'}</b></div></div>
    <div className="cols">
      <section className="sheet"><header><h2>Compte</h2></header>{d.entries.length ? <div className="scroll" ref={cards}><table><tbody>{d.entries.map((e: any) => <tr key={e.id}><td>{LEDGER[e.type]} {!['payment', 'correction'].includes(e.type) && e.ref}<span className="sub">{date(e.at)}{e.type === 'payment' && `, ${METHODS[e.note] ?? ''}`}{e.type === 'correction' && `, ${e.note}`}</span></td><td className={`r ${e.amount < 0 ? 'good' : ''}`}>{dt(e.amount)}</td><td className="r sub">{dt(e.balance)}</td>{can('admin') && <td className="r">{e.current > 0 && <button onClick={() => setFix({ kind: 'entry', target: e.id, label: `${LEDGER[e.type]} du ${date(e.at)}`, current: e.current })}>Corriger</button>}</td>}</tr>)}</tbody></table></div> : <div className="body sub">Aucune opération à crédit.</div>}</section>
      <section className="sheet"><header><h2>Achats</h2></header>{d.sales.length ? <table><tbody>{d.sales.map((s: any) => <tr key={s.id}><td><Link to={`/ventes/${s.id}`}>{s.number}</Link><span className="sub">{date(s.at)}{s.project && `, ${s.project}`}</span></td><td className="r">{dt(s.total)}</td></tr>)}</tbody></table> : <div className="body sub">Aucun achat pour l'instant.</div>}</section>
      {d.projects.length > 0 && <section className="sheet"><header><h2>Chantiers</h2></header><table><tbody>{d.projects.map((p: any) => <tr key={p.project}><td>{p.project}<span className="sub">{p.n} achat{p.n > 1 ? 's' : ''}</span></td><td className="r">{dt(p.total)}</td></tr>)}</tbody></table></section>}
    </div>
    {fix && <Correct {...fix} onClose={() => setFix(null)} />}
    {modal === 'edit' && <CustomerForm customer={c} onClose={() => setModal(null)} />}
    {modal === 'pay' && <PaymentForm title={`Paiement de ${c.name}`} max={c.balance} path="/customers/pay" extra={{ customerId: id }} onClose={() => setModal(null)} />}
  </Page>;
}
