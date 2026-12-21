CREATE TABLE exchange_confirmations (
  user_id uuid NOT NULL,
  idempotency_key uuid NOT NULL,
  request_fingerprint text NOT NULL,
  transaction_id uuid NOT NULL,
  PRIMARY KEY (user_id,idempotency_key),
  UNIQUE (user_id,transaction_id),
  FOREIGN KEY (user_id,transaction_id) REFERENCES transactions(user_id,id)
);
-- breakpoint
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON exchange_confirmations
FOR EACH STATEMENT EXECUTE FUNCTION prevent_mutation();
