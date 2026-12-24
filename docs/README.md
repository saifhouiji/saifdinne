# Rackwell

Store management for a hardware shop and its warehouse: stock, purchases, counter sales, customer credit, cash and shelf locations. The interface is in French, amounts are in Tunisian dinars with three decimals.

This is a first version. It has not been used in a real shop yet. Read [Before real use](#before-real-use).

## Try it

You need [Node.js](https://nodejs.org) 22.18 or later. Check with `node -v`; `npm install` stops with a message if it is too old. After changing the Node.js version, delete the `node_modules` folder and run `npm install` again.

```
npm install
npm run build
npm run demo
```

Open http://localhost:3000 and sign in as `patron` (administrator) or `vendeur` (employee), password `demo1234`. All demo data is invented and is recreated at each start.

## Install in the shop

Rackwell runs on one Windows PC in the shop. Other PCs, tablets and phones on the same network open it in their browser, so an internet cut does not stop anything.

No version is published yet. Until the Releases page has one, follow [Without the package](#without-the-package).

1. Download `Rackwell-…-windows.zip` from the [Releases page](https://github.com/saifdinne/saifdinne/releases) on the main PC. Right-click it, open **Properties**, tick **Unblock** if it is there, then extract it.
2. Double-click `Installer.cmd` and accept the Windows question. Nothing else has to be installed. (`Demo.cmd` opens the demo without installing.)
3. Open http://localhost:3000 and create the administrator account. Do this straight away: until it is done, anyone on the network could.
4. On the other devices, open `http://` followed by the address of the main PC and `:3000`, such as `http://192.168.1.20:3000`. Run `ipconfig` on the main PC to find it. The shop network must be marked **Private** in Windows.
5. Give the main PC a fixed address in the router, stop it from going to sleep, and connect the PC and the router to a battery backup (UPS).

Rackwell then starts with Windows, before anyone signs in, and starts again by itself if it stops. It runs under an account without administrator rights. Data is in `C:\ProgramData\Rackwell\data` and the log in `C:\ProgramData\Rackwell\journaux`.

Do not open the port to the internet. Traffic on the shop network is not encrypted, so use a private Wi-Fi that customers do not share.

### Update

Download the new package and run `Installer.cmd` again, outside opening hours. If the new version does not start, the installer puts the old one back with its data.

### Backups

A checked copy is made at each start and every hour, one file per day, 30 days kept. The administrator sees a warning on the home page when a copy fails or the disk is nearly full.

These copies are on the same PC, so they do not help if it is stolen or its disk dies. Add a second place, such as a USB disk, from PowerShell opened as administrator in the extracted folder:

```
powershell -ExecutionPolicy Bypass -File installer.ps1 -Copie E:\Rackwell
```

To go back to a backup, use the name of a file in `C:\ProgramData\Rackwell\data\backups`. Sales made after that copy must be entered again. The replaced database is kept beside the new one.

```
powershell -ExecutionPolicy Bypass -File installer.ps1 -Restaurer rackwell-2026-12-22.db
```

### Without the package

On Linux or macOS, or to run from the source: `npm ci`, `npm run build`, then `npm start`. `npm run restore` lists the backups and `npm run restore -- <file>` restores one, with Rackwell stopped.

| Variable | Default | Use |
|---|---|---|
| `PORT` | `3000` | Port |
| `HOST` | `0.0.0.0` | `127.0.0.1` limits access to this PC |
| `RACKWELL_DB` | `data/rackwell.db` | Database file |
| `RACKWELL_BACKUPS` | `backups` beside the database | Folder for daily copies |
| `RACKWELL_BACKUP_COPY` | unset | Existing folder on another disk that also receives each copy |
| `HTTPS` | unset | Set to `1` when Rackwell is behind an HTTPS proxy |

## What it does

- **Articles:** several units per article (box, metre, kilo), several barcodes, retail and professional prices, price history, synonyms in any language, CSV import and export. One code means one article and one unit; labels are printed for a chosen unit, with its own code and price.
- **Comptoir:** scanner or typed search, typing mistakes tolerated, mixed payments, credit within a limit, invoices that keep the names and addresses of their day, quotes, baskets on hold that can be paid once, choice of the shelf when an article is in several places, returns to the original shelves.
- **Achats:** orders with approval, partial deliveries, deliveries that differ from the order held for approval, average cost including transport, supplier balances, reorder list.
- **Documents:** photograph a supplier's invoice, delivery note or quote, or a quote of the shop. Rackwell reads it on the main PC, without internet, and proposes a draft beside the photo. See [Photographed documents](#photographed-documents).
- **Stock:** every change is a movement that cannot be edited, transfers, reported losses with approval, counts that allow sales to continue.
- **Plan:** racks in 2D and 3D, location codes such as `A01-02-N3`, "where is this article?".
- **Caisse, clients, rapports:** till opening and closing, account statements, cheques and bills, margin, sleeping stock, requests not served.
- **Réglages:** users, roles with 22 permissions, limits, activity log.

## Photographed documents

In **Achats**, "Photographier un document" opens the camera of a phone, or the files on a PC. Nothing changes in stock or accounts before someone confirms.

| Paper | What it becomes |
|---|---|
| Invoice or delivery note of a supplier | A receipt, with the quantities counted at the door |
| Invoice for goods already received | Attached to that receipt. Stock and debt do not change |
| Quote of a supplier | An order to approve. Never stock |
| Quote of this shop for a customer | A quote in the counter |
| Anything else | The photo is kept |

### Receive and verify

1. Photograph a printed French document or use **Importer un PDF**. One PDF represents one invoice, up to 10 pages and 20 MB. The browser renders the pages separately and sends images to the Rackwell server. Keep the original PDF separately. Check page count and order before receipt. If transfer stops, reopen the draft and add missing pages.
2. Check the supplier, invoice number, HT/TTC mode and each amount against the paper. Use **À vérifier** to jump to the next incomplete line. When changing supplier, check matches and count again. Correct a misread quantity manually. A typed change is saved before internal navigation. If saving fails, stay on the page and retry. Reloading discards local changes.
3. For an invoice, confirm each VAT rate, including zero, and supply the TTC total. The calculation uses integer millimes, adds the stamp once and rounds at the tax-group level. A discrepancy on a complete invoice blocks receipt. Do not invent a tax rate just to clear a warning.
4. Choose **Déjà reçue** to attach an invoice to a delivery recorded earlier, even if the image has no readable rows. This preserves the existing receipt and balance. Review any amount difference separately. A supplier number already attached, pending or received cannot start a second receipt. Use the complete printed reference including any series and year.
5. For a new delivery, count what arrived, check packs and storage locations, and compare the paper and received totals in **Bilan avant validation**. A change to a counted pack requires a recount. A partial receipt posts only the value of the counted goods and the entered stamp. Preserve claims for the missing goods separately.
6. Confirm the summary. Employees without approval rights submit unordered or disputed invoices for approval. The responsible user can inspect the original invoice from **Achats**. Pending and rejected requests leave stock and debt unchanged. Rejected requests can be reopened. Supplier matches are learned only after posting.

Document photos require receiving and purchase price visibility. The document list searches the 200 most recent results, prioritizing open drafts. The product stock projection is indicative while other terminals are selling.

### Optional assistance for handwriting and Arabic

The default reader remains Tesseract for printed French. For an experimental second reading, install Ollama and a locally installed, image-capable model that supports structured responses on the Rackwell server. Configure Ollama for local-only processing and set `RACKWELL_INVOICE_MODEL` to that model's installed name in the Rackwell process environment. Restart Rackwell. Leave the variable unset to disable the feature. No model is downloaded by Rackwell.

Select **Lecture IA** for one page. Rackwell submits the saved image to the loopback Ollama service on port 11434. Verify the proposed lines, language, decimal placement and tax basis. **Copier au brouillon** replaces the selected page's rows after confirmation and preserves completed header fields. Choose the article, unit and location again and recount. The suggestion carries no stock, supplier, approval or payment instructions. An unavailable model leaves the existing draft intact. Test real handwriting and mixed-language documents on the shop computer before relying on suggestions.

### Recover invoice evidence

Local daily snapshots and the optional second disk each store the referenced images in a sibling folder named after the active database, normally `rackwell-documents`. The browser download contains only the database. Keep both the database and folder when moving a backup. Images may be shared by multiple snapshots and are retained independently of the 30-day database rotation.

With Rackwell stopped, run `npm run restore -- path/to/backup.db`. If the folder has moved, add its path as the second argument. Restore verifies image contents against their filenames and stops before replacing the active database if a referenced image is missing or damaged. Use a fresh destination for a recovery drill, then check sample photos, stock and supplier balances.

## When the main PC does not answer

A device that already has the counter open keeps selling cash or credit. Each sale is written to the storage of that device before it is confirmed, and sent when the PC is back, even if the browser was closed meanwhile. It keeps the hour it was made and goes to the till that was open then. Sending twice is harmless, also from two tabs. If the device cannot store the sale, the counter says so and does not confirm it. On devices that reach the PC over plain `http`, do not close or reload the page if you want to keep selling: the sales are safe, but browsers only allow full offline start on `https` or on the main PC itself.

## Rules to decide

These are starting values, chosen so that the shop can work. The owner should confirm each one.

| Question | Now | Where to change it |
|---|---|---|
| Where do returned goods go? | Back to the shelves they were sold from; the seller can pick another | Réglages |
| How much cash can an employee hand out for one refund or expense? | 100 DT | Réglages, or the permission "Retirer de l'argent pour le propriétaire" |
| Who takes money out for the owner? | The administrator | Role permissions |
| Can an employee do returns? | Yes | Role permission "Faire des retours clients" |
| Can a paper that does not add up be confirmed? | Yes, after a question. If an employee does it, it shows on the home page under "À vérifier" | Not a setting, see [decision 20](decisions.md) |
| When does a delivery need approval? | More than ordered, or a price more than 5 % away | Réglages |
| Who sees supplier prices on orders? | Those who prepare or approve orders. Someone who only receives does not | Role permission "Préparer les commandes fournisseurs" |
| Can an article be sold when the recorded stock is empty? | Yes, and it shows on the home page. Look at "Stock négatif" and "À vérifier" every day | Not a setting, see [decision 4](decisions.md) |

## Before real use

- Have an accountant confirm how supplier invoices are recorded: the debt follows what was delivered, with the VAT printed on the paper, plus the stamp duty. A shortage or a credit note is not settled by itself.
- Have an accountant confirm VAT rates, stamp duty, invoice wording and numbering. The 19 % rate is only a starting value and stamp duty starts at zero.
- Check the rules for customer data with the INPDP or a lawyer.
- Test the real scanner, receipt printer (72 mm wide) and label printer (50 × 30 mm).
- Install, update, go back and restore once on a spare computer, with backups on a separate disk.
- Import and count one category, then run it beside the current method for two weeks.

## Not included

Reservations, serial numbers and warranties, online access, several shops, Arabic screens, camera barcode scanning and automated multi-receipt reconciliation. [Decisions](decisions.md) explains the main choices.

## Development

`npm run dev:server` and `npm run dev:web` start the server and the interface with reload.

| Command | Checks |
|---|---|
| `npm test` | Business rules, API, and real stops: the program is killed during sales, backups are restored |
| `npm run test:e2e` | The built application in a browser, including selling while the server is off and reading invented papers. Needs `npm run build`, and once `npx playwright install chromium` |
| `npm run volume` | Speed with 10,000 articles and a year of sales. Add ` -- 1825` for five years |
| `npm run lint`, `npm run typecheck` | Code |

GitHub runs all of these on every pull request, on Linux and Windows, and also installs, breaks, updates and restores the Windows package. To publish a version, change `version` in `package.json`, merge, then push the matching tag, such as `v0.2.0`. The package appears on the Releases page only if every check passes.

| Folder | Content |
|---|---|
| `server/` | Rules, database and API. `schema.ts` holds the migrations: add one, never edit an old one |
| `shared/` | Amounts, quantities and permissions used by both sides |
| `web/` | Interface (React) |
| `tests/` | Critical scenarios, and `e2e/` for the browser |
| `windows/` | Package and installer for the main PC |
