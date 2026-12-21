#!/bin/sh
set -eu
# Restore to a new database; never overwrite or drop the live portfolio.
file=${1:?Informe o arquivo dump}
db="restore_$(date -u +%Y%m%d%H%M%S)"
docker compose exec -T db createdb -U vertice "$db"
docker compose exec -T db pg_restore --single-transaction --no-owner --no-acl -U vertice -d "$db" < "$file"
docker compose exec -T db psql -v ON_ERROR_STOP=1 -U vertice -d "$db" -c 'SELECT count(*) AS eventos FROM transactions'
echo "Banco restaurado: $db. O banco ativo não foi alterado."
