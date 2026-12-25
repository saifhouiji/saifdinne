import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { Paper, PrintJob } from '../../../server/printing.ts';
import { fetchPrintJob, fetchSale, sendToPrinter, type Row } from '../api.ts';
import { cards } from '../cards.ts';
import { Invoice, Ticket } from '../print.tsx';
import { dateTime, Empty, Page, useSession } from '../ui.tsx';

const NAMES: Record<Paper, string> = { ticket: 'Ticket', invoice: 'Facture' };
const CHOICES: Record<string, [string, Paper[]]> = { tout: ['Tickets et factures', ['ticket', 'invoice']], tickets: ['Tickets', ['ticket']], factures: ['Factures', ['invoice']] };

/** Left open on the PC that has the printer: prints what the phones ask for. */
export function Printing() {
  const [params] = useSearchParams();
  const choice = CHOICES[params.get('papier') ?? ''];
  return choice ? <Station key={choice[0]} title={choice[0]} papers={choice[1]} /> : <Page title="Impression">
    <section className="sheet"><header><h2>Imprimer ce que demandent les téléphones</h2></header><div className="body">
      <p>Ouvrez cette page sur l'ordinateur relié à l'imprimante, et laissez-la ouverte. Que doit-il imprimer ?</p>
      <div className="actions" style={{ marginTop: 14 }}>{Object.entries(CHOICES).map(([k, [label]]) => <Link key={k} className="button" to={`/impression?papier=${k}`}>{label}</Link>)}</div>
      <p className="sub" style={{ marginTop: 14 }}>Avec une imprimante à tickets et une imprimante A4, ouvrez deux fenêtres : une pour les tickets, une pour les factures.</p>
    </div></section></Page>;
}

interface Printed { key: number; at: string; text: string; by: string; error?: string; job: PrintJob }
function Station({ title, papers }: { title: string; papers: Paper[] }) {
  const { print, settings } = useSession();
  const [list, setList] = useState<Printed[]>([]);
  const [lost, setLost] = useState(false);
  const count = useRef(0);
  // One document at a time: the next one waits until the print window is closed.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const paperFor = (paper: Paper, sale: Row, shop = settings) => paper === 'invoice' ? print(<Invoice sale={sale} shop={shop} title="Facture" />, 'a4') : print(<Ticket sale={sale} shop={shop} />, 'ticket');
  const run = (job: PrintJob) => (queue.current = queue.current.then(async () => {
    const line: Printed = { key: ++count.current, at: new Date().toISOString(), text: NAMES[job.paper], by: job.by, job };
    try {
      const sale = await fetchSale(job.saleId);
      line.text = `${NAMES[job.paper]} ${sale.number}`;
      await paperFor(job.paper, sale, sale.shop);
    } catch (e) { line.error = (e as Error).message; }
    setList(l => [line, ...l].slice(0, 20));
  }));
  const latest = useRef(run);
  useEffect(() => { latest.current = run; });
  const wanted = papers.join(',');
  useEffect(() => {
    const stop = new AbortController();
    (async () => {
      while (!stop.signal.aborted) {
        try {
          const job = await fetchPrintJob(wanted, stop.signal);
          if (stop.signal.aborted) return;
          setLost(false);
          if (job) await latest.current(job);
        } catch {
          if (stop.signal.aborted) return;
          setLost(true);
          await new Promise(r => setTimeout(r, 3000));
        }
      }
    })();
    return () => stop.abort();
  }, [wanted]);
  const example = (paper: Paper): Row => ({ number: 'ESSAI', at: new Date().toISOString(), customer: paper === 'invoice' ? 'Client exemple' : undefined, lines: [{ label: "Article d'essai", qty: 1000, unit_name: 'pièce', unit_price: 1000, vat_rate: settings.vatRate, total: 1000 }], vat: [], payments: [], stamp: 0, credit: 0, total: 1000 });
  return <Page title={`Impression : ${title.toLowerCase()}`} actions={<>{papers.map(p => <button key={p} onClick={() => { queue.current = queue.current.then(() => paperFor(p, example(p))); }}>{NAMES[p]} d'essai</button>)}<Link className="button" to="/impression">Changer</Link></>}>
    <div className={`notice ${lost ? 'bad' : 'good'}`} role="status">{lost ? 'Le poste principal ne répond pas. Nouvel essai dans quelques secondes.' : 'Prêt. Laissez cette fenêtre ouverte et visible.'}</div>
    <div className="sheet scroll" ref={cards}>{list.length ? <table><tbody>{list.map(l => <tr key={l.key}><td>{l.text}<span className="sub">{dateTime(l.at)}, demandé par {l.by}</span>{l.error && <span className="sub bad">{l.error}</span>}</td><td className="r"><button onClick={() => run(l.job)}>Imprimer de nouveau</button></td></tr>)}</tbody></table> : <Empty title="Rien n'a encore été imprimé">Sur un téléphone, touchez « Imprimer le ticket » après une vente.</Empty>}</div>
  </Page>;
}

/** Sends a document from a phone to the PC that has the printer. */
export function useShopPrint() {
  const { toast } = useSession();
  return async (saleId: string, paper: Paper) => {
    const { ready } = await sendToPrinter(saleId, paper);
    toast(ready ? `${NAMES[paper]} envoyé${paper === 'invoice' ? 'e' : ''} à l'imprimante` : "En attente. Sur l'ordinateur relié à l'imprimante, vérifiez que la page Impression est ouverte et qu'elle n'attend pas une réponse.", !ready);
  };
}
