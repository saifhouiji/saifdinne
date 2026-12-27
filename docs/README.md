# HouijiStore

Store management for a hardware shop and its warehouse: stock, purchases, counter sales, customer credit, cash and shelf locations. The interface is in French, amounts are in Tunisian dinars with three decimals.

This is a first version. It has not been used in a real shop yet. Read [Before real use](#before-real-use).

## Try it

You need [Node.js](https://nodejs.org) 22.18 or later. Check with `node -v`; `npm ci` stops with a message if it is too old. After changing the Node.js version, run `npm ci` again. Prefer it to `npm install`, which can rewrite `package-lock.json` and then block `git pull`. Stop HouijiStore first: `npm ci` replaces the `node_modules` folder.

```
npm ci
npm run build
npm run demo
```

Open http://localhost:3000 and sign in as `patron` (administrator) or `vendeur` (employee), password `demo1234`. All demo data is invented and is recreated at each start.

To try it with a phone on the same Wi-Fi, use `npm run demo:phones` and accept the Windows firewall question. Then open **Réglages** on the PC and scan the code under **Téléphones**. Anyone on that Wi-Fi can open the demo meanwhile.

## Install in the shop

HouijiStore runs on one Windows PC in the shop. Other PCs, tablets and phones on the same network open it in their browser, so an internet cut does not stop anything.

No version is published yet. Until the Releases page has one, follow [Without the package](#without-the-package).

1. Download `HouijiStore-…-windows.zip` from the [Releases page](https://github.com/saifhouiji/saifdinne/releases) on the main PC. Right-click it, open **Properties**, tick **Unblock** if it is there, then extract it.
2. Double-click `Installer.cmd` and accept the Windows question. Nothing else has to be installed. (`Demo.cmd` opens the demo without installing.)
3. Open http://localhost:3000 and create the administrator account. Do this straight away: until it is done, anyone on the network could.
4. On each phone, connect to the shop Wi-Fi and scan the code shown in **Réglages**, under **Téléphones**. See [Phones and printing](#phones-and-printing). On other PCs, open `http://` followed by the address of the main PC and `:3000`, such as `http://192.168.1.20:3000`. The shop network must be marked **Private** in Windows.
5. Give the main PC a fixed address in the router, stop it from going to sleep, and connect the PC and the router to a battery backup (UPS).

HouijiStore then starts with Windows, before anyone signs in, and starts again by itself if it stops. It runs under an account without administrator rights. Data is in `C:\ProgramData\Rackwell\data` and the log in `C:\ProgramData\Rackwell\journaux`. These folders keep the first name of the program, Rackwell, so that an update always finds the data.

Do not open the port to the internet. Traffic on port 3000 is not encrypted, so use a private Wi-Fi that customers do not share.

### Phones and printing

**Scanning.** Phone browsers allow the camera only on a secure address, so phones use `https` and port 3443. The certificate is made on the main PC, so the phone shows a warning: tap **Advanced** or **Show details**, then continue. It can come back from time to time. **Scanner** is then on the counter, in the article list, in deliveries, transfers and counts, and it also reads the shelf labels.

**Printing.** Phones do not print. They send the ticket or invoice to the PC that has the printer:

1. On that PC, open **Impression** and choose tickets, invoices or both. Leave the window open and visible.
2. Press the test button, choose the printer in the print window, and print. The browser suggests the same printer next time.
3. On a phone, tap **Imprimer le ticket** after a sale. The print window opens on the PC.

Someone must sign in on that window again after 14 hours. A document asked for while no window is open waits for up to an hour.

To print without the print window, start Edge with its silent printing option. Use one folder per printer, because each folder remembers its own printer. Run the first line once, sign in, print a test and choose the printer. Close the window, then make a shortcut for the second line:

```
msedge --user-data-dir="%LOCALAPPDATA%\Rackwell\tickets" --app="http://localhost:3000/impression?papier=tickets"
msedge --user-data-dir="%LOCALAPPDATA%\Rackwell\tickets" --kiosk-printing --app="http://localhost:3000/impression?papier=tickets"
```

For an A4 printer, use another folder and `papier=factures`. This silent mode has not been tried with a real printer yet.

### Update

Download the new package and run `Installer.cmd` again, outside opening hours. If the new version does not start, the installer puts the old one back with its data.

### Backups

A checked copy is made at each start and every hour, one file per day, 30 days kept. The administrator sees a warning on the home page when a copy fails or the disk is nearly full.

These copies are on the same PC, so they do not help if it is stolen or its disk dies. Add a second place, such as a USB disk, from PowerShell opened as administrator in the extracted folder:

```
powershell -ExecutionPolicy Bypass -File installer.ps1 -Copie E:\HouijiStore
```

To go back to a backup, use the name of a file in `C:\ProgramData\Rackwell\data\backups`. Sales made after that copy must be entered again. The replaced database is kept beside the new one.

```
powershell -ExecutionPolicy Bypass -File installer.ps1 -Restaurer rackwell-2026-12-22.db
```

### Forgotten administrator password

On the main PC, from PowerShell opened as administrator in the extracted folder. Use `?` instead of the name to list the administrators. HouijiStore can stay open. An administrator changes the password of anyone else in **Réglages**.

```
powershell -ExecutionPolicy Bypass -File installer.ps1 -MotDePasse patron
```

### Without the package

On Linux or macOS, or to run from the source: `npm ci`, `npm run build`, then `npm start`. `npm run restore` lists the backups and `npm run restore -- <file>` restores one, with HouijiStore stopped. `npm run password -- <name>` gives an administrator a new password.

| Variable | Default | Use |
|---|---|---|
| `PORT` | `3000` | Port |
| `PORT_HTTPS` | `PORT` + 443 | Secure address for phones. `0` turns it off |
| `PORT_REMOTE` | `PORT` + 444 | Read-only entrance for administrators away from the shop, reachable from this PC only. See [Everything, away from the shop](#everything-away-from-the-shop). `0` turns it off |
| `HOST` | `0.0.0.0` | `127.0.0.1` limits access to this PC |
| `RACKWELL_DB` | `data/rackwell.db` | Database file |
| `RACKWELL_BACKUPS` | `backups` beside the database | Folder for daily copies |
| `RACKWELL_BACKUP_COPY` | unset | Existing folder on another disk that also receives each copy |
| `HTTPS` | unset | Set to `1` when HouijiStore is behind an HTTPS proxy |

## What it does

- **Articles:** several units per article (box, metre, kilo), several barcodes, retail and professional prices, price history, synonyms in any language, CSV import and export. The import reads the VAT rate and lists what it does not use before you confirm. One code means one article and one unit; labels are printed for a chosen unit, with its own code and price.
- **Comptoir:** prices changed on another device arrive by themselves, phone camera, scanner or typed search, typing mistakes tolerated, mixed payments, credit within a limit, invoices that keep the names and addresses of their day, quotes, baskets on hold that can be paid once, choice of the shelf when an article is in several places, returns to the original shelves.
- **Achats:** orders with approval, partial deliveries, approval for a delivery without an order, with charges or different from its order, average cost including transport, supplier balances, reorder list.
- **Documents:** photograph a supplier's invoice, delivery note or quote, or a quote of the shop. HouijiStore reads it on the main PC, without internet, and proposes a draft beside the photo. See [Photographed documents](#photographed-documents).
- **Stock:** every change is a movement that cannot be edited, transfers, reported losses with approval, counts that allow sales to continue.
- **Plan:** racks in 2D and 3D, location codes such as `A01-02-N3`, "where is this article?".
- **Caisse, clients, rapports:** till opening and closing, account statements, cheques and bills, margin, sleeping stock, requests not served.
- **Corrections:** the administrator can correct or cancel a payment, an expense, a withdrawal, an opening balance or the debt of a delivery with **Corriger**, and set an average cost right. The first entry stays, the till follows, and **Journal** keeps the reason. A wrong payment method on a sale or a wrong opening amount of a till cannot be corrected yet.
- **Showroom:** a tile ticked **Afficher dans le showroom** can be tried in 3D by customers on their own phone. Optional, off by default: their choice comes back as a QR code, ready for a quote. See [The showroom](#the-showroom).
- **Réglages, Modèle de facture:** logo, colour, prices with or without VAT, and texts of invoices and quotes, with a preview and a test print. What an invoice must carry has no switch. An invoice already made keeps its look.
- **Réglages:** users, roles with 23 permissions, limits, activity log. A change of VAT rate or of the content of a box is logged with both values; when an employee makes it, the administrator finds it on the home page under **À vérifier**.

## The showroom

Customers scan a sign in the shop and try the tiles in 3D rooms, without an account. The site they open is a separate program, [tile-showroom](https://github.com/saifhouiji/tile-showroom), on free hosting, so it works while this PC is off. It has no administration: everything is decided here.

1. **Publish a tile.** On the article, tick **Afficher dans le showroom**, photograph one tile on white paper, check its four corners and size, look at the preview, and save. The base unit must be `m²` or `pièce`, with the box under **Autres unités**. The site follows within seconds, also after a new name or price.
2. **Let customers in.** In **Showroom**, **Affiches et accès**, create a sign and print it in A4. It carries the logo and the title "Houiji Showroom". **Carreaux publiés** prints a label that opens the showroom on one tile. The label follows the article: it still works after a new reference, and says so when the tile is no longer shown. Deactivating a sign ends the visits opened with it.
Customers' projects are off until **Recevoir les projets des clients** is ticked in **Réglages du showroom**. Until then nobody sees them, neither customers nor sellers. With it:

3. **Open a project.** The customer taps **Montrer au vendeur**. Scan the code at the counter or in **Showroom**, or type it. Check the surfaces: HouijiStore counts tiles with the allowance for cuts, then whole boxes when the article has a box.
4. **Create the quote.** It is an ordinary quote with today's prices. Stock and accounts change only if it is sold at the counter. When a surface or a price is missing, the total says so and you must tick **Continuer sans**. A second quote for the same design replaces the first, after a confirmation. When the customer changed the design, the first quote stays open with the design it was made for.

Customers see the name, reference, size and picture of a tile, and how it is sold (for example a box of 25). With prices on, the phone announces the retail price for whole boxes, the same as the counter; professional prices show only at the counter. Prices and "en stock" are off until the owner turns them on, and the quantity in stock, costs and suppliers are never shown to customers. Only a role with the permission "Gérer le showroom" publishes tiles and signs. When projects are on, every seller can open them.

### Connect the site

Do it in this order: the site first, then HouijiStore.

1. In HouijiStore, open **Showroom**, **Réglages du showroom**, and copy the key.
2. Put the site online as its [README](https://github.com/saifhouiji/tile-showroom#readme) explains, with that key as `RACKWELL_KEY`.
3. Paste the address of the site in HouijiStore and save. HouijiStore checks the address and the key first.
4. Print the signs **after choosing the final address**. A sign contains the address, so a new address means new signs.

If somebody else may know the key, **Changer la clé** on the same page makes a new one. Copy it into `RACKWELL_KEY` as well: until then nothing new is sent, and customers keep the last catalogue.

To try both on one PC, write `RACKWELL_KEY=` and the key in the file `.dev.vars` of `tile-showroom`, run `npm ci` and `npm start` there, and use `http://localhost:8787` as the address. That address opens only on this PC, not on a phone.

To update, put the new showroom online before the new HouijiStore. HouijiStore keeps trying each minute when the site does not answer, and customers keep the last catalogue. To go back, clear the address in HouijiStore: the shop works as before, and nothing else depends on the site. Close the showroom first with **Showroom ouvert aux clients** if customers must not use it meanwhile.

## The stock away from the shop

An administrator can look at the stock on their own phone, from anywhere, also while this PC is off. The page can only be read. It is on the showroom's site, at its address followed by `/stock`, so [connect the site](#connect-the-site) first.

1. In **Réglages**, **Stock en ligne**, choose the administrator and press **Relier un téléphone**.
2. Scan the code with the phone and touch **Relier ce téléphone**. The code works once, for 15 minutes.

The phone shows each article with its quantity in the shop and in the warehouse, a search, and the articles below their minimum or sold out. Changes arrive within about a minute and a half. The page says when the shop last sent something, and warns after half an hour of silence, because the PC or the shop's internet is then off and the figures may be old.

Names, references, categories, quantities and minimums go online. Prices, costs, suppliers and customers do not. Nothing goes before a phone is joined, and removing the last one erases the copy.

**A lost phone:** press **Retirer** beside it. It is shut out as soon as the site answers. Someone who is deactivated, or is no longer an administrator, loses their phones by themselves. A phone that has not looked for 90 days has to be joined again, and so does every phone after a change of address.

## Everything, away from the shop

An administrator can open HouijiStore itself from anywhere and see everything: stock, prices, sales, purchases, customers and their debts, suppliers, every till, reports, users, settings and the log. **Nothing can be changed from there.** The server refuses it, not only the screens: from outside it accepts only a list of pages to read, and the database is locked against writing while it reads them.

It works only while this PC and the shop's internet are on, because the data stays here. For the stock alone, [the copy above](#the-stock-away-from-the-shop) also opens when the PC is off.

**Two locks.** Cloudflare Access first asks who you are and lets in only the e-mail addresses you listed. HouijiStore then asks for the name and password of an administrator. An employee's account does not open from outside. After five wrong passwords the outside closes for five minutes, and the shop is not affected. Each connection is in **Journal**. Without Access in front, HouijiStore answers nothing.

**What stays at the shop:** the counter, the printers, downloading the whole database, the key of the showroom, opening a customer's project, and joining phones.

### Set it up

You need a domain that is active in a Cloudflare account, for example `houiji.tn`. A `workers.dev` address cannot do this. The tunnel and Access are in Cloudflare's free plan. Opening Zero Trust for the first time asks for a payment card, also for the free plan: choose **Free**.

Do Access first, so that the address is never open without it.

1. **The lock.** In the Cloudflare dashboard, **Zero Trust**, **Access controls**, **Applications**, create an application of the type **Self-hosted**, with the public hostname `gestion.` and your domain. Add one policy: **Allow**, **Emails**, and the address of each administrator, nothing else.
2. **The tunnel.** In **Networking**, **Tunnels**, create a tunnel and choose Windows. On the shop's PC, install `cloudflared`, then run the command that the page shows (`cloudflared.exe service install …`) in a Command Prompt opened as administrator. It starts with Windows. Keep the command to yourself: it contains the key of the tunnel.
3. **The road.** In the tunnel, add a published application with the same hostname and the service `http://localhost:3444`. Never use 3000 or 3443: they are the shop's own entrances, where changes are allowed.
4. **Check.** On a phone with the Wi-Fi off, open `https://gestion.` and your domain. Cloudflare must ask who you are before HouijiStore appears, and the top of each page must say **Hors du magasin : consultation seulement**.

**Someone leaves:** take their address out of the policy, and deactivate their account in HouijiStore. **To close everything,** stop the tunnel in the dashboard, or set `PORT_REMOTE=0`.

Cloudflare carries the pages, so it is able to see what passes through. HouijiStore keeps no copy on the phone.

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

1. Photograph a French document or use **Importer un PDF**. One PDF represents one invoice, up to 10 pages and 20 MB. The browser renders the pages separately and sends images to the HouijiStore server. Keep the original PDF separately. Check page count and order before receipt. If transfer stops, reopen the draft and add missing pages.
2. Check the supplier, invoice number, HT/TTC mode and each amount against the paper. Use **À vérifier** to jump to the next incomplete line. When changing supplier, check matches and count again. Correct a misread quantity manually. On a paper that gives only a name and an amount, fill in the quantity; the price of one follows. A crossed-out line is read like any other: remove it. A typed change is saved before internal navigation. If saving fails, stay on the page and retry. Reloading discards local changes.
3. For an invoice, confirm each VAT rate, including zero, and supply the TTC total. The calculation uses integer millimes, adds the stamp once and rounds at the tax-group level. Small rounding gaps are ignored. Enter transport, port or FODEC under **Frais HT**. For any other difference, correct the figure or write why it is accepted: a manager can then confirm, and anyone else sends it to the manager with that reason. A missing number, total, price or VAT rate always has to be filled in. Do not invent a tax rate just to clear a warning.
4. Choose **Déjà reçue** to attach an invoice to a delivery recorded earlier, even if the image has no readable rows. This preserves the existing receipt and balance. Review any amount difference separately. A supplier number already attached, pending or received cannot start a second receipt. Use the complete printed reference including any series and year.
5. For a new delivery, count what arrived, check packs and storage locations, and compare the paper and received totals in **Bilan avant validation**. A change to a counted pack requires a recount. A partial receipt posts only the value of the counted goods, the charges and the entered stamp. Preserve claims for the missing goods separately.
6. Confirm the summary. Employees without approval rights submit unordered or disputed invoices for approval. The responsible user can inspect the original invoice from **Achats**. Pending and rejected requests leave stock and debt unchanged. Rejected requests can be reopened. Supplier matches are learned only after posting.

Document photos require receiving and purchase price visibility. The document list searches the 200 most recent results, prioritizing open drafts. The product stock projection is indicative while other terminals are selling.

### From a handwritten invoice to stock labels

1. In **Achats**, choose **Facture manuscrite** for a photo you prefer to check yourself. This keeps the original photo and starts a supplier invoice immediately, without running the whole-page reader. Use **Page manuscrite** to add another page. Printed pages and PDFs keep their normal workflow.
2. Select **Isoler une ligne** below a photo. Tap the row and adjust the band. **Lire la zone** runs the bundled reader on just that strip. If the result is poor, choose **Saisir cette ligne à la main**. The crop stays next to the entry for comparison. You can also add a line without using the reader.
3. For an existing row, tick only the proposed changes you accept. Changing the name or reference clears the product match. Changing a quantity or pack requires a new count. A weak numeric OCR score is a reminder to inspect the photo. The absence of a warning does not guarantee accuracy.
4. Scan the manufacturer's code or select a matching article. For a new box, specify how many base units it contains. With no manufacturer code, HouijiStore assigns a separate internal code to the new box. Creating the product saves a catalogue record immediately. Stock changes only after confirmation and any required approval.
5. For an unassigned item choose a site. HouijiStore suggests an unoccupied shelf slot, preferring a rack that already stores that category and excluding defaults and other slots selected on this invoice. Confirm physical space at the shelf. Suggestions are based on the displayed catalogue and do not reserve a place.
6. Once posted, reopen the invoice on the PC connected to the label printer. **Rangement et étiquettes** groups the paper by article, pack and destination. Use the location link to see the indicated shelf on the 3D plan. Locations refer to this document and may differ from today's stock after a transfer.
7. Choose Code 128 or QR, set the desired copies, and print a maximum of 200 labels per batch on 50 × 30 mm media. Zero skips a group. The QR carries the same identifier as the barcode. Only the exact unit's code is used. Resolve ambiguous codes and changed pack sizes before printing. Verify a sample with the shop's scanner.

Test with a copy of the shop data. For handwriting, compare the proposed figures with a set of previously unseen supplier papers and count corrections by field. The automatic browser tests use synthetic images.

### Optional assistance for handwriting and Arabic

The reader is not tied to one layout: it finds the columns by their titles and by what multiplies, so their order, a discount or VAT column, missing borders, totals above the table, till receipts and lists without prices are handled. What it did not turn into a line stays under **Texte lu**, where each row can be added to the lines with one tap.

The reader inside HouijiStore also reads clear handwritten figures and Latin letters, less surely than print. A note written across the page is shown under the photo. It does not read Arabic. For an experimental second reading, install Ollama and a locally installed, image-capable model that supports structured responses on the HouijiStore server. Configure Ollama for local-only processing and set `RACKWELL_INVOICE_MODEL` to that model's installed name in the HouijiStore process environment. Restart HouijiStore. Leave the variable unset to disable the feature. No model is downloaded by HouijiStore.

In **Isoler une ligne**, choose **IA locale · manuscrit** to submit only the cropped strip. Verify the proposed amounts, including decimal separators. The optional model can return Latin or Arabic-Indic digits in numeric strings.

Select **Lecture IA** for one page. HouijiStore submits the saved image to the loopback Ollama service on port 11434. Verify the proposed lines, language, decimal placement and tax basis. **Copier au brouillon** replaces the selected page's rows after confirmation and preserves completed header fields. Choose the article, unit and location again and recount. The suggestion carries no stock, supplier, approval or payment instructions. An unavailable model leaves the existing draft intact. Test real handwriting and mixed-language documents on the shop computer before relying on suggestions.

### Recover invoice evidence

Local daily snapshots and the optional second disk each store the referenced images in a sibling folder named after the active database, normally `rackwell-documents`. The browser download contains only the database. Keep both the database and folder when moving a backup. Images may be shared by multiple snapshots and are retained independently of the 30-day database rotation.

With HouijiStore stopped, run `npm run restore -- path/to/backup.db`. If the folder has moved, add its path as the second argument. Restore checks each image against its filename. The data always comes back; papers whose photo is missing or damaged are listed at the end, with the folder to copy the photos into if you find them. A photo that is lost before its first copy is listed in **Réglages** and does not stop the backups. Use a fresh destination for a recovery drill, then check sample photos, stock and supplier balances.

## When the main PC does not answer

A device that already has the counter open keeps selling cash or credit. Each sale is written to the storage of that device before it is confirmed, and sent when the PC is back, even if the browser was closed meanwhile. It keeps the hour it was made and goes to the till that was open then. Sending twice is harmless, also from two tabs. If the device cannot store the sale, the counter says so and does not confirm it. On other devices, do not close or reload the page if you want to keep selling: the sales are safe, but browsers only allow full offline start on the main PC itself, or with a certificate they trust.

## Rules to decide

These are starting values, chosen so that the shop can work. The owner should confirm each one.

| Question | Now | Where to change it |
|---|---|---|
| Where do returned goods go? | Back to the shelves they were sold from; the seller can pick another | Réglages |
| How much cash can an employee hand out for one refund or expense? | 100 DT | Réglages, or the permission "Retirer de l'argent pour le propriétaire" |
| Who takes money out for the owner? | The administrator | Role permissions |
| Can an employee do returns? | Yes | Role permission "Faire des retours clients" |
| Can a paper that does not add up be confirmed? | Yes, after a question. If an employee does it, it shows on the home page under "À vérifier" | Not a setting, see [decision 20](decisions.md) |
| When does a delivery received by an employee need approval? | No order, any transport or other charge, more than ordered, a price more than 5 % away, a higher VAT rate, or a stamp above 1 DT | The 5 % is in Réglages. Role permission "Approuver les commandes fournisseurs" |
| Who corrects a wrong payment, expense or cost? | The administrator, with a reason | Not a setting, see [decision 24](decisions.md) |
| Do customers see prices and availability in the showroom? | No | Showroom, Réglages du showroom |
| Can customers leave a project for the seller? | No | Showroom, Réglages du showroom |
| Are tiles of a project sold in whole boxes? | Yes when the article has a box. The seller can change the quantity | Not a setting |
| Do the lines of an invoice show prices with or without VAT? | With VAT, and the total without VAT of each rate below. To confirm with the accountant: article 18 of the VAT code asks for the price without VAT | Réglages, Modèle de facture |
| Who sees the stock away from the shop? | Administrators, on phones they have joined. Nobody until then | Réglages, Stock en ligne |
| Who sees everything away from the shop? | Administrators, reading only. Nobody until the tunnel is set up | Cloudflare Access, and the role in Réglages |
| Who sees supplier prices on orders? | Those who prepare or approve orders. Someone who only receives does not | Role permission "Préparer les commandes fournisseurs" |
| Can an article be sold when the recorded stock is empty? | Yes, and it shows on the home page. Look at "Stock négatif" and "À vérifier" every day | Not a setting, see [decision 4](decisions.md) |

## Before real use

- Have an accountant confirm how supplier invoices are recorded: the debt follows what was delivered, with the VAT printed on the paper, plus the stamp duty. A shortage or a credit note is not settled by itself.
- Have an accountant confirm VAT rates, stamp duty, invoice wording and numbering. The 19 % rate is only a starting value and stamp duty starts at zero.
- Check the rules for customer data with the INPDP or a lawyer.
- Try scanning with the phones of the shop, Android and iPhone, on real packaging.
- Test the real receipt printer (72 mm wide) and label printer (50 × 30 mm).
- Install, update, go back and restore once on a spare computer, with backups on a separate disk.
- Import and count one category, then run it beside the current method for two weeks.

## Not included

Quotes, labels and account statements print only from a PC. Reservations, serial numbers and warranties, online access, several shops, Arabic screens and automated multi-receipt reconciliation. [Decisions](decisions.md) explains the main choices.

## Development

`npm run dev:server` and `npm run dev:web` start the server and the interface with reload.

| Command | Checks |
|---|---|
| `npm test` | Business rules, API, and real stops: the program is killed during sales, backups are restored |
| `npm run test:e2e` | The built application in a browser, including selling while the server is off and reading invented papers. Needs `npm run build`, and once `npx playwright install chromium` |
| `npm run test:e2e` with the [showroom](https://github.com/saifhouiji/tile-showroom) built in `../tile-showroom` | Also the whole way with both programs, from a new tile to the quote. Skipped without that folder; `SHOWROOM_DIR` gives another one |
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
