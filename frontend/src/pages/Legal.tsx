import type { ReactNode } from "react";
import { Link } from "react-router";
import { site } from "../lib/site";

// RASCUNHOS. Textos provisórios, escritos para o lançamento em teste. Precisam de revisão jurídica
// antes de abrir as vendas ao público (PENDENCIAS.md, N6). O aviso no topo sai quando revisados.
const DRAFT = true;
const UPDATED = "27 de novembro de 2026";

function LegalPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="page max-w-3xl">
      {DRAFT ? (
        <p role="note" className="mb-6 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Versão preliminar, em revisão jurídica. O texto pode mudar antes do lançamento.
        </p>
      ) : null}
      <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
      <p className="mt-1 text-sm text-zinc-500">Atualizado em {UPDATED}</p>
      <div className="legal mt-6 space-y-4 text-[15px] leading-relaxed text-zinc-800 [&_h2]:mt-8 [&_h2]:text-lg [&_h2]:font-semibold [&_li]:ml-5 [&_li]:list-disc">
        {children}
      </div>
    </div>
  );
}

const Contact = () => (
  <a href={`mailto:${site.contactEmail}`} className="font-medium text-brand-600 hover:underline">
    {site.contactEmail}
  </a>
);

export function Terms() {
  return (
    <LegalPage title="Termos de Uso">
      <p>
        O Ticket Foco é uma plataforma que conecta produtores de eventos e pessoas que compram ingressos. Ao criar uma
        conta ou comprar um ingresso, você concorda com estes termos.
      </p>

      <h2>1. O papel do Ticket Foco</h2>
      <p>
        Quem organiza e realiza cada evento é o produtor indicado na página do evento. O Ticket Foco vende os ingressos
        em nome do produtor, recebe o pagamento e repassa a parte dele. Data, local, atrações, regras de entrada e
        classificação etária são de responsabilidade do produtor.
      </p>

      <h2>2. Conta</h2>
      <ul>
        <li>Você deve informar dados verdadeiros e manter sua senha em segredo.</li>
        <li>Os ingressos ficam ligados à sua conta e ao seu e-mail.</li>
        <li>Podemos suspender contas usadas para fraude, revenda abusiva ou que violem estes termos.</li>
      </ul>

      <h2>3. Compra e pagamento</h2>
      <ul>
        <li>
          Os ingressos ficam reservados por 15 minutos enquanto você paga. Depois disso, a reserva é liberada para outras
          pessoas.
        </li>
        <li>
          A taxa de serviço, quando cobrada do comprador, aparece antes da confirmação e não é reembolsável, salvo
          cancelamento do evento ou quando a lei exigir.
        </li>
        <li>O pagamento é processado por um parceiro de pagamentos. O Ticket Foco não guarda dados de cartão.</li>
      </ul>

      <h2>4. Ingressos</h2>
      <ul>
        <li>Cada QR Code vale para uma única entrada. Não compartilhe imagens do seu ingresso.</li>
        <li>
          Você pode transferir um ingresso para outra pessoa pelo site até o prazo definido pelo produtor. Na
          transferência, o QR Code antigo deixa de valer.
        </li>
        <li>Ingressos comprados fora do Ticket Foco não têm garantia de autenticidade.</li>
      </ul>

      <h2>5. Cancelamento e reembolso</h2>
      <ul>
        <li>
          Compras feitas pela internet podem ser canceladas em até 7 dias após a compra (Código de Defesa do Consumidor,
          art. 49), desde que antes do início do evento.
        </li>
        <li>
          Se o evento for cancelado, o valor pago é devolvido. Se for adiado, o ingresso vale para a nova data, ou você
          pode pedir o reembolso.
        </li>
        <li>
          Para pedir cancelamento, abra o pedido em Minha conta e use "Quero cancelar esta compra". O pedido é analisado
          pela equipe e a resposta chega por e-mail. Se preferir, escreva para <Contact /> com o número do pedido.
        </li>
      </ul>

      <h2>6. Produtores</h2>
      <p>
        Produtores passam por uma análise antes de vender. Eles se comprometem a realizar o evento como anunciado, a
        atender os compradores e a cumprir a lei. O repasse das vendas segue as condições combinadas no cadastro.
      </p>

      <h2>7. Contato</h2>
      <p>
        Dúvidas e reclamações: <Contact />. Sobre o uso dos seus dados, veja a{" "}
        <Link to="/privacidade" className="font-medium text-brand-600 hover:underline">
          Política de Privacidade
        </Link>
        .
      </p>
    </LegalPage>
  );
}

export function Privacy() {
  return (
    <LegalPage title="Política de Privacidade">
      <p>
        Esta política explica quais dados pessoais o Ticket Foco usa, para quê e quais são seus direitos, conforme a Lei
        Geral de Proteção de Dados (Lei 13.709/2018).
      </p>

      <h2>1. Dados que usamos</h2>
      <ul>
        <li>Cadastro: nome, e-mail e senha (guardada de forma cifrada, que nem nós conseguimos ler).</li>
        <li>Compra: CPF (exigido pelo parceiro de pagamentos), itens comprados, valores e situação do pagamento.</li>
        <li>Ingressos: titular, transferências e registro de entrada no evento.</li>
        <li>Segurança: endereço IP, navegador e registro das ações feitas na conta.</li>
        <li>Produtores: dados da pessoa ou empresa, documento e telefone, para análise e repasse.</li>
      </ul>

      <h2>2. Para que usamos</h2>
      <ul>
        <li>Vender e entregar ingressos, processar pagamentos e reembolsos (execução de contrato).</li>
        <li>Prevenir fraudes e proteger sua conta (legítimo interesse).</li>
        <li>Cumprir obrigações legais e fiscais.</li>
      </ul>
      <p>Não vendemos seus dados e não enviamos propaganda sem o seu consentimento.</p>

      <h2>3. Com quem compartilhamos</h2>
      <ul>
        <li>
          O produtor do evento recebe nome e e-mail de quem comprou, para organizar a entrada e falar com o público sobre
          o evento.
        </li>
        <li>O parceiro de pagamentos recebe nome, e-mail, CPF e valor da compra.</li>
        <li>O promoter que indicou a compra vê apenas o primeiro nome do comprador.</li>
        <li>Prestadores de serviço (hospedagem e envio de e-mails), sob contrato e só para esses fins.</li>
        <li>Autoridades, quando a lei exigir.</li>
      </ul>

      <h2>4. Por quanto tempo</h2>
      <p>
        Mantemos os dados enquanto a conta existir. Dados de compras são guardados pelo prazo exigido pela legislação
        fiscal e de defesa do consumidor, mesmo após o pedido de exclusão.
      </p>

      <h2>5. Seus direitos</h2>
      <ul>
        <li>
          Ver e baixar uma cópia dos seus dados em{" "}
          <Link to="/conta/dados" className="font-medium text-brand-600 hover:underline">
            Minha conta › Meus dados
          </Link>
          .
        </li>
        <li>Corrigir dados incompletos ou errados.</li>
        <li>Pedir a exclusão da conta e dos dados que não precisamos manter por lei.</li>
        <li>Saber com quem compartilhamos seus dados e revogar consentimentos.</li>
      </ul>
      <p>
        Para exercer esses direitos, escreva para <Contact /> a partir do e-mail da conta.
      </p>

      <h2>6. Segurança</h2>
      <p>
        Usamos conexão cifrada (HTTPS), senhas cifradas, controle de acesso por função e cópias de segurança. Se houver um
        incidente que possa causar dano a você, avisaremos.
      </p>

      <h2>7. Cookies</h2>
      <p>
        Usamos apenas o cookie necessário para manter você conectado. Quando você chega por um link de divulgação, o
        navegador guarda por 7 dias qual promoter indicou o evento, para a venda contar para ele. Não usamos cookies de
        publicidade nem de rastreamento de terceiros.
      </p>
    </LegalPage>
  );
}
