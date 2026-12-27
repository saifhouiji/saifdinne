import { get, set } from 'idb-keyval';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { Product } from '../../server/catalog.ts';
import type { Settings } from '../../server/db.ts';
import type { Paper, PrintJob } from '../../server/printing.ts';
import type { SaleInput } from '../../server/sales.ts';
import type { Permission } from '../../shared/permissions.ts';
import * as queue from './queue.ts';
import type { Waiting } from './queue.ts';

export type { Product, SaleInput, Settings, Waiting };
export type Row = Record<string, any>;
export interface Me { setup: boolean; /** Opened from outside the shop, where the server only lets administrators read. */ remote?: boolean; securePort?: number | null; /** Customers' projects from the showroom are turned on. */ projects?: boolean; /** The demonstration, with invented data. */ demo?: boolean; user: { id: number; name: string; permissions: Permission[] } | null; settings: Settings | null }
export interface Customer { id: number; name: string; phone: string; address: string; taxId: string; kind: 'individual' | 'pro'; creditLimit: number; note: string; active: boolean; balance: number }

export class ApiError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}
export const isOffline = (e: unknown) => e instanceof ApiError && e.code === 'offline';

/** crypto.randomUUID only exists on https and localhost; phones reach the shop PC over plain http. */
export const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');

/** A phone or a tablet: it scans with its camera and prints on the printer of the shop. */
export const touch = matchMedia('(pointer: coarse)').matches;

/** From outside, nothing stays on the device: a lost phone then holds no prices and no customers. */
let remote = false;

async function request(method: string, path: string, body?: unknown, stop?: AbortSignal, wait = 12_000) {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method, signal: AbortSignal.any([AbortSignal.timeout(wait), ...(stop ? [stop] : [])]), ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  } catch (e) {
    if (stop?.aborted) throw e;
    setOnline(false);
    throw new ApiError('offline', remote ? 'Le poste du magasin ne répond pas. Vérifiez qu\'il est allumé et relié à internet, puis rechargez la page.' : 'Le serveur HouijiStore ne répond pas. Vérifiez que le poste principal est allumé.');
  }
  if ([502, 503, 504].includes(res.status)) { setOnline(false); throw new ApiError('offline', 'Le serveur HouijiStore ne répond pas.'); }
  setOnline(true);
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && data?.code === 'login') { catalog = undefined; window.dispatchEvent(new Event('rackwell:login')); }
    throw new ApiError(data?.code ?? 'server', data?.message ?? "Une erreur s'est produite.");
  }
  return data;
}

/* A tiny store: connection state, plus a counter that makes every screen reload after a change. */
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(l => l());
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
let online = true, version = 0;
function setOnline(v: boolean) { if (v !== online) { online = v; emit(); } }
export const refresh = () => { version++; emit(); };
export const useOnline = () => useSyncExternalStore(subscribe, () => online);
const useVersion = () => useSyncExternalStore(subscribe, () => version);

/** Refusals because of a price, a credit limit or a till changed on another device. */
const STALE = ['price_changed', 'discount', 'no_price', 'credit_limit', 'no_cash_session'];

export const fetchMe = async () => { const me: Me = await request('GET', '/me'); remote = !!me.remote; return me; };
export async function post<T = Row>(path: string, body: unknown = {}, wait?: number): Promise<T> {
  const data = await request('POST', path, body, undefined, wait).catch(e => {
    // The server knows something that this screen does not, such as a new price: load it, so that trying again can work.
    if (e instanceof ApiError && STALE.includes(e.code)) refresh();
    throw e;
  });
  refresh();
  return data;
}

/** Nothing changes in the data, so these do not make the screens load again. */
export const sendToPrinter = (saleId: string, paper: Paper) => request('POST', '/print', { saleId, paper }) as Promise<{ ready: boolean }>;
export const fetchPrintJob = async (papers: string, stop: AbortSignal) => (await request('GET', `/print/next?papers=${papers}`, undefined, stop)).job as PrintJob | null;
export const fetchSale = (id: string) => request('GET', `/sales/${id}`) as Promise<Row>;

/** Loads data and reloads it after every change. With `keep`, the last copy is used when offline. */
export function useApi<T = Row>(path: string | null, keep = false) {
  const v = useVersion();
  const [state, setState] = useState<{ path: string | null; data?: T; error?: string }>({ path });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    const show = (s: { data?: T; error?: string }) => { if (live) setState(old => ({ path, data: s.data ?? (old.path === path ? old.data : undefined), error: s.error })); };
    request('GET', path).then((data: T) => { show({ data }); if (keep && !remote) set(path, data).catch(() => {}); }, async (e: Error) => {
      const saved = keep && isOffline(e) ? await get<T>(path).catch(() => undefined) : undefined;
      show(saved ? { data: saved } : { error: e.message });
    });
    return () => { live = false; };
  }, [path, v, tick, keep]);
  const reload = useCallback(() => setTick(t => t + 1), []);
  const current = state.path === path;
  return { data: current ? state.data : undefined, error: current ? state.error : undefined, reload };
}

/* ---- Articles: one shared copy, updated with what changed ---- */
interface Catalog { tag: string; products: Product[] }
let catalog: Catalog | undefined, catalogError: string | undefined;
let loading: Promise<void> | null = null, again = false, saving: ReturnType<typeof setTimeout> | undefined;

async function loadProducts() {
  try {
    const r: Catalog & { full: boolean } = await request('GET', `/products/changes?since=${encodeURIComponent(catalog?.tag ?? '')}`);
    if (r.full || !catalog) catalog = r;
    else if (r.products.length) {
      const all = new Map(catalog.products.map(p => [p.id, p]));
      const reorder = r.products.some(p => all.get(p.id)?.name !== p.name);
      for (const p of r.products) all.set(p.id, p);
      const products = [...all.values()];
      catalog = { tag: r.tag, products: reorder ? products.sort((a, b) => a.name.localeCompare(b.name, 'fr')) : products };
    }
    catalogError = undefined;
    // The copy for outages is large, so a busy till does not write it after each sale.
    if (!remote) saving ??= setTimeout(() => { saving = undefined; set('/products', catalog!.products).catch(() => {}); }, r.full ? 0 : 5000);
  } catch (e) {
    const saved = !catalog && isOffline(e) ? await get<Product[]>('/products').catch(() => undefined) : undefined;
    if (saved) catalog = { tag: '', products: saved };
    catalogError = catalog ? undefined : (e as Error).message;
  }
  emit();
}
/** Several screens ask at once: they share a request, and a change made meanwhile triggers one more. */
export function syncProducts() {
  if (loading) { again = true; return; }
  loading = loadProducts().finally(() => { loading = null; if (again) { again = false; syncProducts(); } });
}
/** The articles as the server has them now, for a comparison that must not use an old price. Without the server, the last copy. */
export async function freshProducts(): Promise<Product[]> {
  syncProducts();
  while (loading) await loading;
  return catalog?.products ?? [];
}
export function useProducts() {
  const v = useVersion();
  useEffect(syncProducts, [v]);
  const data = useSyncExternalStore(subscribe, () => catalog?.products);
  const error = useSyncExternalStore(subscribe, () => catalogError);
  return { data, error };
}
export const useCustomers = () => useApi<Customer[]>('/customers', true);

/* ---- Sales waiting for the server ---- */
let waiting: Waiting[] = [], recheck: ReturnType<typeof setTimeout> | undefined;
/** The list on screen is only a copy: the storage of the device decides. Sales being sent by an open tab are not waiting yet. */
export async function loadWaiting() {
  const list = await queue.all().catch(() => null);
  if (!list) return;
  const busy = list.filter(w => w.sendingUntil && w.sendingUntil > Date.now());
  waiting = list.filter(w => !busy.includes(w));
  emit();
  clearTimeout(recheck);
  if (busy.length) recheck = setTimeout(loadWaiting, Math.max(...busy.map(w => w.sendingUntil!)) - Date.now() + 500);
}
queue.onOtherTab(loadWaiting);
export const useWaiting = () => useSyncExternalStore(subscribe, () => waiting);
/** Made by this person, in this shop and not in the demo or another database opened at the same address. */
export const isOwn = (w: Waiting, userId: number, shop: string) => w.userId === userId && (!w.shop || !shop || w.shop === shop);
export const keepSale = async (w: Waiting) => { await queue.put(w); await loadWaiting(); };
export const dropSale = async (id: string) => { await queue.remove(id); await loadWaiting(); };
/** How long a sale being sent is left to the tab that made it: a little more than the longest request. */
export const SENDING = 15_000;

let sending = false;
/** Sends the sales kept on this device, in order. The sale id makes a repeated send harmless, also from two tabs at once. */
export async function sendWaiting(userId: number, shop: string) {
  if (sending) return;
  sending = true;
  let sent = 0;
  try {
    await loadWaiting();
    for (const w of waiting.filter(x => isOwn(x, userId, shop))) {
      try {
        await request('POST', '/sales', { ...w.sale, offline: true, madeAgo: Math.max(0, Date.now() - Date.parse(w.at)) });
      } catch (e) {
        if (isOffline(e) || (e as ApiError).code === 'login') break;
        const message = (e as Error).message;
        if (w.error !== message) await queue.put({ ...w, error: message });
        continue;
      }
      await queue.remove(w.sale.id);
      sent++;
    }
  } finally { sending = false; await loadWaiting(); if (sent) refresh(); }
}
