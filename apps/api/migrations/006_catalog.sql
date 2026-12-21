CREATE TABLE catalog_instruments (
  id text PRIMARY KEY,
  ticker text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL,
  currency text NOT NULL,
  market text NOT NULL,
  identifiers jsonb NOT NULL CHECK (jsonb_typeof(identifiers) = 'object'),
  status text NOT NULL CHECK (status IN ('ACTIVE','OUT_OF_RANKING')),
  source text NOT NULL,
  rank integer CHECK (rank > 0),
  ranking_value text,
  reference_date date NOT NULL,
  collected_at timestamptz NOT NULL
);
-- breakpoint
CREATE INDEX catalog_kind_status_rank ON catalog_instruments (kind, status, rank, id);
-- breakpoint
CREATE TABLE catalog_observations (
  instrument_id text NOT NULL REFERENCES catalog_instruments(id),
  reference_date date NOT NULL,
  kind text NOT NULL,
  rank integer CHECK (rank > 0),
  ranking_value text,
  source text NOT NULL,
  PRIMARY KEY (instrument_id, reference_date, kind)
);
-- breakpoint
CREATE TABLE catalog_coverage (
  kind text PRIMARY KEY,
  source text NOT NULL,
  market text NOT NULL,
  metric text NOT NULL,
  "window" text NOT NULL,
  tie_break text NOT NULL,
  status text NOT NULL CHECK (status IN ('TARGET_REACHED','SMALL_UNIVERSE','SOURCE_LIMITED','NOT_RANKED')),
  reason text,
  eligible integer NOT NULL CHECK (eligible >= 0),
  count integer NOT NULL CHECK (count >= 0 AND count <= eligible),
  reference_date date NOT NULL,
  collected_at timestamptz NOT NULL
);
-- breakpoint
ALTER TABLE assets
  ADD COLUMN catalog_id text REFERENCES catalog_instruments(id),
  ADD CONSTRAINT asset_catalog_once UNIQUE (user_id,catalog_id),
  DROP CONSTRAINT assets_user_id_market_ticker_currency_kind_key;
-- breakpoint
-- Existing manual assets and their historical references are not automatically merged.
CREATE UNIQUE INDEX manual_asset_identity ON assets(user_id,market,ticker,currency,kind) WHERE catalog_id IS NULL;
