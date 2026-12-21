ALTER TABLE transactions
  ADD COLUMN cash_asset_id uuid GENERATED ALWAYS AS ((payload#>>'{metadata,cashAssetId}')::uuid) STORED,
  ADD CONSTRAINT transaction_cash_owner FOREIGN KEY (user_id,cash_asset_id) REFERENCES assets(user_id,id),
  ADD CONSTRAINT transaction_cash_distinct CHECK (cash_asset_id IS NULL OR cash_asset_id<>asset_id);
