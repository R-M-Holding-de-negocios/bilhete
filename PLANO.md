# Ticket Foco — Plano do projeto

**Nome:** Ticket Foco (substitui o nome anterior, que já estava em uso por terceiros). Domínio pretendido: ticketfoco.com, ainda a registrar. O ticketfoco.com.br pertence a outra pessoa. Falta consultar o INPI e o Instagram.

Este arquivo tem duas partes:

- **Parte 1 — Execução:** objetivo, estado atual, etapas de construção, critério de pronto e decisões tomadas durante o trabalho. É atualizada a cada etapa.
- **Parte 2 — Plano do produto:** o plano original (escopo, arquitetura, modelo de dados, fluxos, riscos). Continua valendo como referência.

Perguntas que só os sócios podem responder ficam em [PENDENCIAS.md](PENDENCIAS.md).

---

# Parte 1 — Execução

Atualizado em 27/11/2026. Trabalho feito na branch `claude/bilhete` (a `main` não é alterada).

## 1.1 Objetivo

Colocar no ar uma plataforma web de venda e gestão de ingressos para produtores de Feira de Santana e região: o produtor cadastra o evento e os lotes, o comprador paga com Pix ou cartão, recebe o ingresso com QR Code, a portaria valida a entrada pelo celular, promoters vendem por link com comissão calculada e o ingresso pode ser transferido com segurança.

O objetivo desta rodada é deixar **todo o software do MVP pronto e testado no ambiente local**, de forma que o que faltar para o lançamento seja apenas o que depende dos sócios: credenciais do Asaas, decisões comerciais, textos jurídicos revisados, domínio e VPS.

## 1.2 Estado encontrado (27/11/2026)

| Parte | Situação |
|---|---|
| Fase 0 — Fundação | Pronta: Docker, Postgres com migrações, login com sessão, CI, scripts de deploy e backup |
| Fase 1 — Catálogo | Pronta: cadastro e aprovação de produtor, eventos, tipos, lotes, upload de capa, vitrine, admin básico |
| Fase 2 — Compra | Metade: pedido, reserva atômica de estoque, vencimento em 15 min, cupons, gratuito e "Simular pagamento". **Falta o pagamento real (Asaas) e os webhooks** |
| Fase 3 — Ingresso | Ingressos são emitidos no banco. **Falta QR Code, e-mail e leitor da portaria** |
| Fase 4 — Painel do produtor | Só cupons. **Falta vendas, financeiro e equipe com papéis** |
| Fase 5 — Promoters e transferência | **Não começada** |
| Fase 6 — Admin e blindagem | Admin só aprova produtores e suspende eventos. **Falta pedidos, usuários, auditoria, textos legais, cabeçalhos de segurança, prévia de link** |

Testes encontrados: `go vet` e `go test` passando, build do frontend passando, `scripts/teste-compra.mjs` passando (todos os 40+ itens).

O trabalho da Fase 2 estava sem commit na `main`; foi guardado como primeiro commit da branch `claude/bilhete`.

## 1.3 Etapas de construção

Cada etapa termina com `go vet`, `go test`, build do frontend e os testes de ponta a ponta passando, e um commit.

| # | Etapa | Entrega |
|---|---|---|
| E1 | Pagamento | Camada `payments` com interface única; cliente Asaas (cliente, cobrança com split, QR do Pix, consulta por referência); gateway "simulado" para desenvolvimento; CPF do comprador no checkout; webhook com token, gravação idempotente e processamento; pagamento que chega com pedido vencido; estorno e chargeback cancelam ingressos; conciliação periódica; `walletId` do produtor cadastrado pelo admin |
| E2 | Ingresso | QR Code na tela do pedido e em "Meus ingressos"; fila de e-mails no Postgres com envio por SMTP (Mailpit no ambiente local); e-mail de ingresso; leitor da portaria no navegador (câmera + digitação do código) com validação atômica |
| E3 | Painel do produtor | Papéis administrador / financeiro / portaria aplicados nas rotas; equipe (adicionar por e-mail, trocar papel, remover); painel de vendas por evento (por lote, receita, taxa, check-ins); lista de pedidos do evento; resumo financeiro |
| E4 | Promoters e transferência | Promoters por evento com código e comissão; link `?p=codigo` grava o promoter no pedido; comissão pendente → liberada / cancelada; painel do promoter; transferência por e-mail com aceite, troca do código do QR e bloqueio perto do evento |
| E5 | Admin e blindagem | Admin: pedidos, usuários, registro de auditoria, `walletId`; páginas de Termos e Privacidade (rascunho marcado para revisão do advogado); exportação dos dados do titular (LGPD); cabeçalhos de segurança no Caddy; prévia de link do evento (título, descrição e imagem para WhatsApp/Instagram); teste de carga da reserva |
| E6 | Fechamento | README e PLANO atualizados, checklist de lançamento, PENDENCIAS revisado |

## 1.4 Critério de pronto

A rodada está pronta quando, no ambiente local (`docker compose up -d` + `npm run dev`):

1. Um produtor aprovado publica um evento; um comprador compra com o gateway simulado; o ingresso aparece com QR Code na conta e chega por e-mail (visível no Mailpit).
2. A portaria lê o QR: a primeira leitura entra, a segunda é recusada com o horário da primeira.
3. Uma venda pelo link do promoter aparece no painel dele com a comissão.
4. Um ingresso transferido muda de dono e o QR antigo deixa de funcionar.
5. O produtor vê vendas por lote, pedidos e resumo financeiro; um membro com papel "portaria" só consegue validar ingressos.
6. O admin vê pedidos, usuários e auditoria e cadastra o `walletId` do produtor.
7. O webhook do Asaas é aceito só com o token certo, o mesmo aviso duas vezes não gera ingresso duplicado, e estorno cancela os ingressos (coberto por teste automatizado).
8. `go vet`, `go test`, `npm run build` e os scripts de ponta a ponta passam.

Fica **fora** do critério (depende dos sócios, ver PENDENCIAS.md): teste real no sandbox do Asaas, split em produção, criação automática de subcontas, textos jurídicos finais, taxa definitiva, domínio e VPS.

## 1.5 Decisões tomadas durante a execução

Registradas aqui para os sócios revisarem. Todas são fáceis de trocar depois.

| # | Decisão | Motivo |
|---|---|---|
| D1 | Manter o nome Ticket Foco e o produto como estava no código | Já era a decisão registrada |
| D2 | Cobrança no Asaas pela API de cobranças (`/v3/payments`) com Pix direto na nossa tela e cartão pela `invoiceUrl` do Asaas | É o caminho mais documentado; nenhum dado de cartão passa por nós. Checkout hospedado fica como alternativa |
| D3 | Sem chave do Asaas configurada, o sistema usa o gateway **simulado** (botão "Simular pagamento"), e em produção recusa subir sem chave | Permite desenvolver e testar tudo sem credencial |
| D4 | Pagamento que chega depois do pedido vencer: se ainda houver estoque, o pedido é reativado e os ingressos emitidos; se não houver, o pedido fica marcado "pago sem estoque" para estorno manual pelo admin | Evita estorno automático de dinheiro sem decisão humana |
| D5 | O CPF do comprador é pedido só na hora de pagar e guardado na conta | Exigência do Asaas; não é pedido em ingresso gratuito |
| D6 | `walletId` do produtor é cadastrado manualmente pelo admin; criação automática de subconta fica para depois | Criar subconta exige conta-pai PJ e homologação (PENDENCIAS) |
| D7 | Produtor sem `walletId` não pode vender ingresso pago quando o Asaas estiver ligado (gratuito continua liberado) | Sem split, o dinheiro do produtor ficaria todo na nossa conta |
| D8 | Liberar ingresso em `PAYMENT_CONFIRMED` ou `PAYMENT_RECEIVED`; `PAYMENT_REFUNDED` e `PAYMENT_CHARGEBACK_REQUESTED` cancelam os ingressos e a comissão | Segue docs/ASAAS.md |
| D9 | E-mail por SMTP genérico (qualquer provedor), com fila no Postgres e novas tentativas; local usa Mailpit | Não prende a um provedor; o provedor é escolha dos sócios |
| D10 | Leitor da portaria usa a câmera do celular com a biblioteca `jsQR` (funciona no iPhone e no Android) e aceita digitar o código | `BarcodeDetector` não existe no Safari |
| D11 | Comissão do promoter em porcentagem sobre o valor dos ingressos depois do desconto, sem a taxa; nasce "pendente" no pagamento e vira "liberada" 7 dias depois do fim do evento; o produtor paga o promoter por fora | Premissa do plano (7.4); o prazo de 7 dias é provisório |
| D12 | Transferência bloqueada depois do check-in e a partir de 2 horas antes do início do evento (o produtor pode mudar por evento) | Premissa do plano (7.3); 2 h é provisório |
| D13 | Papéis: administrador (tudo), financeiro (vendas, pedidos, financeiro, só leitura de eventos), portaria (só validar ingressos e ver contagem de entradas) | Premissa P4 |
| D14 | Textos de Termos e Privacidade são rascunhos marcados "em revisão jurídica" | Dependem de advogado (P2) |
| D15 | A tarifa do Asaas sai da parte da plataforma: o produtor recebe no split o valor fixo combinado, e a taxa de serviço cobre a tarifa | O produtor vê um número previsível; a margem real depende da proposta do Asaas (N1) |
| D16 | O promoter é identificado pelo e-mail: quem entra com o e-mail cadastrado pelo produtor vê o painel. O link `?p=codigo` fica guardado no navegador por 7 dias para aquele evento; vale a última indicação | Não exige cadastro separado de promoter; 7 dias é prazo comum de atribuição |
| D17 | A comissão fica com a porcentagem do momento da venda; mudar a porcentagem vale só para vendas novas; link desativado deixa de atribuir vendas | Evita alterar retroativamente o que o promoter já viu |
| D18 | Transferência pode ser oferecida a um e-mail que ainda não tem conta; a pessoa cria a conta com aquele e-mail e aceita. No aceite o QR muda | Simplifica para quem recebe; o QR novo impede que o print antigo entre |
| D19 | Estorno é feito pelo admin, com motivo obrigatório registrado na auditoria; não há cancelamento pelo próprio comprador nesta versão | Dinheiro só volta com decisão humana (mesmo raciocínio de D4) |
| D20 | "Esqueci a senha": link de uso único válido por 1 hora, no máximo 3 pedidos por hora por conta, resposta igual exista ou não a conta; trocar a senha encerra as outras sessões | Padrão de mercado; não revela quem tem conta |
| D21 | Exclusão de conta é feita pelo suporte (e-mail), não por botão; a exportação de dados (LGPD) é automática | Dados de compra precisam ser mantidos por lei; a exclusão exige análise caso a caso |
| D22 | O Caddy apaga os cabeçalhos de IP enviados pelo visitante e grava o IP real da conexão | A API limita tentativas por IP; sem isso, o limite podia ser burlado falsificando o cabeçalho |
| D23 | Prévia de link: o Caddy reconhece os robôs de prévia (WhatsApp, Facebook/Instagram, X, Telegram...) pelo navegador informado e entrega uma página com título, data, local e capa | O site é uma SPA; robôs de prévia não executam JavaScript |
| D24 | Áreas de produtor, portaria e administração são baixadas só quando abertas | O leitor de QR é pesado; quem só compra baixa ~90 KB (gzip) |
| D25 | Portaria sem internet: a lista guarda só o resumo SHA-256 (24 caracteres) de cada código e o nome curto do titular; vale a primeira entrada; entrada feita sem internet com o ingresso já usado ou cancelado é registrada e mostrada como aviso, não desfeita | Ninguém consegue montar QR a partir da lista roubada; duplicidade entre portarias offline é inevitável sem rede, então o certo é tornar visível |
| D26 | Área do cliente: evento "passado" é o que terminou (fim informado, ou 6 horas depois do início); pedidos nunca pagos (prazo encerrado ou cancelados) ficam escondidos atrás de um filtro; o comprovante mostra o produtor e, só quando é empresa, razão social e CNPJ — CPF de produtor pessoa física não aparece; o comprovante diz que não é nota fiscal | Mesma regra de fim de evento já usada na comissão; pedidos abandonados no Pix poluíam a lista; CPF é dado pessoal do produtor e o comprador não precisa dele |
| D27 | Conta trocada em outra aba: o site manda em cada chamada a conta que a aba acha que está conectada (cabeçalho X-Account); se a sessão do navegador for de outra conta, o servidor recusa (409 session_changed) e a aba recarrega com um aviso. As abas também se atualizam sozinhas quando outra aba entra ou sai | O cookie de sessão é um só por navegador; uma aba antiga mostrava o nome da conta anterior enquanto comprava na conta nova (achado em teste manual) |
| D28 | Pedido de cancelamento pelo site: vale para a compra inteira; só para compra paga, antes do evento, sem ingresso usado, transferido ou em transferência; enquanto está em análise o ingresso não pode ser transferido; a equipe aprova (mesmo estorno manual) ou recusa com resposta obrigatória, e o comprador recebe e-mail; depois de recusado pode pedir de novo | A regra de direito (N8) é jurídica: até ela existir, a decisão fica com uma pessoa, com os dados na tela. Estornar compra com ingresso de outra pessoa cancelaria o ingresso dela sem aviso |
| D29 | Cancelamento de evento pelo produtor (admin do produtor): só evento publicado; cancela Pix não pagos e transferências abertas; estorna cada compra paga numa tarefa própria (com retentativa) e devolve o valor inteiro, com a taxa; pagamento que chegar depois para evento cancelado não emite ingresso e é estornado sozinho; não tem volta | Os Termos dizem que a taxa volta quando o evento é cancelado; estorno em tarefa não trava a tela em evento grande e sobrevive a falha do gateway; o caso do Pix pago depois era um furo real (ingresso emitido para evento cancelado) |
| D30 | Ingresso cancelado (estorno ou evento cancelado) passa a aparecer em Minha conta, na aba Passados, como "Reembolsado" / "Evento cancelado" | Antes sumia e o comprador não tinha registro |
| D31 | Alertas de operação pela própria API (a cada 5 min, e-mail para ALERT_EMAIL ou administradores, sem repetir por 12 h) mais monitor externo de /api/health para queda total; a equipe recebe e-mail a cada pedido de cancelamento | Sem custo e sem serviço novo; o que só o sistema vê fica nele, o que precisa de fora (servidor caído) fica num monitor gratuito |

## 1.6 Registro de travas

Nenhuma etapa travou. Limitações conhecidas:

- O Asaas só foi testado contra um servidor falso (`payments/asaas_test.go`); falta a chave do sandbox (PENDENCIAS C1).
- A configuração de produção do Caddy (cabeçalhos, IP real, prévia de link) foi validada com `caddy validate`, mas não rodou num servidor real, porque não há domínio nem VPS (C4).
- O leitor de QR pela câmera foi testado pelo código e pelos testes da API; o teste com celular de verdade fica para o ensaio do item 1.8.

## 1.7 Andamento

| Etapa | Situação |
|---|---|
| E1 | Pronta (commit 43a8c5f) — `scripts/e2e/pagamento.mjs` |
| E2 | Pronta (16ebb1d) — `scripts/e2e/ingresso.mjs` |
| E3 | Pronta (7e36170) — `scripts/e2e/painel.mjs` |
| E4 | Pronta (1edc6e1) — `scripts/e2e/promoter-transferencia.mjs` |
| E5 | Pronta (8860af6) — `scripts/e2e/conta-admin.mjs`, `scripts/e2e/carga.mjs` |
| E6 | Pronta — README, este plano e PENDENCIAS atualizados |
| Extra | Portaria sem internet (3921c84) — `scripts/e2e/portaria-offline.mjs`; área do cliente com próximos/passados, histórico e comprovante — `scripts/e2e/conta-historico.mjs` |

Critério de pronto (1.4): itens 1 a 8 cobertos pelos testes de ponta a ponta. Teste de carga local: 150 compras simultâneas por 40 ingressos venderam exatamente 40, sem erro; a página do evento respondeu a ~2.300 acessos por segundo (p95 de 21 ms).

## 1.8 Checklist de lançamento

Na ordem. Os itens marcados (S) dependem dos sócios.

1. (S) Conta Asaas: sandbox (C1), depois conta PJ (C2) e respostas comerciais (N5).
2. Rodar `scripts/e2e/pagamento.mjs` contra o sandbox (`ASAAS_API_KEY` de sandbox no `.env`) e pagar um Pix e um cartão de teste pela tela.
3. (S) Domínio (C4) e provedor de e-mail com SPF/DKIM configurados (C3).
4. (S) Taxa definitiva (N1), prazos (N3, N4), canal de atendimento (N7).
5. (S) Termos e Privacidade revisados por advogado (N6, N8); trocar `DRAFT` para `false` em `frontend/src/pages/Legal.tsx`.
6. Subir na VPS (README, "Publicar na VPS"); conferir `https://dominio/api/health` e os cabeçalhos (`curl -I`).
7. Cadastrar o webhook no Asaas apontando para `https://dominio/api/webhooks/asaas` com o token do `.env`.
8. Criar a conta de administrador (`make-admin`), aprovar o primeiro produtor e cadastrar o `walletId` dele.
9. Agendar o backup (`scripts/backup.sh`) e testar uma restauração.
10. Ensaio geral com um evento real pequeno: compra com Pix de verdade, e-mail recebido, transferência, entrada pela câmera de um Android e de um iPhone, portaria em modo avião (validar, voltar a rede e conferir o envio), estorno pelo admin.
11. Colar o link de um evento no WhatsApp e conferir a prévia.
12. Definir `ALERT_EMAIL` no `.env` e cadastrar `https://dominio/api/health` num monitor externo gratuito (README, "Monitoramento"). Testar: Administração → Operação → "Conferir e alertar agora".
13. Ver a primeira execução verde dos testes no GitHub (aba Actions).

---

# Parte 2 — Plano do produto


Versão 1 · 25/11/2026 · Base: questionário de validação entre sócios

Este é o plano de trabalho para construir o Ticket Foco do zero. Ele tem três tipos de conteúdo: o que os sócios já decidiram, o que eu assumi para poder planejar (marcado como **Premissa**) e o que ainda precisa ser decidido.

---

## 1. O produto em uma frase

Plataforma web de venda e gestão de ingressos para produtores de Feira de Santana e região, com repasse rápido via split, promoters com link e comissão automática, e transferência de ingresso segura entre pessoas.

**Onde nos diferenciamos do Sympla:** atendimento local e próximo do produtor, promoters como parte central do produto (não um extra) e transferência/revenda segura de ingressos.

## 2. Decisões já tomadas

| Tema | Decisão |
|---|---|
| Mercado | Feira de Santana e cidades próximas; sem expansão nacional no lançamento |
| Eventos | Só eventos privados na primeira etapa; públicos depois |
| Produtor | CPF ou CNPJ, sempre com aprovação manual |
| Canal | Web responsiva no lançamento; aplicativo depois |
| Ingresso | Digital, QR Code individual, uso único validado na entrada |
| Venda | Lotes com preço e quantidade, período de vendas, cupons, ingressos gratuitos |
| Página do evento | Uma por evento, modelo padrão (sem editor avançado) |
| Pagamento | Pix e cartão; Asaas primeiro, Pagar.me como alternativa; split automático |
| Taxa | Variável sobre ingresso; produtor escolhe quem paga; percentual definido após propostas dos gateways |
| Repasse | D0 desejável; D+1 ou D+2 aceito; só anunciar prazo com confirmação formal do gateway |
| Promoters | Link individual, painel, vendas e comissão calculadas automaticamente |
| Painéis | Produtor (eventos, vendas, financeiro, equipe) e admin da plataforma |
| Tecnologia | Go, PostgreSQL, React, VPS Ubuntu + Docker, backup automático |
| Equipe | Desenvolvimento por um sócio com apoio do Claude; projeto do zero; sem data fixa |

## 3. Decisões pendentes

Enquanto não houver resposta, o plano segue a premissa indicada.

| # | Pendência | Premissa adotada no plano | O que muda se for diferente |
|---|---|---|---|
| P1 | Chargebacks e cancelamentos: quem arca e como nos protegemos | Contrato atribui tudo ao produtor **e** o sistema permite reter parte do repasse até o evento acontecer | Sem retenção, o módulo financeiro fica mais simples, mas o risco de caixa é nosso |
| P2 | Termos de Uso e Política de Privacidade | Teremos os dois; os Termos dizem que reembolso é com o produtor | Sem eles não há como cumprir a LGPD nem sustentar o veto de responsabilidade |
| P3 | Transferência × revenda | Lançamento com transferência simples e gratuita; revenda paga dentro da plataforma fica para a fase seguinte, depois de consulta jurídica | Revenda no lançamento adiciona um segundo fluxo de pagamento e de split |
| P4 | Permissões por funcionário | Três papéis fixos: administrador, financeiro, portaria | Permissões livres por pessoa aumentam o trabalho do painel |
| P5 | Sentido de "evento privado" | Eventos de produtores particulares, com página aberta ao público | Se forem eventos fechados, a página precisa de acesso por link/convite |
| P6 | Orçamento | Infraestrutura cabe em R$ 1.000; advogado é custo à parte | — |
| P7 | Divisão de papéis entre os sócios | A definir (desenvolvimento, comercial, financeiro, atendimento) | — |

**Sobre P1 e P3, o ponto de atenção:** pelo Código de Defesa do Consumidor, quem vende o ingresso costuma responder junto com o produtor perante o comprador, e revenda acima do preço original tem risco legal. As duas questões precisam passar por um advogado antes do lançamento.

## 4. Escopo

### Entra no lançamento (MVP)

**Comprador**
- Página inicial com apresentação e lista de eventos
- Página do evento com lotes e compra
- Checkout com Pix e cartão, sem instalar nada
- Conta do comprador com "Meus ingressos"
- Ingresso por e-mail e na conta, com QR Code
- Transferência de ingresso para outra pessoa

**Produtor**
- Cadastro com envio de dados para aprovação
- Criar e editar evento, lotes, período de vendas, cupons
- Acompanhar vendas, estoque e financeiro
- Cadastrar equipe (três papéis)
- Cadastrar promoters e definir comissão
- Leitor de QR Code pelo navegador do celular para a portaria

**Promoter**
- Link individual por evento
- Painel com vendas e comissão

**Plataforma (admin)**
- Aprovar, suspender e reativar produtores e eventos
- Ver pedidos, pagamentos e usuários
- Registro de auditoria

### Fica para depois

- Revenda paga de ingressos dentro da plataforma
- Aplicativo (comprador e portaria com leitura offline)
- Eventos públicos
- Parcelamento (após análise das tarifas)
- Editor avançado de página
- Lugares marcados / mapa de assentos
- Novas fontes de receita

## 5. Arquitetura

Um único sistema, simples de operar por uma pessoa em uma VPS.

```
Navegador (React)
      │ HTTPS
   Caddy (TLS automático)
      │
   API em Go ──── PostgreSQL
      │   │
      │   └── Worker (mesmo binário): e-mails, expiração de reservas, conciliação
      │
      ├── Gateway (Asaas): cobrança, split, webhooks
      ├── E-mail transacional
      └── Armazenamento de imagens (compatível com S3)
```

| Camada | Escolha | Motivo |
|---|---|---|
| Backend | Go, monólito modular (`chi`, `pgx`, `sqlc`) | Um binário, fácil de implantar; SQL explícito, bom para dinheiro e estoque |
| Banco | PostgreSQL com migrações versionadas (`goose`) | Transações fortes para estoque e pagamentos |
| Fila | Tabela de jobs no próprio Postgres | Evita Redis e mais um serviço para manter |
| Frontend | React + TypeScript + Vite + Tailwind | Um só app com áreas: público, comprador, produtor, promoter, admin |
| Compartilhamento | Go injeta título, descrição e imagem do evento no HTML | Link do evento aparece com prévia no WhatsApp e Instagram |
| Infra | Docker Compose, Caddy, backup diário do banco para fora da VPS | Barato e recuperável |
| Gateway | Camada própria `payments` com interface única | Trocar Asaas por Pagar.me sem reescrever o resto |

**Regras de engenharia que valem desde o primeiro dia**
- Dinheiro sempre em centavos (inteiro), nunca decimal flutuante.
- Todo webhook é gravado, verificado e processado de forma idempotente (o mesmo aviso duas vezes não gera dois ingressos).
- Estoque só muda dentro de transação no banco.
- Nenhum dado de cartão passa pelos nossos servidores: o cartão é tokenizado pelo gateway.
- Toda ação sensível gera registro de auditoria.

## 6. Modelo de dados (principal)

| Entidade | O que guarda |
|---|---|
| `users` | Pessoa com login (comprador, membro de equipe, promoter, admin) |
| `organizers` | Produtor: CPF/CNPJ, dados, status de aprovação, conta no gateway |
| `organizer_members` | Vínculo usuário–produtor com papel |
| `events` | Evento: nome, endereço, datas, imagem, descrição, status, quem paga a taxa |
| `ticket_types` | Tipo de ingresso (pista, VIP, meia…) |
| `lots` | Lote: preço, quantidade, vendidos, início e fim das vendas |
| `coupons` | Cupom: código, desconto, limite de uso, validade |
| `orders` | Pedido: comprador, valores, taxa, status, validade da reserva, promoter |
| `order_items` | Itens do pedido por lote |
| `payments` | Cobrança no gateway: método, status, identificador externo |
| `tickets` | Ingresso: código secreto do QR, titular, status |
| `ticket_transfers` | Histórico de transferências |
| `checkins` | Entrada: ingresso, quem validou, quando |
| `promoters` | Promoter de um evento: código do link, regra de comissão |
| `commissions` | Comissão por pedido: valor, status |
| `ledger_entries` | Lançamentos financeiros: venda, taxa, repasse, estorno |
| `webhook_events` | Avisos recebidos do gateway |
| `audit_logs` | Quem fez o quê e quando |
| `jobs` | Tarefas em segundo plano |

## 7. Fluxos críticos

### 7.1 Compra
1. Comprador escolhe ingressos. O sistema reserva o estoque com um único `UPDATE` que só passa se houver quantidade, e cria o pedido com validade (Pix: 15 min).
2. O sistema cria a cobrança no gateway já com o split (produtor × Ticket Foco).
3. O gateway avisa por webhook que o pagamento foi confirmado.
4. O sistema marca o pedido como pago, emite os ingressos, registra a comissão do promoter e envia o e-mail.
5. Se a reserva vencer sem pagamento, o estoque volta para o lote.
6. Uma conciliação periódica consulta o gateway para pegar webhooks perdidos.

Ingresso gratuito segue o mesmo caminho, pulando os passos 2 e 3.

### 7.2 Entrada no evento
- Cada ingresso tem um código aleatório longo, impossível de adivinhar. O QR contém só esse código.
- A portaria abre o leitor no navegador do celular, com login de papel "portaria".
- A validação é um `UPDATE` atômico: só o primeiro leitor consegue marcar como usado. O segundo recebe "já utilizado às HH:MM".
- Depende de internet no local. Leitura offline vem com o aplicativo.

### 7.3 Transferência
- O titular informa o e-mail de quem vai receber; a pessoa aceita com a própria conta.
- No aceite, o código antigo é invalidado e um novo é gerado. O print do QR antigo deixa de funcionar — é isso que torna a transferência segura.
- Bloqueada depois do check-in e, por premissa, a partir de um horário próximo ao evento definido pelo produtor.

### 7.4 Promoters
- Link `…/e/evento?p=codigo` grava o promoter no pedido.
- Comissão nasce "pendente" na venda confirmada e vira "liberada" depois do prazo de estorno; estorno cancela a comissão.
- **Premissa:** no lançamento o sistema calcula e o produtor paga o promoter por fora. Pagar o promoter direto no split depende do que o gateway permitir.

### 7.5 Dinheiro
- Cada produtor aprovado ganha uma conta vinculada no gateway; o split manda a parte dele para lá.
- O prazo real (D0, D+1, D+2), a possibilidade de reter valores e quem é debitado em um chargeback **dependem do gateway** e precisam ser confirmados na documentação e na proposta comercial antes de codificar esta parte.
- O `ledger_entries` é a nossa fonte da verdade para o painel financeiro, conferida contra o gateway.

## 8. Segurança e LGPD

- Senhas com hash forte (argon2id), sessão por cookie seguro, limite de tentativas de login.
- Controle de acesso por papel em toda rota do backend.
- Assinatura/token dos webhooks sempre verificada.
- Coleta mínima de dados; página de privacidade; canal para o titular pedir seus dados ou exclusão.
- Backup diário criptografado fora da VPS, com teste de restauração.
- Termos de Uso, Política de Privacidade e contrato do produtor revisados por advogado.

## 9. Fases de execução

Sem data fixa; cada fase termina com algo funcionando e testável.

| Fase | Entrega | Pronto quando |
|---|---|---|
| 0. Fundação | Repositório, Docker, banco, login, estrutura do frontend, deploy automático na VPS | Um usuário se cadastra e entra em produção |
| 1. Catálogo | Cadastro de produtor, aprovação pelo admin, eventos, tipos e lotes, página inicial e do evento | Um produtor aprovado publica um evento visível |
| 2. Compra | Pedido, reserva de estoque, Pix e cartão no ambiente de testes do Asaas, webhooks | Compra de teste vira pedido pago, sem vender além do estoque |
| 3. Ingresso | Emissão, QR, e-mail, "Meus ingressos", leitor da portaria | Ingresso entra uma vez e é recusado na segunda |
| 4. Painel do produtor | Vendas, financeiro, cupons, gratuitos, equipe com papéis | Produtor opera um evento sem nossa ajuda |
| 5. Promoters e transferência | Links, painel do promoter, comissões, transferência | Venda por link aparece no painel; ingresso transferido invalida o antigo |
| 6. Admin e blindagem | Painel admin completo, auditoria, backups, textos legais, testes de carga e de segurança | Checklist de lançamento fechado |
| 7. Piloto | Split em produção, um evento real pequeno com produtor parceiro | Evento realizado e repasse conferido |
| Depois | Revenda paga, aplicativo, eventos públicos, parcelamento | — |

### Em paralelo ao desenvolvimento (não é código)
- Abrir conta e pedir proposta comercial ao Asaas e ao Pagar.me (taxas, prazo de repasse, split, retenção, chargeback).
- Advogado: contrato do produtor, Termos, Privacidade, consulta sobre revenda.
- Definir a taxa do Ticket Foco depois das propostas.
- Registrar domínio e definir nome/marca.
- Conversar com 3 a 5 produtores locais para validar taxa e funcionalidades e achar o parceiro do piloto.

## 10. Riscos

| Risco | Efeito | Como reduzir |
|---|---|---|
| Evento cancelado depois do repasse | Compradores cobram a plataforma | Retenção parcial, contrato, aprovação manual criteriosa |
| Chargeback em cartão | Débito pode cair na nossa conta | Confirmar regra do gateway, contrato, antifraude do gateway |
| Gateway não entrega split/prazo esperado | Proposta de valor enfraquece | Camada `payments` trocável; Pagar.me como plano B |
| Internet ruim na portaria | Fila na entrada | Leitor leve, teste no local antes; modo offline no aplicativo |
| Pico de acessos na abertura de vendas | Venda duplicada ou site fora | Reserva atômica no banco, teste de carga na fase 6 |
| Um só desenvolvedor | Ritmo e continuidade | Código simples, documentação, deploy automatizado |
| Revenda mal desenhada | Risco legal e de imagem | Só após consulta jurídica; teto de preço |

## 11. Custos estimados de operação

Valores aproximados, a confirmar na contratação.

| Item | Estimativa |
|---|---|
| VPS (2 vCPU, 4 GB) | R$ 40–80/mês |
| Domínio .com.br | cerca de R$ 40/ano |
| E-mail transacional | Gratuito no volume inicial |
| Armazenamento de imagens e backup | Poucos reais por mês |
| Gateway | Por transação, descontado da venda |
| Advogado | Fora dos R$ 1.000; orçar à parte |

## 12. Próximos passos

1. Sócios respondem as pendências P1 a P7.
2. Pedir as propostas dos gateways.
3. Começar a Fase 0 (não depende das pendências).
4. Antes da Fase 2, escrever a especificação detalhada de pagamentos com base na documentação do Asaas.
