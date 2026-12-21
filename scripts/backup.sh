#!/bin/sh
set -eu
umask 077
mkdir -p backups
dest="backups/vertice-$(date -u +%Y%m%dT%H%M%SZ).dump"
docker compose exec -T db pg_dump -U vertice -d vertice -Fc > "$dest.part"
docker compose exec -T db pg_restore --list < "$dest.part" >/dev/null
mv "$dest.part" "$dest"
echo "$dest"
