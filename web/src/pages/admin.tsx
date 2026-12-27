import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { renderSVG } from 'uqr';
import type { RemoteStockOverview } from '../../../server/remote-stock.ts';
import { post, useApi, type Row } from '../api.ts';
import { cards } from '../cards.ts';
import { InvoiceLook } from './invoice-template.tsx';
import { Badge, date, dateTime, Empty, Field, FormModal, Loading, LocationPicker, Modal, Num, Page, Tabs, useAction, useSession } from '../ui.tsx';

export const ACTIONS: Record<string, string> = { create: 'Création', update: 'Modification', save: 'Enregistrement', import: 'Import', transfer: 'Déplacement', adjust: 'Écart signalé', approve: 'Validation', reject: 'Refus', approved: 'Approbation', cancelled: 'Annulation', receive: 'Réception', submit: 'Envoi pour accord', return: 'Retour', pay: 'Paiement fournisseur', payment: 'Paiement client', open: 'Ouverture', close: 'Fermeture', cleared: 'Paiement confirmé', bounced: 'Impayé', download: 'Téléchargement', confirm: 'Validation', dismiss: 'Suppression', correct: 'Correction', read: 'Lecture', publish: 'Publication', unpublish: 'Retrait', quote: 'Devis', login: 'Connexion' };
const ENTITIES: Record<string, string> = { product: 'article', sale: 'vente', user: 'utilisateur', role: 'rôle', settings: 'réglages', invoice_template: 'modèle de facture', cash: 'caisse', customer: 'client', supplier: 'fournisseur', order: 'commande', receipt: 'réception', adjustment: 'écart', count: 'inventaire', rack: 'rayon', site: 'site', expense: 'dépense', payment: 'paiement', backup: 'sauvegarde', document: 'document', showroom: 'showroom', showroom_sign: 'affiche du showroom', showroom_project: 'projet de client', stock_phone: 'téléphone pour le stock en ligne', remote: 'hors du magasin' };

export function Admin() {
  const { sees, remote } = useSession();
  const [params, setParams] = useSearchParams();
  const tab = (remote && params.get('onglet') === 'stock' ? 'magasin' : params.get('onglet') ?? 'magasin') as 'magasin' | 'facture' | 'equipe' | 'stock' | 'journal';
  const { data, error } = useApi(sees('admin') ? '/admin' : null);
  if (!sees('admin')) return <Page title="Réglages"><Loading error="Réservé à l'administrateur." /></Page>;
  if (!data) return <Page title="Réglages"><Loading error={error} /></Page>;
  return <Page title="Réglages"><Tabs value={tab} onChange={v => setParams({ onglet: v })} items={[['magasin', 'Magasin'], ['facture', 'Modèle de facture'], ['equipe', 'Équipe et rôles'], ...(remote ? [] : [['stock', 'Stock en ligne'] as ['stock', string]]), ['journal', 'Journal']]} />
    {tab === 'magasin' && <Shop data={data} />}{tab === 'facture' && <InvoiceLook />}{tab === 'equipe' && <Team data={data} />}{tab === 'stock' && !remote && <RemoteStock />}{tab === 'journal' && <Journal />}</Page>;
}

function Shop({ data }: { data: Row }) {
  const { settings, reloadMe, toast, remote } = useSession();
  const [f, setF] = useState(settings);
  const { data: plan } = useApi('/layout');
  const { run, busy } = useAction();
  const bind = (k: 'shopName' | 'address' | 'phone' | 'taxId' | 'receiptFooter') => ({ value: f[k], onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }) });
  // Required on an invoice, so they do not go by a slip of the hand.
  const lost = [settings.taxId && !f.taxId.trim() && 'le matricule fiscal', settings.address && !f.address.trim() && "l'adresse", settings.stampDuty > 0 && !f.stampDuty && 'le timbre fiscal'].filter(Boolean).join(', ');
  return <><form onSubmit={e => { e.preventDefault(); if (lost && !confirm(`Les prochaines factures n'auront plus : ${lost}. Continuer ?`)) return; run(async () => { await post('/settings', f); reloadMe(); toast('Réglages enregistrés'); }); }}><fieldset disabled={remote} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}><div className="cols">
    <section className="sheet"><header><h2>Sur les tickets et factures</h2></header><div className="body grid"><Field wide label="Nom du magasin"><input required {...bind('shopName')} /></Field><Field wide label="Adresse"><input {...bind('address')} /></Field><Field label="Téléphone"><input {...bind('phone')} /></Field><Field label="Matricule fiscal"><input {...bind('taxId')} /></Field><Field wide label="Bas du ticket"><input {...bind('receiptFooter')} /></Field></div></section>
    <section className="sheet"><header><h2>Règles</h2></header><div className="body grid">
      <Field label="Remise maximum sans accord (%)" hint="Au-delà, il faut l'autorisation"><input className="num" type="number" min={0} max={100} value={f.maxDiscount} onChange={e => setF({ ...f, maxDiscount: Number(e.target.value) })} /></Field>
      <Field label="Écart de stock sans accord" hint="Valeur au coût. 0 = tout est à valider"><Num money value={f.adjustmentLimit} onChange={v => setF({ ...f, adjustmentLimit: v ?? 0 })} /></Field>
      <Field label="Sortie d'espèces sans accord" hint="Pour un remboursement ou une dépense. Au-delà, l'administrateur la fait"><Num money value={f.maxCashOut} onChange={v => setF({ ...f, maxCashOut: v ?? 0 })} /></Field>
      <Field label="Écart de prix accepté à la réception (%)" hint="Par rapport à la commande. Au-delà, à valider"><input className="num" type="number" min={0} max={100} value={f.costTolerance} onChange={e => setF({ ...f, costTolerance: Number(e.target.value) })} /></Field>
      <div className="field wide"><span>Où ranger les retours clients</span><label className="check"><input type="checkbox" checked={!f.returnLocationId} onChange={() => setF({ ...f, returnLocationId: null })} />À l'emplacement d'où l'article est parti</label><LocationPicker label="Emplacement des retours" locations={plan?.locations ?? []} value={f.returnLocationId} onChange={returnLocationId => setF({ ...f, returnLocationId })} /></div>
      <Field label="TVA par défaut (%)" hint="À confirmer avec votre comptable"><input className="num" type="number" min={0} max={100} value={f.vatRate} onChange={e => setF({ ...f, vatRate: Number(e.target.value) })} /></Field>
      <Field label="Timbre fiscal par facture" hint="À confirmer avec votre comptable"><Num money value={f.stampDuty} onChange={v => setF({ ...f, stampDuty: v ?? 0 })} /></Field></div></section>
  </div></fieldset>{!remote && <div className="actions" style={{ margin: '18px 0' }}><button className="primary" disabled={busy}>Enregistrer les réglages</button></div>}</form>
    {!remote && <Phones addresses={data.addresses} />}
    <section className="sheet"><header><h2>Sauvegarde</h2>{!remote && <a className="button" href="/api/backup" download>Télécharger la base seule</a>}</header><div className="body"><p>Les photos des factures sont conservées dans le dossier des documents à côté des sauvegardes. Copiez ce dossier avec la base sur votre disque de secours. Le téléchargement seul ne contient aucune photo.</p>{data.backup?.at && <p>Dernière copie vérifiée : {dateTime(data.backup.at)}.</p>}{data.backup?.problems.map((p: string) => <p key={p} className="bad">{p}</p>)}
      {data.backup?.missing.length > 0 && <details><summary>{data.backup.missing.length} photo(s) de documents introuvables. Toutes les données sont bien sauvegardées.</summary><ul>{data.backup.missing.map((m: Row) => <li key={m.id}><Link to={`/achats/documents/${m.id}`}>{m.number || `Document ${m.id}`}</Link>{m.supplier && `, ${m.supplier}`}, {date(m.at)}</li>)}</ul></details>}
      {data.backup?.second ? "Une copie est faite chaque heure, sur le poste principal et sur le deuxième disque. Un fichier par jour est gardé 30 jours." : "Une copie est faite chaque heure sur le poste principal ; un fichier par jour est gardé 30 jours. Téléchargez-en une chaque semaine sur une clé USB ou un autre ordinateur : si le poste tombe en panne, ses copies sont perdues avec lui."}</div></section>
    <p className="sub">HouijiStore {data.version}</p></>;
}

/** The address to open on the phones, as a code for their camera. */
function Phones({ addresses }: { addresses: string[] }) {
  const { securePort } = useSession();
  const here = /^\d+\.\d+\.\d+\.\d+$/.test(location.hostname) && !location.hostname.startsWith('127.') ? location.hostname : null;
  const [address, setAddress] = useState(here ?? addresses[0]);
  const url = `https://${address}:${securePort}`;
  return <section className="sheet"><header><h2>Téléphones</h2></header><div className="body">{!securePort || !address ? "L'adresse pour les téléphones n'est pas disponible. Vérifiez que le poste est relié au réseau du magasin." : <div className="phones">
    <img alt={`Code à scanner pour ouvrir ${url}`} src={`data:image/svg+xml,${encodeURIComponent(renderSVG(url))}`} />
    <div><p>Reliez le téléphone au Wi-Fi du magasin, puis visez ce code avec son appareil photo. Il ouvre <b>{url}</b>, où la caméra peut scanner les articles.</p>
      <p className="sub">Le téléphone affiche un avertissement, parce que cette adresse appartient à votre magasin et pas à un site connu. Touchez « Paramètres avancés » ou « Afficher les détails », puis continuez vers le site.</p>
      {addresses.length > 1 && <Field label="Adresse du poste" hint="Si le code ne s'ouvre pas, essayez une autre adresse"><select value={address} onChange={e => setAddress(e.target.value)}>{[...new Set([address, ...addresses])].map(a => <option key={a}>{a}</option>)}</select></Field>}</div></div>}</div></section>;
}

/** The stock on an administrator's own phone, anywhere. The site holds a copy that can only be read. */
function RemoteStock() {
  const { user: me, toast } = useSession();
  const { data, error, reload } = useApi<RemoteStockOverview>('/remote-stock');
  const { run, busy } = useAction();
  const [who, setWho] = useState<number | null>(null);
  const [made, setMade] = useState<{ id: string; link: string } | null>(null);
  const joined = !!made && !!data?.phones.find(p => p.id === made.id)?.joinedAt;
  useEffect(() => { if (!made) return; const t = setInterval(reload, 3000); return () => clearInterval(t); }, [made, reload]);
  useEffect(() => { if (joined) { setMade(null); toast('Téléphone relié'); } }, [joined]);
  if (!data) return <Loading error={error} />;
  const user = who ?? (data.admins.some(a => a.id === me.id) ? me.id : data.admins[0]!.id);
  return <>
    {!data.url && <div className="notice warn">Le stock en ligne passe par le site du showroom, qui n'est pas encore relié. <Link to="/showroom?onglet=reglages">Le relier</Link></div>}
    {data.url && data.error && <div className="notice bad" role="alert">{data.error} Les téléphones gardent la dernière copie envoyée. HouijiStore réessaie chaque minute.</div>}
    {data.url && data.local && <div className="notice warn">L'adresse {data.url} ne s'ouvre que dans le magasin ou sur ce poste.</div>}
    <section className="sheet"><header><h2>Voir le stock hors du magasin</h2></header><div className="body">
      <p>Un administrateur voit les articles et leurs quantités sur son téléphone, où qu'il soit, même quand ce poste est éteint. Il ne peut rien modifier. Les prix, les coûts, les clients et les fournisseurs ne sont pas envoyés.</p>
      <div className="toolbar" style={{ margin: '14px 0 0' }}><select aria-label="Pour quel administrateur" value={user} onChange={e => setWho(Number(e.target.value))}>{data.admins.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
        <button className="primary" disabled={busy || !data.url} onClick={() => run(async () => { setMade(await post('/remote-stock/phones', { userId: user }, 60_000)); reload(); })}>Relier un téléphone</button></div></div></section>
    <section className="sheet scroll" ref={cards}><header><h2>Téléphones reliés</h2>{data.phones.length > 0 && data.sentAt && <span className="sub">Stock envoyé le {dateTime(data.sentAt)}</span>}</header>
      {data.phones.length ? <table><tbody>{data.phones.map(p => <tr key={p.id}><td>{p.user}<span className="sub">{p.joinedAt ? `Relié le ${dateTime(p.joinedAt)}` : `Lien valable jusqu'au ${dateTime(p.until)}`}</span></td>
        <td>{p.joinedAt ? p.seenAt && <span className="sub">Utilisé le {dateTime(p.seenAt)}, à une heure près</span> : <Badge tone="warn">En attente</Badge>}</td>
        <td className="r"><button className="danger" disabled={busy} onClick={() => { if (confirm(`Retirer ce téléphone de ${p.user} ? Il ne verra plus le stock.`)) run(async () => { const { done } = await post<{ done: boolean }>(`/remote-stock/phones/${p.id}/remove`, {}, 60_000); reload(); toast(done ? 'Téléphone retiré' : "Téléphone retiré ici. Il voit encore la dernière copie jusqu'à ce que le site réponde.", !done); }); }}>Retirer</button></td></tr>)}</tbody></table>
        : <Empty title="Aucun téléphone relié">Le stock n'est pas envoyé en ligne.</Empty>}</section>
    {made && <Modal title="Relier un téléphone" onClose={() => setMade(null)}><div className="phones">
      <img alt="Code à scanner avec le téléphone de l'administrateur" src={`data:image/svg+xml,${encodeURIComponent(renderSVG(made.link))}`} />
      <div><p>Visez ce code avec l'appareil photo du téléphone, puis touchez « Relier ce téléphone ».</p><p className="sub">Le code sert une seule fois, pendant 15 minutes. Ne l'envoyez à personne d'autre.</p><p><button onClick={() => run(async () => { await navigator.clipboard.writeText(made.link).catch(() => { throw new Error('Ce navigateur ne permet pas de copier. Scannez le code.'); }); toast('Lien copié'); })}>Copier le lien</button></p></div></div></Modal>}
  </>;
}

function Team({ data }: { data: Row }) {
  const { remote } = useSession();
  const [user, setUser] = useState<Row | null>(null);
  const [role, setRole] = useState<Row | null>(null);
  return <div className="cols">
    <section className="sheet"><header><h2>Utilisateurs</h2>{!remote && <button onClick={() => setUser({ active: 1, roleId: 2 })}>Ajouter</button>}</header><table><tbody>{data.users.map((u: Row) => <tr key={u.id} className={remote ? undefined : 'click'} onClick={remote ? undefined : () => setUser(u)}><td>{remote ? u.name : <button className="link" onClick={e => { e.stopPropagation(); setUser(u); }}>{u.name}</button>}<span className="sub">{u.username}</span></td><td className="r">{u.active ? u.role : <Badge>Désactivé</Badge>}</td></tr>)}</tbody></table></section>
    <section className="sheet"><header><h2>Rôles</h2>{!remote && <button onClick={() => setRole({ permissions: [] })}>Ajouter</button>}</header><table><tbody>{data.roles.map((r: Row) => <tr key={r.id}><td>{r.name}<span className="sub">{r.locked ? 'Toutes les autorisations' : `${r.permissions.length} autorisations`}</span></td><td className="r">{!r.locked && !remote && <button onClick={() => setRole(r)}>Modifier</button>}</td></tr>)}</tbody></table></section>
    {user && <UserForm user={user} roles={data.roles} onClose={() => setUser(null)} />}{role && <RoleForm role={role} permissions={data.permissions} onClose={() => setRole(null)} />}</div>;
}
function UserForm({ user, roles, onClose }: { user: Row; roles: Row[]; onClose: () => void }) {
  const { toast } = useSession();
  const [f, setF] = useState({ name: user.name ?? '', username: user.username ?? '', password: '', roleId: user.roleId, active: !!user.active });
  return <FormModal title={user.id ? "Modifier l'utilisateur" : 'Nouvel utilisateur'} action="Enregistrer" onClose={onClose} onSubmit={async () => { await post('/users', { ...f, id: user.id, password: f.password || undefined }); toast('Utilisateur enregistré'); onClose(); }}>
    <Field label="Nom"><input required autoFocus value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></Field><Field label="Identifiant"><input required autoCapitalize="none" value={f.username} onChange={e => setF({ ...f, username: e.target.value })} /></Field>
    <Field label={user.id ? 'Nouveau mot de passe' : 'Mot de passe'} hint={user.id ? 'Laisser vide pour ne pas le changer' : '8 caractères au minimum'}><input type="password" autoComplete="new-password" minLength={8} required={!user.id} value={f.password} onChange={e => setF({ ...f, password: e.target.value })} /></Field>
    <Field label="Rôle"><select value={f.roleId} onChange={e => setF({ ...f, roleId: Number(e.target.value) })}>{roles.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>
    <label className="check wide"><input type="checkbox" checked={f.active} onChange={e => setF({ ...f, active: e.target.checked })} />Peut se connecter</label></FormModal>;
}
function RoleForm({ role, permissions, onClose }: { role: Row; permissions: Record<string, string>; onClose: () => void }) {
  const { toast } = useSession();
  const [name, setName] = useState(role.name ?? '');
  const [list, setList] = useState<string[]>(role.permissions);
  return <FormModal title={role.id ? 'Modifier le rôle' : 'Nouveau rôle'} action="Enregistrer" onClose={onClose} onSubmit={async () => { await post('/roles', { id: role.id, name, permissions: list }); toast('Rôle enregistré'); onClose(); }}>
    <Field wide label="Nom du rôle"><input required autoFocus value={name} onChange={e => setName(e.target.value)} /></Field>
    <div className="wide">{Object.entries(permissions).map(([k, label]) => <label key={k} className="check"><input type="checkbox" checked={list.includes(k)} onChange={e => setList(e.target.checked ? [...list, k] : list.filter(x => x !== k))} />{label}</label>)}</div></FormModal>;
}
function Journal() {
  const [before, setBefore] = useState<number[]>([]);
  const { data, error } = useApi<Row[]>(`/audit?before=${before.at(-1) ?? ''}`);
  if (!data) return <Loading error={error} />;
  return <><div className="sheet scroll" ref={cards}>{data.length ? <table><thead><tr><th>Date</th><th>Qui</th><th>Action</th><th>Détail</th></tr></thead><tbody>{data.map(a => { const x = JSON.parse(a.detail ?? '{}') ?? {}; return <tr key={a.id}><td className="nowrap">{dateTime(a.at)}</td><td>{a.user}</td><td>{ACTIONS[a.action] ?? a.action}, {ENTITIES[a.entity] ?? a.entity}{a.review === 1 && <> <Badge tone={a.reviewed_at ? undefined : 'warn'}>{a.reviewed_at ? 'Vérifié' : 'À vérifier'}</Badge></>}</td><td className="sub">{x.number ?? x.name ?? x.sku ?? x.code ?? ''} {x.flags?.join(' ')}</td></tr>; })}</tbody></table> : <Empty title="Aucune activité" />}</div>
    <div className="actions">{before.length > 0 && <button onClick={() => setBefore(before.slice(0, -1))}>Plus récent</button>}{data.length === 100 && <button onClick={() => setBefore([...before, data.at(-1)!.id])}>Plus ancien</button>}</div></>;
}
