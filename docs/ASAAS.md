# Asaas — o que a documentação diz (lido em 25/11/2026)

Resumo da documentação oficial (docs.asaas.com) para orientar a integração de pagamentos.
A Central de Ajuda não pôde ser lida. Tudo aqui precisa ser conferido no sandbox antes de ir para produção.

## Como a cobrança vai funcionar

1. Criar o cliente: `POST /v3/customers` (`name` e `cpfCnpj` obrigatórios). **O comprador precisa informar CPF.**
2. Criar a cobrança: `POST /v3/payments` com `customer`, `billingType` (`PIX` ou `CREDIT_CARD`), `value`, `dueDate`, `externalReference` (nosso id do pedido) e `split[]`.
3. Pix: `GET /v3/payments/{id}/pixQrCode` devolve a imagem e o copia e cola.
4. Cartão: redirecionar para a `invoiceUrl` (os dados do cartão não passam por nós). Tokenização própria depende de habilitação pelo atendimento.
5. Alternativa aos passos 2 a 4: Checkout hospedado, `POST /v3/checkouts`, com `minutesToExpire` (10 a 1440), `externalReference` e `splits[]`. É a única forma documentada de ter expiração em minutos.

O Pix criado direto pela cobrança não expira em minutos. Como nossa reserva dura 15 minutos, um pagamento pode chegar depois do pedido vencer: o sistema precisa tratar esse caso (reemitir se ainda houver estoque, ou estornar).

## Split

- Vai no array `split[]` da cobrança: `walletId` do produtor e `fixedValue` ou `percentualValue` (calculado sobre o valor líquido, depois das taxas do Asaas).
- A cobrança pertence à conta que a cria (a nossa). O que não for destinado no split fica conosco.
- Split via API vem bloqueado: habilitar no painel em Integrações > Segurança.
- Liberação "após o recebimento", com o evento `PAYMENT_SPLIT_DONE`. Não há data agendada.

## Conta do produtor

- Subconta: `POST /v3/accounts` (aceita CPF e CNPJ; exige endereço, telefone e renda/faturamento). Devolve `walletId` e `apiKey` (a chave só aparece na criação).
- **A conta-pai precisa ser PJ (CNPJ).**
- Período de avaliação em produção: até 10 subcontas, R$ 2.000 em cobranças por subconta e 60 dias, até concluir a homologação.
- O produtor conclui o cadastro (documentos) no painel do Asaas, a não ser que tenhamos o modo white label habilitado.
- Usar o `walletId` de uma conta Asaas que o produtor já tem parece possível, mas não está confirmado.

## Prazos de recebimento

| Meio | Quando o dinheiro fica disponível |
|---|---|
| Pix | Na hora (`PAYMENT_RECEIVED`) |
| Cartão de crédito | 32 dias após a confirmação, ou antes com antecipação (`POST /v3/anticipations`) |

No cartão, `PAYMENT_CONFIRMED` significa pago, mas com saldo ainda indisponível.

## Retenção até o evento

Existe a **Conta Escrow**: `POST /v3/accounts/{id}/escrow` retém o valor na subconta por `daysToExpire`, e `POST /v3/escrow/{id}/finish` libera antes. Tem mensalidade por subconta (valor não documentado) e vale só para subcontas.

## Estorno e chargeback

- Estorno: `POST /v3/payments/{id}/refund`, total ou com `value`; `splitRefunds[]` define quanto sai de cada participante. As taxas do Asaas não são devolvidas. Saldo insuficiente devolve erro 400.
- Estorno parcial está documentado só para Pix.
- **Quem é debitado no chargeback não está documentado.** Um trecho dos Termos de Uso indica que a responsabilidade é de quem emitiu a cobrança, ou seja, nossa.

## Webhooks

- Configurar no painel ou por `POST /v3/webhooks`. O `authToken` que definirmos chega no cabeçalho `asaas-access-token`.
- Liberar ingresso em `PAYMENT_CONFIRMED` **ou** `PAYMENT_RECEIVED` (Pix só manda o segundo).
- Outros eventos a tratar: `PAYMENT_REFUNDED`, `PAYMENT_CHARGEBACK_REQUESTED`, `PAYMENT_CHARGEBACK_DISPUTE`, `PAYMENT_OVERDUE`.
- A entrega pode se repetir: guardar o `id` do evento (`evt_...`) com restrição de único e responder 200 rápido.
- Depois de 15 falhas seguidas a fila pausa; os eventos ficam guardados por 14 dias.
- Não há chave de idempotência para criar cobrança: antes de recriar, consultar pelo `externalReference`.

## Sandbox

- API: `https://api-sandbox.asaas.com/v3` (produção: `https://api.asaas.com/v3`). Conta separada em sandbox.asaas.com.
- Cabeçalhos: `access_token` e `User-Agent` (obrigatório).
- Chave em Integrações > Chaves de API, mostrada uma única vez. Começa com `$aact_hmlg_`.
- Simular pagamento: `POST /v3/sandbox/payment/{id}/confirm`. Aprovar subconta: `POST /v3/accounts/{id}/approve`.
- A documentação lista números de cartão de teste (aprovado e recusado).

## Perguntas para o comercial do Asaas

1. No chargeback com split: quem é debitado, o split é revertido, e o que acontece se o produtor já sacou?
2. No cartão, o repasse do split sai na confirmação, em D+32 ou só com antecipação? Quem pode antecipar?
3. Prazo e exigências da homologação de subcontas; taxa por subconta; mensalidade do Escrow.
4. Limite de dias do Escrow (precisa ir até depois do evento) e como ele se comporta em chargeback.
5. O produtor pode usar uma conta Asaas que já tem, só com o `walletId`?
6. Existe estorno parcial no cartão?
7. Pix recebido por conta de pessoa física pode ficar retido por até 72 horas?
