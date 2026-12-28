CREATE TABLE stripe_fiscal_scans (
  stream VARCHAR(8) PRIMARY KEY CHECK(stream IN ('invoices','refunds','credits')),
  since BIGINT NOT NULL,
  through BIGINT NOT NULL,
  until_at BIGINT,
  `cursor` TEXT,
  due BIGINT NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin
$$
INSERT INTO stripe_fiscal_scans(stream,since,through) VALUES
  ('invoices',UNIX_TIMESTAMP(),UNIX_TIMESTAMP()),
  ('refunds',UNIX_TIMESTAMP(),UNIX_TIMESTAMP()),
  ('credits',UNIX_TIMESTAMP(),UNIX_TIMESTAMP())
