import { Camera, Plus, RotateCw, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useBlocker, useNavigate, useParams } from 'react-router-dom';
import type { Suggestion } from '../../../server/invoice-vision.ts';
import type { DocumentDetail, DocumentRow } from '../../../server/documents.ts';
import { actionsFor, checkTotals, costOf, emptyLine, lineProblem, receiptAmounts, resembling, type Action, type Box, type DocKind, type DocLine, type Draft, type Totals } from '../../../shared/documents.ts';
import { normalize, toBase } from '../../../shared/units.ts';
import { post, uid, useApi, useCustomers, useProducts, type Product, type Row } from '../api.ts';
import { preparePhoto } from '../photo.ts';
import { Badge, date, dt, Empty, Field, FormModal, Loading, LocationPicker, Num, Page, ProductPicker, qt, qu, useAction, useSession } from '../ui.tsx';
import { SupplierForm } from './purchases.tsx';

const KINDS: Record<DocKind, string> = { invoice: 'Facture', delivery: 'Bon de livraison', quote: 'Devis', order: 'Bon de commande', credit: 'Avoir', other: 'Autre papier' };
const DONE: Record<Action, string> = { receive: 'Entré en stock', attach: 'Rattaché', order: 'Commande préparée', quote: 'Devis client créé', keep: 'Gardé sans effet' };
/** A photo is large and the shop Wi-Fi can be slow. */
const UPLOAD = 60_000;

/** Opens the camera on a phone, or the files on a PC. */
export function PhotoButton({ documentId, label = 'Photographier un document', disabled, beforeUpload }: {
  documentId?: number; label?: string; disabled?: boolean; beforeUpload?: () => Promise<void>;
}) {
  const { toast } = useSession();
  const { busy, run } = useAction();
  const [progress, setProgress] = useState('');
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const send = (file: File) => run(async () => {
    await beforeUpload?.();
    let target = documentId ?? null;
    const upload = async (image: Blob) => {
      const r: { id: number; known: boolean } = await post('/documents/pages',
        { id: uid(), documentId: target, ...await preparePhoto(image) }, UPLOAD);
      target = r.id;
      return r.known;
    };
    try {
      if (file.type === 'application/pdf' || /[.]pdf$/i.test(file.name)) {
        const { pdfPages } = await import('../pdf.ts');
        for await (const { photo, n, total } of pdfPages(file)) {
          setProgress(`Page ${n} / ${total}…`);
          if (await upload(photo) && !documentId && n === 1) {
            toast('Première page déjà présente. Vérifiez le document et ajoutez les pages manquantes.');
            break;
          }
        }
      } else if (await upload(file)) toast('Cette photo est déjà enregistrée.');
    } catch (e) {
      if (target && !documentId) throw new Error('Import interrompu. Vérifiez le nombre de pages avant de valider. ' + (e as Error).message);
      throw e;
    } finally {
      setProgress('');
      if (target && !documentId) navigate(`/achats/documents/${target}`);
    }
  });
  const pick = (pdf: boolean) => {
    if (!input.current) return;
    input.current.accept = pdf ? 'application/pdf,.pdf' : 'image/*';
    input.current.click();
  };
  return <><button type="button" disabled={busy || disabled} onClick={() => pick(false)}><Camera size={18} />{busy ? progress || 'Envoi en cours…' : label}</button>
    <button type="button" disabled={busy || disabled} onClick={() => pick(true)}>{documentId ? 'Ajouter un PDF' : 'Importer un PDF'}</button>
    <input ref={input} type="file" accept="image/*,application/pdf,.pdf" hidden aria-label={label} onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) send(f); }} /></>;
}

export function DocumentList() {
  const { data, error } = useApi<DocumentRow[]>('/documents');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  if (!data) return <Loading error={error} />;
  const matches = data.filter(d => (filter === 'all' || (d.approval ?? d.status) === filter)
    && normalize([d.supplier, d.number, d.receiptNumber, d.result?.number, d.kind && KINDS[d.kind]].join(' ')).includes(normalize(query.trim())));
  return <><p className="sub" style={{ marginBottom: 12 }}>Photographiez une facture, un bon de livraison ou un devis, ou importez un PDF de 10 pages maximum. Rackwell le lit, vous vérifiez, et rien ne change avant votre validation.</p>
    <div className="actions invoice-search">
      <input type="search" aria-label="Rechercher un document" placeholder="Fournisseur, facture, réception…" value={query} onChange={e => setQuery(e.target.value)} />
      <select aria-label="État du document" value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="all">Tous les états</option><option value="open">À vérifier</option>
        <option value="pending">En attente</option><option value="rejected">Refusée</option>
      </select>
      <span className="sub">{matches.length} sur {data.length} documents récents</span>
    </div>
    <div className="sheet scroll">{matches.length ? <table><thead><tr><th>Document</th><th>De</th><th>État</th><th className="r">Total TTC</th></tr></thead><tbody>{matches.map(d => <tr key={d.id}>
      <td><Link to={`/achats/documents/${d.id}`}>{d.kind ? KINDS[d.kind] : 'Document'} {d.number || `du ${date(d.at)}`}</Link><span className="sub">{date(d.at)}, {d.user}</span></td><td>{d.own ? 'Notre magasin' : d.supplier}</td>
      <td>{d.reading ? <Badge>Lecture en cours</Badge> : d.status === 'open' ? <Badge tone="warn">À vérifier</Badge> : d.approval === 'pending' ? <Badge tone="warn">En attente</Badge> : d.approval === 'rejected' ? <Badge tone="bad">Refusée</Badge> : <Badge tone="good">{DONE[d.result!.action]}{(d.receiptNumber || d.result!.number) && ` · ${d.receiptNumber || d.result!.number}`}</Badge>}</td><td className="r">{d.ttc != null && dt(d.ttc)}</td></tr>)}</tbody></table> : <Empty title="Aucun document">Posez la feuille à plat, cadrez-la en entier et évitez les reflets.</Empty>}</div></>;
}

/** The part of the photo a line was read from, so that every figure can be compared with the paper. */
function Strip({ file, box }: { file: string; box: Box }) {
  const [size, setSize] = useState<[number, number] | null>(null);
  const w = box.x1 - box.x0, h = box.y1 - box.y0;
  return <div className="strip-view"><div className="strip" style={{ aspectRatio: size ? `${w * size[0]} / ${h * size[1]}` : '12 / 1' }}><img alt="Ligne sur le papier" src={`/api/documents/photos/${file}`} onLoad={e => setSize([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])}
    style={{ width: `${100 / w}%`, transform: `translate(${-box.x0 * 100}%, ${-box.y0 * 100}%)` }} /></div></div>;
}

export function DocumentPage() {
  const id = Number(useParams().id);
  const { data, error, reload } = useApi<DocumentDetail>(`/documents/${id}`);
  const { data: products } = useProducts();
  const { data: suppliers } = useApi<Row[]>('/suppliers');
  const reading = data?.pages.some(p => p.status === 'reading');
  useEffect(() => { if (!reading) return; const t = setInterval(reload, 1500); return () => clearInterval(t); }, [reading, reload]);
  if (!data || !products || !suppliers) return <Page title="Document"><Loading error={error} /></Page>;
  return <Editor key={id} data={data} reload={reload} products={products} suppliers={suppliers} />;
}

function Editor({ data, reload, products, suppliers }: { data: DocumentDetail; reload: () => void; products: Product[]; suppliers: Row[] }) {
  const { can, toast, settings } = useSession();
  const { busy, run } = useAction();
  const navigate = useNavigate();
  const { data: plan } = useApi('/layout');
  const { data: customers } = useCustomers();
  const [d, setD] = useState(data.draft);
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState(false);
  const [suggestion, setSuggestion] = useState<{ pageId: number; version: number; value: Suggestion } | null>(null);
  const [saveError, setSaveError] = useState('');
  const discard = useRef(false);
  const leaving = useRef(false);
  const blocker = useBlocker(() => dirty && !discard.current);
  const [focus, setFocus] = useState<number | null>(null);
  const [only, setOnly] = useState(false);
  const [modal, setModal] = useState<'supplier' | { product: number } | null>(null);
  const [opId] = useState(uid);
  const version = useRef(data.version), latest = useRef(d), saving = useRef<Promise<void> | null>(null);
  latest.current = d;
  // Another device, or the reader, changed the document. Nothing typed here is replaced.
  useEffect(() => { if (data.version > version.current && !dirty && !saving.current) { version.current = data.version; setD(data.draft); } }, [data, dirty]);

  const save = async (next: Draft): Promise<void> => {
    while (saving.current) await saving.current;
    if (next !== latest.current) return;
    const job = (async () => {
      const r = await post<DocumentDetail>(`/documents/${data.id}`, { version: version.current, draft: next });
      version.current = r.version;
      // Something typed during the request stays, and is saved next.
      if (latest.current === next) { latest.current = r.draft; setD(r.draft); setDirty(false); setSaveError(''); }
    })();
    saving.current = job;
    try { await job; }
    catch (e) { setSaveError((e as Error).message); throw e; }
    finally { if (saving.current === job) saving.current = null; }
  };
  const edit = (x: Partial<Draft>) => { setD(o => ({ ...o, ...x })); setDirty(true); setSaveError(''); };
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(() => {
    if (blocker.state !== 'blocked' || leaving.current) return;
    leaving.current = true;
    run(async () => {
      try {
        if (dirty) await save(latest.current);
        blocker.proceed();
      } catch (e) { blocker.reset(); throw e; }
      finally { leaving.current = false; }
    });
    if (busy) { leaving.current = false; blocker.reset(); }
  }, [blocker, busy, dirty]);
  /** For choices the server answers to, such as the supplier whose codes it knows. */
  const choose = (x: Partial<Draft>) => { const next = { ...latest.current, ...x }; latest.current = next; setD(next); setDirty(true); run(() => save(next)); };
  const line = (i: number, x: Partial<DocLine>) => {
    if ('unitId' in x || 'productId' in x) x = { ...x, delivered: null, countedFactor: null };
    if ('delivered' in x) x.countedFactor = x.delivered == null ? null : pack(d.lines[i]!);
    edit({ lines: d.lines.map((l, j) => (j === i ? { ...l, ...x } : l)) });
  };
  useEffect(() => { if (!dirty || busy || saveError) return; const t = setTimeout(() => { save(latest.current).catch(e => toast((e as Error).message, true)); }, 900); return () => clearTimeout(t); }, [d, dirty, busy, saveError]);

  const byId = useMemo(() => new Map(products.map(p => [p.id, p])), [products]);
  const reading = data.pages.some(p => p.status === 'reading'), failed = data.pages.some(p => p.status === 'failed');
  const open = data.status === 'open', locked = !open || reading;
  const actions = actionsFor(d), action = actions[0];
  const buying = action === 'receive', check = checkTotals(d);
  const live = d.lines.filter(l => !l.skip);
  const pack = (l: DocLine) => l.unitId ? byId.get(l.productId!)?.units.find(u => u.id === l.unitId)?.factor ?? 0 : 1000;
  const invoice = buying && d.kind === 'invoice';
  const stale = (l: DocLine) => l.delivered != null && (l.countedFactor ?? 1000) !== pack(l);
  const needs = (l: DocLine) => !l.skip && (!!lineProblem(l) || (invoice && l.vat == null) || (buying && stale(l)) || (!d.own && !l.productId) || (buying && (l.delivered == null || (l.delivered > 0 && !l.locationId))));
  const waiting = d.lines.filter(needs).length;
  const defaultRate = (l: DocLine) => byId.get(l.productId!)?.vatRate ?? settings.vatRate;
  const { total: debt } = receiptAmounts(d, defaultRate);
  const calculated = invoice && d.lines.length && d.lines.every(l => !l.skip && l.vat != null && !lineProblem(l))
    ? receiptAmounts(d, defaultRate, true) : null;
  const adjustments = d.lines.some(l => l.skip || l.qty !== l.delivered);
  const review = invoice && !can('purchases.approve') && (!d.orderId || adjustments);
  const nextProblem = () => {
    const next = d.lines.findIndex((l, i) => i > (focus ?? -1) && needs(l));
    const i = next < 0 ? d.lines.findIndex(needs) : next;
    setFocus(i);
    document.getElementById('review-line-' + i)?.focus();
  };
  const receipt = data.receipts.find(r => r.id === d.receiptId);
  const ready = !!action && (!invoice || (check.ok && !suggestion)) && (!buying || (!live.some(stale) && live.some(l => l.delivered)))
    && (action !== 'attach' || d.kind !== 'invoice' || !!d.number.trim()) && (d.own || !!d.supplierId || action === 'keep') && (action === 'keep' || action === 'attach' || (live.length > 0 && live.every(l => (d.own ? l.productId || l.label : l.productId) && l.price != null && (buying ? l.delivered != null && (!l.delivered || l.locationId) : l.qty))));
  const allowed = action !== 'order' || can('purchases.write') ? action !== 'quote' || can('sales.sell') : false;

  const confirmAs = (a: Action, ask?: string) => { if (ask && !confirm(ask)) return; run(async () => {
    if (dirty || saving.current) await save(latest.current);
    const r = await post<{ number: string | null; pendingId?: number }>(`/documents/${data.id}/confirm`, { id: opId, version: version.current, action: a });
    toast(r.pendingId ? "Réception envoyée au responsable pour validation." : a === 'keep' ? 'Document gardé' : `${DONE[a]} : ${r.number}`);
  }); };
  const suggest = (pageId: number) => run(async () => {
    if (dirty || saving.current) await save(latest.current);
    const requested = version.current;
    setAsking(true);
    try {
      const value = await post<Suggestion>(`/documents/${data.id}/suggest`, { version: requested, pageId }, 100_000);
      setSuggestion({ pageId, version: requested, value });
    } finally { setAsking(false); }
  });
  const applySuggestion = () => {
    if (!suggestion || suggestion.version !== version.current || dirty) return;
    if (!confirm('Remplacer les lignes de cette page et effacer leur comptage ? Les autres pages et les champs déjà renseignés sont conservés.')) return;
    const { pageId, value } = suggestion;
    const lines = d.lines.filter(l => l.page !== pageId);
    const at = d.lines.findIndex(l => l.page === pageId);
    lines.splice(at < 0 ? lines.length : at, 0, ...value.lines.map(l => ({ ...emptyLine(), ...l, page: pageId })));
    edit({ number: d.number || value.number || '', date: d.date ?? value.date, lines,
      totals: { ht: d.totals.ht ?? value.totals.ht, vat: d.totals.vat ?? value.totals.vat,
        ttc: d.totals.ttc ?? value.totals.ttc, stamp: d.totals.stamp ?? value.totals.stamp } });
    setOnly(false);
    setSuggestion(null);
  };
  const askBeforePosting = (a: Action) => {
    if (a === 'keep') return;
    if (a === 'receive' && invoice) {
      const pages = data.pages.length;
      const decision = review ? 'Envoyer au responsable' : 'Confirmer la réception';
      return `Avez-vous vérifié les ${pages} page(s), les quantités comptées et les prix ?\n${adjustments ? 'Attention, le comptage diffère du papier.\n' : ''}${decision} · ${dt(debt)} TTC`;
    }
    if (a === 'attach') return 'Rattacher la facture à la réception sélectionnée sans modifier le stock ni les comptes ?';
    return check.ok ? undefined : `${check.problems.join('\n')}\n\nValider quand même ?`;
  };
  const readAgain = (page: DocumentDetail['pages'][number], turn: number) => run(async () => {
    if (d.lines.some(l => l.page === page.id && (l.productId || l.delivered != null)) && !confirm('Relire remplace les lignes de cette page. Continuer ?')) return;
    if (dirty || saving.current) await save(latest.current);
    setSuggestion(null);
    const blob = await (await fetch(`/api/documents/photos/${page.file}`)).blob();
    const { photo, clean } = await preparePhoto(blob, turn);
    await post(`/documents/pages/${page.id}/read`, turn ? { photo, clean } : { clean }, UPLOAD);
  });

  const label = review ? 'Soumettre au responsable' : action === 'receive' ? "Valider l'entrée en stock" : action === 'attach' ? `Rattacher à ${receipt?.number ?? 'la réception'}` : action === 'order' ? 'Préparer la commande' : action === 'quote' ? 'Créer le devis client' : 'Garder ce document';
  const effect = review ? `Après accord du responsable, la réception ajoutera ${dt(debt)} à la dette fournisseur. Aucun mouvement avant son accord.` : action === 'receive' ? `${live.filter(l => l.delivered).length} article(s) entrent en stock. ${dt(debt)} s'ajoutent à ce que nous devons au fournisseur${d.totals.ttc != null && Math.abs(debt - d.totals.ttc) > 10 ? `, le papier dit ${dt(d.totals.ttc)}` : ''}.`
    : action === 'attach' ? `Le stock et la dette ne changent pas : la marchandise est déjà entrée.${receipt && d.totals.ttc != null && Math.abs(receipt.total - d.totals.ttc) > 10 ? ` Attention, la réception vaut ${dt(receipt.total)} et le papier ${dt(d.totals.ttc)}.` : ''}`
      : action === 'order' ? "Un devis n'ajoute rien au stock. Il prépare une commande, à approuver ensuite." : action === 'quote' ? "Le devis pourra être repris au comptoir. Le stock ne change pas." : 'Le stock et les comptes ne changent pas.';

  return <Page wide title={`${d.kind ? KINDS[d.kind] : 'Document'} ${d.number}`} actions={<Link className="button" to="/achats?onglet=documents">Tous les documents</Link>}>
    {open && !reading && <div className="invoice-bar">
      <div role="status" className={saveError ? 'bad' : dirty ? 'warn' : 'good'}>{saveError ? 'Non enregistré' : dirty ? 'Enregistrement…' : 'Brouillon enregistré'}</div>
      {waiting > 0 && action !== 'attach' && <button type="button" className="link" onClick={nextProblem}>À vérifier ({waiting}) ↓</button>}
      <button type="button" className="link" onClick={() => document.getElementById('invoice-summary')?.scrollIntoView()}>Bilan ↓</button>
    </div>}
    {saveError && <div role="alert" className="notice warn">{saveError} <button type="button" disabled={busy} onClick={() => run(() => save(latest.current))}>Réessayer</button>
      <button type="button" onClick={() => { if (confirm('Abandonner les modifications locales et recharger la dernière version ?')) { setDirty(false); setSaveError(''); setD(data.draft); version.current = data.version; reload(); } }}>Recharger</button></div>}
    {asking && <div className="notice" role="status">Lecture IA locale en cours. Le brouillon reste intact jusqu’à votre accord.</div>}
    {reading && <div className="notice" role="status">Lecture du document en cours. Cela prend quelques secondes, parfois une minute sur un ancien PC.</div>}
    {failed && open && <div className="notice warn">La lecture n'a pas abouti. Relisez la page, ou tapez les lignes à la main.</div>}
    {open && !reading && !failed && !d.lines.length && <div className="notice warn">Aucune ligne n'a été reconnue. Si la photo est de travers, tournez-la. Sinon reprenez-la de plus près, à plat, ou tapez les lignes à la main.</div>}
    {data.status === 'done' && data.result && <div className={`notice ${data.pending?.status === 'rejected' ? 'warn' : 'good'}`}>{data.pending ? { pending: "En attente de l'accord de l'administrateur, dans Achats.", approved: `Entré en stock : ${data.pending.number}.`, rejected: 'La réception a été refusée. Le stock n\'a pas changé.' }[data.pending.status] : `${DONE[data.result.action]}${data.result.number ? ` : ${data.result.number}` : ''}.`} {data.result.action === 'quote' && 'Reprenez-le au comptoir.'} {data.pending?.status === 'rejected' && <button disabled={busy} onClick={() => run(() => post(`/documents/${data.id}/reopen`))}>Corriger et renvoyer</button>}</div>}
    {data.status === 'dismissed' && <div className="notice">Ce document a été supprimé.</div>}
    {data.status !== 'dismissed' && <div className="doc">
      <div className="doc-photos"><span className="sub">{data.pages.length} page(s) · Vérifiez que la facture est complète.</span>{data.pages.map((p, i) => <div key={p.id}><a className="doc-page" href={`/api/documents/photos/${p.file}`} target="_blank" rel="noreferrer"><img src={`/api/documents/photos/${p.file}`} alt={`Page ${i + 1} du document`} />
        {focus != null && d.lines[focus]?.page === p.id && d.lines[focus]!.box && <mark style={{ left: `${d.lines[focus]!.box!.x0 * 100}%`, top: `${d.lines[focus]!.box!.y0 * 100}%`, width: `${(d.lines[focus]!.box!.x1 - d.lines[focus]!.box!.x0) * 100}%`, height: `${(d.lines[focus]!.box!.y1 - d.lines[focus]!.box!.y0) * 100}%` }} />}</a>
        {open && <div className="actions" style={{ marginTop: 8 }}><button disabled={busy || reading} onClick={() => readAgain(p, 1)}><RotateCw size={16} />Tourner et relire</button>{p.status === 'failed' && <button disabled={busy || reading} onClick={() => readAgain(p, 0)}>Relire</button>}
            {data.vision && <button type="button" disabled={busy} onClick={() => suggest(p.id)}>Lecture IA · manuscrit / عربي</button>}</div>}</div>)}
        {open && <PhotoButton documentId={data.id} label="Ajouter une page" disabled={busy || reading} beforeUpload={async () => { if (dirty || saving.current) await save(latest.current); }} />}</div>

      <fieldset disabled={locked || busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <section className="sheet"><div className="body grid">
          <Field label="Type de document"><select value={d.kind ?? ''} onChange={e => choose({ kind: (e.target.value || null) as DocKind | null })}><option value="">À préciser</option>{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="Qui a écrit ce document ?"><select value={d.own === null ? '' : d.own ? 'own' : 'supplier'} onChange={e => choose({ own: e.target.value ? e.target.value === 'own' : null })}><option value="">À préciser</option><option value="supplier">Un fournisseur</option><option value="own">Notre magasin, pour un client</option></select></Field>
          {d.own === false && <Field label="Fournisseur"><select value={d.supplierId ?? ''} onChange={e => choose({ supplierId: Number(e.target.value) || null })}><option value="">Choisir</option>{suppliers.filter(s => s.active || s.id === d.supplierId).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>{!d.supplierId && open && can('suppliers.write') && <button type="button" className="link" style={{ justifySelf: 'start' }} onClick={() => setModal('supplier')}>Nouveau fournisseur</button>}</Field>}
          {d.own && <Field label="Client"><select value={d.customerId ?? ''} onChange={e => edit({ customerId: Number(e.target.value) || null })}><option value="">Sans client</option>{customers?.filter(c => c.active).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>}
          <Field label="Numéro du document"><input value={d.number} maxLength={60} onChange={e => edit({ number: e.target.value })} /></Field>
          <Field label="Date"><input type="date" value={d.date ?? ''} onChange={e => edit({ date: e.target.value || null })} /></Field>
          <Field label="Prix du papier"><select value={d.ttc ? 'ttc' : 'ht'} onChange={e => edit({ ttc: e.target.value === 'ttc' })}><option value="ht">Hors taxe (HT)</option><option value="ttc">Taxe comprise (TTC)</option></select></Field>
          {d.own === false && (d.kind === 'invoice' || d.kind === 'delivery') && <>
            <Field label="Marchandise" hint="Pour ne pas la compter deux fois"><select value={d.receiptId ?? ''} onChange={e => choose({ receiptId: Number(e.target.value) || null, ...(e.target.value ? { orderId: null } : {}) })}><option value="">Elle arrive maintenant</option>{data.receipts.map(r => <option key={r.id} value={r.id}>Déjà reçue : {r.number}{r.doc_number && ` (${r.doc_number})`}, {date(r.at)}</option>)}</select></Field>
            {!d.receiptId && data.orders.length > 0 && <Field label="Commande"><select value={d.orderId ?? ''} onChange={e => edit({ orderId: Number(e.target.value) || null })}><option value="">Sans commande</option>{data.orders.map(o => <option key={o.id} value={o.id}>{o.number}, {date(o.at)}</option>)}</select></Field>}</>}
        </div></section>

        {open && data.twin && !d.receiptId && <div className="notice warn">Le numéro {d.number} de ce fournisseur est déjà enregistré{data.twin.receipt ? ` dans la réception ${data.twin.number}` : ''}. {data.twin.document && <Link to={`/achats/documents/${data.twin.document}`}>Voir l'autre document</Link>}</div>}
        {open && data.already && !data.twin && buying && <div className="notice warn">Des articles de cette facture sont entrés le {date(data.already.at)} avec la réception {data.already.number}. S'il s'agit de la même marchandise, <button type="button" className="link" onClick={() => choose({ receiptId: data.already!.id, orderId: null })}>rattachez la facture à cette réception</button>.</div>}

        {suggestion && open && <section className="sheet"><header><h2>Proposition IA · page {data.pages.findIndex(p => p.id === suggestion.pageId) + 1}</h2></header>
          <div className="body">
            <p className="warn">Comparez chaque chiffre à la photo. Vérifiez le mode HT ou TTC avant validation.</p>
            <p>{suggestion.value.number || 'N° inconnu'} · {suggestion.value.date || 'Date inconnue'} · {suggestion.value.ttc == null ? 'Prix à vérifier' : suggestion.value.ttc ? 'TTC' : 'HT'}</p>
            {suggestion.value.lines.map((l, i) => <p key={i}><bdi>{l.ref} {l.label}</bdi> · {l.qty == null ? '?' : qt(l.qty)} × {l.price == null ? '?' : dt(l.price)} · {l.amount == null ? '?' : dt(l.amount)}</p>)}
            {!suggestion.value.lines.length && <p>Aucune ligne lisible. Saisissez les articles manuellement.</p>}
            {suggestion.value.totals.ttc != null && <p>TTC · {dt(suggestion.value.totals.ttc)}</p>}
            <div className="actions"><button type="button" onClick={() => setSuggestion(null)}>Ignorer</button>
              <button type="button" disabled={dirty || version.current !== suggestion.version || !suggestion.value.lines.length || d.lines.filter(l => l.page !== suggestion.pageId).length + suggestion.value.lines.length > 300} onClick={applySuggestion}>Copier au brouillon</button></div>
          </div></section>}
        <section className="sheet review-row" id="invoice-totals" tabIndex={-1}><header><h2>Totaux du papier</h2></header><div className="body">
          {calculated && !check.ok && <div className="notice">Comparez au papier avant de corriger. Calcul des lignes · HT {dt(calculated.ht)} · TVA {dt(calculated.total - calculated.ht - (d.totals.stamp ?? 0))} · TTC {dt(calculated.total)}</div>}
          <div className="doc-line" style={{ padding: 0, border: 0 }}><div className="fields">{([['ht', 'Total HT'], ['vat', 'TVA'], ['stamp', 'Timbre'], ['ttc', 'Total TTC']] as [keyof Totals, string][]).map(([k, t]) => <Field key={k} label={t}><Num money value={d.totals[k]} onChange={v => edit({ totals: { ...d.totals, [k]: v } })} /></Field>)}</div></div>
          {!reading && d.lines.length > 0 && <div style={{ marginTop: 12 }}>{check.ok ? <p className="good">Les lignes, la TVA et les totaux concordent.</p> : check.problems.map(p => <p key={p} className="warn">{p}</p>)}</div>}</div></section>

        <section className="sheet"><header><h2>Lignes ({d.lines.length})</h2><div className="actions">{waiting > 0 && open && <label className="check"><input type="checkbox" checked={only} onChange={e => setOnly(e.target.checked)} />Seulement à compléter ({waiting})</label>}
          {buying && live.some(l => l.delivered == null && l.qty != null) && <button type="button" onClick={() => edit({ lines: d.lines.map(l => (l.skip || l.delivered != null ? l : { ...l, delivered: l.qty, countedFactor: pack(l) })) })}>Tout est arrivé</button>}</div></header>
          {d.lines.map((l, i) => (!only || needs(l) || focus === i) && <div key={i} id={'review-line-' + i} tabIndex={-1} className="review-row" onFocus={() => setFocus(i)}><LineEditor line={l} draft={d} n={i + 1} file={data.pages.find(p => p.id === l.page)?.file} products={products} product={byId.get(l.productId!)} locations={plan?.locations ?? []} buying={buying} ask={needs(l) && open} lastCost={data.lastCosts[l.productId!]}
            onChange={x => line(i, x)} onRemove={() => edit({ lines: d.lines.filter((_, j) => j !== i) })} onNew={() => setModal({ product: i })} /></div>)}
          {!d.lines.length && !reading && <Empty title="Aucune ligne" />}
          {open && <div className="body"><button type="button" onClick={() => { setOnly(false); edit({ lines: [...d.lines, emptyLine()] }); }}><Plus size={16} />Ajouter une ligne</button></div>}</section>

        {open && !reading && <section className="sheet" id="invoice-summary"><header><h2>Bilan avant validation</h2></header><div className="body" style={{ display: 'grid', gap: 12 }}>
          {buying && <div className="invoice-sum">
            <div><span>Facturé TTC</span><strong>{d.totals.ttc == null ? '—' : dt(d.totals.ttc)}</strong></div>
            <div><span>Reçu TTC</span><strong>{dt(debt)}</strong></div>
            <div><span>Écart</span><strong className={debt === d.totals.ttc ? 'good' : 'warn'}>{d.totals.ttc == null ? '—' : dt(debt - d.totals.ttc)}</strong></div>
          </div>}
          {invoice && suggestion && <p className="warn">Appliquez ou ignorez la proposition IA avant de confirmer.</p>}
          {action === 'attach' && d.kind === 'invoice' && !d.number.trim() && <p className="warn">Indiquez le numéro de la facture.</p>}
          {invoice && !check.ok && <div className="notice warn">{check.problems.join(' ')} <button type="button" className="link" onClick={() => document.getElementById('invoice-totals')?.focus()}>Vérifier les totaux</button></div>}
          {buying && live.some(stale) && <p className="warn">Conditionnement modifié. Effacez la quantité livrée et recomptez.</p>}
          {!action ? <p className="warn">Précisez le type de document et qui l'a écrit.</p> : <p>{effect}</p>}
          {action && !ready && (!d.supplierId || waiting > 0) && <p className="warn">{!d.own && !d.supplierId ? 'Choisissez le fournisseur.' : `Il reste ${waiting || 'des'} ligne(s) à compléter.`}</p>}
          <div className="actions" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="danger" disabled={busy} onClick={() => { if (confirm('Supprimer ce brouillon et ses photos ?')) run(async () => { await post(`/documents/${data.id}/dismiss`); discard.current = true; navigate('/achats?onglet=documents'); }); }}>Supprimer</button>
            {action !== 'keep' && actions.includes('keep') && <button type="button" disabled={busy} onClick={() => confirmAs('keep', 'Garder la photo sans rien ajouter au stock ni aux comptes ?')}>Garder sans effet</button>}
            {action && allowed && <button type="button" className="primary" disabled={busy || !ready} onClick={() => confirmAs(action, askBeforePosting(action))}>{label}</button>}</div></div></section>}
      </fieldset></div>}
    {modal === 'supplier' && <SupplierForm supplier={{}} onClose={() => setModal(null)} onSaved={supplierId => choose({ supplierId })} />}
    {modal && typeof modal === 'object' && d.lines[modal.product] && <NewProduct line={d.lines[modal.product]!} onClose={() => setModal(null)} onSaved={productId => line(modal.product, { productId, unitId: null })} />}
  </Page>;
}

function LineEditor({ line: l, draft: d, n, file, products, product: p, locations, buying, ask, lastCost, onChange, onRemove, onNew }: { line: DocLine; draft: Draft; n: number; file?: string; products: Product[]; product?: Product; locations: { id: number; code: string }[]; buying: boolean; ask: boolean; lastCost?: number; onChange: (x: Partial<DocLine>) => void; onRemove: () => void; onNew: () => void }) {
  const { can } = useSession();
  const problem = lineProblem(l);
  const near = useMemo(() => (l.productId || l.skip ? [] : resembling(products, l.label)), [products, l.label, l.productId, l.skip]);
  const take = (x: Product, unitId: number | null = null) => onChange({ productId: x.id, unitId, locationId: x.defaultLocationId ?? x.stock[0]?.locationId ?? null });
  const factor = p?.units.find(u => u.id === l.unitId)?.factor ?? 1000;
  const each = p && l.price != null ? ((costOf(d, l, p.vatRate) ?? 0) * 1000) / factor : null;
  const odd = !d.own && each && lastCost ? each / lastCost : 1;
  if (l.skip) return <div className="doc-line off"><div className="split"><span>{l.label || l.ref || `Ligne ${n}`} (ignorée)</span><button type="button" className="link" onClick={() => onChange({ skip: false })}>Reprendre</button></div></div>;
  return <div className={ask ? 'doc-line check' : 'doc-line'} role="group" aria-label={`Ligne ${n}`}>
    {file && l.box && <Strip file={file} box={l.box} />}
    <div className="fields" style={{ gridTemplateColumns: 'minmax(90px, 1fr) minmax(0, 3fr) auto' }}><Field label="Référence"><input value={l.ref} maxLength={60} onChange={e => onChange({ ref: e.target.value })} /></Field><Field label="Nom sur le papier"><input value={l.label} maxLength={200} onChange={e => onChange({ label: e.target.value })} /></Field>
      <button type="button" className="icon" style={{ alignSelf: 'end' }} aria-label={`Ignorer la ligne ${n}`} title={l.page ? 'Ignorer cette ligne' : 'Retirer cette ligne'} onClick={() => (l.page ? onChange({ skip: true }) : onRemove())}><Trash2 size={16} /></button></div>
    <div className="fields"><Field label="Quantité"><Num value={l.qty} onChange={qty => onChange({ qty })} /></Field><Field label={d.ttc ? 'Prix net TTC' : 'Prix net HT'}><Num money value={l.price} onChange={price => onChange({ price })} /></Field><Field label={d.ttc ? 'Montant TTC' : 'Montant HT'}><Num money value={l.amount} onChange={amount => onChange({ amount })} /></Field>
      <Field label="TVA (%)"><input className="num" type="number" min={0} max={100} value={l.vat ?? ''} placeholder={p ? String(p.vatRate) : ''} onChange={e => onChange({ vat: e.target.value === '' ? null : Math.min(100, Math.max(0, Math.round(Number(e.target.value)))) })} /></Field></div>
    {buying && d.kind === 'invoice' && l.vat == null && <p className="warn">Saisissez le taux de TVA indiqué sur la facture.</p>}
    {problem && <p className="warn">{problem.text} {problem.qty && <button type="button" className="link" onClick={() => onChange({ qty: problem.qty })}>Le prix et le montant donnent {qt(problem.qty)}. Corriger</button>}</p>}
    {p ? <div className="split"><span><b>{p.name}</b> <span className="sub">{p.sku}</span></span><button type="button" className="link" onClick={() => onChange({ productId: null, unitId: null, locationId: null })}>Changer</button></div>
      : <><ProductPicker products={products.filter(x => x.active)} onPick={take} placeholder="Quel est cet article chez nous ?" />
        <div className="picks">{near.map(x => <button type="button" key={x.id} onClick={() => take(x)}>{x.name}</button>)}{can('products.write') && <button type="button" onClick={onNew}><Plus size={16} />Créer l'article</button>}</div></>}
    {p && <div className="fields">
      <Field label="Le papier compte en"><select value={l.unitId ?? ''} onChange={e => onChange({ unitId: Number(e.target.value) || null })}><option value="">{p.baseUnit}</option>{p.units.map(u => <option key={u.id} value={u.id}>{u.name} ({qu(u.factor, p.baseUnit)})</option>)}</select></Field>
      {buying && <><Field label="Quantité livrée" hint={l.delivered != null && l.unitId ? `= ${qu(Math.round((l.delivered * factor) / 1000), p.baseUnit)}` : l.qty != null && l.delivered == null ? 'Comptez avant de remplir' : undefined}><Num value={l.delivered} onChange={delivered => onChange({ delivered })} /></Field>
        <div className="field" style={{ gridColumn: 'span 2' }}><span>Ranger à</span><LocationPicker locations={locations} value={l.locationId} onChange={locationId => onChange({ locationId })} /></div></>}</div>}
    {buying && p && l.delivered != null && <span className="sub">Stock total estimé · {qu(p.qty, p.baseUnit)} → {qu(p.qty + d.lines.filter(x => !x.skip && x.productId === p.id).reduce((a, x) => a + toBase(x.delivered ?? 0, p.units.find(u => u.id === x.unitId)?.factor ?? 1000), 0), p.baseUnit)}</span>}
    {buying && l.delivered != null && l.qty != null && l.delivered !== l.qty && <p className="warn">Livré {qt(l.delivered)} sur {qt(l.qty)}. Seul ce qui est livré entre en stock et s'ajoute à la dette.</p>}
    {p && (odd > 1.3 || odd < 0.7) && <p className="warn">{dt(Math.round(each!))} HT par {p.baseUnit}, contre {dt(Math.round(lastCost!))} à la dernière livraison. Vérifiez si le papier compte en {p.baseUnit} ou en boîte.</p>}
  </div>;
}

function NewProduct({ line, onClose, onSaved }: { line: DocLine; onClose: () => void; onSaved: (id: number) => void }) {
  const { settings, can, toast } = useSession();
  const [name, setName] = useState(line.label);
  const [unit, setUnit] = useState('pièce');
  const [price, setPrice] = useState<number | null>(null);
  return <FormModal title="Nouvel article" action="Créer l'article" onClose={onClose} onSubmit={async () => {
    const r = await post<{ id: number }>('/products', { name, baseUnit: unit, price: price ?? 0, vatRate: line.vat ?? settings.vatRate, minStock: 0, maxStock: 0, units: [], barcodes: [] });
    toast('Article créé'); onSaved(r.id); onClose();
  }}><Field wide label="Nom"><input required autoFocus value={name} onChange={e => setName(e.target.value)} /></Field>
    <Field label="Unité de base" hint="La plus petite que vous vendez : pièce, m, kg"><input required maxLength={30} value={unit} onChange={e => setUnit(e.target.value)} /></Field>
    {can('prices.write') && <Field label="Prix de vente TTC" hint="Peut être rempli plus tard"><Num money value={price} onChange={setPrice} /></Field>}</FormModal>;
}
