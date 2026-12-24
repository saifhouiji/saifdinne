import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Focus } from 'lucide-react';
import type { DocumentDetail, Documents } from '../../../server/documents.ts';
import { emptyLine, lineProblem, type Box, type DocLine } from '../../../shared/documents.ts';
import { dt, Modal, qt } from '../ui.tsx';

type Proposal = Awaited<ReturnType<Documents['strip']>>;
type Photo = DocumentDetail['pages'][number];

export function Strip({ file, box }: { file: string; box: Box }) {
  const [size, setSize] = useState<[number, number] | null>(null);
  const w = box.x1 - box.x0, h = box.y1 - box.y0;
  if (w <= 0 || h <= 0) return null;
  return <div className="strip-view"><div className="strip" style={{ aspectRatio: size ? `${w * size[0]} / ${h * size[1]}` : '12 / 1' }}><img alt="Ligne sur le papier" src={`/api/documents/photos/${file}`} onLoad={e => setSize([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])}
    style={{ width: `${100 / w}%`, transform: `translate(${-box.x0 * 100}%, ${-box.y0 * 100}%)` }} /></div></div>;
}

/** Isolate one line without altering the source, the header, or any other lines. */
export function SelectLine({ page, lines, vision, read, onClose, add, go }: {
  page: Photo; lines: DocLine[]; vision: boolean; read: (top: number, bottom: number, ai: boolean) => Promise<Proposal>;
  onClose: () => void; add: (l: DocLine, index?: number) => void; go: (index: number) => void;
}) {
  const [center, setCenter] = useState(500);
  const [height, setHeight] = useState(55);
  const [proposal, setProposal] = useState<Proposal>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const y0 = Math.min(1000 - height, Math.max(0, center - height / 2)) / 1000;
  const box = { x0: 0, x1: 1, y0, y1: y0 + height / 1000 };
  const covering = lines.flatMap((l, i) => {
    if (l.page !== page.id || !l.box) return [];
    const overlap = Math.min(l.box.y1, box.y1) - Math.max(l.box.y0, box.y0);
    return overlap >= Math.min(box.y1 - box.y0, l.box.y1 - l.box.y0) * 0.5 ? [i] : [];
  });
  const existing = covering[0];
  const current = existing == null ? null : lines[existing];
  const scroller = useRef<HTMLDivElement>(null);
  const reveal = () => {
    const el = scroller.current;
    if (el) el.scrollTop = (box.y0 + box.y1) * el.scrollHeight / 2 - el.clientHeight / 2;
  };
  useEffect(reveal, [center, height]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const move = (v: number, h = height) => {
    setPicked(new Set()); setProposal(undefined); setError(''); setCenter(Math.max(0, Math.min(1000, v))); setHeight(h);
  };
  const request = async (ai: boolean) => {
    setPicked(new Set()); setBusy(true); setError(''); setProposal(undefined);
    try { setProposal(await read(y0, box.y1, ai)); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const line = proposal?.line;
  const draft = { ...emptyLine(), ...line, uncertain: true, page: page.id, box };
  const problem = line && lineProblem(draft);
  const fields = [['label', 'Désignation'], ['ref', 'Référence'], ['qty', 'Quantité'], ['price', 'Prix'], ['amount', 'Montant'], ['vat', 'TVA (%)']] as const;
  const show = (v: string | number | null, k: string) => typeof v === 'string' ? v || '—' : v == null ? '—' : k === 'qty' ? qt(v) : k === 'vat' ? String(v) : dt(v);
  const changes = fields.filter(([k]) => current && draft[k] != null && draft[k] !== '' && draft[k] !== current[k]);
  const amend = () => {
    if (!current || !picked.size) return;
    const patch = Object.fromEntries(changes.filter(([k]) => picked.has(k)).map(([k]) => [k, draft[k]]));
    const identity = picked.has('label') || picked.has('ref');
    add({ ...current, ...patch, box, uncertain: true,
      ...(identity ? { productId: null, unitId: null, locationId: null } : {}),
      ...(identity || picked.has('qty') ? { delivered: null, countedFactor: null } : {}),
    }, existing);
  };
  return <Modal title="Isoler une ligne" size="large" onClose={onClose}>
    <p className="sub">Touchez la ligne sur la photo. Ajustez la bande pour ne garder qu’un article.</p>
    <div className="selection-grid">
      <div className="selection-page" ref={scroller}>
        <button type="button" disabled={busy} aria-label="Placer la bande sur la photo" onClick={e => {
          const r = e.currentTarget.getBoundingClientRect();
          if (e.detail) move(Math.round(1000 * (e.clientY - r.top) / r.height));
        }}><img src={`/api/documents/photos/${page.file}`} onLoad={reveal} alt="Page à examiner" />
          <span style={{ top: y0 * 100 + '%', height: height / 10 + '%' }} /></button>
      </div>
      <fieldset disabled={busy} className="selection-tools">
        <div className="split"><strong>Zone à lire</strong><div className="actions">
          <button type="button" aria-label="Monter la bande" onClick={() => move(center - 5)}><ArrowUp size={16} /></button>
          <button type="button" aria-label="Descendre la bande" onClick={() => move(center + 5)}><ArrowDown size={16} /></button>
        </div></div>
        <Strip file={page.file} box={box} />
        <label>Position<input type="range" min={0} max={1000} value={center} onChange={e => move(+e.target.value)} /></label>
        <label>Hauteur<input type="range" min={10} max={250} value={height} onChange={e => move(center, +e.target.value)} /></label>
        {covering.length > 1 ? <p className="warn">La bande recouvre plusieurs lignes. Réduisez sa hauteur.</p> : <>
            {existing != null && <p className="warn">Ligne {existing + 1} déjà présente. <button type="button" className="link" onClick={() => go(existing)}>Voir la ligne</button></p>}
            {!current?.skip && <>
            <div className="actions"><button type="button" onClick={() => request(false)}><Focus size={17} />Lire la zone</button>
              {vision && <button type="button" onClick={() => request(true)}>IA locale · manuscrit</button>}</div>
            {busy && <p role="status">Lecture en cours…</p>}
            {error && <p className="bad" role="alert">{error}</p>}
            {proposal && <div className="strip-result" role="status">
              {line ? <><bdi>{line.ref} {line.label}</bdi>
                <p>{line.qty == null ? '?' : qt(line.qty)} × {line.price == null ? '?' : dt(line.price)} · {line.amount == null ? '?' : dt(line.amount)}</p>
                <p>TVA {line.vat == null ? 'à vérifier' : line.vat + ' %'}</p>
                {problem && <p className="warn">{problem.text}</p>}</>
                : <p>{proposal.count > 1 ? 'Plusieurs lignes détectées. Réduisez la hauteur.' : 'Lecture incertaine. Saisissez les valeurs à la main.'}</p>}
              {proposal.text && <p className="sub"><bdi>{proposal.text}</bdi></p>}
            </div>}
            {current && line && <div className="strip-changes">
              <strong>{changes.length ? 'Choisissez les corrections' : 'Aucune nouvelle valeur lisible'}</strong>
              {changes.map(([k, title]) => <label key={k}><input type="checkbox" checked={picked.has(k)} onChange={e => {
                const next = new Set(picked);
                if (e.target.checked) next.add(k); else next.delete(k);
                setPicked(next);
              }} /><span>{title} · <bdi>{show(current[k], k)}</bdi> → <bdi>{show(draft[k], k)}</bdi></span></label>)}
              {(picked.has('label') || picked.has('ref')) ? <p className="warn">Il faudra choisir l’article et le recompter.</p>
                : picked.has('qty') && <p className="warn">Il faudra recompter cette ligne.</p>}
              {picked.size > 0 && <button type="button" className="primary" onClick={amend}>Appliquer la sélection</button>}
            </div>}
            {!current && line && <button className="primary" type="button" onClick={() => add(draft)}>Copier cette proposition</button>}
            {!current && <button type="button" onClick={() => add({ ...emptyLine(), page: page.id, box })}>Saisir cette ligne à la main</button>}
            </>}
            <p className="sub">Le cadrage reste visible sur le brouillon. Vérifiez chaque chiffre sur le papier.</p>
          </>}
      </fieldset>
    </div>
  </Modal>;
}
