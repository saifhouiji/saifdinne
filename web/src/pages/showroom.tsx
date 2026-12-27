import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { renderSVG } from 'uqr';
import type { OpenedProject, ShowroomConf, ShowroomOverview } from '../../../server/showroom.ts';
import { piecesFor, piecesIn, countedIn, projectCode, ROLES, saleOf } from '../../../shared/showroom.ts';
import { lineTotal, normalize } from '../../../shared/units.ts';
import { ApiError, post, touch, uid, useApi, useCustomers } from '../api.ts';
import { cards } from '../cards.ts';
import { Logo } from '../logo.tsx';
import { PriceChange } from '../price-change.tsx';
import { Invoice } from '../print.tsx';
import { ScanButton } from '../scan.tsx';
import type { SavedCart } from './pos.tsx';
import { readLogo } from '../tile-photo.ts';
import { Badge, dateTime, dt, Empty, Field, FormModal, Loading, Num, Page, Picker, qt, qu, Tabs, useAction, useSession } from '../ui.tsx';

type Manage = NonNullable<ShowroomOverview['manage']>;
type Sign = Manage['signs'][number];
type Tab = 'projets' | 'carreaux' | 'affiches' | 'reglages';
const cm = (mm: number) => String(mm / 10).replace('.', ',');
const qr = (text: string) => `data:image/svg+xml,${encodeURIComponent(renderSVG(text))}`;

export function ShowroomPage() {
  const { projects, remote } = useSession();
  const [params, setParams] = useSearchParams();
  const { data, error, reload } = useApi<ShowroomOverview>('/showroom');
  // HouijiStore sends in the background: look again until the site has everything.
  const waiting = !!data?.url && !!data.manage && (!data.manage.upToDate || !!data.manage.error);
  useEffect(() => { if (!waiting) return; const t = setInterval(reload, 4000); return () => clearInterval(t); }, [waiting, reload]);
  if (!data) return <Page title="Showroom"><Loading error={error} /></Page>;
  const m = data.manage, asked = params.get('onglet') as Tab | null, tab: Tab = !m ? 'projets' : asked && (projects || asked !== 'projets') && (!remote || asked !== 'reglages') ? asked : projects ? 'projets' : 'carreaux';
  return <Page title="Showroom" actions={data.url && <a className="button" href={data.url + (m?.signs.find(s => s.active) ? `#q=${m.signs.find(s => s.active)!.code}` : '')} target="_blank" rel="noreferrer">Voir comme un client</a>}>
    {m && <Tabs value={tab} onChange={onglet => setParams({ onglet })} items={[...(projects ? [['projets', 'Projets des clients'] as [Tab, string]] : []), ['carreaux', 'Carreaux publiés'], ['affiches', 'Affiches et accès'], ...(remote ? [] : [['reglages', 'Réglages du showroom'] as [Tab, string]])]} />}
    {m && data.url && m.error && <div className="notice bad" role="alert">{m.error} Le showroom garde la dernière version envoyée{m.sentAt && `, le ${dateTime(m.sentAt)}`}. HouijiStore réessaie chaque minute.</div>}
    {!data.url && tab !== 'reglages' && <div className="notice warn">Le showroom n'est pas encore relié à HouijiStore. {remote ? '' : m ? <Link to="/showroom?onglet=reglages">Le relier</Link> : "L'administrateur peut le faire ici."}</div>}
    {tab === 'projets' && !projects && <Empty title="Rien à ouvrir ici" />}
    {tab === 'projets' && projects && <Projects data={data} />}
    {m && tab === 'carreaux' && <Tiles url={data.url} m={m} />}
    {m && tab === 'affiches' && <Signs url={data.url} m={m} />}
    {m && !remote && tab === 'reglages' && <Site url={data.url} m={m} />}
  </Page>;
}

function Projects({ data }: { data: ShowroomOverview }) {
  const navigate = useNavigate();
  const { toast, remote } = useSession();
  const [code, setCode] = useState('');
  const open = (text: string) => { const c = projectCode(text); if (c) navigate(`/showroom/projets/${c}`); return c; };
  return <>
    {!remote && <section className="sheet"><header><h2>Ouvrir le projet d'un client</h2></header><div className="body">
      <p>Le client touche « Montrer au vendeur » sur son téléphone. Scannez le code qui s'affiche, ou tapez-le.</p>
      <form className="toolbar" style={{ margin: '14px 0 0' }} onSubmit={e => { e.preventDefault(); if (!open(code)) toast("Ce n'est pas un code de projet. Il commence par PRJ.", true); }}>
        <input aria-label="Code du projet" placeholder="PRJ…" autoCapitalize="characters" autoComplete="off" autoFocus={!touch} value={code} onChange={e => setCode(e.target.value)} />
        <ScanButton label="Scanner le projet" onCode={text => (open(text) ? { ok: true, text, done: true } : { ok: false, text: "Ce n'est pas un code de projet." })} />
        <button className="primary" disabled={!code.trim()}>Ouvrir</button></form></div></section>}
    <section className="sheet scroll" ref={cards}><header><h2>Derniers projets ouverts</h2></header>{data.projects.length ? <table><tbody>{data.projects.map(p => <tr key={p.code} className={remote ? undefined : 'click'} onClick={remote ? undefined : () => navigate(`/showroom/projets/${p.code}`)}>
      <td>{remote ? p.code : <Link to={`/showroom/projets/${p.code}`} onClick={e => e.stopPropagation()}>{p.code}</Link>}<span className="sub">{p.rooms.join(', ')}</span></td><td>{dateTime(p.openedAt)}<span className="sub">{p.user}</span></td>
      <td className="r">{p.sale ? <Badge tone="good">Vendu, {p.sale}</Badge> : p.quote ? p.changed ? <Badge tone="warn">Changé depuis le devis {p.quote}</Badge> : <Badge>Devis {p.quote}</Badge> : <Badge tone="warn">Sans devis</Badge>}</td></tr>)}</tbody></table> : <Empty title="Aucun projet pour l'instant">Les projets que vous scannez s'affichent ici.</Empty>}</section></>;
}

function Tiles({ url, m }: { url: string; m: Manage }) {
  const { print, remote } = useSession();
  const { run, busy } = useAction();
  const shown = m.tiles.filter(t => t.shown), sign = m.signs.find(s => s.active);
  return <>
    {m.problems.map(p => <div key={p.id} className="notice bad">« <Link to={`/articles/${p.id}`}>{p.name}</Link> » n'est pas publié. {p.error}</div>)}
    <section className="sheet scroll" ref={cards}><header><h2>{shown.length} carreau{shown.length > 1 ? 'x' : ''} dans le showroom</h2><div className="actions">
      <span className="sub">{!url ? '' : m.upToDate && m.sentAt ? `À jour depuis le ${dateTime(m.sentAt)}` : 'Envoi en cours'}</span>
      {url && !remote && <button disabled={busy} onClick={() => run(() => post('/showroom/send', {}, 60_000))}>Envoyer maintenant</button>}</div></header>
      {m.tiles.length ? <table><tbody>{m.tiles.map(t => <tr key={t.id}><td style={{ width: 70 }}>{t.photo && <img className="tile-thumb" src={`/api/showroom/photos/${t.photo}`} alt="" loading="lazy" />}</td>
        <td><Link to={`/articles/${t.id}`}>{t.name}</Link><span className="sub">{t.sku} · {cm(t.width)} × {cm(t.height)} cm{t.role && ` · ${ROLES[t.role]}`}</span></td><td>{t.shown ? <Badge tone="good">Affiché</Badge> : <Badge>Retiré</Badge>}</td>
        <td className="r">{t.shown && url && sign && !m.local && <button onClick={() => print(<div className="tag qr-tag"><img src={qr(`${url}#q=${sign.code}&carreau=${encodeURIComponent(t.sku)}&article=${t.id}`)} alt="" /><div><b>{t.name}</b><div>{t.sku}</div><div>{cm(t.width)} × {cm(t.height)} cm</div><div>Scannez pour le voir posé</div></div></div>, 'label')}>Étiquette</button>}</td></tr>)}</tbody></table>
        : <Empty title="Aucun carreau dans le showroom">Ouvrez un article, puis cochez « Afficher dans le showroom ».</Empty>}</section></>;
}

function Signs({ url, m }: { url: string; m: Manage }) {
  const { print, toast, remote } = useSession();
  const { run, busy } = useAction();
  const [adding, setAdding] = useState(false);
  const flip = (s: Sign) => { if (!s.active || confirm(`Désactiver « ${s.name} » ? Les clients entrés avec ce code ne verront plus le showroom.`)) run(() => post('/showroom/signs', { code: s.code, name: s.name, active: !s.active })); };
  return <>
    {m.local && <div className="notice warn">L'adresse {url} ne s'ouvre que dans le magasin ou sur ce poste. N'imprimez les affiches qu'une fois le showroom en ligne : le code contient l'adresse.</div>}
    {!m.conf.open && <div className="notice warn">Le showroom est fermé : aucun code ne fonctionne. {!remote && <Link to="/showroom?onglet=reglages">L'ouvrir</Link>}</div>}
    <section className="sheet scroll" ref={cards}><header><h2>Affiches</h2>{!remote && <button className="primary" onClick={() => setAdding(true)}>Nouvelle affiche</button>}</header>
      {m.signs.length ? <table><tbody>{m.signs.map(s => <tr key={s.code}><td>{url && s.active && <img className="tile-thumb" src={qr(`${url}#q=${s.code}`)} alt={`Code de l'affiche ${s.name}`} />}</td><td>{s.name}<span className="sub">Code {s.code}, créée le {dateTime(s.at)}</span></td><td>{s.active ? <Badge tone="good">Active</Badge> : <Badge>Désactivée</Badge>}</td>
        <td className="r"><button disabled={!url || !s.active} onClick={() => print(<Poster url={`${url}#q=${s.code}`} logo={m.conf.logo} />, 'a4')}>Imprimer en A4</button> {!remote && <button disabled={busy} className={s.active ? 'danger' : ''} onClick={() => flip(s)}>{s.active ? 'Désactiver' : 'Réactiver'}</button>}</td></tr>)}</tbody></table>
        : <Empty title="Aucune affiche">Les clients entrent en scannant une affiche. Créez-en une pour chaque endroit du magasin.</Empty>}</section>
    <p className="sub">Un code imprimé peut être photographié et utilisé hors du magasin. Si cela arrive, désactivez l'affiche et imprimez-en une autre.</p>
    {adding && <NewSign onClose={() => setAdding(false)} onSave={async name => { await post('/showroom/signs', { name, active: true }); toast('Affiche créée'); setAdding(false); }} />}</>;
}
function NewSign({ onClose, onSave }: { onClose: () => void; onSave: (name: string) => Promise<void> }) {
  const [name, setName] = useState('');
  return <FormModal title="Nouvelle affiche" action="Créer" disabled={!name.trim()} onClose={onClose} onSubmit={() => onSave(name)}><Field wide label="Où sera-t-elle ?" hint="Pour la reconnaître dans la liste, par exemple « Entrée »"><input autoFocus value={name} onChange={e => setName(e.target.value)} /></Field></FormModal>;
}
function Poster({ url, logo }: { url: string; logo: string }): ReactNode {
  return <div className="poster">{logo ? <img className="logo" src={logo} alt="" /> : <Logo />}<div><h1>Houiji Showroom</h1><p className="what">Essayez votre carrelage chez vous</p></div><img className="code" src={qr(url)} alt="" />
    <ol><li>Scannez le code avec l'appareil photo.</li><li>Choisissez une pièce, puis vos carreaux.</li><li>Montrez votre choix au vendeur.</li></ol><p className="free">Gratuit, sans compte et sans application</p><p className="copyright">© Houiji</p></div>;
}

function Site({ url, m }: { url: string; m: Manage }) {
  const { toast, reloadMe } = useSession();
  const { run, busy } = useAction();
  const [f, setF] = useState<ShowroomConf & { url: string }>({ ...m.conf, url });
  const [key, setKey] = useState(false);
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  const pick = (file: File | undefined) => { if (file) run(async () => set({ logo: await readLogo(file) })); };
  return <form onSubmit={e => { e.preventDefault(); run(async () => { await post('/showroom', f, 30_000); reloadMe(); toast('Réglages du showroom enregistrés'); }); }}><div className="cols">
    <section className="sheet"><header><h2>Relier le showroom</h2>{url && !m.error && m.sentAt && <Badge tone="good">Relié</Badge>}</header><div className="body grid">
      <div className="field wide"><span>1. Clé du showroom</span><div className="actions"><input readOnly aria-label="Clé du showroom" type={key ? 'text' : 'password'} value={m.key} style={{ flex: 1, minWidth: 0 }} onFocus={e => e.target.select()} /><button type="button" onClick={() => setKey(!key)}>{key ? 'Cacher' : 'Afficher'}</button>
          <button type="button" disabled={busy} onClick={() => { if (confirm("Faire une nouvelle clé ? L'ancienne ne servira plus : copiez la nouvelle dans RACKWELL_KEY, sur le showroom. En attendant, les clients gardent le dernier catalogue.")) run(async () => { await post('/showroom/key'); setKey(true); toast('Nouvelle clé prête'); }); }}>Changer la clé</button></div>
        <small>Copiez-la dans RACKWELL_KEY quand vous installez le showroom. Elle permet de modifier le catalogue : ne la donnez à personne.</small></div>
      <Field wide label="2. Adresse du showroom" hint="HouijiStore la vérifie avant de l'enregistrer. Vide = showroom non relié"><input inputMode="url" autoCapitalize="none" placeholder="https://" value={f.url} onChange={e => set({ url: e.target.value })} /></Field></div></section>
    <section className="sheet"><header><h2>Ce que voient les clients</h2></header><div className="body grid">
      <label className="check wide"><input type="checkbox" checked={f.open} onChange={e => set({ open: e.target.checked })} />Showroom ouvert aux clients</label>
      <label className="check wide"><input type="checkbox" checked={f.showPrices} onChange={e => set({ showPrices: e.target.checked })} />Afficher les prix au m²</label>
      <label className="check wide"><input type="checkbox" checked={f.showStock} onChange={e => set({ showStock: e.target.checked })} />Indiquer si un carreau est en stock, sans la quantité</label>
      <label className="check wide"><input type="checkbox" checked={f.projects} onChange={e => set({ projects: e.target.checked })} />Recevoir les projets des clients</label>
      <p className="sub wide" style={{ margin: 0 }}>Le client montre un code avec ses carreaux et ses surfaces. Le vendeur le scanne pour préparer un devis.</p>
      <Field label="Durée d'une visite (heures)" hint="Ensuite, le client scanne de nouveau l'affiche"><input className="num" type="number" min={1} max={720} value={f.hours} onChange={e => set({ hours: Number(e.target.value) })} /></Field>
      <Field label="WhatsApp du vendeur" hint="Vide = le client choisit à qui envoyer"><input inputMode="tel" value={f.whatsapp} onChange={e => set({ whatsapp: e.target.value })} /></Field>
      <div className="field wide"><span>Logo</span><div className="actions">{f.logo ? <img src={f.logo} alt="Logo choisi" style={{ height: 48, maxWidth: 160, objectFit: 'contain' }} /> : <span style={{ height: 48 }}><Logo className="logo-now" /></span>}<label className="button file">Choisir un autre logo<input type="file" accept="image/*" onChange={e => pick(e.target.files?.[0])} /></label>{f.logo && <button type="button" onClick={() => set({ logo: '' })}>Remettre le logo SHF</button>}</div></div>
    </div></section></div>
    <div className="actions save"><button className="primary" disabled={busy}>Enregistrer</button></div></form>;
}

export function ProjectPage() {
  const { code } = useParams();
  const [params] = useSearchParams(), devis = params.get('devis');
  const { data, error } = useApi<OpenedProject>(`/showroom/projects/${code}${devis ? `?devis=${encodeURIComponent(devis)}` : ''}`);
  if (!data) return <Page title="Projet du client"><Loading error={error} /></Page>;
  // A project that the customer changed starts again from their figures.
  return data.saved ? <Quoted p={data} saved={data.saved} /> : <Opened key={`${data.code} ${data.at}`} p={data} />;
}

/** One room as the customer left it: the picture, each surface with its area, its tiles, and the fittings. */
function RoomSheet({ p, room: r, field, count }: { p: OpenedProject; room: OpenedProject['rooms'][number]; field: (surface: number) => ReactNode; count?: (surface: number, line: Line) => number | null }) {
  const byId = new Map(p.articles.map(a => [a.id, a]));
  return <section className="sheet"><header><h2>{r.name}</h2>{p.link && <a href={p.link + r.design} target="_blank" rel="noreferrer">Voir en 3D</a>}</header><div className="body project-room">
    {r.picture && <img src={r.picture} alt={`Choix du client : ${r.name}`} />}
    <div>{r.surfaces.map((s, j) => <div className="surface" key={j}>{field(j)}
      <ul>{s.lines.map(l => { const a = byId.get(l.article), n = count?.(j, l); return <li key={l.article}>{a?.photo && <img className="tile-thumb" src={`/api/showroom/photos/${a.photo}`} alt="" />}<span><b>{a?.name ?? 'Article retiré'}</b><span className="sub">{a && `${a.sku} · ${cm(a.width)} × ${cm(a.height)} cm`}{n != null && n > 0 && ` · ${qu(n * 1000, 'pièce')}, dont ${Math.round(l.waste * 100)} % pour les coupes`}</span></span></li>; })}</ul></div>)}
      {r.fittings.length > 0 && <p className="sub">Couleurs choisies, hors vente : {r.fittings.join(', ')}</p>}</div></div></section>;
}
type Line = OpenedProject['rooms'][number]['surfaces'][number]['lines'][number];

/** A quote as it was saved: its design, areas, quantities and prices. Nothing here is calculated again. */
function Quoted({ p, saved }: { p: OpenedProject; saved: NonNullable<OpenedProject['saved']> }) {
  const complete = saved.lines.every(l => l.price != null);
  return <Page title={`Devis ${p.version}`} actions={<Link className="button" to={`/showroom/projets/${p.code}`}>Voir le projet actuel</Link>}>
    <div className="notice">Voici le projet {p.code} tel qu'il était pour le devis {p.version}, du {dateTime(saved.at)}.{p.sale && ` Il a été vendu : ${p.sale}.`}</div>
    {!complete && <div className="notice warn">Ce devis a été fait avec une version plus ancienne, qui ne gardait ni les prix ni les surfaces corrigées par le vendeur. Les images peuvent aussi être plus récentes que le devis : fiez-vous au devis imprimé.</div>}
    {p.rooms.map((r, i) => <RoomSheet key={i} p={p} room={r} field={j => { const m2 = saved.areas ? saved.areas[i]?.[j] : r.surfaces[j]!.m2 == null ? null : Math.round(r.surfaces[j]!.m2! * 1000); return <div className="field"><span>{r.surfaces[j]!.name}</span><b>{m2 == null ? 'Surface non donnée' : `${qt(m2)} m²`}</b></div>; }} />)}
    <section className="sheet scroll" ref={cards}><header><h2>Chiffré dans le devis</h2></header><table><thead><tr><th>Article</th><th className="r">Quantité</th><th className="r">Prix TTC</th><th className="r key">Total</th></tr></thead><tbody>{saved.lines.map((l, i) => <tr key={i}>
      <td>{l.label}</td><td className="r">{l.unit ? qu(l.qty, l.unit) : qt(l.qty)}</td><td className="r">{l.price == null ? 'Non gardé' : dt(l.price)}</td><td className="r">{l.price == null ? '' : dt(lineTotal(l.qty, l.price))}</td></tr>)}</tbody></table>
      <div className="body"><div className="split"><div>{saved.customer ?? 'Client de passage'}</div><div className="r"><span className="sub">{saved.left ? 'Total partiel TTC' : 'Total TTC'}</span> <b style={{ fontSize: 21 }}>{dt(p.quoteTotal)}</b></div></div>
        {saved.left && <div className="notice warn" style={{ marginTop: 14 }}>Non compté : {saved.left}.</div>}</div></section>
  </Page>;
}

function Opened({ p }: { p: OpenedProject }) {
  const { settings, print, toast } = useSession();
  const { data: customers } = useCustomers();
  const { run, busy } = useAction();
  const navigate = useNavigate();
  const [areas, setAreas] = useState(() => p.rooms.map(r => r.surfaces.map(s => (s.m2 == null ? null : Math.round(s.m2 * 1000)))));
  /** Quantities typed by the seller, in the sale unit, instead of the calculated ones. */
  const [typed, setTyped] = useState<Record<number, number | null>>({});
  const [customerId, setCustomerId] = useState<number | null>(null);
  /** What the seller agreed to leave out. Another omission asks again. */
  const [agreed, setAgreed] = useState('');
  const customer = customers?.find(c => c.id === customerId) ?? null, byId = new Map(p.articles.map(a => [a.id, a]));
  const count = (room: number, surface: number, l: Line) => { const a = byId.get(l.article), m2 = areas[room]![surface]; return a && m2 != null ? piecesFor(m2 / 1000, l.share, l.waste, a) : null; };
  const lines = p.articles.map(a => {
    const counts = p.rooms.flatMap((r, i) => r.surfaces.flatMap((s, j) => s.lines.filter(l => l.article === a.id).map(l => count(i, j, l))));
    const pieces = counts.reduce<number>((x, n) => x + (n ?? 0), 0), sale = saleOf(pieces, a), qty = a.id in typed ? typed[a.id]! : sale?.qty || null;
    const price = customer?.kind === 'pro' && a.proPrice != null ? a.proPrice : a.price, factor = a.units.find(u => u.id === sale?.unitId)?.factor ?? 1000;
    return { a, pieces, incomplete: counts.includes(null), sale, qty, price, was: { price, unit: sale?.unit ?? '', factor }, short: Math.round(((qty ?? 0) * factor) / 1000) > a.stock };
  });
  // An area of zero is an answer. An empty one, or a tile that cannot be counted, is not.
  const left = [...lines.flatMap(l => (!l.sale ? [`${l.a.name} (unité à corriger)`] : l.a.id in typed ? (l.qty ? [] : [`${l.a.name} (quantité vide)`]) : l.incomplete ? [`${l.a.name} (surface manquante)`] : [])),
    ...(p.missing ? [`${p.missing} article${p.missing > 1 ? 's' : ''} retiré${p.missing > 1 ? 's' : ''}`] : [])], partial = left.join(', '), ready = !left.length || agreed === partial;
  const sold = lines.filter(l => l.sale && l.qty), retail = sold.reduce((x, l) => x + lineTotal(l.qty!, l.a.price), 0), total = sold.reduce((x, l) => x + lineTotal(l.qty!, l.price), 0);
  const area = (i: number, j: number, v: number | null) => {
    setAreas(all => all.map((r, x) => (x === i ? r.map((s, y) => (y === j ? v : s)) : r)));
    const touched = p.rooms[i]!.surfaces[j]!.lines.map(l => l.article);
    setTyped(t => Object.fromEntries(Object.entries(t).filter(([id]) => !touched.includes(Number(id)))));
  };
  /** What was on the screen when the server refused the quote, because a price or a box had changed. */
  const [refused, setRefused] = useState<{ p: OpenedProject; total: number; sold: typeof sold } | null>(null);
  const quote = () => (!!refused || !p.quoteOpen || confirm(`Remplacer le devis ${p.quote} de ${dt(p.quoteTotal)} par un devis de ${dt(total)} ?`)) && run(async () => {
    const q = await post<{ number: string; total: number; lines: Record<string, unknown>[] }>(`/showroom/projects/${p.code}/quote`, { id: uid(), at: p.at, customerId, lines: sold.map(l => ({ productId: l.a.id, unitId: l.sale!.unitId, qty: l.qty, was: l.was })), areas, left: partial })
      .catch(e => { if (!(e instanceof ApiError && e.code === 'price_changed')) throw e; setRefused({ p, total: refused?.total ?? total, sold: refused?.sold ?? sold }); return null; });
    if (!q) return;
    setRefused(null);
    toast(`Devis ${q.number} enregistré`);
    if (!touch) await print(<Invoice title="Devis" shop={settings} sale={{ number: q.number, at: new Date().toISOString(), customer: customer?.name, customer_address: customer?.address, customer_tax_id: customer?.taxId, lines: q.lines, vat: [], total: q.total, stamp: 0, credit: 0 }} />, 'a4');
  });
  const counter = () => navigate('/vente', { state: { draft: { id: null, kind: 'project', number: p.code, total, back: `/showroom/projets/${p.code}`, customer_id: customerId, cart: sold.map(l => ({ key: uid(), productId: l.a.id, unitId: l.sale!.unitId, label: l.a.name, qty: l.qty, price: null, was: l.was })) } satisfies SavedCart } });
  return <Page title={`Projet ${p.code}`} actions={<Link className="button" to="/showroom">Tous les projets</Link>}>
    {p.away && <div className="notice warn">{p.away} Voici la copie du {dateTime(p.at)}.</div>}
    {p.missing > 0 && <div className="notice bad">{p.missing} article{p.missing > 1 ? 's' : ''} de ce projet n'existe{p.missing > 1 ? 'nt' : ''} plus. Demandez au client de choisir un autre carreau.</div>}
    {p.others.map(q => <div key={q.number} className="notice warn">{q.sale ? `Vente ${q.sale}` : `Devis ${q.number}`} de {dt(q.total)} : le client a changé son projet depuis ({q.rooms.join(', ')}). <Link to={`/showroom/projets/${p.code}?devis=${q.number}`}>Voir ce qui a été chiffré</Link>{q.open && ' Un nouveau devis ne le remplace pas.'}</div>)}
    {p.sale ? <div className="notice good">Ce projet a été vendu : {p.sale}.</div> : p.quoteOpen && <div className="notice good">Devis {p.quote} enregistré. Il se transforme en vente dans <Link to="/ventes">Ventes, Devis</Link>.</div>}
    {p.rooms.map((r, i) => <RoomSheet key={i} p={p} room={r} count={(j, l) => count(i, j, l)} field={j => { const s = r.surfaces[j]!; return <Field label={`${s.name} (m²)`} hint={s.m2 == null ? 'Le client n\'a pas donné la surface' : undefined}><Num label={`${s.name} (m²), ${r.name}`} value={areas[i]![j]!} onChange={v => area(i, j, v)} /></Field>; }} />)}
    <section className="sheet scroll" ref={cards}><header><h2>À vendre</h2></header>{lines.length ? <table><thead><tr><th>Article</th><th className="r">Pièces</th><th className="r">Quantité</th><th className="r">Prix TTC</th><th className="r key">Total</th></tr></thead><tbody>{lines.map(l => { const counted = countedIn(l.a.baseUnit), box = l.a.units.find(u => u.id === l.sale?.unitId); return <tr key={l.a.id}>
      <td><Link to={`/articles/${l.a.id}`}>{l.a.name}</Link><span className="sub">{l.a.sku} · stock {qu(l.a.stock, l.a.baseUnit)}</span>{l.short && <span className="sub warn">Stock insuffisant</span>}{l.incomplete && <span className="sub warn">Il manque une surface</span>}</td>
      <td className="r">{l.pieces ? qt(l.pieces * 1000) : '–'}</td>
      <td className="r">{l.sale ? <><Num small allowZero={false} label={`Quantité de ${l.a.name}`} value={l.qty} onChange={v => setTyped({ ...typed, [l.a.id]: v })} /><span className="sub">{l.sale.unit}{box && counted ? ` de ${piecesIn(box.factor, counted, l.a)}` : ''}</span></> : <span className="warn">Unité à corriger</span>}</td>
      <td className="r">{l.price ? dt(l.price) : <Badge tone="warn">À définir</Badge>}</td><td className="r">{dt(lineTotal(l.qty ?? 0, l.price))}</td></tr>; })}</tbody></table> : <Empty title="Aucun carreau à vendre" />}
      <div className="body"><div className="split"><div style={{ flex: 1, maxWidth: 420 }}>{customer ? <><b>{customer.name}</b> <button className="link" onClick={() => setCustomerId(null)}>Retirer</button></>
        : <Picker label="Client du devis" placeholder="Client de passage. Chercher un client" items={s => (customers ?? []).filter(c => c.active && normalize(`${c.name} ${c.phone}`).includes(normalize(s))).slice(0, 20)} onPick={c => setCustomerId(c.id)} render={c => <><b>{c.name}</b><span className="sub">{c.phone}</span></>} />}</div>
        <div className="r"><span className="sub">{left.length ? 'Total partiel TTC' : 'Total TTC'}</span> <b style={{ fontSize: 21 }}>{dt(total)}</b>{retail > total && <span className="sub">Prix public {dt(retail)}, remise professionnelle {dt(retail - total)}</span>}</div></div>
        {left.length > 0 && <div className="notice warn" style={{ marginTop: 14 }}>Non compté ({left.length}) : {partial}.<label className="check"><input type="checkbox" checked={ready} onChange={e => setAgreed(e.target.checked ? partial : '')} />Continuer sans</label></div>}
        <div className="actions" style={{ marginTop: 16 }}><button className="primary" disabled={busy || !ready || !sold.length || sold.some(l => !l.price)} onClick={quote}>{p.quoteOpen ? `Remplacer le devis ${p.quote}` : 'Créer le devis'}</button><button disabled={!ready || !sold.length} onClick={counter}>Ouvrir au comptoir</button></div>
        <p className="sub" style={{ marginTop: 10 }}>Le stock ne change qu'à la vente, au comptoir.</p></div></section>
    {refused && refused.p !== p && <PriceChange title="Le prix a changé" from="Montant affiché" before={refused.total} after={total} onClose={() => setRefused(null)} note="Aucun devis n'est enregistré."
      gaps={lines.flatMap(l => { const old = refused.sold.find(x => x.a.id === l.a.id), same = old?.sale?.unitId === l.sale?.unitId; return old && l.sale && (old.price !== l.price || old.was.factor !== l.was.factor) ? [{ label: l.a.name, qty: l.qty ?? 0, unit: l.sale.unit, was: old.price, now: l.price, box: same && old.was.factor !== l.was.factor ? [qu(old.was.factor, l.a.baseUnit), qu(l.was.factor, l.a.baseUnit)] as [string, string] : null }] : []; })}>
      <button className="primary" disabled={busy || !ready || !sold.length || sold.some(l => !l.price)} onClick={quote}>{p.quoteOpen ? `Remplacer le devis ${p.quote} par ${dt(total)}` : `Confirmer ${dt(total)}`}</button></PriceChange>}
  </Page>;
}
