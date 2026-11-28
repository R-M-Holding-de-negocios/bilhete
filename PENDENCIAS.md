# Pendências — o que só os sócios podem responder

Cada item tem o contexto, a sugestão de resposta e o que já ficou pronto para quando a resposta chegar. Nada aqui impede o desenvolvimento: o sistema usa um valor provisório em cada caso.

As pendências de negócio P1 a P7 da Parte 2 do PLANO.md continuam abertas; as que afetam o código estão repetidas aqui.

---

## Credenciais e contas

### C1. Chave de API do Asaas (sandbox) e token do webhook
**Contexto:** a integração com o Asaas está escrita e testada contra um servidor falso, mas não foi testada no sandbox real porque não há conta/chave.
**Sugestão:** criar conta em sandbox.asaas.com, gerar a chave (começa com `$aact_hmlg_`), habilitar split via API em Integrações > Segurança e cadastrar o webhook apontando para `https://SEU-DOMINIO/api/webhooks/asaas` com um token forte.
**Onde entra:** `.env` → `ASAAS_API_KEY`, `ASAAS_BASE_URL=https://api-sandbox.asaas.com/v3`, `ASAAS_WEBHOOK_TOKEN`. Sem a chave, o sistema segue com o pagamento simulado.

### C2. Conta-pai PJ no Asaas
**Contexto:** a documentação diz que criar subcontas para os produtores exige conta-pai com CNPJ. Sem isso, o split só funciona com o `walletId` de uma conta Asaas que o produtor já tenha (não confirmado).
**Sugestão:** abrir a conta em nome da empresa (CNPJ) dos sócios. Até lá, o admin cadastra manualmente o `walletId` de cada produtor (tela de administração).

### C3. Provedor de e-mail transacional
**Contexto:** os ingressos são enviados por e-mail via SMTP genérico. No computador, os e-mails ficam no Mailpit (http://localhost:8025).
**Sugestão:** Brevo, Resend ou Amazon SES (todos têm faixa gratuita no volume inicial). Precisa de um domínio próprio para não cair no spam.
**Onde entra:** `.env` → `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM`.

### C4. Domínio e VPS
**Contexto:** README tem o passo a passo de publicação; nada foi publicado.
**Sugestão:** registrar ticketfoco.com, contratar VPS de 2 vCPU / 4 GB com Ubuntu.

---

## Decisões de negócio que afetam o código

### N1. Taxa de serviço
**Contexto:** hoje é 10% (`PLATFORM_FEE_BPS=1000`), provisório.
**Sugestão:** definir depois das propostas do Asaas e do Pagar.me. Basta trocar a variável.

### N2. Pagamento que chega depois de o pedido vencer, sem estoque
**Contexto:** o Pix do Asaas não expira em 15 minutos. Se o pagamento chega depois do vencimento e o lote esgotou, o sistema marca o pedido como "pago sem ingresso" e mostra para o admin estornar.
**Sugestão:** manter assim (estorno manual) no lançamento; automatizar o estorno quando houver volume.

### N3. Prazo para liberar a comissão do promoter
**Contexto:** provisório: 7 dias depois do fim do evento. O produtor paga o promoter por fora.
**Sugestão:** confirmar 7 dias, ou alinhar com o prazo de chargeback do cartão.

### N4. Prazo para bloquear transferência antes do evento
**Contexto:** provisório: 2 horas antes do início, ajustável por evento.
**Sugestão:** manter 2 horas como padrão.

### N5. Retenção do repasse até o evento (P1) e chargeback
**Contexto:** a Conta Escrow do Asaas faz retenção, mas tem mensalidade não documentada; quem é debitado no chargeback não está documentado. O código ainda **não** usa Escrow.
**Sugestão:** fazer as 7 perguntas da seção final de docs/ASAAS.md ao comercial do Asaas antes de decidir.

### N6. Termos de Uso e Política de Privacidade (P2)
**Contexto:** as páginas `/termos` e `/privacidade` existem com um rascunho marcado "em revisão jurídica".
**Sugestão:** passar o rascunho ao advogado junto com o contrato do produtor.

### N7. Canal de atendimento
**Contexto:** as páginas citam um e-mail de contato provisório (`contato@ticketfoco.com`).
**Sugestão:** informar o e-mail e/ou WhatsApp de atendimento; troca em `frontend/src/lib/site.ts`.

### N8. Direito de arrependimento (7 dias) em ingressos
**Contexto:** o rascunho dos Termos diz que compras pela internet podem ser canceladas em até 7 dias (CDC, art. 49), desde que antes do evento. Há discussão jurídica sobre se isso vale para ingressos e se a taxa de serviço é devolvida. O comprador já pede pelo site ("Quero cancelar esta compra") e a equipe aprova ou recusa em Admin → Cancelamentos (D28); a tela mostra quantos dias depois da compra veio o pedido e quanto falta para o evento, mas a decisão é manual.
**Sugestão:** o advogado define a regra junto com N6: prazo, se a taxa de serviço volta, e se o produtor precisa concordar. Com a regra definida, a aprovação dentro do prazo pode ficar automática.

### N9. Exclusão de conta (LGPD)
**Contexto:** a exportação de dados é automática (Meus dados → Baixar meus dados). A exclusão é pedida por e-mail ao suporte (D21), porque dados de compras precisam ser guardados pelo prazo legal.
**Sugestão:** definir com o advogado o prazo de guarda e o que é anonimizado; depois disso, a exclusão pode virar um botão que anonimiza nome, e-mail e CPF.

### N10. Regras do promoter
**Contexto:** provisório: a indicação vale 7 dias no navegador e vale a última (D16); o produtor paga a comissão por fora (D11).
**Sugestão:** confirmar. Se o Ticket Foco for pagar o promoter diretamente, isso entra no split do Asaas e precisa de cadastro do promoter na conta-pai (C2).
