import { Minus, PauseCircle, Plus, Search, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { projectCode } from '../../../shared/showroom.ts';
import { lineTotal, normalize } from '../../../shared/units.ts';
import type { Seen } from '../../../server/sales.ts';
import { dropSale, freshProducts, isOffline, keepSale, post, SENDING, touch, uid, useApi, useCustomers, useProducts, type Customer, type Product, type Row, type SaleInput } from '../api.ts';
import { listPrice } from '../price.ts';
import { gapOf, PriceChange, type Gap } from '../price-change.tsx';
import { Invoice, Ticket } from '../print.tsx';
import { ScanButton, type Scanned } from '../scan.tsx';
import { codeOwners, readCode, searchProducts, sharedCode } from '../search.ts';
import { dateTime, dt, Empty, Field, FormModal, Loading, Loc, METHODS, Modal, Num, Picker, qt, qu, useAction, useSession } from '../ui.tsx';
import { CustomerForm } from './customers.tsx';
import { useShopPrint } from './printing.tsx';

export interface CartLine { key: string; productId: number | null; unitId: number | null; label: string; qty: number | null; /** Set only when someone typed a price. */ price: number | null; /** Shelf the goods were taken from, when the seller says so. */ locationId?: number | null; /** In a saved basket or quote: the price and the unit at that time. */ was?: Seen }
/** A saved basket, a quote, or a showroom project on its way to the counter. */
export interface SavedCart { id: number | null; kind: 'hold' | 'quote' | 'project'; number?: string; total: number; customer_id: number | null; cart: CartLine[]; /** Where the seller came from. */ back?: string }
/** What was announced to the customer, shown beside the basket until it is sold. */
interface Origin { name: string; total: number }

interface Basket { lines: CartLine[]; customerId: number | null; draftId: number | null; origin?: Origin | null }
const EMPTY: Basket = { lines: [], customerId: null, draftId: null };
/** The basket survives a reload, with its customer and the basket on hold it came from. */
function savedBasket(): Basket {
  // The page stopped while this sale was being sent. The sale is on the server or in the waiting list, so it must not be rung up again.
  if (sessionStorage.getItem('sending')) return EMPTY;
  const saved = JSON.parse(sessionStorage.getItem('cart') ?? 'null');
  return Array.isArray(saved) ? { ...EMPTY, lines: saved } : saved ?? EMPTY;
}

export function Pos({ banner }: { banner: boolean }) {
  const { settings, can, toast, print, user, projects } = useSession();
  const { data: products, error } = useProducts();
  const { data: customers } = useCustomers();
  const { data: cash } = useApi('/cash', true);
  const { data: drafts } = useApi<Row[]>('/drafts');
  const { state } = useLocation();
  const navigate = useNavigate();
  const [first] = useState(savedBasket);
  const [cart, setCart] = useState(first.lines);
  const [customerId, setCustomerId] = useState(first.customerId);
  const [draftId, setDraftId] = useState(first.draftId);
  const [origin, setOrigin] = useState(first.origin ?? null);
  const [changed, setChanged] = useState<Changed | null>(null);
  const customer = customers?.find(c => c.id === customerId) ?? null;
  const setCustomer = (c: Customer | null) => setCustomerId(c?.id ?? null);
  /** One id for one basket, so paying again after a lost answer is the same sale. */
  const saleId = useRef(uid());
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const [view, setView] = useState<'find' | 'cart'>('find');
  const [modal, setModal] = useState<'pay' | 'misc' | 'holds' | 'missed' | 'client' | null>(null);
  const [done, setDone] = useState<{ sale: Row; change: number; invoice: boolean; offline: boolean } | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const { run, busy } = useAction();
  const sendPrint = useShopPrint();
  useEffect(() => {
    sessionStorage.setItem('cart', JSON.stringify({ lines: cart, customerId, draftId, origin }));
    if (!cart.length) { sessionStorage.removeItem('sending'); setDraftId(null); setOrigin(null); }
  }, [cart, customerId, draftId, origin]);

  const load = (d: SavedCart, lines: CartLine[]) => { setCart(lines.map(l => ({ ...l, was: undefined }))); setCustomerId(d.customer_id); setDraftId(d.id); setOrigin(d.kind === 'hold' ? null : { name: nameOf(d), total: d.total }); saleId.current = uid(); setModal(null); setChanged(null); };
  /** Opens a saved basket. When a price moved since, the basket stays as it is until the seller has chosen. */
  const propose = async (d: SavedCart) => {
    const c = compare(d, await freshProducts(), customers?.find(x => x.id === d.customer_id)?.kind === 'pro');
    if (c.gaps.length || c.gone.length || c.today !== d.total) setChanged(c); else load(d, c.lines);
  };
  useEffect(() => {
    if (!state?.draft || !customers) return;
    const d = state.draft as SavedCart;
    navigate('/vente', { replace: true, state: null });
    if (cart.length && !confirm('Un panier est déjà en cours. Le remplacer ?')) return;
    void propose(d);
  }, [state, customers]);

  const byId = useMemo(() => new Map(products?.map(p => [p.id, p])), [products]);
  const results = useMemo(() => (products ? searchProducts(products, q) : []), [products, q]);
  const pro = customer?.kind === 'pro';
  const listOf = (l: CartLine) => { const p = l.productId ? byId.get(l.productId) : null; return p ? listPrice(p, l.unitId, pro) : 0; };
  const priceOf = (l: CartLine) => l.price ?? listOf(l);
  const total = cart.reduce((a, l) => a + lineTotal(l.qty ?? 0, priceOf(l)), 0);

  // A price changed on another device while its article is in the basket: the line follows, and the seller is told.
  const seen = useRef(byId);
  useEffect(() => {
    const before = seen.current;
    seen.current = byId;
    for (const l of cart) {
      const old = l.productId && before.get(l.productId), p = l.productId && byId.get(l.productId);
      if (!old || !p) continue;
      const was = listPrice(old, l.unitId, pro), is = listPrice(p, l.unitId, pro);
      if (was !== is) toast(`Le prix de « ${p.name} » a changé : ${dt(was)} → ${dt(is)}`, true);
    }
  }, [byId]);

  const add = (p: Product, unitId: number | null = null) => {
    if (!listPrice(p, unitId, pro) && !can('sales.discount')) return toast(`« ${p.name} » n'a pas encore de prix de vente.`, true);
    setCart(c => {
      const same = c.find(l => l.productId === p.id && l.unitId === unitId && l.price == null);
      return same ? c.map(l => (l === same ? { ...l, qty: (l.qty ?? 0) + 1000 } : l)) : [...c, { key: uid(), productId: p.id, unitId, label: p.name, qty: 1000, price: null }];
    });
  };
  const change = (key: string, patch: Partial<CartLine>) => setCart(c => c.map(l => (l.key === key ? { ...l, ...patch } : l)));
  const reset = () => { saleId.current = uid(); setCart([]); setCustomer(null); setDraftId(null); setOrigin(null); setQ(''); setView('find'); };
  /** The code on a customer's phone, from the showroom, opens their project. */
  const openProject = (text: string) => { const code = projects ? projectCode(text) : null; if (code) navigate(`/showroom/projets/${code}`); return code; };
  const enter = () => {
    if (openProject(q)) return;
    const hits = products ? codeOwners(products, q) : [], hit = hits[0];
    if (hits.length > 1) { toast(sharedCode(hits), true); search.current?.select(); return; }
    if (hit) { add(hit.product, hit.unitId); setQ(''); return; }
    if (/^\d{6,}$/.test(q.trim())) { toast(`Code-barres ${q.trim()} inconnu.`, true); search.current?.select(); return; }
    if (q.trim() && results[at]) { add(results[at]); search.current?.select(); }
  };

  const scan = (code: string): Scanned => {
    if (openProject(code)) return { ok: true, text: 'Projet du client', done: true };
    const r = readCode(products ?? [], code);
    if (!r.hit) return { ok: false, text: r.problem };
    const { product: p, unitId } = r.hit;
    if (!listPrice(p, unitId, pro) && !can('sales.discount')) return { ok: false, text: `« ${p.name} » n'a pas encore de prix de vente.` };
    add(p, unitId);
    const qty = (cart.find(l => l.productId === p.id && l.unitId === unitId && l.price == null)?.qty ?? 0) + 1000;
    return { ok: true, text: `${p.name} : ${qu(qty, p.units.find(u => u.id === unitId)?.name ?? p.baseUnit)} dans le panier` };
  };

  const ready = cart.length > 0 && (!customerId || !!customer) && cart.every(l => l.qty && priceOf(l) >= 0);
  const cashOpen = !!cash?.session;
  // A scanner types like a keyboard: send its characters to the search box wherever the focus is.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (modal || done) return;
      if (e.key === 'F2') { e.preventDefault(); search.current?.focus(); search.current?.select(); return; }
      if (e.key === 'F9') { e.preventDefault(); if (ready && cashOpen) setModal('pay'); return; }
      const el = document.activeElement;
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && !(el instanceof HTMLInputElement) && !(el instanceof HTMLSelectElement) && !(el instanceof HTMLTextAreaElement) && !(e.key === ' ' && el instanceof HTMLButtonElement)) search.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modal, done, ready, cashOpen]);

  if (!products) return <Loading error={error} />;

  const saleLines = () => cart.map(l => ({ productId: l.productId, unitId: l.unitId, label: l.label, qty: l.qty!, unitPrice: priceOf(l), listPrice: l.productId ? listOf(l) : undefined, locationId: l.locationId ?? null }));
  const paperLines = () => cart.map(l => { const p = l.productId ? byId.get(l.productId) : null; return { label: l.label, sku: p?.sku, unit_name: p ? p.units.find(u => u.id === l.unitId)?.name ?? p.baseUnit : 'pièce', qty: l.qty, unit_price: priceOf(l), vat_rate: p?.vatRate ?? settings.vatRate, total: lineTotal(l.qty!, priceOf(l)) }; });

  const finish = async (sale: SaleInput, grand: number, change: number) => {
    let number = '', offline = false;
    const paid = sale.payments.reduce((a, p) => a + p.amount, 0);
    const record = { sale, total: grand, at: new Date().toISOString(), userId: user.id, shop: settings.shopId };
    // Kept on this device before it is sent: if the browser stops now, the sale is sent when it starts again.
    const kept = await keepSale({ ...record, sendingUntil: Date.now() + SENDING }).then(() => true, () => false);
    if (kept) sessionStorage.setItem('sending', sale.id);
    const forget = async () => { sessionStorage.removeItem('sending'); await dropSale(sale.id).catch(() => {}); };
    try { number = (await post<{ number: string }>('/sales', sale)).number; } catch (e) {
      if (!isOffline(e)) { await forget(); throw e; }
      if (customer && !can('credit.override') && customer.balance + grand - paid > customer.creditLimit && paid < grand) { await forget(); throw new Error('Le plafond de crédit de ce client serait dépassé.'); }
      try { await keepSale(record); } catch {
        // The basket stays on screen with the same id, so trying again cannot record it twice.
        sessionStorage.removeItem('sending');
        throw new Error("Vente non enregistrée : le serveur ne répond pas et cet appareil ne peut pas la garder (mémoire pleine ou bloquée). Réessayez quand le serveur répond, ou notez-la sur papier.");
      }
      number = 'En attente';
      offline = true;
    }
    if (!offline) await dropSale(sale.id).catch(() => {});
    setDone({ change, offline, invoice: sale.docType === 'invoice', sale: { id: sale.id, number, at: new Date().toISOString(), customer: customer?.name, customer_address: customer?.address, customer_tax_id: customer?.taxId, project: sale.project, lines: paperLines(), total: grand, stamp: grand - total, credit: grand - paid, payments: sale.payments } });
    setModal(null);
    reset();
  };
  const hold = (kind: 'hold' | 'quote') => run(async () => {
    const { number } = await post<{ number: string }>('/drafts', { id: uid(), kind, customerId: customer?.id ?? null, total, cart: cart.map(l => { const u = byId.get(l.productId ?? 0)?.units.find(x => x.id === l.unitId); return l.productId ? { ...l, was: { price: priceOf(l), unit: u?.name ?? byId.get(l.productId)?.baseUnit ?? '', factor: u?.factor ?? 1000, list: listOf(l) } } : l; }), replaces: draftId });
    if (kind === 'quote') print(<Invoice title="Devis" shop={settings} sale={{ number, at: new Date().toISOString(), customer: customer?.name, customer_address: customer?.address, customer_tax_id: customer?.taxId, lines: paperLines(), vat: [], total, stamp: 0, credit: 0 }} />, 'a4');
    toast(kind === 'quote' ? `Devis ${number} enregistré` : 'Panier mis en attente');
    reset();
  });
  const holds = drafts?.filter(d => d.kind === 'hold') ?? [];

  return <>
    <div className={banner ? 'pos with-banner' : 'pos'}>
      <section className="pos-find" data-view={view}>
        <div className="pos-search"><Search size={21} /><input ref={search} autoFocus={!touch} aria-label="Chercher un article ou scanner un code" placeholder="Chercher ou scanner un article" value={q} autoComplete="off" enterKeyHint="search"
          onChange={e => { setQ(e.target.value); setAt(0); }}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); enter(); } else if (e.key === 'ArrowDown') { e.preventDefault(); setAt(Math.min(at + 1, results.length - 1)); } else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(at - 1, 0)); } else if (e.key === 'Escape') setQ(''); }} /></div>
        <div className="pos-tools">
          <ScanButton onCode={scan} />
          <button onClick={() => setModal('misc')}>Article divers</button>
          <button onClick={() => setModal('holds')}><PauseCircle size={17} />En attente{holds.length > 0 && <span className="count">{holds.length}</span>}</button>
          <button onClick={() => setModal('missed')}>Demande non servie</button>
        </div>
        {results.length ? <ul className="results">{results.map((p, i) => <li key={p.id} aria-current={(!!q && i === at) || undefined}><button onClick={() => add(p)}>
          <b>{p.name}</b><span className="price">{listPrice(p, null, pro) ? dt(listPrice(p, null, pro)) : <span className="warn">Prix à définir</span>}</span>
          <span className="meta">{p.sku}{p.stock.filter(s => s.qty > 0).slice(0, 3).map(s => <Loc key={s.locationId} code={s.code} />)}</span>
          <span className={p.qty <= 0 ? 'left bad' : 'left sub'}>{p.qty <= 0 ? 'Stock épuisé' : `${qu(p.qty, p.baseUnit)}`}</span></button></li>)}</ul>
          : <Empty title={products.length ? `Aucun article pour « ${q} »` : 'Le catalogue est vide'}>{products.length ? 'Essayez un autre nom, ou vendez-le comme article divers.' : 'Ajoutez vos articles avant de vendre.'}</Empty>}
      </section>

      <section className="cart" data-view={view}>
        <div className="cart-client">{customer
          ? <div className="client-line"><div><b>{customer.name}</b>{pro && <> <span className="badge">Pro</span></>}<div className="sub">{customer.balance > 0 ? `Doit ${dt(customer.balance)}` : 'Rien à payer'}{customer.creditLimit > 0 && `, plafond ${dt(customer.creditLimit)}`}</div></div><button className="link" onClick={() => setCustomer(null)}>Retirer</button></div>
          : <div className="client-line"><Picker label="Client" placeholder="Client de passage. Chercher un client" items={s => (customers ?? []).filter(c => c.active && normalize(`${c.name} ${c.phone}`).includes(normalize(s))).slice(0, 20)} onPick={setCustomer} render={c => <><b>{c.name}</b><span className="sub">{c.phone || (c.kind === 'pro' ? 'Professionnel' : 'Particulier')}</span></>} />
            {can('customers.write') && <button onClick={() => setModal('client')} aria-label="Nouveau client"><Plus size={17} /></button>}</div>}</div>
        {origin && cart.length > 0 && <div className={total === origin.total ? 'origin sub' : 'origin sub warn'}>{origin.name} : {dt(origin.total)}{total !== origin.total && `, écart ${gapOf(total - origin.total)}`}</div>}
        {cart.length ? <ul className="cart-lines">{cart.map(l => {
          const p = l.productId ? byId.get(l.productId) : null;
          const list = p ? listPrice(p, l.unitId, pro) : 0;
          const factor = p?.units.find(u => u.id === l.unitId)?.factor ?? 1000;
          const short = p && Math.round(((l.qty ?? 0) * factor) / 1000) > p.qty;
          const step = (n: number) => change(l.key, { qty: Math.max(1000, (l.qty ?? 0) + n) });
          return <li key={l.key}>
            <div className="top"><b>{l.label}</b><button className="icon" aria-label={`Retirer ${l.label}`} onClick={() => setCart(c => c.filter(x => x.key !== l.key))}><Trash2 size={16} /></button></div>
            <div className="edit">
              <button className="icon" aria-label="Moins" onClick={() => step(-1000)}><Minus size={16} /></button><Num small label={`Quantité de ${l.label}`} value={l.qty} allowZero={false} onChange={qty => change(l.key, { qty })} /><button className="icon" aria-label="Plus" onClick={() => step(1000)}><Plus size={16} /></button>
              {p && p.units.length > 0 ? <select aria-label="Unité" value={l.unitId ?? ''} onChange={e => change(l.key, { unitId: Number(e.target.value) || null, price: null })}><option value="">{p.baseUnit}</option>{p.units.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select> : <span className="sub">{p?.baseUnit ?? 'pièce'}</span>}
              <Num money label={`Prix de ${l.label}`} value={priceOf(l)} onChange={v => change(l.key, { price: v == null || v === list ? null : v })} />
              <span className="total">{dt(lineTotal(l.qty ?? 0, priceOf(l)), false)}</span>
            </div>
            {p && p.stock.filter(s => s.qty > 0).length > 1 && <label className="from sub">Pris à <select aria-label={`Emplacement de ${l.label}`} value={l.locationId ?? ''} onChange={e => change(l.key, { locationId: Number(e.target.value) || null })}><option value="">Automatique, magasin d'abord</option>{p.stock.filter(s => s.qty > 0).map(s => <option key={s.locationId} value={s.locationId}>{s.code} ({qt(s.qty)})</option>)}</select></label>}
            {short && <span className="sub warn">Le stock enregistré est de {qu(p.qty, p.baseUnit)}. La vente reste possible.</span>}
            {p && priceOf(l) < list && <span className="sub">Prix normal : {dt(list)}</span>}
          </li>; })}<li><button className="link" style={{ justifySelf: 'start' }} onClick={reset}>Vider le panier</button></li></ul> : <div style={{ flex: 1 }}><Empty title="Panier vide">Scannez un article ou touchez-le dans la liste.</Empty></div>}
        <div className="cart-foot">
          <div className="cart-total"><span>Total TTC</span><b>{dt(total)}</b></div>
          {cash && !cashOpen ? <button className="primary" onClick={() => navigate('/caisse')}>Ouvrir ma caisse pour vendre</button> : <button className="primary" disabled={!ready} onClick={() => setModal('pay')}>Encaisser (F9)</button>}
          <div className="row"><button disabled={!ready || busy} onClick={() => hold('hold')}>Mettre en attente</button><button disabled={!ready || busy} onClick={() => hold('quote')}>Faire un devis</button></div>
        </div>
      </section>
      <div className="pos-switch"><button aria-pressed={view === 'find'} onClick={() => setView('find')}>Articles</button><button aria-pressed={view === 'cart'} onClick={() => setView('cart')}>Panier {cart.length > 0 && <span className="count">{cart.length}</span>} {dt(total)}</button></div>
    </div>

    {changed && <PriceChange title="Le prix a changé" from={nameOf(changed.d)} before={changed.d.total} after={changed.today} gaps={changed.gaps} gone={changed.gone} note={changed.note} onClose={() => { const { back } = changed.d; setChanged(null); if (back) navigate(back); }}>
      <button className="primary" disabled={!changed.lines.length} onClick={() => load(changed.d, changed.lines)}>Continuer à {dt(changed.today)}</button></PriceChange>}
    {modal === 'pay' && <Pay total={total} stamp={settings.stampDuty} customer={customer} onClose={() => setModal(null)} onPay={(b, grand, change) => finish({ id: saleId.current, customerId: customer?.id ?? null, offline: false, draftId, lines: saleLines(), ...b }, grand, change)} />}
    {modal === 'misc' && <Misc onClose={() => setModal(null)} onAdd={(label, qty, price) => { setCart(c => [...c, { key: uid(), productId: null, unitId: null, label, qty, price }]); setModal(null); }} />}
    {modal === 'missed' && <Missed initial={q} onClose={() => setModal(null)} />}
    {modal === 'client' && <CustomerForm onClose={() => setModal(null)} />}
    {modal === 'holds' && <Modal title="Paniers en attente" onClose={() => setModal(null)}>{holds.length ? <table><tbody>{holds.map(d => <tr key={d.id}><td>{d.customer ?? 'Client de passage'}<span className="sub">{dateTime(d.at)}, {d.user}</span></td><td className="r">{dt(d.total)}</td><td className="r"><button disabled={cart.length > 0} title={cart.length ? "Terminez d'abord le panier en cours" : undefined} onClick={() => { setModal(null); void propose(d as SavedCart); }}>Reprendre</button></td></tr>)}</tbody></table> : <Empty title="Aucun panier en attente" />}</Modal>}
    {done && <Modal title={done.offline ? 'Vente gardée sur cet appareil' : 'Vente enregistrée'} onClose={() => setDone(null)}>
      {done.change > 0 ? <div className="due"><span>Monnaie à rendre</span><b>{dt(done.change)}</b></div> : <div className="due"><span>Total</span><b>{dt(done.sale.total)}</b></div>}
      <p className="sub" style={{ marginTop: 10 }}>{done.offline ? 'Elle sera envoyée dès que le serveur répondra. Gardez cette page ouverte.' : done.sale.number}{done.sale.credit > 0 && ` · ${dt(done.sale.credit)} ajoutés au compte du client`}</p>
      <footer>{touch ? <>
        {done.offline ? <span className="sub">Le ticket s'imprimera depuis « Ventes », une fois la vente envoyée.</span> : <button disabled={busy} onClick={() => run(() => sendPrint(done.sale.id, 'ticket'))}>Imprimer le ticket</button>}
        {done.invoice && !done.offline && <button disabled={busy} onClick={() => run(() => sendPrint(done.sale.id, 'invoice'))}>Imprimer la facture</button>}
      </> : done.invoice && !done.offline ? <button onClick={() => navigate(`/ventes/${done.sale.id}`)}>Voir la facture</button> : <button onClick={() => print(<Ticket sale={done.sale} shop={settings} />, 'ticket')}>Imprimer le ticket</button>}<button className="primary" autoFocus onClick={() => { setDone(null); if (!touch) setTimeout(() => search.current?.focus(), 0); }}>Client suivant</button></footer>
    </Modal>}
  </>;
}

const nameOf = (d: SavedCart) => d.kind === 'quote' ? `Devis ${d.number}` : d.kind === 'project' ? `Projet ${d.number}` : 'Panier en attente';
interface Changed { d: SavedCart; gaps: Gap[]; /** Articles or units that are not sold any more. */ gone: string[]; /** The basket at the prices of today, the only ones that a sale uses. */ lines: CartLine[]; today: number; note: string }
/** A saved basket beside the articles of today. A discount stays only while the price it was made on is the same. */
function compare(d: SavedCart, products: Product[], pro: boolean): Changed {
  const byId = new Map(products.map(p => [p.id, p])), gaps: Gap[] = [], gone: string[] = [], lines: CartLine[] = [], notes = new Set<string>();
  let today = 0;
  for (const l of d.cart) {
    const p = l.productId ? byId.get(l.productId) : null, u = p?.units.find(x => x.id === l.unitId);
    if (l.productId && (!p?.active || (l.unitId && !u))) { gone.push(l.label); continue; }
    const list = p ? listPrice(p, l.unitId, pro) : 0, unit = u?.name ?? p?.baseUnit ?? '', factor = u?.factor ?? 1000, box = !!p && !!l.was && l.was.factor !== factor;
    const price = !p || (l.was?.list === list && !box) ? l.price : null, now = price ?? list, was = l.was?.price ?? l.price;
    if (p && was == null) notes.add("Il date d'une version plus ancienne, qui ne gardait pas le prix de chaque article.");
    if (l.price != null && price == null && now !== was) notes.add('Une remise avait été accordée sur un ancien prix : elle est retirée.');
    if (box || (was != null && was !== now)) gaps.push({ label: l.label, qty: l.qty ?? 0, unit, was: was ?? now, now, box: box ? [qu(l.was!.factor, p!.baseUnit), qu(factor, p!.baseUnit)] : null });
    today += lineTotal(l.qty ?? 0, now);
    lines.push({ ...l, price });
  }
  return { d, gaps, gone, lines, today, note: [...notes].join(' ') };
}

type PayPart = SaleInput['payments'][number];
function Pay({ total, stamp, customer, onClose, onPay }: { total: number; stamp: number; customer: Customer | null; onClose: () => void; onPay: (b: { docType: 'ticket' | 'invoice'; project: string; payments: PayPart[] }, grand: number, change: number) => Promise<void> }) {
  const { run, busy } = useAction();
  const [docType, setDocType] = useState<'ticket' | 'invoice'>('ticket');
  const [project, setProject] = useState('');
  const [parts, setParts] = useState<PayPart[]>([]);
  const [method, setMethod] = useState<PayPart['method']>('cash');
  const [given, setGiven] = useState<number | null>(null);
  const [reference, setReference] = useState('');
  const [due, setDue] = useState('');
  const grand = total + (docType === 'invoice' ? stamp : 0);
  const left = grand - parts.reduce((a, p) => a + p.amount, 0);
  const change = method === 'cash' && given != null ? Math.max(0, given - left) : 0;
  const later = method === 'cheque' || method === 'bill';
  // An empty amount means the exact sum.
  const current = (): PayPart | null => { const amount = Math.min(given ?? left, left); return amount > 0 ? { method, amount, reference, dueDate: method === 'bill' ? due || null : null } : null; };
  const rest = left - (current()?.amount ?? 0);
  const blocked = (method === 'bill' && !due) || (later && !customer);
  const submit = (payments: PayPart[], back: number) => run(() => onPay({ docType, project, payments }, grand, back));
  const notes = method === 'cash' ? [5, 10, 20, 50, 100, 200].map(n => n * 1000).filter(n => n > left && n < left * 6 + 20_000).slice(0, 4) : [];
  return <Modal title="Encaisser" onClose={onClose}>
    <form onSubmit={e => { e.preventDefault(); const c = current(); submit(c ? [...parts, c] : parts, change); }}>
      <div className="due"><span>{parts.length ? 'Reste à payer' : 'À payer'}</span><b>{dt(left)}</b></div>
      {parts.map((p, i) => <p key={i} className="split sub">{METHODS[p.method]} : {dt(p.amount)} <button type="button" className="link" onClick={() => setParts(parts.filter((_, j) => j !== i))}>Annuler</button></p>)}
      <div className="methods" style={{ margin: '14px 0' }}>{(Object.keys(METHODS) as PayPart['method'][]).map(m => <button type="button" key={m} aria-pressed={m === method} onClick={() => { setMethod(m); setGiven(null); }}>{METHODS[m]}</button>)}</div>
      {later && !customer && <div className="notice warn">Choisissez d'abord un client pour un chèque ou une traite.</div>}
      <div className="grid">
        <Field label={method === 'cash' ? 'Reçu du client' : 'Montant'} hint={method === 'cash' ? 'Vide = montant exact' : undefined}><Num key={method + parts.length} money autoFocus value={given} onChange={setGiven} placeholder={dt(left, false)} /></Field>
        {method === 'cash' ? <div className="field"><span>Monnaie à rendre</span><b style={{ fontSize: 24, lineHeight: '40px' }}>{dt(change)}</b></div> : <Field label={later ? 'Numéro' : 'Référence'}><input value={reference} onChange={e => setReference(e.target.value)} /></Field>}
        {method === 'bill' && <Field label="Échéance"><input type="date" required value={due} onChange={e => setDue(e.target.value)} /></Field>}
        {notes.length > 0 && <div className="actions wide">{notes.map(n => <button type="button" key={n} onClick={() => setGiven(n)}>{qt(n)}</button>)}</div>}
        {customer && <><label className="check"><input type="checkbox" checked={docType === 'invoice'} onChange={e => setDocType(e.target.checked ? 'invoice' : 'ticket')} />Faire une facture</label><Field label="Chantier (facultatif)"><input value={project} onChange={e => setProject(e.target.value)} /></Field></>}
      </div>
      {rest > 0 && !customer && <div className="notice warn" style={{ marginTop: 14 }}>Il manque {dt(rest)}. Ajoutez un autre paiement, ou choisissez un client pour lui faire crédit.</div>}
      <footer>
        {rest > 0 && <button type="button" disabled={blocked} onClick={() => { setParts([...parts, current()!]); setGiven(null); setReference(''); }}>Autre paiement</button>}
        {customer && <button type="button" disabled={busy} onClick={() => submit(parts, 0)}>Mettre {dt(left)} à crédit</button>}
        <button className="primary" disabled={busy || blocked || (rest > 0 && !customer)}>{rest > 0 && customer ? `Valider, ${dt(rest)} à crédit` : 'Valider le paiement'}</button>
      </footer>
    </form>
  </Modal>;
}

function Misc({ onClose, onAdd }: { onClose: () => void; onAdd: (label: string, qty: number, price: number) => void }) {
  const [label, setLabel] = useState('');
  const [qty, setQty] = useState<number | null>(1000);
  const [price, setPrice] = useState<number | null>(null);
  return <FormModal title="Article divers" action="Ajouter au panier" onClose={onClose} disabled={!label.trim() || !qty || !price} onSubmit={async () => onAdd(label.trim(), qty!, price!)}>
    <Field wide label="Description" hint="Pour un article absent du catalogue. Son stock ne sera pas suivi."><input autoFocus value={label} onChange={e => setLabel(e.target.value)} /></Field>
    <Field label="Quantité"><Num value={qty} onChange={setQty} /></Field><Field label="Prix TTC"><Num money value={price} onChange={setPrice} /></Field>
  </FormModal>;
}
function Missed({ initial, onClose }: { initial: string; onClose: () => void }) {
  const { toast } = useSession();
  const [label, setLabel] = useState(initial);
  return <FormModal title="Demande non servie" action="Enregistrer" onClose={onClose} disabled={!label.trim()} onSubmit={async () => { await post('/missed-sales', { label }); toast('Demande notée'); onClose(); }}>
    <Field wide label="Que voulait le client ?" hint="Sert à savoir quoi commander ou ajouter au catalogue."><input autoFocus value={label} onChange={e => setLabel(e.target.value)} /></Field>
  </FormModal>;
}
