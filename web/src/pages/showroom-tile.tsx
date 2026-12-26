import { Camera, ImageUp, RotateCw } from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { Link } from 'react-router-dom';
import { countedIn, FINISHES, keys, MOTIFS, ROLES, USES, type Role, type ShowroomArticle } from '../../../shared/showroom.ts';
import type { articleOf } from '../../../server/showroom.ts';
import { findTile, ordered, readLight, readPhoto, shrink, straighten, type Quad } from '../tile-photo.ts';
import { Field, Num } from '../ui.tsx';

export type TileInfo = ReturnType<typeof articleOf>;
/** Sizes may be empty while typing. `cut` is a new picture, not saved yet. */
export type TileForm = Omit<ShowroomArticle, 'width' | 'height'> & { width: number | null; height: number | null; cut: { url: string; ratio: number } | null };
export const EMPTY_TILE: TileForm = { shown: false, width: null, height: null, use: 'mur', finish: 'brillant', motif: 'identique', parentId: null, role: null, cut: null };
/** What the server expects, or a reason why it is not ready. */
export function tileInput({ cut, width, height, ...t }: TileForm) {
  if (!width || !height) throw new Error('Indiquez la largeur et la hauteur du carreau.');
  return { ...t, width, height, motif: t.motif === 'rosace' && width !== height ? 'identique' : t.motif, ...(cut ? { photo: cut.url.split(',')[1] } : {}) };
}

const SIZES: [number, number][] = [[10, 10], [15, 15], [20, 20], [30, 30], [33, 33], [45, 45], [60, 60], [80, 80], [10, 20], [10, 30], [20, 30], [25, 40], [20, 50], [25, 50], [25, 75], [30, 60], [30, 90], [60, 120], [20, 120]];
const far = (a: number, b: number) => Math.abs(Math.log(a / b));

/** The part of an article that customers see: a checkbox, then the photo and what it cannot tell. */
export function ShowroomTile({ value: t, onChange, info, baseUnit }: { value: TileForm; onChange: (t: TileForm) => void; info: TileInfo; baseUnit: string }) {
  const set = (patch: Partial<TileForm>) => onChange({ ...t, ...patch });
  const [photo, setPhoto] = useState<HTMLCanvasElement | null>(null);
  const [error, setError] = useState('');
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setError('');
    try { setPhoto(await readPhoto(file, 3000)); } catch (e) { setError((e as Error).message); }
  };
  // The new picture was saved with the article: the corners are no longer needed.
  const saved = info.article?.photo;
  useEffect(() => { setPhoto(null); }, [saved]);
  const parent = info.models.find(m => m.id === t.parentId), fixed = !!parent && t.role !== 'l';
  const size = fixed ? { width: parent.width, height: parent.height } : { width: t.width, height: t.height };
  const image = t.cut?.url ?? (saved ? `/api/showroom/photos/${saved}` : ''), ratio = t.cut?.ratio;
  const turned = !fixed && ratio && size.width && size.height && far(size.width / size.height, ratio) > far(size.height / size.width, ratio) + 0.05;
  const common = !fixed && ratio ? SIZES.map(([a, b]) => (a !== b && ratio > 1 ? [b, a] : [a, b]) as [number, number]).sort((a, b) => far(a[0] / a[1], ratio) - far(b[0] / b[1], ratio)).slice(0, 8) : [];
  return <section className="sheet" aria-label="Showroom"><header><h2>Showroom</h2>{t.shown && info.article?.shown && <Link to="/showroom?onglet=carreaux">Voir les carreaux publiés</Link>}</header><div className="body">
    <label className="check"><input type="checkbox" checked={t.shown} onChange={e => set({ shown: e.target.checked })} />Afficher dans le showroom</label>
    {!t.shown ? <p className="sub">Les clients pourront essayer ce carreau en 3D. Ils voient son nom, sa référence et ses dimensions, jamais son coût ni sa quantité en stock.</p> : <>
      {!countedIn(baseUnit) && <div className="notice warn">Pour le showroom, l'unité de base doit être « m² » ou « pièce ». La boîte se met dans « Autres unités ».</div>}
      <h3 className="step">1. La photo</h3>
      {!photo && !image && <p className="sub">Posez un seul carreau sur une feuille blanche, loin du soleil direct et des reflets. Prenez la photo bien au-dessus, avec un peu de blanc tout autour.</p>}
      <div className="actions">
        <label className="button file"><Camera size={17} />{photo || image ? 'Reprendre la photo' : 'Prendre la photo'}<input type="file" accept="image/*" capture="environment" onChange={e => { pick(e.target.files?.[0]); e.target.value = ''; }} /></label>
        <label className="button file"><ImageUp size={17} />Choisir une image<input type="file" accept="image/*" aria-label="Choisir une image du carreau" onChange={e => { pick(e.target.files?.[0]); e.target.value = ''; }} /></label></div>
      {error && <div className="notice bad" role="alert">{error}</div>}
      {photo && <Corners photo={photo} onCut={cut => set({ cut })} />}
      <h3 className="step">2. Le carreau</h3>
      <div className="grid">
        {fixed ? <p className="wide sub">Même taille que son clair : {parent.width / 10} × {parent.height / 10} cm.</p> : <>
          <Field label="Largeur (cm)"><Num required allowZero={false} value={t.width && t.width * 100} onChange={v => set({ width: v && Math.round(v / 100) })} /></Field>
          <Field label="Hauteur (cm)"><Num required allowZero={false} value={t.height && t.height * 100} onChange={v => set({ height: v && Math.round(v / 100) })} /></Field></>}
        {common.length > 0 && t.role !== 'l' && <div className="actions wide">{common.map(([w, h]) => <button type="button" key={`${w}x${h}`} aria-pressed={t.width === w * 10 && t.height === h * 10} onClick={() => set({ width: w * 10, height: h * 10 })}>{w} × {h}</button>)}</div>}
        {turned && <div className="notice warn wide" style={{ margin: 0 }}>La photo semble tournée par rapport à ces dimensions. <button type="button" className="link" onClick={() => set({ width: t.height, height: t.width })}>Inverser les dimensions</button></div>}
        {!t.role && <Choice label="Où se pose-t-il ?" options={USES} value={t.use} onChange={use => set({ use })} />}
        <Choice label="Aspect" options={FINISHES} value={t.finish} onChange={finish => set({ finish })} />
        <Choice label="Motif" options={MOTIFS} value={t.motif} onChange={motif => set({ motif })} />
        {!info.hasPieces && info.models.length > 0 && <>
          <Field label="Pièce d'un modèle" hint="Pour une faïence vendue en clair, foncé, décor et listel"><select value={t.role ?? ''} onChange={e => { const role = (e.target.value || null) as Role | null; set({ role, parentId: role ? t.parentId ?? info.models[0]!.id : null }); }}><option value="">Vendu seul, ou clair du modèle</option>{keys(ROLES).map(r => <option key={r} value={r}>{ROLES[r]}</option>)}</select></Field>
          {t.role && <Field label="Son clair"><select value={t.parentId ?? ''} onChange={e => set({ parentId: Number(e.target.value) })}>{info.models.map(m => <option key={m.id} value={m.id}>{m.name} ({m.sku})</option>)}</select></Field>}</>}
      </div>
      {image && size.width && size.height ? <><h3 className="step">3. Vérifiez la pose</h3><Laid image={image} width={size.width} height={size.height} motif={t.motif} />
        <p className="sub">Un mur de 2,40 m sur 1,40 m. Si la couleur et le dessin sont justes, enregistrez l'article : il part vers le showroom.</p></> : null}
    </>}
  </div></section>;
}

function Choice<T extends string>({ label, options, value, onChange }: { label: string; options: Record<T, string>; value: T; onChange: (v: T) => void }) {
  return <Field label={label}><select value={value} onChange={e => onChange(e.target.value as T)}>{keys(options).map(k => <option key={k} value={k}>{options[k as T]}</option>)}</select></Field>;
}

/** The photo with its four corners to check, and the straightened tile under it. */
function Corners({ photo, onCut }: { photo: HTMLCanvasElement; onCut: (c: { url: string; ratio: number }) => void }) {
  const box = useRef<HTMLDivElement>(null), view = useRef<HTMLCanvasElement>(null), loupe = useRef<HTMLCanvasElement>(null);
  const [quad, setQuad] = useState<Quad | null>(null), [sure, setSure] = useState(true), [held, setHeld] = useState(-1);
  const [even, setEven] = useState(true), [white, setWhite] = useState(false), [turns, setTurns] = useState(0), [url, setUrl] = useState('');
  const send = useRef(onCut);
  useEffect(() => { send.current = onCut; });
  const W = photo.width, H = photo.height;
  useEffect(() => {
    const s = shrink(photo, 420), found = findTile(s), k = W / s.width;
    setQuad(found.quad.map(([x, y]) => [Math.min(W, x * k), Math.min(H, y * k)]) as Quad);
    setSure(found.sure);
    setTurns(0);
    const c = view.current!;
    c.width = Math.min(1200, W);
    c.height = Math.round((c.width * H) / W);
    c.getContext('2d')!.drawImage(photo, 0, 0, c.width, c.height);
  }, [photo]);
  useEffect(() => {
    if (!quad || held >= 0) return;
    const timer = setTimeout(() => {
      const o = ordered(quad), q = o.map((_, i) => o[(i - turns + 4) % 4]!) as Quad, side = (a: number, b: number) => Math.hypot(q[a]![0] - q[b]![0], q[a]![1] - q[b]![1]);
      const ratio = (side(0, 1) + side(3, 2)) / (side(1, 2) + side(0, 3)), w = ratio >= 1 ? 1024 : Math.round(1024 * ratio), h = ratio >= 1 ? Math.round(1024 / ratio) : 1024;
      const small = shrink(photo, 420), k = small.width / W, light = readLight(small, o.map(([x, y]) => [x * k, y * k]) as Quad);
      setWhite(!!light);
      const flat = straighten(photo.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, W, H), q, w, h, light && even ? light : null);
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      c.getContext('2d')!.putImageData(new ImageData(flat.data as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0);
      const made = c.toDataURL('image/jpeg', 0.86);
      setUrl(made);
      send.current({ url: made, ratio });
    }, 60);
    return () => clearTimeout(timer);
  }, [quad, held, even, turns, photo]);
  const move = (i: number, e: PointerEvent) => {
    const b = box.current!.getBoundingClientRect(), p: [number, number] = [Math.max(0, Math.min(W, ((e.clientX - b.left) / b.width) * W)), Math.max(0, Math.min(H, ((e.clientY - b.top) / b.height) * H))];
    setQuad(q => q!.map((o, k) => (k === i ? p : o)) as Quad);
    const g = loupe.current?.getContext('2d'), r = W * 0.035;
    if (!g) return;
    g.fillStyle = '#000';
    g.fillRect(0, 0, 220, 220);
    g.drawImage(photo, p[0] - r, p[1] - r, 2 * r, 2 * r, 0, 0, 220, 220);
    g.strokeStyle = '#f7c948';
    g.lineWidth = 3;
    g.beginPath(); g.moveTo(110, 70); g.lineTo(110, 150); g.moveTo(70, 110); g.lineTo(150, 110); g.stroke();
  };
  const nudge: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  return <>
    <div className={`notice ${sure ? '' : 'warn'}`} style={{ margin: '12px 0' }}>{sure ? 'Vérifiez que les quatre points sont bien sur les coins du carreau.' : 'Les coins ne sont pas sûrs. Faites glisser les quatre points sur les coins du carreau.'}</div>
    <div className="corners" ref={box}><canvas ref={view} />
      {quad && <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none"><polygon points={ordered(quad).map(p => p.join()).join(' ')} /></svg>}
      {quad?.map((p, i) => <button type="button" key={i} className="corner" aria-label={`Coin ${i + 1}`} style={{ left: `${(p[0] / W) * 100}%`, top: `${(p[1] / H) * 100}%` }}
        onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); setHeld(i); }} onPointerMove={e => { if (held === i) move(i, e); }} onPointerUp={() => setHeld(-1)} onPointerCancel={() => setHeld(-1)}
        onKeyDown={e => { const d = nudge[e.key]; if (d) { e.preventDefault(); setQuad(q => q!.map((o, k) => (k === i ? [o[0] + (d[0] * W) / 400, o[1] + (d[1] * W) / 400] : o)) as Quad); } }} />)}
      <canvas ref={loupe} className="loupe" width={220} height={220} hidden={held < 0} style={quad && held >= 0 && quad[held]![0] < W / 2 ? { right: 8 } : { left: 8 }} /></div>
    {url && <div className="cut"><img src={url} alt="Le carreau redressé" /><div><button type="button" onClick={() => setTurns(n => (n + 1) % 4)}><RotateCw size={16} />Tourner</button>
      <label className="check"><input type="checkbox" checked={even && white} disabled={!white} onChange={e => setEven(e.target.checked)} />Corriger la lumière</label>
      {!white && <p className="sub">La correction demande un fond blanc autour du carreau.</p>}</div></div>}
  </>;
}

/** The tile laid flat at its real scale, with its joints. The room in 3D is on the showroom itself. */
function Laid({ image, width, height, motif }: { image: string; width: number; height: number; motif: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const im = new Image();
    im.onload = () => {
      const c = canvas.current;
      if (!c) return;
      const k = c.width / 2400, g = c.getContext('2d')!, w = width * k, h = height * k, joint = Math.max(1, 3 * k);
      g.fillStyle = '#d9d5cc';
      g.fillRect(0, 0, c.width, c.height);
      g.imageSmoothingQuality = 'high';
      for (let row = 0; c.height - row * (h + joint) > 0; row++) for (let col = 0; col * (w + joint) < c.width; col++) {
        // Four tiles make the drawing of a "rosace"; a marble or a wood is laid both ways round.
        const quarter = motif === 'rosace' ? [[0, 1], [3, 2]][(row + 1) % 2]![col % 2]! : motif === 'varie' ? ((row * 7 + col * 3) % 2) * 2 : 0;
        g.save();
        g.translate(col * (w + joint) + w / 2, c.height - row * (h + joint) - h / 2);
        g.rotate((quarter * Math.PI) / 2);
        g.drawImage(im, -w / 2, -h / 2, w, h);
        g.restore();
      }
    };
    im.src = image;
  }, [image, width, height, motif]);
  return <canvas ref={canvas} className="laid" width={1200} height={700} role="img" aria-label="Aperçu du carreau posé sur un mur" />;
}
