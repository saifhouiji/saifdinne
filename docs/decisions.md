# Decisions

Short records of choices that would be costly to change.

## 1. One program and one SQLite file, on a PC in the shop

The shop must sell during internet cuts. A server on the local network does that without any synchronisation between a cloud and the shop, which is the hardest part to get right. SQLite needs no administration, and a backup is one file.

*Cost:* the main PC is a single point of failure, so backups outside it matter. No access from home for now.
*Revisit when:* a second shop, or remote access, becomes a real need. [Decision 10](#10-how-rackwell-grows) compares the options.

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

If Rackwell is sold to other shops, each gets its own database file. It isolates their data completely and keeps every query simple. There is no `tenant_id` column.

## 8. Permissions per action, not per role

Roles are lists of permissions that the administrator edits. The server checks each action; the interface only hides what is not allowed.

## 9. Rules before AI

Reordering uses minimum and maximum stock. Search uses synonyms and tolerates one typing mistake per word. Forecasting needs about a year of real sales first.

## 10. How Rackwell grows

**Status:** proposed by Claude on 2026-12-22, to be confirmed by saif.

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
- *Access from home:* put a private network such as a VPN in front of A first. No change to Rackwell.
- *A few other businesses:* one instance and one database file for each, on their PC or on one server behind HTTPS. Decision 7 already allows it.
- *One business with several shops sharing stock in real time:* move to B. All the SQL is in `server/`, but it uses SQLite functions and synchronous calls, so this is a real project, and the shop then depends on its connection. Do not start it before a second shop exists.

## 11. Updates are packages that undo themselves

A shop has nobody to repair a failed update on a Saturday morning. The Windows package contains Node.js and every library, so installing needs no internet. The installer keeps the old version and its data, starts the new one, asks it for its version, and goes back if there is no answer. Each change to the installer is tested on a real Windows machine in CI, including with a version broken on purpose.

*Not chosen:* Docker, because Docker Desktop is one more thing to maintain on a shop PC; automatic updates, because the owner should choose the moment.

<!-- Decisions 12 and 13 are in the pull request about phones and printing. -->

## 14. A sale is on the device before it is on its way

**Status:** 14 to 19 were made by Claude on 2026-12-22 after a review of the program, to be confirmed by saif.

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

**Status:** 20 and 21 were made by Claude on 2026-12-24, to be confirmed by saif.

A photo of a purchase paper is turned into a draft by Tesseract, a free reader that runs inside Rackwell. It needs no account, no internet and no payment, and runs on the Rackwell server. Host it on the shop PC to keep images on site. It adds about 50 MB to the program.

Its weakness is accuracy, so nothing relies on it alone. Columns are recognised because quantity × price gives the amount, which works for layouts never seen before. The same arithmetic then points at wrong figures. A value that cannot be read stays empty. The quantity delivered is always given by a person, not taken from the paper.

*Not chosen:* an online reading service. It would probably read worn, handwritten or Arabic papers better, but it costs money per page and sends prices and names of suppliers to another company. The reader is one function (`server/ocr.ts`), so it can be replaced if real papers show the need.
*Revisit when:* a count on about 30 real papers shows that correcting takes longer than typing.

## 21. A paper is not a movement

A document is kept apart from receipts, orders and quotes. Its type limits what it may become, and the server checks it: a quote can never add stock. One document becomes one thing, once. An invoice for goods already received is attached to the receipt, because recording it again would double stock and debt.

The browser can render PDF pages. An optional local vision model can propose a second transcription for handwritten and Arabic papers. Accuracy on shop documents remains unmeasured. One document covers one delivery. An invoice for several deliveries, and credit notes, are kept as photos and handled by hand for now.
