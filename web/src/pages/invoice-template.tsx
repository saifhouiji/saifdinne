import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DEFAULT_TEMPLATE, isDefault, readable, type InvoiceTemplate } from '../../../shared/invoice-template.ts';
import { vatOf } from '../../../shared/units.ts';
import { post, type Row } from '../api.ts';
import { Invoice } from '../print.tsx';
import { Field, useAction, useSession } from '../ui.tsx';

/** Width of the text on an A4 page with its margins, in the pixels of a printed page. */
const PAGE = 688;
const LINES = [
  { label: 'Marteau de menuisier', sku: 'EX-001', unit_name: 'pièce', qty: 2_000, unit_price: 18_500, vat_rate: 19, total: 37_000 },
  { label: 'Câble électrique 2,5 mm²', sku: 'EX-002', unit_name: 'm', qty: 12_500, unit_price: 2_300, vat_rate: 19, total: 28_750 },
];

/** How invoices and quotes look. The required details have no switch, so nobody can take them off by accident. */
export function InvoiceLook() {
  const { settings, reloadMe, toast, remote, print } = useSession();
  const [f, setF] = useState<InvoiceTemplate>(settings.invoiceTemplate);
  const [kind, setKind] = useState<'Facture' | 'Devis'>('Facture');
  const { run, busy } = useAction();
  const set = (change: Partial<InvoiceTemplate>) => setF({ ...f, ...change });
  const pale = !readable(f.color), saved = JSON.stringify(f) === JSON.stringify(settings.invoiceTemplate);
  const missing = [!settings.address && "l'adresse", !settings.taxId && 'le matricule fiscal'].filter(Boolean).join(' et ');
  const stamp = kind === 'Facture' ? settings.stampDuty : 0;
  const example: Row = { number: 'EXEMPLE', at: new Date().toISOString(), customer: 'Client exemple', customer_address: 'Adresse du client', customer_tax_id: '0000000/X', lines: LINES, vat: kind === 'Facture' ? vatOf(LINES) : [], stamp, credit: 0, total: 65_750 + stamp };
  const paper = <Invoice title={kind} shop={{ ...settings, invoiceTemplate: f }} sale={example} />;
  return <>
    {missing && <div className="notice warn">Il manque {missing} du magasin. À remplir dans l'onglet Magasin avant de faire de vraies factures.</div>}
    <div className="cols">
      <form className="sheet" onSubmit={e => { e.preventDefault(); run(async () => { await post('/settings/invoice', f); reloadMe(); toast('Modèle enregistré'); }); }}>
        <header><h2>Présentation</h2></header><fieldset className="body grid" disabled={remote} style={{ border: 0, margin: 0, minWidth: 0 }}>
          <Field label="Logo"><select value={f.logo} onChange={e => set({ logo: e.target.value as InvoiceTemplate['logo'] })}><option value="left">À gauche</option><option value="center">Au centre</option><option value="none">Sans logo</option></select></Field>
          <Field label="Couleur des titres" hint={pale ? 'Trop claire pour être lue une fois imprimée' : undefined}><input type="color" value={f.color} aria-invalid={pale} onChange={e => set({ color: e.target.value })} /></Field>
          <Field label="Prix des lignes" hint="À confirmer avec votre comptable"><select value={f.prices} onChange={e => set({ prices: e.target.value as InvoiceTemplate['prices'] })}><option value="ttc">TTC, taxe comprise</option><option value="ht">HT, hors taxe</option></select></Field>
          <div className="field"><span>Articles</span><label className="check"><input type="checkbox" checked={f.sku} onChange={e => set({ sku: e.target.checked })} />Afficher la référence</label></div>
          <Field wide label="Sous l'adresse du magasin" hint="Registre de commerce, compte bancaire, e-mail"><textarea rows={3} maxLength={500} value={f.details} onChange={e => set({ details: e.target.value })} /></Field>
          <Field wide label="En bas des factures" hint="Conditions de paiement, garantie"><textarea rows={3} maxLength={1500} value={f.invoiceNote} onChange={e => set({ invoiceNote: e.target.value })} /></Field>
          <Field wide label="En bas des devis"><textarea rows={3} maxLength={1500} value={f.quoteNote} onChange={e => set({ quoteNote: e.target.value })} /></Field>
          <p className="sub wide">Toujours imprimés : nom, adresse et matricule fiscal du magasin, client, numéro, date, articles, TVA, timbre fiscal et total. Le nom, l'adresse et le timbre se règlent dans l'onglet Magasin.</p>
          <p className="sub wide">Le modèle sert aux prochaines factures et aux prochains devis. Une facture déjà faite garde sa présentation.</p>
          {!remote && <div className="actions wide"><button type="button" disabled={isDefault(f)} onClick={() => setF(DEFAULT_TEMPLATE)}>Revenir au modèle de départ</button><button className="primary" disabled={busy || saved || pale}>Enregistrer le modèle</button></div>}
        </fieldset></form>
      <section className="sheet"><header><h2>Aperçu</h2><div className="toolbar" style={{ margin: 0 }}><select aria-label="Papier de l'aperçu" value={kind} onChange={e => setKind(e.target.value as typeof kind)}><option>Facture</option><option>Devis</option></select><button type="button" onClick={() => print(paper, 'a4')}>Imprimer un essai</button></div></header>
        <Preview>{paper}</Preview></section>
    </div></>;
}

/** The printed page, made smaller until it fits. */
function Preview({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const watch = new ResizeObserver(([e]) => setZoom(Math.min(1, e!.contentRect.width / PAGE)));
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);
  return <div className="body"><div ref={box}><div className="paper a4 preview" style={{ width: PAGE, zoom }}>{children}</div></div></div>;
}
