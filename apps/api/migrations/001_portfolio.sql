CREATE TABLE users (
  id uuid PRIMARY KEY, email text UNIQUE NOT NULL, password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- breakpoint
CREATE TABLE portfolios (
  user_id uuid PRIMARY KEY REFERENCES users, name text NOT NULL
);
-- breakpoint
CREATE TABLE sessions (
  token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users,
  expires_at timestamptz NOT NULL
);
-- breakpoint
CREATE INDEX sessions_expiry ON sessions(expires_at);
-- breakpoint
CREATE TABLE audit_logs (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users, action text NOT NULL, details jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
-- breakpoint
CREATE INDEX audit_by_owner ON audit_logs(user_id,seq);
-- breakpoint
CREATE TABLE brokers (
  user_id uuid NOT NULL REFERENCES portfolios, id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL, PRIMARY KEY (user_id,id), UNIQUE (user_id,name)
);
-- breakpoint
CREATE TABLE accounts (
  user_id uuid NOT NULL REFERENCES portfolios, id uuid NOT NULL DEFAULT gen_random_uuid(),
  broker_id uuid NOT NULL, name text NOT NULL, PRIMARY KEY (user_id,id),
  FOREIGN KEY (user_id,broker_id) REFERENCES brokers(user_id,id),
  UNIQUE (user_id,broker_id,name)
);
-- breakpoint
CREATE TABLE assets (
  user_id uuid NOT NULL REFERENCES portfolios, id uuid NOT NULL DEFAULT gen_random_uuid(),
  ticker text NOT NULL, market text NOT NULL, currency text NOT NULL, name text NOT NULL, kind text NOT NULL,
  identifiers jsonb NOT NULL DEFAULT '{}', PRIMARY KEY (user_id,id),
  UNIQUE(user_id,market,ticker,currency,kind)
);
-- breakpoint
CREATE VIEW asset_identifiers AS
SELECT user_id,id AS asset_id,key AS provider,value AS identifier
FROM assets CROSS JOIN LATERAL jsonb_each_text(identifiers);
-- breakpoint
CREATE TABLE market_prices (
  user_id uuid NOT NULL REFERENCES portfolios, seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  asset_id uuid NOT NULL, payload jsonb NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (user_id,asset_id) REFERENCES assets(user_id,id),
  CHECK(asset_id=(payload->>'assetId')::uuid)
);
-- breakpoint
CREATE INDEX prices_by_owner ON market_prices(user_id,seq);
-- breakpoint
CREATE TABLE fund_holdings (
  user_id uuid NOT NULL REFERENCES portfolios, seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fund_id uuid NOT NULL, underlying_id uuid NOT NULL, payload jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (user_id,fund_id) REFERENCES assets(user_id,id),
  FOREIGN KEY (user_id,underlying_id) REFERENCES assets(user_id,id),
  CHECK(fund_id<>underlying_id AND fund_id=(payload->>'fundId')::uuid AND underlying_id=(payload->>'underlyingId')::uuid)
);
-- breakpoint
CREATE INDEX holdings_by_owner ON fund_holdings(user_id,seq);
-- breakpoint
CREATE TABLE import_batches (
  user_id uuid NOT NULL REFERENCES portfolios, id uuid NOT NULL DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL, fingerprint text NOT NULL, original jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id,id),
  FOREIGN KEY (user_id,account_id) REFERENCES accounts(user_id,id),
  UNIQUE(user_id,account_id,fingerprint)
);
-- breakpoint
CREATE TABLE transactions (
  user_id uuid NOT NULL REFERENCES portfolios, id uuid NOT NULL DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE, recorded_at timestamptz NOT NULL DEFAULT now(),
  batch_id uuid, source text NOT NULL, payload jsonb NOT NULL,
  account_id uuid GENERATED ALWAYS AS ((payload->>'accountId')::uuid) STORED NOT NULL,
  asset_id uuid GENERATED ALWAYS AS ((payload->>'assetId')::uuid) STORED NOT NULL,
  to_account_id uuid GENERATED ALWAYS AS ((payload->>'toAccountId')::uuid) STORED,
  to_asset_id uuid GENERATED ALWAYS AS ((payload->>'toAssetId')::uuid) STORED,
  fee_asset_id uuid GENERATED ALWAYS AS ((payload->>'feeAssetId')::uuid) STORED,
  PRIMARY KEY (user_id,id),
  FOREIGN KEY (user_id,batch_id) REFERENCES import_batches(user_id,id),
  FOREIGN KEY (user_id,account_id) REFERENCES accounts(user_id,id),
  FOREIGN KEY (user_id,to_account_id) REFERENCES accounts(user_id,id),
  FOREIGN KEY (user_id,asset_id) REFERENCES assets(user_id,id),
  FOREIGN KEY (user_id,to_asset_id) REFERENCES assets(user_id,id),
  FOREIGN KEY (user_id,fee_asset_id) REFERENCES assets(user_id,id),
  CHECK(payload ?& ARRAY['at','type','quantity','currency'])
);
-- breakpoint
CREATE INDEX transactions_by_owner ON transactions(user_id,seq);
-- breakpoint
CREATE TABLE import_rows (
  user_id uuid NOT NULL, batch_id uuid NOT NULL, line integer NOT NULL,
  normalized jsonb NOT NULL, transaction_id uuid, PRIMARY KEY (user_id,batch_id,line),
  FOREIGN KEY (user_id,batch_id) REFERENCES import_batches(user_id,id),
  FOREIGN KEY (user_id,transaction_id) REFERENCES transactions(user_id,id)
);
-- breakpoint
CREATE TABLE reversals (
  user_id uuid NOT NULL, transaction_id uuid NOT NULL, reason text NOT NULL CHECK(length(trim(reason))>0),
  recorded_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id,transaction_id),
  FOREIGN KEY (user_id,transaction_id) REFERENCES transactions(user_id,id)
);
-- breakpoint
CREATE VIEW active_transactions AS
SELECT t.* FROM transactions t WHERE NOT EXISTS (
  SELECT 1 FROM reversals r WHERE r.user_id=t.user_id AND r.transaction_id=t.id
);
-- breakpoint
-- A posting is an indivisible pair, never two separately mutable rows.
CREATE TABLE ledger_pairs (
  user_id uuid NOT NULL, transaction_id uuid NOT NULL, leg text NOT NULL,
  debit text NOT NULL, credit text NOT NULL, unit text NOT NULL, amount numeric NOT NULL,
  PRIMARY KEY (user_id,transaction_id,leg),
  FOREIGN KEY (user_id,transaction_id) REFERENCES transactions(user_id,id),
  CHECK (debit<>credit AND amount>0 AND amount<'Infinity'::numeric)
);
-- breakpoint
CREATE VIEW ledger_entries AS
SELECT p.user_id,p.transaction_id,p.leg,e.book,p.unit,e.amount,r.transaction_id IS NOT NULL AS reversed
FROM ledger_pairs p CROSS JOIN LATERAL (VALUES (p.debit,p.amount),(p.credit,-p.amount)) AS e(book,amount)
LEFT JOIN reversals r ON r.user_id=p.user_id AND r.transaction_id=p.transaction_id;
-- breakpoint
CREATE VIEW transaction_fees AS
SELECT user_id,id AS transaction_id,payload->>'fee' AS amount,fee_asset_id,payload->>'currency' AS currency
FROM active_transactions WHERE payload ? 'fee';
-- breakpoint
CREATE VIEW cash_flows AS
SELECT user_id,id AS transaction_id,payload FROM active_transactions WHERE payload->>'type' IN ('DEPOSIT','WITHDRAWAL');
-- breakpoint
CREATE VIEW corporate_actions AS
SELECT user_id,id AS transaction_id,payload FROM active_transactions WHERE payload->>'type' IN ('SPLIT','REVERSE_SPLIT','STOCK_DIVIDEND','CORPORATE_ACTION');
-- breakpoint
CREATE VIEW fx_rates AS
SELECT user_id,id AS transaction_id,payload->>'at' AS reference_time,payload->>'fx' AS brl_per_usd,source
FROM active_transactions WHERE payload ? 'fx';
-- breakpoint
CREATE FUNCTION prevent_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Histórico imutável: registre uma reversão';
END $$;
-- breakpoint
DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['transactions','ledger_pairs','reversals','audit_logs','import_batches','import_rows','market_prices','fund_holdings','accounts','brokers','assets'] LOOP
    EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION prevent_mutation()',relation);
  END LOOP;
END $$;
