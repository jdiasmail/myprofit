-- Cache público separado dos preços manuais e dos lançamentos.
CREATE TABLE catalog_market_quotes (
  catalog_id text PRIMARY KEY REFERENCES catalog_instruments(id),
  quoted_at timestamptz NOT NULL,
  collected_at timestamptz NOT NULL CHECK (collected_at >= quoted_at),
  usd numeric CHECK (usd > 0 AND usd < 'Infinity'::numeric),
  brl numeric CHECK (brl > 0 AND brl < 'Infinity'::numeric),
  source text NOT NULL,
  CHECK (usd IS NOT NULL OR brl IS NOT NULL)
);
