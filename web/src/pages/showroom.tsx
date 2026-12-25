import { Link } from 'react-router-dom';
import { renderSVG } from 'uqr';
import { Empty, Page, useSession } from '../ui.tsx';

const LOCAL = /^(localhost|127\.|\[::1\])/;

/** The way to the tile showroom. It is a separate site: nothing from Rackwell is sent to it. */
export function Showroom() {
  const { settings, can } = useSession();
  const url = settings.showroomUrl;
  if (!url) return <Page title="Showroom"><div className="sheet"><Empty title="L'adresse du showroom n'est pas encore enregistrée">
    {can('admin') ? <Link to="/reglages">L'ajouter dans les réglages</Link> : "L'administrateur peut l'ajouter dans les réglages."}</Empty></div></Page>;
  // An address on the main PC itself opens nothing on another device.
  const local = LOCAL.test(new URL(url).hostname), reachable = !local || LOCAL.test(location.hostname);
  return <Page title="Showroom">
    <section className="sheet"><header><h2>Essayer les carreaux en 3D</h2></header><div className="body">
      <p>Montrez au client les carreaux posés dans une cuisine, une salle de bain ou un salon.</p>
      {reachable ? <div className="actions" style={{ marginTop: 14 }}><a className="button primary" href={url} target="_blank" rel="noreferrer">Ouvrir le showroom</a>
        {can('admin') && <a className="button" href={`${url}#gerant`} target="_blank" rel="noreferrer">Gérer les carreaux</a>}</div>
        : <p className="notice">Le showroom est installé sur le poste principal et ne s'ouvre que là. Il s'ouvrira aussi ici quand il sera en ligne.</p>}
      {can('admin') && reachable && <p className="sub" style={{ marginTop: 10 }}>« Gérer les carreaux » demande le mot de passe du showroom, différent de celui de Rackwell.</p>}
    </div></section>
    {!local && <section className="sheet"><header><h2>Sur le téléphone du client</h2></header><div className="body phones">
      <img alt={`Code à scanner pour ouvrir ${url}`} src={`data:image/svg+xml,${encodeURIComponent(renderSVG(url))}`} />
      <p>Le client vise ce code avec son appareil photo. Le showroom s'ouvre sans compte, et ne donne pas accès à Rackwell.</p></div></section>}
  </Page>;
}
