import { useState } from 'react';
import { Link } from 'react-router-dom';
import { isOwn, post, uid, useApi, useWaiting } from '../api.ts';
import { cards } from '../cards.ts';
import { date, dateTime, dt, Empty, Field, FormModal, Loading, Num, Page, useAction, useSession } from '../ui.tsx';

const TYPES: Record<string, string> = { sale: 'Vente', refund: 'Remboursement', customer: 'Paiement client', supplier: 'Paiement fournisseur', expense: 'Dépense', withdrawal: 'Retrait', correction: 'Correction' };
export const EXPENSES = ['Transport', 'Électricité et eau', 'Loyer', 'Salaires', 'Fournitures', 'Réparations', 'Repas', 'Autre'];

export function Cash() {
  const { user, toast, settings, can, remote } = useSession();
  const { data, error } = useApi('/cash');
  const mine = useWaiting().filter(w => isOwn(w, user.id, settings.shopId));
  const [opening, setOpening] = useState<number | null>(null);
  const [modal, setModal] = useState<'out' | 'close' | null>(null);
  const { run, busy } = useAction();
  const title = remote ? 'Caisse' : 'Ma caisse';
  if (!data) return <Page title={title}><Loading error={error} /></Page>;
  const s = data.session;
  return <Page title={title} actions={s && !remote && <>{(can('cash.expense') || can('cash.withdraw')) && <button onClick={() => setModal('out')}>Sortie d'argent</button>}<button className="primary" onClick={() => setModal('close')}>Fermer la caisse</button></>}>
    {mine.length > 0 && <div className="notice warn">{mine.length} vente{mine.length > 1 ? 's attendent' : ' attend'} d'être envoyée{mine.length > 1 ? 's' : ''}. <Link to="/ventes">Voir</Link></div>}
    {remote ? data.open.length ? data.open.map((o: any) => <Till key={o.id} till={o} title={`${o.user}, ouverte le ${dateTime(o.openedAt)}`} />) : <section className="sheet"><Empty title="Aucune caisse ouverte" /></section>
      : s ? <Till till={s} title={`Ouverte le ${dateTime(s.openedAt)}`} />
      : <section className="sheet"><header><h2>Ouvrir la caisse</h2></header><form className="body" style={{ maxWidth: 380, display: 'grid', gap: 14 }} onSubmit={e => { e.preventDefault(); run(async () => { await post('/cash/open', { opening: opening ?? 0 }); toast('Caisse ouverte'); }); }}>
        <Field label="Argent dans le tiroir" hint="Comptez les pièces et les billets avant la première vente."><Num money autoFocus required value={opening} onChange={setOpening} /></Field><div><button className="primary" disabled={busy}>Ouvrir ma caisse</button></div></form></section>}
    <section className="sheet"><header><h2>Clôtures précédentes</h2></header>{data.history.length ? <div className="scroll" ref={cards}><table><thead><tr><th>Date</th><th>Caissier</th><th className="r">Attendu</th><th className="r">Compté</th><th className="r key">Écart</th></tr></thead>
      <tbody>{data.history.map((h: any) => <tr key={h.id}><td>{date(h.closed_at)}<span className="sub">{h.note}</span></td><td>{h.user}</td><td className="r">{dt(h.expected)}</td><td className="r">{dt(h.counted)}</td><td className={`r ${h.counted === h.expected ? 'good' : 'bad'}`}>{h.counted === h.expected ? 'Juste' : dt(h.counted - h.expected)}</td></tr>)}</tbody></table></div> : <Empty title="Aucune clôture" />}</section>
    {modal === 'out' && <ExpenseForm till onClose={() => setModal(null)} />}
    {modal === 'close' && <Close waiting={mine.length} onClose={() => setModal(null)} />}
  </Page>;
}

function Till({ till: s, title }: { till: any; title: string }) {
  const { remote } = useSession();
  return <section className="sheet"><header><h2>{title}</h2><span className="sub">Fond de caisse : {dt(s.opening)}{remote && `, attendu maintenant : ${dt(s.opening + s.movements.reduce((a: number, m: any) => a + m.amount, 0))}`}</span></header>
    {s.movements.length ? <div className="scroll" ref={cards}><table><thead><tr><th>Heure</th><th>Opération</th><th className="r key">Montant</th></tr></thead><tbody>{s.movements.map((m: any) => <tr key={m.id}><td className="nowrap">{dateTime(m.at)}</td><td>{TYPES[m.type]}<span className="sub">{m.type !== 'correction' && m.ref} {m.note}</span></td><td className={`r ${m.amount < 0 ? 'bad' : ''}`}>{dt(m.amount)}</td></tr>)}</tbody></table></div> : <Empty title="Aucun mouvement en espèces" />}</section>;
}

export function ExpenseForm({ till, onClose }: { till: boolean; onClose: () => void }) {
  const { toast, can, settings } = useSession();
  const reasons = [...(!till || can('cash.expense') ? EXPENSES : []), ...(till && can('cash.withdraw') ? ['Retrait du propriétaire'] : [])];
  const [category, setCategory] = useState(reasons[0]!);
  const [amount, setAmount] = useState<number | null>(null);
  const [note, setNote] = useState('');
  return <FormModal title={till ? "Sortie d'argent de la caisse" : 'Dépense payée hors caisse'} action="Enregistrer" disabled={!amount} onClose={onClose} onSubmit={async () => { await post('/expenses', { id: uid(), category, amount, note, fromTill: till }); toast('Enregistré'); onClose(); }}>
    <Field label="Montant" hint={till && !can('cash.withdraw') ? `Au plus ${dt(settings.maxCashOut)} sans l'administrateur` : undefined}><Num money autoFocus value={amount} onChange={setAmount} /></Field>
    <Field label="Motif"><select value={category} onChange={e => setCategory(e.target.value)}>{reasons.map(c => <option key={c}>{c}</option>)}</select></Field>
    <Field wide label="Détail"><input value={note} onChange={e => setNote(e.target.value)} /></Field>
  </FormModal>;
}
function Close({ waiting, onClose }: { waiting: number; onClose: () => void }) {
  const [counted, setCounted] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const { toast } = useSession();
  return <FormModal title="Fermer la caisse" action="Fermer la caisse" disabled={counted == null || waiting > 0} onClose={onClose} onSubmit={async () => {
    const r = await post<{ difference: number }>('/cash/close', { counted, note });
    toast(r.difference ? `Caisse fermée. Écart : ${dt(r.difference)}` : 'Caisse fermée. Le compte est juste.', r.difference !== 0);
    onClose();
  }}>
    {waiting > 0 && <div className="notice warn wide" style={{ margin: 0 }}>Attendez l'envoi des ventes gardées sur cet appareil avant de fermer.</div>}
    <Field label="Argent compté" hint="Fond de caisse compris"><Num money autoFocus value={counted} onChange={setCounted} /></Field><Field label="Remarque"><input value={note} onChange={e => setNote(e.target.value)} /></Field>
  </FormModal>;
}
