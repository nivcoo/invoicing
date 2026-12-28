CREATE TABLE fiscal_series (
  id TINYINT PRIMARY KEY CHECK(id=1),
  first_number BIGINT NOT NULL,
  limit_number BIGINT NOT NULL,
  first_label VARCHAR(27) NOT NULL,
  last_number BIGINT NOT NULL,
  issued_at BIGINT NOT NULL,
  test_mode TINYINT NOT NULL CHECK(test_mode IN (0,1)),
  seller_country VARCHAR(2) NOT NULL,
  seller_registration TEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin
$$
CREATE TABLE fiscal_documents (
  number BIGINT PRIMARY KEY CHECK(number BETWEEN {{first}} AND {{last}}),
  account_id VARCHAR(255) NOT NULL CHECK(OCTET_LENGTH(account_id)=OCTET_LENGTH(RTRIM(account_id))),
  provider VARCHAR(63) NOT NULL CHECK(provider REGEXP '^[a-z][a-z0-9_-]*$'),
  source VARCHAR(512) NOT NULL CHECK(OCTET_LENGTH(source)=OCTET_LENGTH(RTRIM(source))),
  invoice_ref VARCHAR(512) NOT NULL CHECK(OCTET_LENGTH(invoice_ref)=OCTET_LENGTH(RTRIM(invoice_ref))),
  event_ref VARCHAR(512) NOT NULL CHECK(OCTET_LENGTH(event_ref)=OCTET_LENGTH(RTRIM(event_ref))),
  original_number BIGINT,
  issued_at BIGINT NOT NULL,
  tax_point BIGINT NOT NULL,
  currency VARCHAR(3) NOT NULL CHECK(currency IN ('eur','usd','gbp')),
  net BIGINT NOT NULL,
  vat BIGINT NOT NULL,
  gross BIGINT NOT NULL,
  snapshot LONGTEXT NOT NULL CHECK(JSON_VALID(snapshot)),
  pdf MEDIUMBLOB NOT NULL CHECK(OCTET_LENGTH(pdf)>0),
  sha256 VARCHAR(64) NOT NULL CHECK(CHAR_LENGTH(sha256)=64),
  UNIQUE(provider,source),
  INDEX fiscal_history(account_id,number DESC),
  INDEX fiscal_credits(original_number),
  INDEX fiscal_period(issued_at,number),
  INDEX fiscal_tax_period(tax_point,number),
  FOREIGN KEY(original_number) REFERENCES fiscal_documents(number),
  CHECK(gross=net+vat),
  CHECK((original_number IS NULL AND gross>0 AND net>=0 AND vat>=0 AND source=invoice_ref)
     OR (original_number IS NOT NULL AND gross<0 AND net<=0 AND vat<=0 AND source<>invoice_ref))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin
$$
CREATE TABLE fiscal_document_state (
  number BIGINT PRIMARY KEY,
  status VARCHAR(13) CHECK(CAST(status AS BINARY) IN ('paid','void','uncollectible')),
  completed_at BIGINT CHECK(completed_at>0),
  FOREIGN KEY(number) REFERENCES fiscal_documents(number)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin
$$
CREATE TRIGGER fiscal_sequence BEFORE INSERT ON fiscal_documents FOR EACH ROW
BEGIN
  DECLARE previous_number BIGINT;
  DECLARE previous_time BIGINT;
  DECLARE previous_mode TINYINT;
  DECLARE document_mode TINYINT;
  DECLARE previous_country VARCHAR(2) CHARACTER SET utf8mb4;
  DECLARE previous_registration TEXT CHARACTER SET utf8mb4;

  SET document_mode=CASE JSON_UNQUOTE(JSON_EXTRACT(NEW.snapshot,'$.test')) WHEN 'true' THEN 1 WHEN 'false' THEN 0 END;
  SELECT last_number,issued_at,test_mode,seller_country,seller_registration
    INTO previous_number,previous_time,previous_mode,previous_country,previous_registration
    FROM fiscal_series WHERE id=1 FOR UPDATE;
  IF document_mode IS NULL OR previous_mode<>document_mode
     OR NOT (CAST(previous_country AS BINARY) <=> CAST(JSON_UNQUOTE(JSON_EXTRACT(NEW.snapshot,'$.seller.country')) AS BINARY))
     OR NOT (CAST(previous_registration AS BINARY) <=> CAST(JSON_UNQUOTE(JSON_EXTRACT(NEW.snapshot,'$.seller.registration')) AS BINARY)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Fiscal series mismatch';
  END IF;
  IF previous_number IS NULL OR NEW.number<>previous_number+1 OR NEW.issued_at<previous_time THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Invalid fiscal sequence';
  END IF;

  IF NOT COALESCE(
    JSON_TYPE(JSON_EXTRACT(NEW.snapshot,'$.number'))='STRING'
    AND CAST(JSON_UNQUOTE(JSON_EXTRACT(NEW.snapshot,'$.number')) AS BINARY)=CAST({{number}} AS BINARY)
    AND CASE WHEN NEW.original_number IS NULL THEN JSON_EXTRACT(NEW.snapshot,'$.original.number') IS NULL
      ELSE JSON_TYPE(JSON_EXTRACT(NEW.snapshot,'$.original.number'))='STRING'
        AND CAST(JSON_UNQUOTE(JSON_EXTRACT(NEW.snapshot,'$.original.number')) AS BINARY)=CAST({{original}} AS BINARY) END
    AND JSON_UNQUOTE(JSON_EXTRACT(NEW.snapshot,'$.currency'))=NEW.currency
    AND JSON_TYPE(JSON_EXTRACT(NEW.snapshot,'$.issuedAt'))='INTEGER' AND JSON_EXTRACT(NEW.snapshot,'$.issuedAt')=NEW.issued_at
    AND JSON_TYPE(JSON_EXTRACT(NEW.snapshot,'$.taxPoint'))='INTEGER' AND JSON_EXTRACT(NEW.snapshot,'$.taxPoint')=NEW.tax_point
    AND JSON_TYPE(JSON_EXTRACT(NEW.snapshot,'$.net'))='INTEGER' AND JSON_EXTRACT(NEW.snapshot,'$.net')=NEW.net
    AND JSON_TYPE(JSON_EXTRACT(NEW.snapshot,'$.vat'))='INTEGER' AND JSON_EXTRACT(NEW.snapshot,'$.vat')=NEW.vat
    AND JSON_TYPE(JSON_EXTRACT(NEW.snapshot,'$.gross'))='INTEGER' AND JSON_EXTRACT(NEW.snapshot,'$.gross')=NEW.gross,
    FALSE
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Invalid fiscal snapshot';
  END IF;

  IF NOT COALESCE(
    CASE WHEN NEW.currency='eur' THEN JSON_EXTRACT(NEW.snapshot,'$.euro') IS NULL
    ELSE JSON_UNQUOTE(JSON_EXTRACT(NEW.snapshot,'$.seller.country'))='BG'
      AND JSON_UNQUOTE(JSON_EXTRACT(NEW.snapshot,'$.euro.rate.currency'))=NEW.currency
      AND JSON_TYPE(JSON_EXTRACT(NEW.snapshot,'$.euro.rate.date'))='STRING'
      AND JSON_TYPE(JSON_EXTRACT(NEW.snapshot,'$.euro.rate.unitsPerEuro'))='STRING'
      AND JSON_TYPE(JSON_EXTRACT(NEW.snapshot,'$.euro.net'))='INTEGER'
      AND JSON_TYPE(JSON_EXTRACT(NEW.snapshot,'$.euro.vat'))='INTEGER'
      AND SIGN(NEW.gross)*JSON_EXTRACT(NEW.snapshot,'$.euro.net')>=0
      AND SIGN(NEW.gross)*JSON_EXTRACT(NEW.snapshot,'$.euro.vat')>=0
    END, FALSE
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Invalid fiscal euro amounts';
  END IF;

  IF NEW.original_number IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM fiscal_documents i
    LEFT JOIN fiscal_documents c ON c.original_number=i.number
    WHERE i.number=NEW.original_number AND i.original_number IS NULL
      AND i.account_id=NEW.account_id AND i.provider=NEW.provider AND i.invoice_ref=NEW.invoice_ref
      AND i.currency=NEW.currency AND i.tax_point<=NEW.tax_point
      AND CAST(JSON_EXTRACT(i.snapshot,'$.euro.rate') AS BINARY) <=> CAST(JSON_EXTRACT(NEW.snapshot,'$.euro.rate') AS BINARY)
    GROUP BY i.number,i.net,i.vat
    HAVING i.net+NEW.net+COALESCE(SUM(c.net),0)>=0 AND i.vat+NEW.vat+COALESCE(SUM(c.vat),0)>=0
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Invalid fiscal credit';
  END IF;
END
$$
CREATE TRIGGER fiscal_record AFTER INSERT ON fiscal_documents FOR EACH ROW
BEGIN
  UPDATE fiscal_series SET last_number=NEW.number,issued_at=NEW.issued_at WHERE id=1;
  INSERT INTO fiscal_document_state(number) VALUES(NEW.number);
END
$$
CREATE TRIGGER fiscal_no_update BEFORE UPDATE ON fiscal_documents FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Fiscal documents are immutable'
$$
CREATE TRIGGER fiscal_no_delete BEFORE DELETE ON fiscal_documents FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Fiscal documents are immutable'
$$
CREATE TRIGGER fiscal_state_update BEFORE UPDATE ON fiscal_document_state FOR EACH ROW
BEGIN
  IF NOT (NEW.number <=> OLD.number) OR (OLD.completed_at IS NOT NULL AND NOT (NEW.completed_at <=> OLD.completed_at))
     OR (NOT (NEW.status <=> OLD.status) AND (
       NEW.status IS NULL OR (OLD.status IS NOT NULL AND OLD.status<>'uncollectible')
       OR NOT EXISTS (SELECT 1 FROM fiscal_documents WHERE number=NEW.number AND original_number IS NULL)
     )) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Invalid fiscal document transition';
  END IF;
END
$$
CREATE TRIGGER fiscal_state_delete BEFORE DELETE ON fiscal_document_state FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Fiscal document state cannot be deleted'
$$
CREATE TABLE fiscal_ecb_publications (
  day CHAR(10) PRIMARY KEY,
  published_at BIGINT NOT NULL,
  usd VARCHAR(16) NOT NULL CHECK(CAST(usd AS DECIMAL(16,8))>0),
  gbp VARCHAR(16) NOT NULL CHECK(CAST(gbp AS DECIMAL(16,8))>0),
  CHECK(day=CAST(DATE_ADD(DATE '1970-01-01',INTERVAL FLOOR(published_at/86400) DAY) AS CHAR))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin
