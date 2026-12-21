-- Histórico das mudanças de estado calculadas, não instruções de ajuste.
CREATE TABLE reconciliation_issues (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES portfolios,
  base text NOT NULL CHECK(base IN ('USD', 'BRL')),
  issue_key text NOT NULL,
  status text NOT NULL CHECK (status IN ('OPEN','UPDATED','RESOLVED','REOPENED')),
  details jsonb NOT NULL,
  cause jsonb NOT NULL,
  methodology text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
-- breakpoint
CREATE INDEX reconciliation_by_owner ON reconciliation_issues (user_id,base,issue_key,seq DESC);
-- breakpoint
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON reconciliation_issues
FOR EACH STATEMENT EXECUTE FUNCTION prevent_mutation();
-- breakpoint
CREATE VIEW reconciliation_adjustments AS
SELECT user_id,id,seq,payload,recorded_at FROM transactions WHERE payload->>'type'='ADJUSTMENT';
