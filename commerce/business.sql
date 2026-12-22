CREATE TABLE IF NOT EXISTS drive_connection(slot INTEGER PRIMARY KEY CHECK(slot=1),iv BLOB NOT NULL,token BLOB NOT NULL,probe TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS drive_backups(created INTEGER PRIMARY KEY,pointer TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS business_invoices(id TEXT PRIMARY KEY,invoice_number TEXT UNIQUE COLLATE NOCASE,invoice_date TEXT,buyer_name TEXT,updated_at TEXT,pointer TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS business_documents(id TEXT PRIMARY KEY,vpin_lookup_hash TEXT UNIQUE,vpin_hash TEXT,original_name TEXT,content_type TEXT,pointer TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS payment_orders(id TEXT PRIMARY KEY,email TEXT,items TEXT,amount REAL,payment_status TEXT DEFAULT 'PENDING',created INTEGER);