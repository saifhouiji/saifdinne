import { BarChart3, Boxes, ClipboardList, Home, LogOut, Map as MapIcon, Menu, Printer, Receipt, Settings as Gear, ShoppingCart, Sofa, Truck, Users, Wallet } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import type { Permission } from '../../shared/permissions.ts';
import { fetchMe, isOffline, isOwn, loadWaiting, post, sendWaiting, syncProducts, useOnline, useWaiting, type Me } from './api.ts';
import { Admin } from './pages/admin.tsx';
import { Cash } from './pages/cash.tsx';
import { Customers, CustomerPage } from './pages/customers.tsx';
import { DocumentPage } from './pages/documents.tsx';
import { HomePage } from './pages/home.tsx';
import { Pos } from './pages/pos.tsx';
import { Printing } from './pages/printing.tsx';
import { ImportPage, ProductPage, Products } from './pages/products.tsx';
import { Purchases } from './pages/purchases.tsx';
import { Reports } from './pages/reports.tsx';
import { SalePage, Sales } from './pages/sales.tsx';
import { ProjectPage, ShowroomPage } from './pages/showroom.tsx';
import { Stock } from './pages/stock.tsx';
import { Logo } from './logo.tsx';
import { Field, Loading, SessionContext } from './ui.tsx';

const Plan = lazy(() => import('./pages/plan.tsx'));

/** All that `can` allows from outside the shop: the server refuses the rest. */
const LOOKING: Permission[] = ['costs.view', 'finance.view'];
/** Selling and the page of the printers have nothing to show to someone who only looks. */
const AT_SHOP = ['/vente', '/impression'];
const NAV: [string, string, typeof Home, Permission | null][] = [
  ['/', 'Accueil', Home, null], ['/vente', 'Comptoir', ShoppingCart, 'sales.sell'], ['/caisse', 'Caisse', Wallet, 'cash.use'], ['/ventes', 'Ventes', Receipt, 'sales.sell'],
  ['/articles', 'Articles', Boxes, null], ['/achats', 'Achats', Truck, 'stock.receive'], ['/stock', 'Stock', ClipboardList, 'stock.move'], ['/plan', 'Plan', MapIcon, null],
  ['/clients', 'Clients', Users, null], ['/showroom', 'Showroom', Sofa, 'showroom.write'], ['/impression', 'Impression', Printer, 'sales.sell'], ['/rapports', 'Rapports', BarChart3, 'finance.view'], ['/reglages', 'Réglages', Gear, 'admin'],
];

export function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const m = await fetchMe();
      setMe(m);
      setError('');
      if (m.user && !m.remote) localStorage.setItem('me', JSON.stringify(m)); else localStorage.removeItem('me');
    } catch (e) {
      const saved = localStorage.getItem('me');
      if (isOffline(e) && saved) setMe(JSON.parse(saved)); else setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    load();
    loadWaiting();
    // Asks the browser not to erase the waiting sales when the disk is nearly full.
    navigator.storage?.persist?.().catch(() => {});
    const out = () => { localStorage.removeItem('me'); setMe(m => (m ? { ...m, user: null } : m)); };
    window.addEventListener('rackwell:login', out);
    return () => window.removeEventListener('rackwell:login', out);
  }, [load]);
  if (error) return <div className="gate"><form onSubmit={e => { e.preventDefault(); load(); }}><h1>Connexion impossible</h1><p>{error}</p><button className="primary">Réessayer</button></form></div>;
  if (!me) return <Loading />;
  if (me.setup) return <Gate setup onDone={load} />;
  if (!me.user || !me.settings) return <Gate remote={me.remote} onDone={load} />;
  return <Shell key={me.user.id} me={me} reloadMe={load} />;
}

function Gate({ setup, remote, onDone }: { setup?: boolean; remote?: boolean; onDone: () => void }) {
  const [f, setF] = useState({ shopName: '', name: '', username: '', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const bind = (k: keyof typeof f) => ({ value: f[k], onChange: (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value }), required: true });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try { await post(setup ? '/setup' : '/login', f); onDone(); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  return <div className="gate"><form onSubmit={submit}>
    <div><Logo /><h1>{setup ? 'Bienvenue dans HouijiStore' : 'HouijiStore'}</h1><p className="sub">{setup ? "Créez le compte de l'administrateur. Vous ajouterez les employés ensuite." : remote ? 'Consultation hors du magasin, réservée aux administrateurs. Rien ne peut y être modifié.' : 'Connectez-vous avec votre compte personnel.'}</p></div>
    {setup && <><Field label="Nom du magasin"><input {...bind('shopName')} autoFocus /></Field><Field label="Votre nom"><input {...bind('name')} /></Field></>}
    <Field label="Identifiant"><input {...bind('username')} autoFocus={!setup} autoCapitalize="none" autoComplete="username" /></Field>
    <Field label="Mot de passe" hint={setup ? '8 caractères au minimum' : undefined}><input type="password" {...bind('password')} autoComplete={setup ? 'new-password' : 'current-password'} /></Field>
    {error && <div className="notice bad" role="alert" style={{ margin: 0 }}>{error}</div>}
    <button className="primary" disabled={busy}>{setup ? 'Créer le compte' : 'Se connecter'}</button>
  </form></div>;
}

function Shell({ me, reloadMe }: { me: Me; reloadMe: () => void }) {
  const user = me.user!, shop = me.settings!.shopId;
  const [toasts, setToasts] = useState<{ id: number; text: string; bad?: boolean }[]>([]);
  const [paper, setPaper] = useState<{ node: ReactNode; page: string; done: () => void } | null>(null);
  const [menu, setMenu] = useState(false);
  const online = useOnline();
  const waiting = useWaiting();
  const { pathname } = useLocation();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { setMenu(false); }, [pathname]);

  const session = useMemo(() => {
    const perms = new Set(user.permissions), remote = !!me.remote;
    return {
      user, settings: me.settings!, securePort: me.securePort ?? null, projects: !!me.projects, demo: !!me.demo, reloadMe, remote, sees: (p: Permission) => perms.has(p), can: (p: Permission) => perms.has(p) && (!remote || LOOKING.includes(p)),
      toast: (text: string, bad?: boolean) => {
        const id = Math.random();
        setToasts(t => [...t.slice(-2), { id, text, bad }]);
        setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), bad ? 7000 : 3500);
      },
      print: (node: ReactNode, page: 'ticket' | 'a4' | 'label') => new Promise<void>(done => setPaper({ node, page, done })),
    };
  }, [me, reloadMe, user]);

  // Toasts sit in the top layer so an open dialog never hides them.
  useEffect(() => { const el = box.current; if (!el) return; if (el.matches(':popover-open')) el.hidePopover(); if (toasts.length) el.showPopover(); }, [toasts]);
  useEffect(() => {
    if (!paper) return;
    const done = () => { setPaper(null); paper.done(); };
    window.addEventListener('afterprint', done);
    const t = setTimeout(() => window.print(), 80);
    return () => { clearTimeout(t); window.removeEventListener('afterprint', done); };
  }, [paper]);
  useEffect(() => {
    if (!waiting.length && online) return;
    const tick = () => (waiting.some(w => isOwn(w, user.id, shop)) ? sendWaiting(user.id, shop) : fetchMe().catch(() => {}));
    const t = setInterval(tick, 8000);
    return () => clearInterval(t);
  }, [waiting, online, user.id, shop]);

  // Prices and stock change on other devices too. Only the differences are loaded.
  useEffect(() => {
    const follow = () => { if (document.visibilityState === 'visible') syncProducts(); };
    const t = setInterval(follow, 20_000);
    document.addEventListener('visibilitychange', follow);
    window.addEventListener('focus', follow);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', follow); window.removeEventListener('focus', follow); };
  }, []);

  const items = NAV.filter(([to, , , p]) => (!session.remote || !AT_SHOP.includes(to)) && (!p || session.sees(p) || (to === '/showroom' && session.projects && session.can('sales.sell'))));
  const mine = waiting.filter(w => isOwn(w, user.id, shop));
  return <SessionContext.Provider value={session}>
    <div className="shell">
      <div className="menu-button"><button aria-label="Menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><Menu /></button>{items.find(([to]) => (to === '/' ? pathname === '/' : pathname === to || pathname.startsWith(`${to}/`)))?.[1] ?? 'HouijiStore'}</div>
      <nav className={menu ? 'rail open' : 'rail'} aria-label="Menu principal">
        <div className="brand"><Logo />HouijiStore</div>
        {items.map(([to, label, Icon]) => <NavLink key={to} to={to} end={to === '/' || to === '/vente'} onClick={() => setMenu(false)}><Icon size={19} />{label}</NavLink>)}
        <div className="who"><b>{user.name}</b><span>{me.settings!.shopName}</span>
          <button onClick={() => { if (mine.length && !confirm('Des ventes attendent encore d\'être envoyées depuis cet appareil. Se déconnecter quand même ?')) return; post('/logout').catch(() => {}).finally(() => { localStorage.removeItem('me'); location.assign('/'); }); }}><LogOut size={16} />Se déconnecter</button></div>
      </nav>
      <main>
        {session.remote && <div className="banner look" role="note">Hors du magasin : consultation seulement.</div>}
        {(!online || mine.length > 0) && <div className="banner" role="status">{!online ? session.remote ? 'Le poste du magasin ne répond pas. Vérifiez qu\'il est allumé et relié à internet, puis rechargez la page.' : 'Serveur injoignable. Le comptoir fonctionne encore : les ventes sont gardées sur cet appareil.' : ''} {mine.length > 0 && <NavLink to="/ventes">{mine.length} vente{mine.length > 1 ? 's' : ''} en attente d'envoi</NavLink>}</div>}
        <Suspense fallback={<Loading />}>
          <Routes>
            <Route path="/" element={<HomePage />} />
            {!session.remote && <Route path="/vente" element={<Pos banner={!online || mine.length > 0} />} />}
            <Route path="/caisse" element={<Cash />} />
            <Route path="/ventes" element={<Sales />} />
            <Route path="/ventes/:id" element={<SalePage />} />
            <Route path="/articles" element={<Products />} />
            <Route path="/articles/import" element={<ImportPage />} />
            <Route path="/articles/:id" element={<ProductPage />} />
            <Route path="/achats" element={<Purchases />} />
            <Route path="/achats/documents/:id" element={<DocumentPage />} />
            <Route path="/stock" element={<Stock />} />
            <Route path="/plan" element={<Plan />} />
            <Route path="/clients" element={<Customers />} />
            <Route path="/clients/:id" element={<CustomerPage />} />
            <Route path="/showroom" element={<ShowroomPage />} />
            <Route path="/showroom/projets/:code" element={<ProjectPage />} />
            {!session.remote && <Route path="/impression" element={<Printing />} />}
            <Route path="/rapports" element={<Reports />} />
            <Route path="/reglages" element={<Admin />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </main>
    </div>
    <div className="toasts" popover="manual" ref={box} role="status">{toasts.map(t => <div key={t.id} className={t.bad ? 'bad' : ''}>{t.text}</div>)}</div>
    {paper && <div className={`paper ${paper.page}`}>{paper.node}</div>}
  </SessionContext.Provider>;
}
