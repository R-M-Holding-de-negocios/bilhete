# Ticket Foco

Plataforma de venda e gestão de ingressos. O plano completo está em [PLANO.md](PLANO.md).

## Estrutura

| Pasta | Conteúdo |
|---|---|
| `backend/` | API em Go (`cmd/api` é o ponto de entrada; `internal/` tem os módulos) |
| `backend/internal/db/migrations/` | Migrações do banco, aplicadas sozinhas quando a API sobe |
| `frontend/` | Site em React + TypeScript + Tailwind |
| `scripts/` | Backup e deploy na VPS; `scripts/e2e/` tem os testes de ponta a ponta |

## Rodar no computador

Precisa de Docker Desktop e Node.js. O Go roda dentro do Docker.

```powershell
docker compose up -d
```

```powershell
cd frontend; npm install; npm run dev
```

Abra http://localhost:5173. A API fica em http://localhost:8080 e o banco em `localhost:5433`.

Para ver as telas com dados (eventos futuros e passados, pedidos, transferência, entrada registrada), rode `node scripts/demo.mjs`. Ele mostra as contas de demonstração; rodar de novo recria só esses dados.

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

E-mails enviados no computador (ingressos, transferências, nova senha) não saem de verdade: ficam no Mailpit, em http://localhost:8025.

### Testes de ponta a ponta

Com a API rodando. Cada script cria seus dados de teste e apaga no final.

| Script | O que testa |
|---|---|
| `node scripts/teste-compra.mjs` | Disputa de estoque, cupom, vencimento da reserva, ingresso gratuito |
| `node scripts/e2e/pagamento.mjs` | Pix e cartão (gateway simulado), webhook com token, aviso repetido, pagamento atrasado, estorno, conciliação |
| `node scripts/e2e/ingresso.mjs` | QR Code, e-mail com os ingressos, portaria (entrada, repetida, outro evento, cancelado) |
| `node scripts/e2e/painel.mjs` | Papéis da equipe, vendas por lote, pedidos, planilha, financeiro |
| `node scripts/e2e/promoter-transferencia.mjs` | Link do promoter, comissão, estorno da comissão, transferência com troca do QR e prazo |
| `node scripts/e2e/conta-admin.mjs` | Nova senha, troca de senha, exportação LGPD, estorno pelo admin, auditoria, prévia de link |
| `node scripts/e2e/conta-historico.mjs` | Área do cliente: próximos e passados, pedidos não pagos escondidos, páginas de pedidos, histórico de transferências, dados do comprovante |
| `node scripts/e2e/cancelamento.mjs` | Pedido de cancelamento: pedir, desistir, recusar com resposta, aprovar com estorno, e-mails, casos em que não dá (ingresso usado, transferido, evento começou) |
| `node scripts/e2e/evento-cancelado.mjs` | Cancelamento de evento: vendas param, todos reembolsados em segundo plano, e-mails, Pix pago depois estornado sozinho; aviso à equipe e monitor de operação |
| `node scripts/e2e/portaria-offline.mjs` | Portaria sem internet: lista sem códigos, validação no aparelho, envio depois, ingresso que passou em duas portarias |
| `node scripts/e2e/carga.mjs` | 150 compras simultâneas por 40 ingressos (não pode vender a mais) e tempo de resposta da página do evento |

No GitHub, os mesmos testes rodam sozinhos a cada push (`.github/workflows/ci.yml`): formatação, testes do Go, tipos e build do site, e todos os roteiros acima com banco, API e Mailpit de verdade. O resultado aparece na aba **Actions** do repositório e ao lado de cada commit.

### Conferência visual das telas

Com o site e a API rodando e a demonstração criada (`node scripts/demo.mjs`), `npm run telas` (na pasta `frontend`) tira prints de todas as telas, no computador e no tamanho de celular, entrando com cada conta da demonstração. Os prints ficam em `frontend/visual/out/`. O roteiro também aponta o que dá para medir: página que rola para o lado no celular, erro no console, texto cortado e botão menor que um dedo. Para só algumas telas: `npm run telas -- conta`.

Na primeira vez, instale o navegador de teste: `npx playwright install chromium`.

## Pagamento

O pagamento é feito pelo Asaas: Pix com QR Code na nossa tela e cartão na página segura do Asaas. A parte do produtor vai direto para a conta Asaas dele (split pelo `walletId`, cadastrado pelo admin). O que a documentação do Asaas diz está em [docs/ASAAS.md](docs/ASAAS.md).

Sem `ASAAS_API_KEY` no ambiente, a API usa um **pagamento simulado**: a tela do pedido mostra "Simular pagamento". Em produção (`APP_ENV=prod`) a API não sobe sem a chave.

| Variável | Para quê |
|---|---|
| `ASAAS_API_KEY` | Chave da API (sandbox começa com `$aact_hmlg_`) |
| `ASAAS_BASE_URL` | `https://api-sandbox.asaas.com/v3` ou `https://api.asaas.com/v3` |
| `ASAAS_WEBHOOK_TOKEN` | Token que o Asaas envia no webhook (`/api/webhooks/asaas`), mínimo 16 caracteres |
| `PLATFORM_FEE_BPS` | Taxa de serviço (1000 = 10%, provisório) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM` | Envio de e-mails. Sem `SMTP_HOST`, os e-mails só aparecem no log |

A cada 5 minutos a API confere no Asaas os pedidos pendentes (caso um webhook se perca), reprocessa webhooks com falha e libera comissões vencidas. Pedido não pago vence em 15 minutos e a cobrança é cancelada no Asaas.

## Portaria sem internet

Ao abrir o leitor de um evento com internet, o celular baixa a lista dos ingressos e a atualiza a cada minuto. A lista não tem os códigos, só um resumo (SHA-256) de cada um e o primeiro nome do titular: quem pegar o celular não consegue gerar um QR válido.

- Com internet, cada leitura é conferida no servidor, como antes.
- Sem internet, ou se o servidor demorar mais de 3 segundos, a leitura é decidida pela lista salva. A entrada fica numa fila no aparelho e é enviada quando a conexão volta (a cada 10 s e assim que a rede volta). Reenviar não duplica.
- Com internet ruim, a opção "Usar só a lista salva" evita esperar a cada leitura.
- Se duas portarias sem internet deixarem passar o mesmo ingresso, ou um ingresso estornado depois do download, o servidor avisa ao receber as entradas. O aviso aparece na tela do leitor e na lista de eventos da portaria.
- Em produção, o site fica guardado no celular (service worker, `frontend/public/sw.js`): mesmo recarregando a página sem internet, o leitor abre. Para isso, a pessoa da portaria precisa ter aberto o leitor com internet pelo menos uma vez naquele aparelho.

Rotas: `GET /api/organizers/{id}/events/{eventID}/door/manifest` e `POST …/door/sync`.

## Administrador da plataforma

O painel em `/admin` (produtores, eventos, pedidos e estornos, cancelamentos, auditoria, operação e alertas) só aparece para contas marcadas como administrador. Para marcar uma conta já cadastrada:

```powershell
docker compose exec api go run ./cmd/api make-admin email@da-conta.com
```

Para retirar o acesso, troque `make-admin` por `remove-admin`. Em produção o comando é `docker compose -f docker-compose.prod.yml exec api api make-admin email@da-conta.com`.

## Cancelar um evento

Em **Meus eventos → (evento)**, no fim da página: "Quero cancelar este evento". Pede o motivo e o nome do evento para confirmar. Na hora:

- O evento sai da vitrine e para de vender. A página do evento continua no ar por 30 dias com o aviso de cancelamento e o motivo.
- Pix gerados e ainda não pagos são cancelados. Se alguém pagar mesmo assim, o pagamento é estornado sozinho, sem emitir ingresso.
- Transferências abertas são canceladas; pedidos de cancelamento abertos ficam resolvidos.
- Cada compra paga é estornada numa tarefa em segundo plano, **com a taxa de serviço**, e o comprador recebe e-mail com o motivo e o valor. O produtor acompanha o andamento na mesma tela.
- Se o meio de pagamento recusar um estorno várias vezes, ele aparece em Administração → Operação ("Tentar de novo") e a equipe recebe alerta.

Não dá para desfazer. Evento adiado não se cancela: troque a data.

## Monitoramento

Dois níveis:

1. **Dentro do sistema (já funciona):** a cada 5 minutos a API confere tarefas que desistiram (e-mail que não saiu, estorno recusado), fila parada, avisos do gateway sem processar, pagamentos esperando estorno, pedidos de cancelamento sem resposta há 2 dias e, com o Asaas, cobranças sem nenhum aviso de pagamento chegando. Quando algo aparece ou piora, manda e-mail para `ALERT_EMAIL` (ou para os administradores da plataforma). O mesmo aviso não se repete por 12 horas, a não ser que piore. Em **Administração → Operação** dá para ver tudo e "Conferir e alertar agora". A equipe também recebe e-mail a cada pedido de cancelamento novo.
2. **De fora (configurar no lançamento):** se o servidor inteiro cair, a API não consegue avisar. Cadastre `https://seu-dominio/api/health` num monitor externo gratuito (UptimeRobot, Better Stack ou Healthchecks.io), conferindo a cada 5 minutos e avisando por e-mail ou celular. A rota responde 200 quando a API e o banco estão no ar e 503 quando o banco caiu.

## Publicar na VPS

1. Instalar Docker na VPS (Ubuntu) e apontar o domínio para o IP dela.
2. Clonar o repositório em `/opt/ticketfoco`.
3. Copiar `.env.example` para `.env` e preencher (senha forte no banco, `APP_ENV=prod`, `APP_ORIGIN=https://seu-dominio`, `SITE_ADDRESS=seu-dominio`).
4. `docker compose -f docker-compose.prod.yml up -d --build`
5. Agendar `scripts/backup.sh` no cron (instruções no próprio arquivo).
6. Seguir o checklist de lançamento em [PLANO.md](PLANO.md) (seção 1.8).

Atualizações seguintes: `scripts/deploy.sh`.

## Telas

| Endereço | Quem usa | O que faz |
|---|---|---|
| `/` | Público | Vitrine com os próximos eventos |
| `/e/:slug` | Público | Página do evento com ingressos e lotes (`?p=codigo` registra o promoter) |
| `/cadastro`, `/entrar`, `/esqueci-senha` | Comprador | Conta e nova senha |
| `/conta` | Comprador | Próximo evento em destaque, ingressos por evento (abas Próximos/Passados), pedidos (não pagos escondidos, "ver mais"), histórico de entradas e transferências, ingressos recebidos para aceitar |
| `/conta/dados` | Comprador | Trocar senha e baixar os dados pessoais (LGPD) |
| `/pedidos/:id` | Comprador | Pedido: reserva, Pix/cartão, ingressos com QR Code, pedir cancelamento |
| `/pedidos/:id/comprovante` | Comprador | Comprovante da compra para imprimir ou salvar em PDF (não é nota fiscal) |
| `/ingressos/:id` | Comprador | Um ingresso: QR Code e transferência |
| `/ingressos/evento/:eventId` | Comprador | Todos os ingressos válidos de um evento, um QR Code por vez (Anterior/Próximo) para mostrar na entrada |
| `/promoter` | Promoter | Links, vendas e comissões |
| `/produtor` | Produtor | Cadastro, situação e eventos |
| `/produtor/eventos/:id` | Produtor (admin) | Dados do evento, ingressos, lotes, cupons, publicação, cancelar o evento (com reembolso de todos) |
| `/produtor/eventos/:id/vendas` | Produtor (admin, financeiro) | Vendas por lote e por dia, pedidos, planilha |
| `/produtor/financeiro`, `/produtor/promoters`, `/produtor/equipe` | Produtor | Resumo financeiro, promoters, equipe e papéis |
| `/portaria` | Produtor (admin, portaria) | Leitor de QR Code pela câmera ou código digitado; funciona sem internet (ver abaixo) |
| `/admin` | Administrador | Produtores, eventos, pedidos e estornos, pedidos de cancelamento (aprovar/recusar), pessoas, auditoria, operação |
| `/termos`, `/privacidade` | Público | Rascunhos em revisão jurídica |

## API

Todas as rotas estão em `backend/internal/server/server.go`.

| Grupo | Rotas | Acesso |
|---|---|---|
| Conta | `/api/auth/register`, `login`, `logout`, `me`, `forgot-password`, `reset-password`, `change-password`, `my-data` | Aberto / logado |
| Vitrine | `GET /api/events`, `GET /api/events/{slug}`, `GET /api/og/e/{slug}` (prévia de link) | Aberto |
| Compra | `POST /api/quote`, `/api/orders…` (inclui `/{id}/pay`), `GET /api/tickets` | Aberto (preço) / logado |
| Cancelamento | `POST /api/orders/{id}/refund-request`, `/refund-request/withdraw` | Logado (dono do pedido) |
| Ingresso | `GET /api/tickets/{id}`, `POST /api/tickets/{id}/transfer`, `/api/transfers…` | Logado |
| Promoter | `GET /api/promoter` | Logado |
| Pagamento | `POST /api/webhooks/asaas` | Token do Asaas |
| Produtor | `POST /api/organizers/`, `GET /api/organizers/mine` | Logado |
| Painel do produtor | `/api/organizers/{id}/events…`, `ticket-types…`, `lots…`, `coupons…`, `promoters…`, `members…`, `sales`, `orders`, `orders.csv`, `finance`, `checkin` | Por papel: administrador, financeiro, portaria |
| Administração | `/api/admin/organizers…`, `events…`, `orders…`, `refund-requests…`, `users`, `audit`, `health`, `jobs…` | Administrador da plataforma |
| Saúde | `GET /api/health`, `GET /api/config` | Aberto |

Erros seguem o formato `{"error": {"code": "...", "message": "..."}}`.
