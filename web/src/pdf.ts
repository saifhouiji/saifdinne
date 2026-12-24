import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = worker;

/** Render one page at a time on the phone. No original PDF or external URL is
 * passed to the server. A new import uses the same duplicate checks as a photo. */
export async function* pdfPages(file: File) {
  if (file.size > 20 * 1024 * 1024) throw new Error('Choisissez un PDF de 20 Mo ou moins.');
  const task = getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false,
    useWasm: false, maxImageSize: 24_000_000, isOffscreenCanvasSupported: false });
  try {
    const pdf = await task.promise.catch(() => { throw new Error('PDF illisible ou protégé. Importez une photo de chaque page.'); });
    if (pdf.numPages > 10) throw new Error('Ce PDF dépasse 10 pages. Sélectionnez une seule facture de 10 pages au maximum.');
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      try {
        const size = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: 2400 / Math.max(size.width, size.height) });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvas, viewport }).promise;
        const photo = await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('Page illisible.')), 'image/jpeg', 0.94));
        yield { photo, n, total: pdf.numPages };
      } finally { page.cleanup(); }
    }
  } finally { await task.destroy(); }
}
