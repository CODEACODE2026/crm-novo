# CHAT-PIX-AVULSO1-FIX4 REPORT

## Resultado

O consumo da autorização de cobrança sucessora agora revalida o recebível predecessor no mesmo
limite transacional que cria ou vincula o novo recebível. Uma incerteza PIX ou CHAT-PIX FIX4 que
surja depois da autorização invalida o consumo, inclusive após restart ou entre instâncias.

Nenhuma ação foi executada em produção, KiraGo ou provedores financeiros.

## Correção temporal

`createConversationManualCharge()` mantém a transação curta e executa, nesta ordem:

1. lock da conversa da cobrança avulsa;
2. identificação do recebível predecessor;
3. advisory lock `pix:receivable:<receivableId>`, já usado pela criação PIX;
4. nova leitura dos `paymentIntents` e `messageDispatches` do predecessor;
5. `manualChargeNextAttemptBlockers()`;
6. validação da autorização efêmera quando o fingerprint é idêntico;
7. criação/recuperação do recebível e vínculo da tentativa.

A revalidação é aplicada a todo sucessor com recebível predecessor, inclusive payload distinto.
Assim, alterar valor ou descrição não contorna uma incerteza tardia.

## Compatibilidade entre operações concorrentes

- criação/renovação/reconciliação PIX já usa `pix:receivable:<receivableId>`;
- a reserva curta do envio explícito FIX4 passou a adquirir a mesma chave antes do lock específico
  `chat-pix:<conversationId>:<paymentIntentId>:`;
- se PIX/FIX4 vencer a corrida, o consumo aguarda e encontra o bloqueador persistido;
- se o consumo vencer, ele é linearizado antes da reserva concorrente;
- a chamada externa ao provider continua fora da transação e não mantém conexão PostgreSQL aberta.

Os locks têm ordem consistente: cobrança sucessora usa conversa -> recebível; envio usa recebível ->
dispatch; PIX usa recebível. Não foi introduzido caminho inverso dispatch -> recebível ou recebível ->
conversa.

## Bloqueadores preservados

- `PaymentIntent` em `CREATED`;
- dispatch `PENDING`, `SCHEDULED` ou `PROCESSING`;
- dispatch `FAILED` sem prova pré-provider segura;
- resultado remoto incerto;
- confirmação remota de envio.

Continuam liberados apenas os estados já reconhecidos pelo FIX4 como pré-provider comprovado,
resolvido como não enviado ou terminal confirmado. A autorização auditada, ator, predecessor,
sucessor, fingerprint, expiração e consumo único permanecem inalterados.

## Provas PostgreSQL 12.22

- instalação limpa com 66 migrations;
- status Prisma sem migrations pendentes;
- 21/21 casos aprovados;
- autorização -> PIX `CREATED` -> consumo rejeitado;
- autorização -> dispatch remoto incerto -> consumo rejeitado;
- payload distinto também rejeitado durante incerteza;
- transação FIX4 concorrente segurou `pix:receivable`; o consumo permaneceu aguardando, releu o
  dispatch `PENDING` depois do commit e rejeitou o sucessor;
- após resolução comprovada como não enviado, o consumo legítimo foi permitido;
- serviços novos em cada chamada comprovaram comportamento após restart/múltiplas instâncias.

O cluster, socket e banco eram descartáveis, sem TCP e sem provider real, e foram removidos ao final.

## Workflow CI

Reproduzido com Node 24.11.0 e pnpm 12.3.4, conforme `.github/workflows/ci.yml`:

- instalação congelada: aprovada;
- audit de produção em nível high: aprovado; cinco advisories moderados abaixo do gate;
- Prisma Client 6.19.3 generate/validate: aprovado;
- format, ESLint e typecheck: aprovados;
- API: 2.138 testes aprovados;
- Web: 866 testes aprovados;
- Shared: 9 testes aprovados;
- builds API, Web e Shared: aprovados.

Os cinco avisos preexistentes de `<img>` permanecem fora do diff.

## Escopo preservado

- migration 66 e `schema.prisma` não foram modificados;
- financeiro legado, Billing, Recovery, recorrência e provedores não tiveram contratos alterados;
- FIX1, FIX2 e FIX3 permanecem no histórico e no mesmo ciclo persistente;
- não houve mudança visual; as evidências desktop/mobile do FIX3 continuam representativas;
- não houve push, merge, deploy, migration produtiva ou envio real.
