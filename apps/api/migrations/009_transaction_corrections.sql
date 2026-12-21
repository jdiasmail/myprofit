ALTER TABLE transactions
  ADD COLUMN corrects_transaction_id uuid,
  ADD COLUMN replay_seq bigint,
  ADD CONSTRAINT transaction_correction_owner FOREIGN KEY (user_id,corrects_transaction_id)
    REFERENCES transactions(user_id,id),
  ADD CONSTRAINT transaction_correction_once UNIQUE (user_id,corrects_transaction_id),
  ADD CONSTRAINT transaction_correction_replay CHECK (
    (corrects_transaction_id IS NULL) = (replay_seq IS NULL)
    AND (replay_seq IS NULL OR (replay_seq > 0 AND replay_seq < seq))
  );
-- breakpoint
CREATE OR REPLACE VIEW active_transactions AS
SELECT t.* FROM transactions t WHERE NOT EXISTS (
  SELECT 1 FROM reversals r WHERE r.user_id=t.user_id AND r.transaction_id=t.id
);
