-- Confirmar uma apuração nunca cria lançamentos nem substitui uma versão anterior.
CREATE TABLE tax_revisions (
  user_id uuid NOT NULL REFERENCES portfolios,
  calendar_year integer NOT NULL CHECK (calendar_year BETWEEN 2024 AND 2026),
  revision integer NOT NULL CHECK (revision > 0),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  idempotency_key uuid NOT NULL,
  request_fingerprint text NOT NULL,
  ledger_fingerprint text NOT NULL,
  prior_revisions jsonb NOT NULL,
  settings jsonb NOT NULL,
  report jsonb NOT NULL,
  differences jsonb NOT NULL,
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  PRIMARY KEY (user_id,calendar_year,revision),
  UNIQUE (user_id,idempotency_key),
  CHECK ((report->>'year')::integer = calendar_year)
);
-- breakpoint
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON tax_revisions
FOR EACH STATEMENT EXECUTE FUNCTION prevent_mutation();
