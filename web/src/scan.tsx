import { Flashlight, ScanBarcode } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { touch, useWaiting } from './api.ts';
import { Modal, useSession } from './ui.tsx';

/** What the screen shows after a code. `done` closes the camera. */
export interface Scanned { ok: boolean; text: string; done?: boolean }

const AGAIN = 1200; // the same code counts again only after it left the picture for this long

/** The same engine on every phone: Safari has no barcode reader of its own. Loaded at the first scan. */
async function loadReader() {
  const [{ prepareZXingModule, readBarcodes }, { default: wasm }] = await Promise.all([import('zxing-wasm/reader'), import('zxing-wasm/reader/zxing_reader.wasm?url')]);
  await prepareZXingModule({ overrides: { locateFile: () => wasm }, fireImmediately: true });
  return async (image: ImageData) => (await readBarcodes(image, { formats: ['EAN13', 'EAN8', 'UPCA', 'UPCE', 'Code128', 'Code39', 'ITF', 'QRCode'], maxNumberOfSymbols: 1 }))[0]?.text;
}

const CAMERA_ERRORS: Record<string, string> = {
  NotAllowedError: "L'accès à la caméra est refusé. Autorisez-la pour ce site dans les réglages du navigateur, puis recommencez.",
  NotFoundError: "Cet appareil n'a pas de caméra.",
  NotReadableError: 'La caméra est utilisée par une autre application. Fermez-la, puis recommencez.',
};

export function Scanner({ onCode, onClose, title = 'Scanner' }: { onCode: (code: string) => Scanned; onClose: () => void; title?: string }) {
  return <Modal title={title} onClose={onClose}>{window.isSecureContext ? <Camera onCode={onCode} onClose={onClose} /> : <SecureAddress />}</Modal>;
}

function Camera({ onCode, onClose }: { onCode: (code: string) => Scanned; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const track = useRef<MediaStreamTrack>(null);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [last, setLast] = useState<Scanned | null>(null);
  const [light, setLight] = useState<boolean | null>(null); // null: this camera has no light
  // The camera starts once, but must always call the newest version of the screen behind it.
  const handler = useRef(onCode);
  const close = useRef(onClose);
  useEffect(() => { handler.current = onCode; close.current = onClose; });

  useEffect(() => {
    let live = true, timer: ReturnType<typeof setTimeout>, stream: MediaStream | undefined;
    const audio = new AudioContext();
    audio.resume().catch(() => {});
    const beep = (ok: boolean) => {
      navigator.vibrate?.(ok ? 60 : [60, 60, 60]);
      const tone = audio.createOscillator(), volume = audio.createGain();
      tone.frequency.value = ok ? 1500 : 300;
      volume.gain.value = 0.15;
      tone.connect(volume).connect(audio.destination);
      tone.start();
      tone.stop(audio.currentTime + (ok ? 0.09 : 0.3));
    };
    const start = async () => {
      const [camera, read] = await Promise.all([
        navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } }).then(s => { stream = s; return s; }),
        loadReader(),
      ]);
      if (!live) return;
      track.current = camera.getVideoTracks()[0]!;
      if ((track.current.getCapabilities?.() as { torch?: boolean } | undefined)?.torch) setLight(false);
      const v = video.current!;
      v.srcObject = camera;
      await v.play();
      setReady(true);
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      let before = '', counted = '', seenAt = 0;
      const look = async () => {
        if (!live) return;
        if (v.videoWidth && !document.hidden) {
          canvas.width = v.videoWidth; canvas.height = v.videoHeight;
          ctx.drawImage(v, 0, 0);
          const code = (await read(ctx.getImageData(0, 0, canvas.width, canvas.height)).catch(() => undefined)) ?? '';
          if (!live) return;
          if (Date.now() - seenAt > AGAIN) counted = '';
          if (code && code === counted) seenAt = Date.now();
          // Two pictures in a row must agree, so a blurred code is not read as another one.
          else if (code && code === before) {
            counted = code;
            seenAt = Date.now();
            const result = handler.current(code);
            beep(result.ok);
            setLast(result);
            if (result.done) return close.current();
          }
          before = code;
        }
        timer = setTimeout(look, 80);
      };
      look();
    };
    start().catch(e => { if (live) setError(CAMERA_ERRORS[(e as Error).name] ?? `La caméra n'a pas démarré. ${(e as Error).message}`); });
    return () => { live = false; clearTimeout(timer); stream?.getTracks().forEach(t => t.stop()); audio.close(); };
  }, []);

  if (error) return <div className="notice bad" role="alert">{error}</div>;
  return <>
    <div className="camera"><video ref={video} playsInline muted aria-label="Image de la caméra" /><i />
      {light !== null && <button aria-pressed={light} onClick={() => { track.current?.applyConstraints({ advanced: [{ torch: !light } as MediaTrackConstraintSet] }).then(() => setLight(!light), () => setLight(null)); }}><Flashlight size={18} />Lampe</button>}</div>
    <div className={`notice ${last ? (last.ok ? 'good' : 'bad') : ''}`} role="status" style={{ margin: '14px 0 0' }}>{last?.text ?? (ready ? 'Placez le code-barres sur la ligne.' : 'Démarrage de la caméra…')}</div>
    <footer><button className="primary" onClick={onClose}>Terminer</button></footer>
  </>;
}

function SecureAddress() {
  const { securePort } = useSession();
  const waiting = useWaiting();
  if (!securePort) return <div className="notice warn">La caméra demande une adresse sécurisée, et elle n'est pas disponible sur le poste principal. Prévenez la personne qui s'en occupe.</div>;
  // Each address has its own storage: sales kept here would not follow.
  if (waiting.length) return <div className="notice warn">Des ventes attendent d'être envoyées depuis cette page. Attendez leur envoi, puis touchez de nouveau « Scanner ».</div>;
  return <><p>Le navigateur n'autorise la caméra que sur l'adresse sécurisée de HouijiStore. Ouvrez-la, puis gardez-la dans vos favoris ou sur l'écran d'accueil.</p>
    <p className="sub" style={{ marginTop: 10 }}>Le téléphone affichera un avertissement, parce que l'adresse appartient à votre magasin et pas à un site connu. Touchez « Paramètres avancés » ou « Afficher les détails », puis continuez vers le site. L'avertissement peut revenir de temps en temps.</p>
    {JSON.parse(sessionStorage.getItem('cart') ?? 'null')?.lines?.length > 0 && <p className="notice warn" style={{ margin: '14px 0 0' }}>Le panier en cours ne suivra pas. Terminez cette vente d'abord, ou mettez-la en attente.</p>}
    <footer><a className="button primary" href={`https://${location.hostname}:${securePort}${location.pathname}${location.search}`}>Ouvrir l'adresse sécurisée</a></footer></>;
}

/** Opens the camera. Only on phones and tablets: PCs have a keyboard or a scanner. */
export function ScanButton({ onCode, label = 'Scanner', small }: { onCode: (code: string) => Scanned; label?: string; small?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!touch) return null;
  return <><button type="button" className={small ? 'icon scan' : 'scan'} aria-label={label} onClick={() => setOpen(true)}><ScanBarcode size={20} />{!small && label}</button>
    {open && <Scanner title={label} onCode={onCode} onClose={() => setOpen(false)} />}</>;
}
