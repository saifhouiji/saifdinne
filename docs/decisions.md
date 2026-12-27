# Decisions

Short records of choices that would be costly to change.

## 1. One program and one SQLite file, on a PC in the shop

The shop must sell during internet cuts. A server on the local network does that without any synchronisation between a cloud and the shop, which is the hardest part to get right. SQLite needs no administration, and a backup is one file.

*Cost:* the main PC is a single point of failure, so backups outside it matter. No access from home for now.
*Revisit when:* a second shop, or remote access, becomes a real need. [Decision 10](#10-how-houijistore-grows) compares the options.

## 2. Whole numbers only

Amounts are stored in millimes and quantities in thousandths of a unit. Unit costs use thousandths of a millime, because one screw can cost 12,345 millimes. No rounding drift is possible in totals.

## 3. Stock is a list of movements

Nothing sets a stock figure directly. A trigger adds each movement to the stock table, and movements cannot be edited or deleted. The money owed by customers and to suppliers works the same way.

## 4. A sale is never blocked for lack of stock

If the customer is holding the article, the record is wrong, not the customer. The sale goes through, stock turns negative, and the home page lists it for counting. Transfers and supplier returns are blocked, because those can wait for a count.

## 5. Every operation has an id made by the device

The server runs each id once and returns the same answer afterwards. This covers double clicks, lost connections and sales sent again after an outage.

## 6. Rules broken offline are recorded, not refused

A discount or credit limit may be exceeded, or a basket on hold sold twice, in a sale made while the server was away. The goods are already gone, so the sale is saved and marked for the administrator to review.

## 7. One database per business

If HouijiStore is sold to other shops, each gets its own database file. It isolates their data completely and keeps every query simple. There is no `tenant_id` column.

## 8. Permissions per action, not per role

Roles are lists of permissions that the administrator edits. The server checks each action; the interface only hides what is not allowed.

## 9. Rules before AI

Reordering uses minimum and maximum stock. Search uses synonyms and tolerates one typing mistake per word. Forecasting needs about a year of real sales first.

## 10. How HouijiStore grows

**Status** · Proposed on 2026-12-22. Pending confirmation from Saif.

**Context.** One shop and one warehouse today; other shops or a subscription service perhaps later. The shop has to sell during internet cuts. One person maintains the software. The real number of articles and sales is not known yet, so the figures below use invented volumes.

| | A. One PC per shop, SQLite (current) | B. Hosted server, PostgreSQL | C. Several services in the cloud |
|---|---|---|---|
| Internet cut | The whole shop works | Only counters already open, without fresh stock | Same as B |
| Monthly cost | None beyond the PC and its backup disk | A server and a managed database | Highest |
| Work to run it | Install, back up, update | Also certificates, monitoring, security updates | A team |
| Access from outside | No | Yes | Yes |
| Several shops, shared stock | No | Yes | Yes |
| Main risk | The PC breaks | The connection breaks | Complexity |

**Decision.** Keep A for this shop, and put the effort into its real risks: a broken PC, a failed update and a slow screen. C is ruled out: nothing here needs it.

**What was measured.** `npm run volume` fills a database with 10,000 articles and 200 sales a day. With five years of it (365,000 sales, about 400 MB), on the development machine:

| Request | Before | After |
|---|---|---|
| Record a sale | 1.3 ms | 1.8 ms |
| Download after each sale, per device | 4.5 MB | 2 KB |
| Home page | 263 ms | 10 ms |
| Monthly report | 2,146 ms | 65 ms |
| Reorder list | 1,157 ms | 71 ms |

A shop PC will be slower, but there is wide room. Volume is not a reason to leave SQLite.

**Consequences.** Updates reach each shop as a package, not by themselves. Losing the PC loses at most the last hour, if a second copy is on another disk; without one, it loses everything.

**When to move.**
- *Access from home:* put a private network such as a VPN in front of A first. No change to HouijiStore.
- *A few other businesses:* one instance and one database file for each, on their PC or on one server behind HTTPS. Decision 7 already allows it.
- *One business with several shops sharing stock in real time:* move to B. All the SQL is in `server/`, but it uses SQLite functions and synchronous calls, so this is a real project, and the shop then depends on its connection. Do not start it before a second shop exists.

## 11. Updates are packages that undo themselves

A shop has nobody to repair a failed update on a Saturday morning. The Windows package contains Node.js and every library, so installing needs no internet. The installer keeps the old version and its data, starts the new one, asks it for its version, and goes back if there is no answer. Each change to the installer is tested on a real Windows machine in CI, including with a version broken on purpose.

*Not chosen:* Docker, because Docker Desktop is one more thing to maintain on a shop PC; automatic updates, because the owner should choose the moment.

## 12. Phones scan over https with a certificate made in the shop

Browsers block the camera on plain `http`. The main PC makes its own certificate and answers on a second port. Phones show a warning, which is the cost of having no domain name, no account and no internet dependency.

*Not chosen:* a public certificate, because it needs a domain name and internet to renew; installing an authority on each phone, because whoever copies its key could imitate any site for those phones.
*Revisit when:* the warning bothers the staff in daily use.

## 13. Phones print through a page left open on a PC

A phone asks for a document, and a browser window on the PC that has the printer prints it. This works with any printer Windows knows, for 80 mm tickets and A4 invoices, with the layouts that already exist.

*Cost:* that window must stay open and signed in. Requests are kept in memory only, because a sale can always be printed again.
*Not chosen:* sending commands straight to a receipt printer. It needs no window, but it depends on the model and does not help with A4 invoices.
*Revisit when:* the shop has its printers, if the window proves unreliable.

## 14. A sale is on the device before it is on its way

**Status** · Decisions 14–19 were proposed after the 2026-12-22 application review. Pending confirmation from Saif.

The counter writes each sale to the storage of the browser, one record per sale, before sending it, and erases that record once the server has answered. A lost answer, a closed tab or a browser that stops cannot lose it. Two tabs cannot overwrite each other, because no list is shared.

The device sends the *age* of an offline sale, not its hour, because the clock of a phone can be wrong. Money goes to the till that was open at that moment. If that till is already closed, its expected amount is corrected: the money was in the drawer when it was counted. The document number still follows the order of arrival, and an invoice carries the date of its number.

## 15. Papers keep the details of their day

A sale points to a stored copy of the names and addresses of the shop and of the customer. Sales made before this existed received the details known on the day of the update, and their page says so, because the original ones cannot be recovered.

## 16. One code, one meaning

References and barcodes share one space: a code belongs to one article and one unit. Capitals and the leading zero of 12-digit codes do not make a difference. Conflicts already saved are listed on the home page, and the counter refuses to scan them rather than choosing.

## 17. A delivery that differs from its order waits

The goods are at the door, so refusing the form would only push people to type a false number. The delivery is kept as it was received, and changes neither stock nor debt until someone approves it.

## 18. Payments on account settle the oldest sale first

This tells which credit sales have been paid, and so what may be refunded in cash. It is worked out from the account, not stored. A cheque counts once it is cleared.

*Not chosen:* asking the cashier which invoices each payment is for. It is slower at the counter, and customers rarely say.

## 19. Goods never arrive on a removed shelf

All stock changes pass through one function, which refuses it. Removing a shelf also clears it as the usual place of articles, so that someone chooses a new one.

## 20. Papers are read on the main PC, and people decide

**Status** · Decisions 20 and 21 were proposed on 2026-12-24. Pending confirmation from Saif.

A photo of a purchase paper is turned into a draft by PP-OCRv6 (small), a free reader (Apache 2.0) that runs inside HouijiStore. It needs no account, no internet and no payment, and runs on the HouijiStore server. Host it on the shop PC to keep images on site. It adds about 50 MB to the program. It replaced Tesseract, which lost figures on photographed papers and could not read handwriting.

Its weakness is accuracy, so nothing relies on it alone. Columns are recognised because quantity × price gives the amount, which works for layouts never seen before. The same arithmetic then points at wrong figures. A value that cannot be read stays empty, and a note written across the page is shown but never used. The quantity delivered is always given by a person, not taken from the paper.

*Not chosen:* an online reading service. The reader here knows no Arabic, and its handwriting was only tried on one real note and on imitations. An online service would probably read those better, but it costs money per page and sends prices and names of suppliers to another company. The reader is one function (`server/ocr.ts`), so it can be replaced if real papers show the need.
*Revisit when:* a count on about 30 real papers shows that correcting takes longer than typing.

## 21. A paper is not a movement

A document is kept apart from receipts, orders and quotes. Its type limits what it may become, and the server checks it: a quote can never add stock. One document becomes one thing, once. An invoice for goods already received is attached to the receipt, because recording it again would double stock and debt.

The browser can render PDF pages. An optional local vision model can propose a second transcription for handwritten and Arabic papers. Accuracy on shop documents remains unmeasured. One document covers one delivery. An invoice for several deliveries, and credit notes, are kept as photos and handled by hand for now.

## 22. An invoice that does not add up can be accepted, never silently

**Status** · Proposed on 2026-12-24 to address two problems in the first version. Pending confirmation from Saif.

Programs round differently, so a gap of 10 millimes, or 2 per line on long invoices, is not a problem. When everything invoiced has arrived, the debt is the total printed on the invoice, to the millime. When only a part has arrived, it is the value of that part, with the charges and the stamp.

Transport, port, FODEC and similar charges have their own amount and VAT rate. The amount is shared over the cost of the goods, the VAT is only owed. Charges read on the photo are filled in only when they make every total agree.

Any other difference needs a written reason. A person who may approve purchases accepts it directly; the reason of anyone else goes to that person first. A missing number, total, price or VAT rate can never be accepted.

*To check with an accountant:* recoverable VAT is left out of the cost of goods, and FODEC is counted in it.

## 23. A lost photo never costs the data

The daily copy and the restore always bring the database back, and list the papers whose photo is missing or damaged. The list is in Réglages, not in the alarms: a photo lost for good would keep the alarm ringing until nobody looks at it.

## 24. A wrong amount is corrected beside the entry, by the administrator

**Status** · Decisions 24–27 were proposed after the full review on 2026-12-24. Pending confirmation from Saif.

An amount typed wrong used to stay for ever. Editing it in place would make the past change without a trace, so the account keeps its first entry and gets a second one with the difference. The payment used in the reports takes the right amount. The till that counted the money gets the difference too, even when it is closed, because the drawer was right and only the expected amount was wrong.

A sale is not corrected here: a return already does that and puts the goods back.

## 25. An employee does not create supplier debt alone

A delivery is checked against its approved order. Without an order there is nothing to check against, and a transport charge was never part of the order, so both wait for the administrator whatever their amount. The rule is in one place, for typed deliveries and photographed papers alike.

*Revisit when:* the administrator approves the same small charges every day. A free amount per delivery would then be a setting.

## 26. The counter asks for changes instead of being told

Every open screen asks for the articles changed since its last look, every 20 seconds and when its window comes back. The answer is usually empty. If a price changed in between, the server refuses the sale once and the counter shows the new total. A sale made while the server was off keeps the price the customer paid.

## 27. A forgotten password is reset on the main PC

There is no e-mail and no security question. Whoever can open PowerShell as administrator on the main PC already holds the data, so a command there adds no new risk. The reset shows on the home page.

## 28. The showroom is a window, and HouijiStore always makes the call

**Status** · Based on Saif’s brief of 2026-12-25. Pending confirmation from Saif.

Customers need the showroom when this PC is off, and this PC must not be reachable from the internet. So the site has its own hosting and its own copy of what customers may see, and HouijiStore sends that copy and fetches the projects. The site cannot call HouijiStore. If someone broke into the site, they would find public tiles and anonymous projects, not the business.

HouijiStore sends the whole list each time instead of the changes. It is small, sending it twice is harmless, and the site can never drift from the shop. It is built from a short list of fields, so a new column in the articles is not published by accident.

A project holds surfaces and articles, never prices or quantities. A phone can send anything, so HouijiStore looks up each article, counts the tiles and applies today's prices itself.

The key is not in the settings, because every signed-in person receives those. The pictures of the tiles are in the database, unlike the photographed papers: they are few and small, and each backup then has them.

Projects are built and tested but off by default: on 2026-12-25 saif did not need them yet. The server refuses them on both sides while they are off, so the switch is not only a hidden button.

*A printed code does not prove that someone is in the shop:* it can be photographed. The answer today is to deactivate the sign. A code that changes on a screen would be stricter, and would be one more way to open a visit.

*Revisit when:* projects have several rooms. The format already allows it, the showroom sends one for now.

## 29. The program is called HouijiStore, and its inside keeps the first name

**Status** · Saif chose the name on 2026-12-25. The list of internal identifiers retained for compatibility is an implementation decision.

The program was first called Rackwell. Everything a person reads now says HouijiStore. The shop's own name, printed on tickets and invoices, is a setting and does not change.

These keep the first name: the database file and its daily copies, the folders in `Program Files` and `ProgramData`, the Windows task, the `RACKWELL_…` variables, the sales waiting in each browser, and the calls to the showroom. Renaming them would show nothing new to anyone, and a mistake there could make a shop open on an empty database or lose a sale that was not sent yet.

*Revisit when:* a new installation format is made for another reason.

## 30. On a phone, a table becomes one card per row

**Status** · Adopted on 2026-12-26 after reviewing every screen on a phone.

Tables scrolled sideways, so the last columns were off the screen: the total of a sale, the price of an article, the gap of a till, the button that prints a sign. Below 640 pixels, each row is now a card with the name and the amount on its first line. It is one style for all tables (`.cards` in `style.css`), and `web/src/cards.ts` copies each heading into its cells. A new table needs `ref={cards}`, and the class `key` on the heading of the amount that matters most.

*Revisit when:* a table needs to be compared line by line on a phone.

## 31. The phone and the counter count the same way, and a quote keeps its design

**Status** · Proposed after the external review on 2026-12-26. Pending confirmation from Saif.

The phone multiplied the area by the price of one m², while the counter sold whole boxes, so the customer could be told 353 DT and asked 384 DT. HouijiStore now sends how each tile is sold: the unit, the tiles in it and its retail price. Both sides round up to the same boxes. The rule is written twice, once in each repository, because neither program can load the other's code; the same cases are in the tests of both. A showroom that receives no unit from an older HouijiStore shows no total.

A quote stores a copy of the project it was made from. The customer may change the project afterwards, and a seller must never read an old amount beside a new design.

A label carries the number of the article beside its reference. A reference can change or be given to another article; the number cannot.

An employee may still change the VAT rate and the content of a box, because deliveries need it. The change is saved at once and the administrator is told. *Revisit when* saif wants these changes to wait for approval: it would then be a permission.

## 32. The logo of Société Houiji Frères is part of the program

**Status** · Saif requested the logo on 2026-12-26. Placement and presentation are pending his confirmation.

The SHF logo is on the menu, the sign-in page, the icons, the Windows shortcut, the tickets, invoices, quotes and account statements, the showroom and its A4 sign. The sign is titled "Houiji Showroom" and ends with "© Houiji". On tickets it is 14 mm high, asked by saif the same day: smaller, the letters H and F blur on a thermal printer.

It is drawn in `web/src/logo.tsx` and in the same file of tile-showroom, and takes the colour of the text around it. The logo setting of the showroom stays, for the showroom and the sign only: empty now means the SHF logo, so nothing has to be uploaded or sent. Address, phone and tax number stay settings, because this repository is public.

*Revisit when:* the program is given to another shop. The logo on the papers would then become a setting.

## 33. A quote says what was announced, and a sale uses the prices of the day

**Status** · Saif chose the rule “Always today's price, with a warning to the seller” on 2026-12-26. The implementation details below are pending confirmation.

An external review found three silent changes. A quote could be saved at another price than the one on the seller's screen. A quote seen again was calculated again. A quote turned into a sale took the new prices without a word.

- Each line of a saved basket keeps the price and the content of its unit as the seller saw them (`was`). The server refuses a quote when one of them is no longer true, and writes nothing. The seller sees both amounts and the difference, then confirms or stops.
- Turning a quote into a sale, or taking back a basket on hold, compares it with the articles of today. When something differs, nothing enters the basket before the seller has read the quote's total, today's total and the difference. The old price cannot be chosen. A discount typed on a quote stays while the normal price is the same, and goes when it changes.
- The basket keeps showing the number and the amount of the quote beside its own total.
- "Voir ce qui a été chiffré" shows the saved quantities, prices, areas and omissions, and calculates nothing. Quotes made before 0.2.2 have only their total, and the page says so.
- The printed quote says that the price of the day of the sale applies.

No table changed: these facts are in the JSON that quotes already had, so 0.2.1 and 0.2.2 open the same database.

*Revisit when* saif wants to honour a quote for a number of days.

## 34. Administrators see the stock from anywhere, on a copy that can only be read

**Status** · Saif asked on 2026-12-27 for administrators to check the stock online. "Read only" is our reading of the request. The design below is pending confirmation.

HouijiStore sends a copy of the stock to the site of the showroom, on a private page (`/stock`). The other way was a tunnel from the internet to this PC, with a login in front. The copy was chosen because:

- it opens while the PC or the shop's internet is off, and says how old it is;
- nothing on the internet can reach the program that holds debts, costs and customers, or change anything in it;
- the free site is already there, and the PC needs no other program and no own domain. A new address is one setting, after which the phones are joined again.

*What it cannot do:* sell, receive or correct. The figures are up to a minute and a half old.

*No password online.* An administrator scans a code that works once. The site and this PC keep only hashes, so there is no password to guess or to steal there, and a lost phone is removed alone. Whoever holds an unlocked, joined phone can read the stock.

*Little goes online:* names, references, categories, quantities, minimums. The site could read them, as could someone who takes over the Cloudflare account; that is why prices, costs and people stay here.

A table is added (`stock_phones`), so an older version cannot open the database afterwards. The site needs no new table, because its automatic deployment may not be allowed to make one.

*Later the same day* Saif asked for full access, read only. That is decision 35. This copy stays beside it, for when the PC is off.

## 35. Administrators see everything from anywhere, and the server lets them change nothing

**Status** · Saif asked on 2026-12-27 for "a full access with read only". The way to do it below is ours, pending confirmation.

A second entrance of the same program (`server/remote.ts`), on its own port and reachable from this PC only. A Cloudflare tunnel brings administrators to it.

- **The entrance decides, not the request.** The port marks what comes in by it. No header or address can turn an outside request into an inside one.
- **Closed by default.** A list names what can be read. Every other route is refused, including those added later. A test goes through the program's own list of routes, so a new one cannot be forgotten.
- **Reading that acts is refused too:** the backup hands over the whole database, the printers' queue takes the job, and opening a customer's project saves it.
- **The database is a second barrier.** It is set to refuse writing while it answers from outside.
- **Two locks.** Prices, debts and customers are behind it, so a joined phone or a password alone is too weak. Cloudflare Access checks the person first. The entrance answers nothing when Access's header is missing, which catches a forgotten setup. It does not verify the signature of that header; the password of HouijiStore remains the second check.

*Why not a copy online, as for the stock?* The debts and customers of the shop would then live on a server on the internet, and every page would need a second version there. Here they stay on the PC.

*What it costs:* it stops when the PC or the shop's internet is off, and it needs a domain and a small program from Cloudflare on the PC.

*Revisit when* someone must act from outside. It would need its own rules, permission by permission.

## 37. The shop edits the look of its invoices, not what the law asks for

**Status** · Saif asked on 2026-12-27 for a section in the settings where the shop's own template can be set up and edited later. The shop's paper has not been seen yet, so the section starts from the current look. The choices below are ours.

- **A few settings with a preview, not a free page.** Logo, colour, prices of the lines, reference, and three texts. A free page (HTML or a drawing tool) could lose the tax number or the VAT without anyone noticing.
- **Required details have no switch:** seller, tax number, customer, number, date, VAT by rate, stamp duty, total. Emptying the tax number, the address or the stamp in the settings asks first.
- **An invoice keeps the look it was made with.** The template is stored with the name and address of the shop on the day of the sale, so a copy printed later is the same paper. No table changed.
- **Quotes use the same template,** with their own text at the bottom. The sentence about the price of the day stays.
- **Prices without VAT** are calculated from the prices with VAT, which stay the reference. Each line takes the rounding left by those before it, so the lines add up to the total. The unit price is rounded to the millime.
- **Test invoices never take the template.** A number that starts with `SPECIMEN-` keeps the look of the start.

*To confirm with the accountant:* whether the lines must show the price without VAT (article 18 of the VAT code asks for it), the amount of the stamp duty, and the numbering.

*Revisit when* the shop's own paper arrives.
