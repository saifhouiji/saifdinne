import { renderSVG } from 'uqr';
import JsBarcode from 'jsbarcode';
import { useEffect, useRef, type CSSProperties } from 'react';
import type { Product, Row, Settings } from './api.ts';
import { listPrice } from './price.ts';
import { codeKey } from '../../shared/codes.ts';
import { templateFor } from '../../shared/invoice-template.ts';
import { linesWithoutVat, vatOf, withoutVat } from '../../shared/units.ts';
import { Logo } from './logo.tsx';
import { date, dateTime, dt, METHODS, qu } from './ui.tsx';

function Shop({ shop }: { shop: Settings }) {
  return <><div className="big">{shop.shopName}</div>{shop.address && <div>{shop.address}</div>}{shop.phone && <div>Tél. {shop.phone}</div>}{shop.taxId && <div>MF : {shop.taxId}</div>}</>;
}

export function Ticket({ sale, shop }: { sale: Row; shop: Settings }) {
  return <>
    <div className="center"><Logo /><Shop shop={shop} /></div>
    <p className="split" style={{ marginTop: 8 }}><span>{sale.number}</span><span>{dateTime(sale.at)}</span></p>
    {sale.customer && <p>Client : {sale.customer}</p>}
    <table><tbody>{sale.lines.map((l: Row, i: number) => <tr key={i}><td>{l.label}<br />{qu(l.qty, l.unit_name)} × {dt(l.unit_price, false)}</td><td className="r">{dt(l.total, false)}</td></tr>)}</tbody></table>
    <p className="split big"><span>Total</span><span>{dt(sale.total)}</span></p>
    {sale.payments.map((p: Row, i: number) => <p className="split" key={i}><span>{METHODS[p.method]}</span><span>{dt(p.amount)}</span></p>)}
    {sale.credit > 0 && <p className="split"><span>Reste dû</span><span>{dt(sale.credit)}</span></p>}
    <p className="center" style={{ marginTop: 10 }}>{shop.receiptFooter}</p>
  </>;
}

export function Invoice({ sale, shop, title }: { sale: Row; shop: Settings; title: string }) {
  // The number is given when the sale reaches the server, so the invoice carries that date.
  const issued = sale.recorded_at ?? sale.at;
  const look = templateFor(sale.number, shop.invoiceTemplate), quote = title === 'Devis', ht = look.prices === 'ht' ? linesWithoutVat(sale.lines) : null;
  // Lines without VAT need the VAT below them to reach the total. A quote arrives without it.
  const vat: Row[] = sale.vat.length || !ht ? sale.vat : vatOf(sale.lines), text = quote ? look.quoteNote : look.invoiceNote;
  return <div className="invoice" style={{ '--accent': look.color } as CSSProperties}>
    {look.logo === 'center' && <div className="center"><Logo /></div>}
    <div className="split"><div>{look.logo === 'left' && <Logo />}<Shop shop={shop} />{look.details && <div className="note">{look.details}</div>}</div><div style={{ textAlign: 'right' }}><div className="big">{title}</div><div>{sale.number}</div><div>{date(issued)}</div>{date(issued) !== date(sale.at) && <div>Vente du {date(sale.at)}</div>}</div></div>
    {sale.customer && <div style={{ margin: '20px 0 8px' }}><b>{sale.customer}</b>{sale.customer_address && <div>{sale.customer_address}</div>}{sale.customer_tax_id && <div>MF : {sale.customer_tax_id}</div>}{sale.project && <div>Chantier : {sale.project}</div>}</div>}
    <table><thead><tr><th>Désignation</th><th className="r">Quantité</th><th className="r">Prix {ht ? 'HT' : 'TTC'}</th><th className="r">TVA</th><th className="r">Total {ht ? 'HT' : 'TTC'}</th></tr></thead>
      <tbody>{sale.lines.map((l: Row, i: number) => <tr key={i}><td>{l.label}{look.sku && l.sku && ` (${l.sku})`}</td><td className="r">{qu(l.qty, l.unit_name)}</td><td className="r">{dt(ht ? withoutVat(l.unit_price, l.vat_rate) : l.unit_price, false)}</td><td className="r">{l.vat_rate} %</td><td className="r">{dt(ht ? ht[i]! : l.total, false)}</td></tr>)}</tbody></table>
    <div style={{ marginLeft: 'auto', width: '55%' }}>
      {vat.map((v: Row) => <div key={v.rate}><p className="split"><span>Total HT à {v.rate} %</span><span>{dt(v.ht)}</span></p><p className="split"><span>TVA {v.rate} %</span><span>{dt(v.vat)}</span></p></div>)}
      {sale.stamp > 0 && <p className="split"><span>Timbre fiscal</span><span>{dt(sale.stamp)}</span></p>}
      <p className="split big"><span>Total TTC</span><span>{dt(sale.total)}</span></p>
      {sale.credit > 0 && <p className="split"><span>Reste dû</span><span>{dt(sale.credit)}</span></p>}
    </div>
    {quote && <p>Prix au {date(issued)}. Le prix appliqué est celui du jour de la vente.</p>}
    {text && <p className="note" style={{ marginTop: 20 }}>{text}</p>}
  </div>;
}

export function Statement({ customer, entries, shop }: { customer: Row; entries: Row[]; shop: Settings }) {
  return <>
    <div className="split"><div><Logo /><Shop shop={shop} /></div><div style={{ textAlign: 'right' }}><div className="big">Relevé de compte</div><div>{date(new Date().toISOString())}</div></div></div>
    <p style={{ margin: '18px 0' }}><b>{customer.name}</b></p>
    <table><thead><tr><th>Date</th><th>Opération</th><th className="r">Montant</th><th className="r">Solde</th></tr></thead><tbody>{[...entries].reverse().map(e => <tr key={e.id}><td>{date(e.at)}</td><td>{LEDGER[e.type]} {e.type !== 'correction' && e.ref}</td><td className="r">{dt(e.amount, false)}</td><td className="r">{dt(e.balance, false)}</td></tr>)}</tbody></table>
    <p className="split big"><span>Reste à payer</span><span>{dt(customer.balance)}</span></p>
  </>;
}
export const LEDGER: Record<string, string> = { opening: 'Solde de départ', sale: 'Vente à crédit', payment: 'Paiement', return: 'Retour', bounced: 'Impayé', purchase: 'Réception', correction: 'Correction' };

export function Barcode({ code }: { code: string }) {
  const ref = useRef<SVGSVGElement>(null);
  // Code 128 carries any plain ASCII text, so it also works for internal references.
  useEffect(() => { try { JsBarcode(ref.current, code, { format: 'CODE128', displayValue: false, margin: 0, height: 40, width: 2 }); ref.current!.setAttribute('preserveAspectRatio', 'none'); } catch { ref.current?.replaceChildren(); } }, [code]);
  return <svg ref={ref} />;
}
/** The code to print for one unit: the reference stands for the base unit only, so a box needs its own barcode. */
export function tagCode(product: Product, unitId: number | null) {
  const own = product.barcodes.filter(b => b.unitId === unitId).map(b => b.code);
  return own.find(c => codeKey(c) !== codeKey(product.sku)) ?? own[0] ?? (unitId ? null : product.sku);
}
export function ProductTags({ product, unitId, copies, qr = false }: { product: Product; unitId: number | null; copies: number; qr?: boolean }) {
  const code = tagCode(product, unitId)!, price = listPrice(product, unitId, false);
  const unit = product.units.find(u => u.id === unitId);
  if (qr) {
    const src = 'data:image/svg+xml,' + encodeURIComponent(renderSVG(code));
    return <>{Array.from({ length: copies }, (_, i) => <div className="tag qr-tag" key={i}>
      <img src={src} alt={code} /><div><b>{product.name}</b><div>{unit?.name ?? product.baseUnit}</div>
        <div className="big">{price ? dt(price) : ''}</div><div>{code}</div></div>
    </div>)}</>;
  }
  return <>{Array.from({ length: copies }, (_, i) => <div className="tag" key={i}><b>{product.name}</b><Barcode code={code} /><div className="split"><span>{code}</span><span>{unit?.name ?? product.baseUnit}</span><span className="big">{price ? dt(price) : ''}</span></div></div>)}</>;
}
export function LocationTags({ codes }: { codes: string[] }) {
  return <>{codes.map(c => <div className="tag place" key={c}>{c}<Barcode code={c} /></div>)}</>;
}
