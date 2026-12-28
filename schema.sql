CREATE TABLE fiscal_documents (
  number INTEGER PRIMARY KEY CHECK(number BETWEEN {{first}} AND {{last}}),
  account_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK(length(provider)<=63 AND provider GLOB '[a-z]*' AND provider NOT GLOB '*[^a-z0-9_-]*'),
  source TEXT NOT NULL,
  invoice_ref TEXT NOT NULL,
  event_ref TEXT NOT NULL,
  original_number INTEGER REFERENCES fiscal_documents(number),
  issued_at INTEGER NOT NULL,
  tax_point INTEGER NOT NULL,
  currency TEXT NOT NULL CHECK(currency IN ('eur','usd','gbp')),
  net INTEGER NOT NULL,
  vat INTEGER NOT NULL,
  gross INTEGER NOT NULL CHECK(gross=net+vat),
  snapshot TEXT NOT NULL CHECK(json_valid(snapshot)),
  pdf BLOB NOT NULL CHECK(length(pdf)>0),
  sha256 TEXT NOT NULL CHECK(length(sha256)=64),
  UNIQUE(provider,source),
  CHECK((original_number IS NULL AND gross>0 AND net>=0 AND vat>=0 AND source=invoice_ref)
     OR (original_number IS NOT NULL AND gross<0 AND net<=0 AND vat<=0 AND source<>invoice_ref)),
  CHECK(CASE WHEN currency='eur' THEN json_type(snapshot,'$.euro') IS NULL
    ELSE json_extract(snapshot,'$.seller.country') IS 'BG'
      AND json_extract(snapshot,'$.euro.rate.currency') IS currency
      AND json_type(snapshot,'$.euro.rate.date') IS 'text'
      AND json_type(snapshot,'$.euro.rate.unitsPerEuro') IS 'text'
      AND json_type(snapshot,'$.euro.net') IS 'integer' AND json_type(snapshot,'$.euro.vat') IS 'integer'
      AND (CASE WHEN original_number IS NULL THEN 1 ELSE -1 END)*json_extract(snapshot,'$.euro.net')>=0
      AND (CASE WHEN original_number IS NULL THEN 1 ELSE -1 END)*json_extract(snapshot,'$.euro.vat')>=0
    END),
  CHECK(json_extract(snapshot,'$.number') IS {{number}}
    AND json_extract(snapshot,'$.original.number') IS CASE WHEN original_number IS NOT NULL THEN {{original}} END
    AND json_extract(snapshot,'$.issuedAt') IS issued_at AND json_extract(snapshot,'$.taxPoint') IS tax_point
    AND json_extract(snapshot,'$.currency') IS currency AND json_extract(snapshot,'$.net') IS net
    AND json_extract(snapshot,'$.vat') IS vat AND json_extract(snapshot,'$.gross') IS gross)
) STRICT;

CREATE INDEX fiscal_history ON fiscal_documents(account_id,number DESC);
CREATE INDEX fiscal_credits ON fiscal_documents(original_number) WHERE original_number IS NOT NULL;
CREATE INDEX fiscal_period ON fiscal_documents(issued_at,number);
CREATE INDEX fiscal_tax_period ON fiscal_documents(tax_point,number);

CREATE TRIGGER fiscal_sequence BEFORE INSERT ON fiscal_documents
BEGIN
  SELECT RAISE(ABORT,'Invalid fiscal sequence')
  WHERE NEW.number<>(SELECT coalesce(max(number),{{previous}})+1 FROM fiscal_documents)
     OR NEW.issued_at<coalesce((SELECT issued_at FROM fiscal_documents ORDER BY number DESC LIMIT 1),0)
     OR EXISTS(SELECT 1 FROM fiscal_documents WHERE provider=NEW.provider AND source=NEW.source);
  SELECT RAISE(ABORT,'Invalid fiscal credit') WHERE NEW.original_number IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM fiscal_documents i WHERE i.number=NEW.original_number
      AND i.original_number IS NULL AND i.account_id=NEW.account_id
      AND i.provider=NEW.provider AND i.invoice_ref=NEW.invoice_ref
      AND i.currency=NEW.currency AND NEW.tax_point>=i.tax_point
      AND json_extract(i.snapshot,'$.euro.rate') IS json_extract(NEW.snapshot,'$.euro.rate')
      AND i.net+NEW.net+coalesce((SELECT sum(net) FROM fiscal_documents WHERE original_number=i.number),0)>=0
      AND i.vat+NEW.vat+coalesce((SELECT sum(vat) FROM fiscal_documents WHERE original_number=i.number),0)>=0
  );
END;

CREATE TRIGGER fiscal_no_update BEFORE UPDATE ON fiscal_documents
BEGIN
  SELECT RAISE(ABORT,'Fiscal documents are immutable');
END;

CREATE TRIGGER fiscal_no_delete BEFORE DELETE ON fiscal_documents
BEGIN
  SELECT RAISE(ABORT,'Fiscal documents are immutable');
END;

CREATE TABLE fiscal_ecb_publications (
  day TEXT PRIMARY KEY,
  published_at INTEGER NOT NULL CHECK (day IS date(published_at,'unixepoch')),
  usd TEXT NOT NULL CHECK (CAST(usd AS REAL) > 0),
  gbp TEXT NOT NULL CHECK (CAST(gbp AS REAL) > 0)
) STRICT;

CREATE TABLE fiscal_document_state (
  number INTEGER PRIMARY KEY REFERENCES fiscal_documents(number),
  status TEXT CHECK(status IN ('paid','void','uncollectible')),
  completed_at INTEGER CHECK(completed_at>0)
) STRICT;

CREATE TRIGGER fiscal_state_create AFTER INSERT ON fiscal_documents
BEGIN
  INSERT INTO fiscal_document_state(number) VALUES(NEW.number);
END;

CREATE TRIGGER fiscal_state_insert BEFORE INSERT ON fiscal_document_state
WHEN NEW.status IS NOT NULL OR NEW.completed_at IS NOT NULL
  OR EXISTS(SELECT 1 FROM fiscal_document_state WHERE number=NEW.number)
BEGIN
  SELECT RAISE(ABORT,'Invalid initial fiscal document state');
END;

CREATE TRIGGER fiscal_state_update BEFORE UPDATE ON fiscal_document_state
WHEN NEW.number<>OLD.number
  OR (OLD.completed_at IS NOT NULL AND NEW.completed_at IS NOT OLD.completed_at)
  OR (OLD.status IS NOT NULL AND NEW.status IS NOT OLD.status
      AND (OLD.status<>'uncollectible' OR NEW.status IS NULL))
  OR (NEW.status IS NOT NULL AND NEW.status IS NOT OLD.status AND EXISTS(
    SELECT 1 FROM fiscal_documents WHERE number=NEW.number AND original_number IS NOT NULL))
BEGIN
  SELECT RAISE(ABORT,'Invalid fiscal document transition');
END;

CREATE TRIGGER fiscal_state_delete BEFORE DELETE ON fiscal_document_state
BEGIN
  SELECT RAISE(ABORT,'Fiscal document state cannot be deleted');
END;
