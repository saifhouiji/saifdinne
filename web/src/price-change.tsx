import type { ReactNode } from 'react';
import { formatMoney } from '../../shared/units.ts';
import { dt, Modal, qu } from './ui.tsx';

/** A line whose price or unit is no longer what was announced. */
export interface Gap { label: string; qty: number; unit: string; was: number; now: number; /** What one unit held, and holds. */ box: [string, string] | null }
export const gapOf = (difference: number) => `${difference > 0 ? '+' : ''}${formatMoney(difference)}`;

/** An amount that a customer was told is not today's amount. Both are shown, and nothing happens before the seller chooses. */
export function PriceChange({ title, from, before, after, gaps, gone = [], note, onClose, children }: { title: string; from: string; before: number; after: number; gaps: Gap[]; gone?: string[]; note?: string; onClose: () => void; children: ReactNode }) {
  return <Modal title={title} onClose={onClose}>
    <dl className="change"><dt>{from}</dt><dd>{dt(before)}</dd><dt>Aujourd'hui</dt><dd>{dt(after)}</dd><dt>Écart</dt><dd><b>{gapOf(after - before)}</b></dd></dl>
    {gaps.length > 0 && <ul className="gaps">{gaps.map((g, i) => <li key={i}><b>{g.label}</b>, {qu(g.qty, g.unit)}
      {g.was !== g.now && <span className="sub">Prix : {dt(g.was)} avant, {dt(g.now)} maintenant</span>}
      {g.box && <span className="sub warn">{g.unit} : {g.box[0]} avant, {g.box[1]} maintenant. Vérifiez la quantité.</span>}</li>)}</ul>}
    {gone.length > 0 && <div className="notice warn">Plus en vente, à remplacer : {gone.join(', ')}.</div>}
    {note && <p className="sub">{note}</p>}
    <footer><button onClick={onClose}>Annuler</button>{children}</footer>
  </Modal>;
}
