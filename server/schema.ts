/** Each entry runs once, in order. Never edit an entry that has shipped: add a new one. */
export const migrations: string[] = [`
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE counters (key TEXT PRIMARY KEY, value INTEGER NOT NULL) STRICT;

CREATE TABLE roles (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, permissions TEXT NOT NULL, locked INTEGER NOT NULL DEFAULT 0) STRICT;
CREATE TABLE users (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL, role_id INTEGER NOT NULL REFERENCES roles(id),
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
) STRICT;
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at TEXT NOT NULL) STRICT;
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, user_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL, entity TEXT NOT NULL, entity_id TEXT, detail TEXT, review INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX audit_at ON audit_log(at);

CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE) STRICT;
CREATE TABLE products (
  id INTEGER PRIMARY KEY, sku TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
  category_id INTEGER REFERENCES categories(id), brand TEXT NOT NULL DEFAULT '',
  specs TEXT NOT NULL DEFAULT '', synonyms TEXT NOT NULL DEFAULT '', search TEXT NOT NULL,
  base_unit TEXT NOT NULL, price INTEGER NOT NULL DEFAULT 0 CHECK (price >= 0),
  pro_price INTEGER CHECK (pro_price >= 0), vat_rate INTEGER NOT NULL DEFAULT 19 CHECK (vat_rate BETWEEN 0 AND 100),
  avg_cost INTEGER NOT NULL DEFAULT 0 CHECK (avg_cost >= 0),
  min_stock INTEGER NOT NULL DEFAULT 0, max_stock INTEGER NOT NULL DEFAULT 0,
  default_location_id INTEGER REFERENCES locations(id),
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
) STRICT;
CREATE TABLE product_units (
  id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id), name TEXT NOT NULL,
  factor INTEGER NOT NULL CHECK (factor > 0), price INTEGER CHECK (price >= 0), pro_price INTEGER CHECK (pro_price >= 0),
  active INTEGER NOT NULL DEFAULT 1, UNIQUE (product_id, name)
) STRICT;
CREATE TABLE barcodes (
  code TEXT PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id), unit_id INTEGER REFERENCES product_units(id)
) STRICT;
CREATE TABLE price_history (
  id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id), field TEXT NOT NULL,
  old_value INTEGER, new_value INTEGER, user_id INTEGER REFERENCES users(id), at TEXT NOT NULL
) STRICT;

CREATE TABLE sites (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL CHECK (kind IN ('shop','warehouse')),
  width INTEGER NOT NULL, depth INTEGER NOT NULL) STRICT;
CREATE TABLE racks (
  id INTEGER PRIMARY KEY, site_id INTEGER NOT NULL REFERENCES sites(id), code TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL DEFAULT '',
  x INTEGER NOT NULL, y INTEGER NOT NULL, width INTEGER NOT NULL, depth INTEGER NOT NULL, height INTEGER NOT NULL,
  rotation INTEGER NOT NULL DEFAULT 0 CHECK (rotation IN (0, 90)), bays INTEGER NOT NULL CHECK (bays BETWEEN 1 AND 40), levels INTEGER NOT NULL CHECK (levels BETWEEN 1 AND 12)
) STRICT;
CREATE TABLE locations (
  id INTEGER PRIMARY KEY, site_id INTEGER NOT NULL REFERENCES sites(id), code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  rack_id INTEGER REFERENCES racks(id), bay INTEGER, level INTEGER, active INTEGER NOT NULL DEFAULT 1
) STRICT;

CREATE TABLE stock (
  product_id INTEGER NOT NULL REFERENCES products(id), location_id INTEGER NOT NULL REFERENCES locations(id),
  qty INTEGER NOT NULL, PRIMARY KEY (product_id, location_id)
) STRICT, WITHOUT ROWID;
CREATE TABLE stock_movements (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, product_id INTEGER NOT NULL REFERENCES products(id),
  location_id INTEGER NOT NULL REFERENCES locations(id), qty INTEGER NOT NULL CHECK (qty <> 0), type TEXT NOT NULL,
  ref TEXT, unit_cost INTEGER NOT NULL, user_id INTEGER REFERENCES users(id), note TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX movements_product ON stock_movements(product_id, id);
CREATE TRIGGER movements_no_update BEFORE UPDATE ON stock_movements BEGIN SELECT RAISE(ABORT, 'stock movements are append-only'); END;
CREATE TRIGGER movements_no_delete BEFORE DELETE ON stock_movements BEGIN SELECT RAISE(ABORT, 'stock movements are append-only'); END;
CREATE TRIGGER movements_apply AFTER INSERT ON stock_movements BEGIN
  INSERT INTO stock (product_id, location_id, qty) VALUES (NEW.product_id, NEW.location_id, NEW.qty)
  ON CONFLICT (product_id, location_id) DO UPDATE SET qty = qty + NEW.qty;
END;

CREATE TABLE operations (id TEXT PRIMARY KEY, kind TEXT NOT NULL, result TEXT NOT NULL, at TEXT NOT NULL) STRICT;

CREATE TABLE adjustments (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, product_id INTEGER NOT NULL REFERENCES products(id), location_id INTEGER NOT NULL REFERENCES locations(id),
  qty INTEGER NOT NULL, reason TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected')),
  user_id INTEGER NOT NULL REFERENCES users(id), decided_by INTEGER REFERENCES users(id), decided_at TEXT
) STRICT;
CREATE TABLE counts (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, location_id INTEGER NOT NULL REFERENCES locations(id),
  status TEXT NOT NULL CHECK (status IN ('open','submitted','approved','rejected')),
  user_id INTEGER NOT NULL REFERENCES users(id), decided_by INTEGER REFERENCES users(id), decided_at TEXT
) STRICT;
CREATE TABLE count_lines (
  count_id INTEGER NOT NULL REFERENCES counts(id), product_id INTEGER NOT NULL REFERENCES products(id),
  expected INTEGER NOT NULL, counted INTEGER NOT NULL CHECK (counted >= 0), at TEXT NOT NULL, PRIMARY KEY (count_id, product_id)
) STRICT;

CREATE TABLE suppliers (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, phone TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '',
  tax_id TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1
) STRICT;
CREATE TABLE purchase_orders (
  id INTEGER PRIMARY KEY, number TEXT NOT NULL UNIQUE, supplier_id INTEGER NOT NULL REFERENCES suppliers(id), at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','approved','partial','received','cancelled')), note TEXT NOT NULL DEFAULT '',
  user_id INTEGER NOT NULL REFERENCES users(id), approved_by INTEGER REFERENCES users(id)
) STRICT;
CREATE TABLE purchase_order_lines (
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES purchase_orders(id), product_id INTEGER NOT NULL REFERENCES products(id),
  unit_name TEXT NOT NULL, factor INTEGER NOT NULL, qty INTEGER NOT NULL CHECK (qty > 0), unit_cost INTEGER NOT NULL CHECK (unit_cost >= 0),
  received INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE receipts (
  id INTEGER PRIMARY KEY, number TEXT NOT NULL UNIQUE, supplier_id INTEGER NOT NULL REFERENCES suppliers(id), order_id INTEGER REFERENCES purchase_orders(id),
  doc_number TEXT, at TEXT NOT NULL, extra_cost INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id),
  UNIQUE (supplier_id, doc_number)
) STRICT;
CREATE TABLE receipt_lines (
  id INTEGER PRIMARY KEY, receipt_id INTEGER NOT NULL REFERENCES receipts(id), product_id INTEGER NOT NULL REFERENCES products(id),
  location_id INTEGER NOT NULL REFERENCES locations(id), unit_name TEXT NOT NULL, factor INTEGER NOT NULL, qty INTEGER NOT NULL, unit_cost INTEGER NOT NULL
) STRICT;

CREATE TABLE customers (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', tax_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('individual','pro')), credit_limit INTEGER NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
  note TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
) STRICT;
/* Money owed. Customers: positive = the customer owes us. Suppliers: positive = we owe the supplier. */
CREATE TABLE ledger (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, customer_id INTEGER REFERENCES customers(id), supplier_id INTEGER REFERENCES suppliers(id),
  type TEXT NOT NULL, amount INTEGER NOT NULL, ref TEXT, note TEXT NOT NULL DEFAULT '', user_id INTEGER REFERENCES users(id),
  CHECK ((customer_id IS NULL) <> (supplier_id IS NULL))
) STRICT;
CREATE INDEX ledger_customer ON ledger(customer_id);
CREATE INDEX ledger_supplier ON ledger(supplier_id);
CREATE TRIGGER ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;
CREATE TRIGGER ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;

CREATE TABLE cash_sessions (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), opened_at TEXT NOT NULL, opening INTEGER NOT NULL CHECK (opening >= 0),
  closed_at TEXT, expected INTEGER, counted INTEGER, note TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE UNIQUE INDEX one_open_session ON cash_sessions(user_id) WHERE closed_at IS NULL;
CREATE TABLE cash_movements (
  id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES cash_sessions(id), at TEXT NOT NULL, type TEXT NOT NULL,
  amount INTEGER NOT NULL, ref TEXT, note TEXT NOT NULL DEFAULT ''
) STRICT;

CREATE TABLE sales (
  id TEXT PRIMARY KEY, number TEXT NOT NULL UNIQUE, doc_type TEXT NOT NULL CHECK (doc_type IN ('ticket','invoice')), at TEXT NOT NULL,
  customer_id INTEGER REFERENCES customers(id), project TEXT NOT NULL DEFAULT '', stamp INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL,
  credit INTEGER NOT NULL DEFAULT 0, user_id INTEGER NOT NULL REFERENCES users(id), offline INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX sales_at ON sales(at);
CREATE TABLE sale_lines (
  id INTEGER PRIMARY KEY, sale_id TEXT NOT NULL REFERENCES sales(id), product_id INTEGER REFERENCES products(id), label TEXT NOT NULL,
  unit_name TEXT NOT NULL, factor INTEGER NOT NULL, qty INTEGER NOT NULL CHECK (qty > 0), list_price INTEGER NOT NULL, unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
  total INTEGER NOT NULL, vat_rate INTEGER NOT NULL, unit_cost INTEGER NOT NULL
) STRICT;
CREATE INDEX sale_lines_sale ON sale_lines(sale_id);
CREATE INDEX sale_lines_product ON sale_lines(product_id);
CREATE TABLE payments (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, direction TEXT NOT NULL CHECK (direction IN ('in','out')), sale_id TEXT REFERENCES sales(id),
  customer_id INTEGER REFERENCES customers(id), supplier_id INTEGER REFERENCES suppliers(id),
  method TEXT NOT NULL CHECK (method IN ('cash','card','transfer','cheque','bill')), amount INTEGER NOT NULL CHECK (amount > 0),
  reference TEXT NOT NULL DEFAULT '', due_date TEXT, status TEXT NOT NULL CHECK (status IN ('done','pending','bounced')), user_id INTEGER NOT NULL REFERENCES users(id)
) STRICT;
CREATE INDEX payments_at ON payments(at);
CREATE TABLE returns (
  id TEXT PRIMARY KEY, number TEXT NOT NULL UNIQUE, sale_id TEXT NOT NULL REFERENCES sales(id), at TEXT NOT NULL, total INTEGER NOT NULL,
  refund TEXT NOT NULL CHECK (refund IN ('cash','credit')), user_id INTEGER NOT NULL REFERENCES users(id)
) STRICT;
CREATE TABLE return_lines (
  id INTEGER PRIMARY KEY, return_id TEXT NOT NULL REFERENCES returns(id), sale_line_id INTEGER NOT NULL REFERENCES sale_lines(id),
  qty INTEGER NOT NULL CHECK (qty > 0), total INTEGER NOT NULL, restocked INTEGER NOT NULL
) STRICT;
CREATE TABLE drafts (
  id INTEGER PRIMARY KEY, number TEXT NOT NULL UNIQUE, kind TEXT NOT NULL CHECK (kind IN ('quote','hold')), at TEXT NOT NULL, customer_id INTEGER REFERENCES customers(id),
  total INTEGER NOT NULL, cart TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id), closed INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE expenses (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, category TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount > 0), note TEXT NOT NULL DEFAULT '',
  from_till INTEGER NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id)
) STRICT;
CREATE TABLE missed_sales (id INTEGER PRIMARY KEY, at TEXT NOT NULL, label TEXT NOT NULL, product_id INTEGER REFERENCES products(id), qty INTEGER, user_id INTEGER NOT NULL REFERENCES users(id)) STRICT;

INSERT INTO sites VALUES (1, 'Magasin', 'shop', 1200, 800), (2, 'Dépôt', 'warehouse', 2000, 1200);
INSERT INTO locations (id, site_id, code) VALUES (1, 1, 'MAGASIN'), (2, 2, 'DEPOT');
`, `
/* Indexes for a history of several years, chosen from scripts/volume.ts. */
CREATE INDEX movements_type ON stock_movements(product_id, type, at);
CREATE INDEX movements_losses ON stock_movements(at) WHERE type IN ('damaged','missing','own_use','count','found');
CREATE INDEX audit_review ON audit_log(id) WHERE review = 1;
CREATE INDEX sales_customer ON sales(customer_id, at);
CREATE INDEX payments_sale ON payments(sale_id);
CREATE INDEX payments_pending ON payments(due_date) WHERE status = 'pending';
CREATE INDEX returns_sale ON returns(sale_id);
CREATE INDEX return_lines_sale_line ON return_lines(sale_line_id);
CREATE INDEX receipt_lines_product ON receipt_lines(product_id);
CREATE INDEX order_lines_product ON purchase_order_lines(product_id);

/* The last change of each article, so that a device only downloads what changed. Saving units or barcodes always updates the article too. */
CREATE TABLE product_changes (product_id INTEGER PRIMARY KEY REFERENCES products(id), rev INTEGER NOT NULL) STRICT;
CREATE INDEX product_changes_rev ON product_changes(rev);
INSERT INTO product_changes SELECT id, id FROM products;
CREATE TRIGGER products_added AFTER INSERT ON products BEGIN
  INSERT INTO product_changes VALUES (NEW.id, (SELECT COALESCE(MAX(rev), 0) + 1 FROM product_changes))
    ON CONFLICT (product_id) DO UPDATE SET rev = excluded.rev;
END;
CREATE TRIGGER products_changed AFTER UPDATE ON products BEGIN
  INSERT INTO product_changes VALUES (NEW.id, (SELECT COALESCE(MAX(rev), 0) + 1 FROM product_changes))
    ON CONFLICT (product_id) DO UPDATE SET rev = excluded.rev;
END;
CREATE TRIGGER stock_added AFTER INSERT ON stock BEGIN
  INSERT INTO product_changes VALUES (NEW.product_id, (SELECT COALESCE(MAX(rev), 0) + 1 FROM product_changes))
    ON CONFLICT (product_id) DO UPDATE SET rev = excluded.rev;
END;
CREATE TRIGGER stock_changed AFTER UPDATE ON stock BEGIN
  INSERT INTO product_changes VALUES (NEW.product_id, (SELECT COALESCE(MAX(rev), 0) + 1 FROM product_changes))
    ON CONFLICT (product_id) DO UPDATE SET rev = excluded.rev;
END;
CREATE TRIGGER locations_renamed AFTER UPDATE OF code ON locations WHEN OLD.code <> NEW.code BEGIN
  INSERT INTO product_changes SELECT s.product_id, (SELECT COALESCE(MAX(rev), 0) + 1 FROM product_changes) FROM stock s WHERE s.location_id = NEW.id
    ON CONFLICT (product_id) DO UPDATE SET rev = excluded.rev;
END;
`, `
/* Names and addresses as printed on a document. A sale points to them, so a later change of customer or shop does not rewrite old papers. */
CREATE TABLE identities (id INTEGER PRIMARY KEY, data TEXT NOT NULL UNIQUE) STRICT;
ALTER TABLE sales ADD COLUMN seller_id INTEGER REFERENCES identities(id);
ALTER TABLE sales ADD COLUMN buyer_id INTEGER REFERENCES identities(id);
/* 1 = sale from before this update: the details are those known on the day of the update, not those of the sale. */
ALTER TABLE sales ADD COLUMN restated INTEGER NOT NULL DEFAULT 0;
/* When the server received the sale, if that is not when it was made. */
ALTER TABLE sales ADD COLUMN recorded_at TEXT;
ALTER TABLE sale_lines ADD COLUMN sku TEXT;
INSERT OR IGNORE INTO identities (data) SELECT json_object(
  'shopName', COALESCE((SELECT value ->> '$' FROM settings WHERE key = 'shopName'), 'Ma quincaillerie'), 'address', COALESCE((SELECT value ->> '$' FROM settings WHERE key = 'address'), ''),
  'phone', COALESCE((SELECT value ->> '$' FROM settings WHERE key = 'phone'), ''), 'taxId', COALESCE((SELECT value ->> '$' FROM settings WHERE key = 'taxId'), ''),
  'receiptFooter', COALESCE((SELECT value ->> '$' FROM settings WHERE key = 'receiptFooter'), 'Merci de votre visite')) WHERE EXISTS (SELECT 1 FROM sales);
UPDATE sales SET restated = 1, seller_id = (SELECT id FROM identities);
INSERT OR IGNORE INTO identities (data) SELECT json_object('name', name, 'address', address, 'taxId', tax_id, 'phone', phone) FROM customers WHERE id IN (SELECT customer_id FROM sales);
UPDATE sales SET buyer_id = (SELECT i.id FROM customers c JOIN identities i ON i.data = json_object('name', c.name, 'address', c.address, 'taxId', c.tax_id, 'phone', c.phone) WHERE c.id = sales.customer_id) WHERE customer_id IS NOT NULL;
UPDATE sale_lines SET sku = (SELECT sku FROM products WHERE id = product_id);

/* A basket on hold or a quote becomes one sale only. */
ALTER TABLE drafts ADD COLUMN sale_id TEXT REFERENCES sales(id);
/* What a repeated request must match. */
ALTER TABLE operations ADD COLUMN digest TEXT;
/* Someone looked at it. */
ALTER TABLE audit_log ADD COLUMN reviewed_at TEXT;
ALTER TABLE audit_log ADD COLUMN reviewed_by INTEGER REFERENCES users(id);
CREATE INDEX barcodes_any_case ON barcodes(code COLLATE NOCASE);

/* Deliveries that differ from the order, waiting for someone who may approve. No stock and no debt until then. */
CREATE TABLE pending_receipts (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id), supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  order_id INTEGER REFERENCES purchase_orders(id), doc_number TEXT, input TEXT NOT NULL, reasons TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')), decided_by INTEGER REFERENCES users(id), decided_at TEXT,
  receipt_id INTEGER REFERENCES receipts(id)
) STRICT;

/* Shelves removed from a rack could still receive goods, which then were on no plan. They go to the place without a rack of the same site. */
INSERT INTO stock_movements (at, product_id, location_id, qty, type, unit_cost, note)
  SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), s.product_id, CASE side WHEN 1 THEN (SELECT MIN(g.id) FROM locations g WHERE g.site_id = l.site_id AND g.rack_id IS NULL) ELSE l.id END,
    side * s.qty, 'transfer', p.avg_cost, 'Étagère supprimée : ' || l.code
  FROM stock s JOIN locations l ON l.id = s.location_id JOIN products p ON p.id = s.product_id JOIN (SELECT -1 AS side UNION ALL SELECT 1) WHERE l.active = 0 AND s.qty <> 0;
UPDATE products SET default_location_id = NULL WHERE default_location_id IN (SELECT id FROM locations WHERE active = 0);

/* Paying an expense from the till and taking money out for the owner are now two permissions. */
UPDATE roles SET permissions = json_insert(permissions, '$[#]', 'cash.expense') WHERE permissions LIKE '%"cash.use"%';
UPDATE roles SET permissions = json_insert(permissions, '$[#]', 'cash.withdraw') WHERE permissions LIKE '%"cash.use"%' AND permissions LIKE '%"finance.view"%';
`, `
/* Photographed papers. A document is a draft until someone confirms it; only then does it become a receipt, an order or a quote. */
CREATE TABLE documents (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id), status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','dismissed')),
  version INTEGER NOT NULL DEFAULT 1, supplier_id INTEGER REFERENCES suppliers(id), number TEXT NOT NULL DEFAULT '', draft TEXT NOT NULL,
  result TEXT, decided_by INTEGER REFERENCES users(id), decided_at TEXT
) STRICT;
CREATE INDEX documents_open ON documents(status, id);
CREATE INDEX documents_number ON documents(supplier_id, number);
/* The photo is a file named after its content, beside the database. What was read from it stays here, unlike the draft that people correct. */
CREATE TABLE document_pages (
  id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id), file TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('reading','read','failed')), reading TEXT
) STRICT;
CREATE INDEX document_pages_document ON document_pages(document_id);
CREATE INDEX document_pages_file ON document_pages(file);
/* What a supplier writes, and the article and unit it means here. "key" is its reference, or the name it prints. Learned when a document is confirmed. */
CREATE TABLE supplier_codes (
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id), key TEXT NOT NULL, product_id INTEGER NOT NULL REFERENCES products(id), unit_id INTEGER REFERENCES product_units(id),
  at TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id), PRIMARY KEY (supplier_id, key)
) STRICT;
`, `
/* The showroom site. The key opens it to this shop only, so it is not in "settings", which every signed-in person receives. */
CREATE TABLE showroom (
  id INTEGER PRIMARY KEY CHECK (id = 1), url TEXT NOT NULL DEFAULT '', key TEXT NOT NULL, conf TEXT NOT NULL,
  sent TEXT NOT NULL DEFAULT '', sent_at TEXT, refused TEXT NOT NULL DEFAULT '[]'
) STRICT;
CREATE TABLE showroom_signs (code TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL) STRICT;
/* Straightened pictures, named by the SHA-256 of their content. They are small, and in the database every backup has them. */
CREATE TABLE showroom_photos (hash TEXT PRIMARY KEY, jpeg BLOB NOT NULL) STRICT;
CREATE TABLE showroom_articles (
  product_id INTEGER PRIMARY KEY REFERENCES products(id), shown INTEGER NOT NULL, width INTEGER NOT NULL CHECK (width > 0), height INTEGER NOT NULL CHECK (height > 0),
  use TEXT NOT NULL CHECK (use IN ('mur','sol','partout')), finish TEXT NOT NULL CHECK (finish IN ('brillant','satine','mat')), motif TEXT NOT NULL CHECK (motif IN ('identique','rosace','varie')),
  parent_id INTEGER REFERENCES showroom_articles(product_id), role TEXT CHECK (role IN ('f','d','l')), photo TEXT REFERENCES showroom_photos(hash),
  CHECK ((parent_id IS NULL) = (role IS NULL)), CHECK (shown = 0 OR photo IS NOT NULL)
) STRICT;
/* Projects a seller has opened, as the customer left them. The site erases them after a month; this copy stays. */
CREATE TABLE showroom_projects (
  code TEXT PRIMARY KEY, at TEXT NOT NULL, opened_at TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id), project TEXT NOT NULL, draft_id INTEGER REFERENCES drafts(id)
) STRICT;
CREATE INDEX showroom_projects_opened ON showroom_projects(opened_at);
`, `
/* The project as it was when each quote was made. The customer may change the project afterwards; the quote keeps showing what was quoted. */
CREATE TABLE showroom_quotes (draft_id INTEGER PRIMARY KEY REFERENCES drafts(id), code TEXT NOT NULL REFERENCES showroom_projects(code), project TEXT NOT NULL) STRICT;
CREATE INDEX showroom_quotes_code ON showroom_quotes(code);
INSERT INTO showroom_quotes SELECT draft_id, code, project FROM showroom_projects WHERE draft_id IS NOT NULL;
`, `
/* Phones of administrators that may read the stock on the site. "invite" is the hash of the link that joins one, valid once. The site ends it by its own clock; "until" is only shown. */
CREATE TABLE stock_phones (
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), invite TEXT NOT NULL, until TEXT NOT NULL, created_at TEXT NOT NULL,
  joined_at TEXT, seen_at TEXT, removed_at TEXT
) STRICT;
`];
