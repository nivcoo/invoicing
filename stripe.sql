CREATE TABLE stripe_fiscal_scans (
  stream TEXT PRIMARY KEY CHECK(stream IN ('invoices','refunds','credits')),
  since INTEGER NOT NULL,
  through INTEGER NOT NULL,
  until_at INTEGER,
  cursor TEXT,
  due INTEGER NOT NULL DEFAULT 0
) STRICT;

INSERT INTO stripe_fiscal_scans(stream,since,through) VALUES
  ('invoices',unixepoch(),unixepoch()),('refunds',unixepoch(),unixepoch()),('credits',unixepoch(),unixepoch());
