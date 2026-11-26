# Meu Bilhete

Plataforma de venda e gestão de ingressos. O plano completo está em [PLANO.md](PLANO.md).

## Estrutura

| Pasta | Conteúdo |
|---|---|
| `backend/` | API em Go (`cmd/api` é o ponto de entrada; `internal/` tem os módulos) |
| `backend/internal/db/migrations/` | Migrações do banco, aplicadas sozinhas quando a API sobe |
| `frontend/` | Site em React + TypeScript + Tailwind |
| `scripts/` | Backup e deploy na VPS |

## Rodar no computador

Precisa de Docker Desktop e Node.js. O Go roda dentro do Docker.

```powershell
docker compose up -d
```

```powershell
cd frontend; npm install; npm run dev
```

Abra http://localhost:5173. A API fica em http://localhost:8080 e o banco em `localhost:5433`.

Depois de alterar código Go, reinicie a API:

```powershell
docker compose restart api
```

Ver os logs da API:

```powershell
docker compose logs -f api
```

Rodar os testes do backend:

```powershell
docker compose exec api go test ./...
```

## Administrador da plataforma

O painel em `/admin` (aprovar produtores, suspender eventos) só aparece para contas marcadas como administrador. Para marcar uma conta já cadastrada:

```powershell
docker compose exec api go run ./cmd/api make-admin email@da-conta.com
```

Para retirar o acesso, troque `make-admin` por `remove-admin`. Em produção o comando é `docker compose -f docker-compose.prod.yml exec api api make-admin email@da-conta.com`.

## Publicar na VPS

1. Instalar Docker na VPS (Ubuntu) e apontar o domínio para o IP dela.
2. Clonar o repositório em `/opt/meubilhete`.
3. Copiar `.env.example` para `.env` e preencher (senha forte no banco, `APP_ENV=prod`, `APP_ORIGIN=https://seu-dominio`, `SITE_ADDRESS=seu-dominio`).
4. `docker compose -f docker-compose.prod.yml up -d --build`
5. Agendar `scripts/backup.sh` no cron (instruções no próprio arquivo).

Atualizações seguintes: `scripts/deploy.sh`.

## Telas

| Endereço | Quem usa | O que faz |
|---|---|---|
| `/` | Público | Vitrine com os próximos eventos |
| `/e/:slug` | Público | Página do evento com ingressos e lotes |
| `/cadastro`, `/entrar`, `/conta` | Comprador | Conta |
| `/produtor` | Produtor | Pedido de cadastro, situação e lista de eventos |
| `/produtor/eventos/:id` | Produtor | Dados do evento, tipos de ingresso, lotes e publicação |
| `/admin` | Administrador | Aprovar/recusar/suspender produtores e suspender eventos |

## API

Todas as rotas estão em `backend/internal/server/server.go`.

| Grupo | Rotas | Acesso |
|---|---|---|
| Conta | `/api/auth/register`, `login`, `logout`, `me` | Aberto / logado |
| Vitrine | `GET /api/events`, `GET /api/events/{slug}` | Aberto |
| Produtor | `POST /api/organizers/`, `GET /api/organizers/mine` | Logado |
| Eventos do produtor | `/api/organizers/{id}/events…`, `ticket-types…`, `lots…`, `uploads` | Administrador de produtor aprovado |
| Administração | `/api/admin/organizers…`, `/api/admin/events…` | Administrador da plataforma |
| Saúde | `GET /api/health` | Aberto |

Erros seguem o formato `{"error": {"code": "...", "message": "..."}}`.
