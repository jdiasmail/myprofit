-- Referências públicas imutáveis; não são preços de execução nem lançamentos.
CREATE TABLE catalog_daily_closes (
  catalog_id text NOT NULL REFERENCES catalog_instruments(id),
  session_date date NOT NULL,
  price numeric NOT NULL CHECK (price > 0 AND price < 'Infinity'::numeric),
  currency text NOT NULL CHECK (currency IN ('BRL','USD')),
  source text NOT NULL,
  collected_at timestamptz NOT NULL,
  origin text NOT NULL CHECK (origin IN ('DAILY','BACKFILL')),
  PRIMARY KEY(catalog_id, session_date)
);
-- breakpoint
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON catalog_daily_closes
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_mutation();
-- breakpoint
CREATE TABLE catalog_close_sync (
  catalog_id text PRIMARY KEY REFERENCES catalog_instruments(id),
  attempted_at timestamptz NOT NULL,
  failed boolean NOT NULL
);
-- breakpoint
CREATE TABLE catalog_close_conflicts (
  catalog_id text NOT NULL,
  session_date date NOT NULL,
  observed_at timestamptz NOT NULL,
  observed_price numeric NOT NULL CHECK (observed_price > 0 AND observed_price < 'Infinity'::numeric),
  observed_currency text NOT NULL CHECK (observed_currency IN ('BRL','USD')),
  PRIMARY KEY(catalog_id, session_date),
  FOREIGN KEY(catalog_id, session_date) REFERENCES catalog_daily_closes
);
