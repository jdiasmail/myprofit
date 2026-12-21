-- One row for each date checked against the BCB publication calendar,
-- including successful checks in which no closing bulletin was published.
CREATE TABLE ptax_days (
  day date PRIMARY KEY,
  checked_at timestamptz NOT NULL,
  quote jsonb
);
-- breakpoint
CREATE TABLE transaction_fx_references (
  user_id uuid NOT NULL,
  transaction_id uuid NOT NULL,
  reference jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id,transaction_id),
  FOREIGN KEY (user_id,transaction_id) REFERENCES transactions(user_id,id)
);
-- breakpoint
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON transaction_fx_references
FOR EACH STATEMENT EXECUTE FUNCTION prevent_mutation();
-- breakpoint
CREATE OR REPLACE VIEW fx_rates AS
SELECT t.user_id,t.id AS transaction_id,t.payload->>'at' AS reference_time,
       COALESCE(t.payload->>'fx',r.reference->>'brlPerUsd') AS brl_per_usd,
       t.source,
       COALESCE(t.payload->'metadata'->>'fxReference',r.reference::text) AS reference
FROM active_transactions t
LEFT JOIN transaction_fx_references r ON r.user_id=t.user_id AND r.transaction_id=t.id
WHERE t.payload ? 'fx' OR r.transaction_id IS NOT NULL;
