#!/usr/bin/env bash
# Backup diário do banco (rodar na VPS, pelo cron).
#   0 4 * * * /opt/meubilhete/scripts/backup.sh >> /var/log/meubilhete-backup.log 2>&1
#
# Guarda os últimos 14 dias em ./backups. Se RCLONE_REMOTE estiver definido
# (ex.: "b2:meubilhete-backups"), envia também uma cópia para fora da VPS.
set -euo pipefail

cd "$(dirname "$0")/.."
set -a; source .env; set +a

mkdir -p backups
file="backups/meubilhete-$(date +%Y%m%d-%H%M%S).sql.gz"

docker compose -f docker-compose.prod.yml exec -T db \
  pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner | gzip > "$file"

# Um dump vazio ou truncado não pode passar como backup válido.
gzip -t "$file"
[ "$(stat -c %s "$file")" -gt 1024 ] || { echo "backup suspeito (muito pequeno): $file"; exit 1; }

if [ -n "${RCLONE_REMOTE:-}" ]; then
  rclone copy "$file" "$RCLONE_REMOTE"
fi

find backups -name 'meubilhete-*.sql.gz' -mtime +14 -delete
echo "$(date -Is) backup ok: $file"
