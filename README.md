# Ticket Foco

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

Rodar o teste de ponta a ponta da compra (disputa de estoque, cupom, vencimento, gratuito). Ele cria dados de teste e apaga no final; espere um minuto entre duas execuções por causa do limite de cadastros:

```powershell
node scripts/teste-compra.mjs
```

## Compra (estado atual)

O pedido reserva o estoque por 15 minutos. Sem pagamento, ele vence sozinho e os ingressos voltam para o lote. Pedido gratuito sai pago na hora.

O pagamento real (Pix e cartão pelo Asaas) ainda não está ligado. Fora de produção, a tela do pedido mostra o botão "Simular pagamento", que confirma o pedido e emite os ingressos. O que a documentação do Asaas diz está em [docs/ASAAS.md](docs/ASAAS.md).

A taxa de serviço vem de `PLATFORM_FEE_BPS` (1000 = 10%) e é um valor provisório.

## Administrador da plataforma

O painel em `/admin` (aprovar produtores, suspender eventos) só aparece para contas marcadas como administrador. Para marcar uma conta já cadastrada:

```powershell
docker compose exec api go run ./cmd/api make-admin email@da-conta.com
```

Para retirar o acesso, troque `make-admin` por `remove-admin`. Em produção o comando é `docker compose -f docker-compose.prod.yml exec api api make-admin email@da-conta.com`.

## Publicar na VPS

1. Instalar Docker na VPS (Ubuntu) e apontar o domínio para o IP dela.
2. Clonar o repositório em `/opt/ticketfoco`.
3. Copiar `.env.example` para `.env` e preencher (senha forte no banco, `APP_ENV=prod`, `APP_ORIGIN=https://seu-dominio`, `SITE_ADDRESS=seu-dominio`).
4. `docker compose -f docker-compose.prod.yml up -d --build`
5. Agendar `scripts/backup.sh` no cron (instruções no próprio arquivo).

Atualizações seguintes: `scripts/deploy.sh`.

## Telas

| Endereço | Quem usa | O que faz |
|---|---|---|
| `/` | Público | Vitrine com os próximos eventos |
| `/e/:slug` | Público | Página do evento com ingressos e lotes |
| `/cadastro`, `/entrar` | Comprador | Conta |
| `/conta` | Comprador | Meus ingressos e meus pedidos |
| `/pedidos/:id` | Comprador | Pedido: reserva, pagamento, ingressos |
| `/produtor` | Produtor | Pedido de cadastro, situação e lista de eventos |
| `/produtor/eventos/:id` | Produtor | Dados do evento, tipos de ingresso, lotes e publicação |
| `/admin` | Administrador | Aprovar/recusar/suspender produtores e suspender eventos |

## API

Todas as rotas estão em `backend/internal/server/server.go`.

| Grupo | Rotas | Acesso |
|---|---|---|
| Conta | `/api/auth/register`, `login`, `logout`, `me` | Aberto / logado |
| Vitrine | `GET /api/events`, `GET /api/events/{slug}` | Aberto |
| Compra | `POST /api/quote`, `/api/orders…`, `GET /api/tickets` | Aberto (preço) / logado |
| Produtor | `POST /api/organizers/`, `GET /api/organizers/mine` | Logado |
| Eventos do produtor | `/api/organizers/{id}/events…`, `ticket-types…`, `lots…`, `uploads` | Administrador de produtor aprovado |
| Administração | `/api/admin/organizers…`, `/api/admin/events…` | Administrador da plataforma |
| Saúde | `GET /api/health` | Aberto |

Erros seguem o formato `{"error": {"code": "...", "message": "..."}}`.
