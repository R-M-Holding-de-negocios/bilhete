#!/usr/bin/env bash
# Atualiza a produção (rodar na VPS, dentro da pasta do projeto).
set -euo pipefail

cd "$(dirname "$0")/.."
git pull --ff-only
docker compose -f docker-compose.prod.yml up -d --build
docker image prune -f

# Confere se a API respondeu depois da atualização.
set -a; source .env; set +a
for i in $(seq 1 30); do
  if curl -fsS "https://${SITE_ADDRESS}/api/health" > /dev/null; then
    echo "deploy ok"
    exit 0
  fi
  sleep 2
done
echo "ATENÇÃO: a API não respondeu após o deploy"
docker compose -f docker-compose.prod.yml logs --tail 50 api
exit 1
