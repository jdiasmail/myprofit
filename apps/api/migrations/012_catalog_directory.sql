-- O diretório pesquisável não ocupa vagas do ranking nem cria ativos privados.
ALTER TABLE catalog_instruments
  ADD COLUMN directory text CHECK (directory IN ('B3','US','CoinGecko')),
  ADD COLUMN track_quotes boolean NOT NULL DEFAULT false;
-- breakpoint
UPDATE catalog_instruments i SET track_quotes=true
WHERE EXISTS (SELECT 1 FROM assets a WHERE a.catalog_id=i.id);
-- breakpoint
CREATE INDEX catalog_directory_source ON catalog_instruments(directory) WHERE directory IS NOT NULL;
