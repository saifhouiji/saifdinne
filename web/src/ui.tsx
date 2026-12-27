import { X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Permission } from '../../shared/permissions.ts';
import { formatMoney, formatQty, formatQtyUnit, normalize, parseMilli } from '../../shared/units.ts';
import { touch, type Me, type Product, type Settings } from './api.ts';
import { ScanButton, type Scanned } from './scan.tsx';
import { codeOwners, readCode, searchProducts, sharedCode } from './search.ts';

export { formatMoney as dt, formatQty as qt, formatQtyUnit as qu };

interface Session { user: NonNullable<Me['user']>; settings: Settings; /** May do it. From outside the shop, true only for permissions to look. */ can: (p: Permission) => boolean; /** May look at what this permission covers, also from outside. */ sees: (p: Permission) => boolean; remote: boolean; toast: (text: string, bad?: boolean) => void; print: (node: ReactNode, page: 'ticket' | 'a4' | 'label') => Promise<void>; securePort: number | null; projects: boolean; demo: boolean; reloadMe: () => void }
export const SessionContext = createContext<Session>(null!);
export const useSession = () => useContext(SessionContext);

export const date = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { timeZone: 'Africa/Tunis', day: '2-digit', month: '2-digit', year: 'numeric' });
export const dateTime = (iso: string) => new Date(iso).toLocaleString('fr-FR', { timeZone: 'Africa/Tunis', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
export const today = (offset = 0) => new Date(Date.now() + 3600_000 + offset * 864e5).toISOString().slice(0, 10);

/** Wraps an action: blocks double clicks and shows the server's message when it fails. */
export function useAction() {
  const { toast } = useSession();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const run = async (fn: () => Promise<unknown>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try { await fn(); } catch (e) { toast((e as Error).message, true); } finally { lock.current = false; setBusy(false); }
  };
  return { busy, run };
}

export function Page({ title, actions, children, wide }: { title: ReactNode; actions?: ReactNode; children: ReactNode; wide?: boolean }) {
  return <div className={wide ? 'page wide' : 'page'}><header className="page-head"><h1>{title}</h1>{actions && <div className="actions">{actions}</div>}</header>{children}</div>;
}
export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: [T, string, number?][] }) {
  return <div className="tabs" role="tablist">{items.map(([v, label, n]) => <button key={v} role="tab" aria-selected={v === value} onClick={() => onChange(v)}>{label}{n ? <span className="count">{n}</span> : null}</button>)}</div>;
}
export function Field({ label, hint, children, wide }: { label: string; hint?: string; children: ReactNode; wide?: boolean }) {
  return <label className={wide ? 'field wide' : 'field'}><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}
export function Modal({ title, onClose, children, size }: { title: string; onClose: () => void; children: ReactNode; size?: 'large' }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => { ref.current?.showModal(); }, []);
  return createPortal(
    <dialog ref={ref} className={size} aria-labelledby={id} onCancel={e => { e.preventDefault(); onClose(); }}>
      <header><h2 id={id}>{title}</h2><button className="icon" aria-label="Fermer" onClick={onClose}><X size={20} /></button></header>
      <div className="modal-body">{children}</div>
    </dialog>, document.body);
}
/** A form in a dialog with one clear action. */
export function FormModal({ title, action, onClose, onSubmit, children, size, disabled }: { title: string; action: string; onClose: () => void; onSubmit: () => Promise<unknown>; children: ReactNode; size?: 'large'; disabled?: boolean }) {
  const { busy, run } = useAction();
  return <Modal title={title} onClose={onClose} size={size}>
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); run(onSubmit); }}>
      <div className="grid">{children}</div>
      <footer><button type="button" onClick={onClose}>Annuler</button><button className="primary" disabled={busy || disabled}>{action}</button></footer>
    </form>
  </Modal>;
}

/** Number typed by hand, kept as thousandths. Accepts a comma or a point. */
export function Num({ value, onChange, money, autoFocus, placeholder, required, label, small, allowZero = true, readOnly }: { value: number | null; onChange: (v: number | null) => void; money?: boolean; autoFocus?: boolean; placeholder?: string; required?: boolean; label?: string; small?: boolean; allowZero?: boolean; readOnly?: boolean }) {
  const show = (v: number | null) => (v == null ? '' : money ? formatMoney(v, false) : formatQty(v));
  const [text, setText] = useState(show(value));
  const last = useRef(value);
  const ref = useRef<HTMLInputElement>(null);
  if (value !== last.current) { last.current = value; const t = show(value); if (parseMilli(text) !== value) setText(t); }
  const check = (t: string) => {
    const v = t.trim() ? parseMilli(t) : null;
    ref.current?.setCustomValidity(t.trim() && (v == null || v < 0 || (!allowZero && v === 0)) ? 'Entrez un nombre valide, par exemple 12,500' : '');
    return v;
  };
  const input = <input ref={ref} className={small ? 'num small' : 'num'} inputMode="decimal" autoComplete="off" aria-label={label} value={text} autoFocus={autoFocus} placeholder={placeholder} required={required} readOnly={readOnly}
    onFocus={e => e.target.select()} onBlur={() => { const v = check(text); if (v != null) setText(show(v)); }}
    onChange={e => { setText(e.target.value); const v = check(e.target.value); last.current = v; onChange(v != null && v < 0 ? null : v); }} />;
  return money ? <span className="money">{input}<i>DT</i></span> : input;
}

/** Location codes look like the yellow labels on the shelves, everywhere in the app. */
export const Loc = ({ code }: { code: string }) => <span className="loc">{code}</span>;
export const Badge = ({ tone, children }: { tone?: 'good' | 'warn' | 'bad'; children: ReactNode }) => <span className={`badge ${tone ?? ''}`}>{children}</span>;
export function Empty({ title, children }: { title: string; children?: ReactNode }) { return <div className="empty"><strong>{title}</strong>{children && <p>{children}</p>}</div>; }
export function Loading({ error }: { error?: string }) { return error ? <div className="notice bad">{error}</div> : <div className="loading" role="status">Chargement…</div>; }

export function Picker<T>({ items, render, onPick, placeholder, autoFocus, label, none }: { /** Shown when the list is empty. */ none?: (q: string) => string; items: (q: string) => T[]; render: (t: T) => ReactNode; onPick: (t: T, q: string) => void; placeholder: string; autoFocus?: boolean; label?: string }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const list = open ? items(q) : [];
  const pick = (t: T) => { onPick(t, q); setQ(''); setOpen(false); };
  return <div className="picker" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
    <input role="combobox" aria-expanded={open} aria-label={label ?? placeholder} value={q} placeholder={placeholder} autoFocus={autoFocus} autoComplete="off" onFocus={() => setOpen(true)}
      onChange={e => { setQ(e.target.value); setAt(0); setOpen(true); }}
      onKeyDown={e => {
        if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setAt(a => Math.min(a + 1, list.length - 1)); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(a => Math.max(a - 1, 0)); }
        else if (e.key === 'Enter') { e.preventDefault(); if (list[at]) pick(list[at]); }
        else if (e.key === 'Escape' && open) { e.stopPropagation(); e.preventDefault(); setOpen(false); }
      }} />
    {open && <ul role="listbox">{list.map((t, i) => <li key={i} role="option" aria-selected={i === at} tabIndex={-1} onMouseDown={e => e.preventDefault()} onClick={() => pick(t)}>{render(t)}</li>)}
      {!list.length && <li className="none">{none?.(q) ?? 'Aucun résultat'}</li>}</ul>}
  </div>;
}
export function ProductPicker({ products, onPick, autoFocus, placeholder = 'Nom, référence ou code-barres' }: { products: Product[]; onPick: (p: Product, unitId: number | null) => void; autoFocus?: boolean; placeholder?: string }) {
  const scan = (code: string): Scanned => {
    const r = readCode(products, code);
    if (!r.hit) return { ok: false, text: r.problem };
    onPick(r.hit.product, r.hit.unitId);
    return { ok: true, text: r.hit.product.name, done: true };
  };
  // A scanner presses Enter at once, which takes the first line: so an exact code comes first, and a shared one gives no line at all.
  const items = (q: string) => {
    const hits = codeOwners(products, q);
    if (hits.length > 1) return [];
    const list = searchProducts(products, q, 30), exact = hits[0]?.product;
    return exact ? [exact, ...list.filter(p => p !== exact)] : list;
  };
  return <div className="with-scan"><Picker autoFocus={autoFocus && !touch} placeholder={placeholder} items={items} none={q => { const hits = codeOwners(products, q); return hits.length > 1 ? sharedCode(hits) : 'Aucun résultat'; }}
    onPick={(p, q) => { const hits = codeOwners(products, q); onPick(p, hits.length === 1 && hits[0]!.product === p ? hits[0]!.unitId : null); }}
    render={p => <><b>{p.name}</b><span className="sub">{p.sku} · {formatQtyUnit(p.qty, p.baseUnit)}</span></>} /><ScanButton small label="Scanner un article" onCode={scan} /></div>;
}
export function LocationPicker({ locations, value, onChange, label = 'Emplacement' }: { locations: { id: number; code: string }[]; value: number | null; onChange: (id: number) => void; label?: string }) {
  const current = locations.find(l => l.id === value);
  const scan = (code: string): Scanned => {
    const l = locations.find(x => normalize(x.code) === normalize(code));
    if (l) onChange(l.id);
    return l ? { ok: true, text: l.code, done: true } : { ok: false, text: `${code} n'est pas un emplacement.` };
  };
  const items = useMemo(() => (q: string) => locations.filter(l => normalize(l.code).includes(normalize(q))).slice(0, 40), [locations]);
  return <div className="chosen">{current && <Loc code={current.code} />}<Picker label={label} placeholder={current ? 'Changer' : 'Code, ex. A01-02-N3'} items={items} render={l => <Loc code={l.code} />} onPick={l => onChange(l.id)} /><ScanButton small label="Scanner un emplacement" onCode={scan} /></div>;
}

/** Bars for daily totals. One series, so the title names it and there is no legend. */
export function DayBars({ days }: { days: { day: string; total: number; n: number }[] }) {
  const [hover, setHover] = useState<number | null>(null);
  // On a phone the bars keep a width that a finger can touch, and the latest day shows first.
  const end = useCallback((el: HTMLDivElement | null) => { if (el) el.scrollLeft = el.scrollWidth; }, []);
  const highest = Math.max(1, ...days.map(d => d.total));
  const shown = hover != null ? days[hover] : days.at(-1);
  if (!shown) return null;
  const label = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
  return <figure className="bars">
    <figcaption>{label(shown.day)} : <b>{formatMoney(shown.total)}</b>, {shown.n} vente{shown.n > 1 ? 's' : ''}</figcaption>
    <div className="days" ref={end}><div className="plot">{days.map((d, i) => <button type="button" key={d.day} aria-label={`${label(d.day)} : ${formatMoney(d.total)}`} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onMouseLeave={() => setHover(null)} onBlur={() => setHover(null)}>
      <i style={{ height: `${(d.total / highest) * 100}%` }} /></button>)}</div>
    <div className="axis"><span>{label(days[0]!.day)}</span><span>{days.length > 1 && label(days.at(-1)!.day)}</span></div></div>
  </figure>;
}
export const METHODS: Record<string, string> = { cash: 'Espèces', card: 'Carte', transfer: 'Virement', cheque: 'Chèque', bill: 'Traite' };
