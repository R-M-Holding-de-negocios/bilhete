# Ticket Foco — Plano do projeto

**Nome:** Ticket Foco (substitui o nome anterior, que já estava em uso por terceiros). Domínio pretendido: ticketfoco.com, ainda a registrar. O ticketfoco.com.br pertence a outra pessoa. Falta consultar o INPI e o Instagram.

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
