# CHAT-PIX-AVULSO1-FIX5 REPORT

## Resultado

O consumo da autorização de cobrança sucessora agora revalida bloqueadores individuais e
agrupados do recebível predecessor. A reserva CHAT-PIX FIX4 adquire os locks de todos os itens do
grupo, em ordem determinística, antes do lock do dispatch. Nenhuma chamada externa foi movida para
dentro de transação.

Nenhuma ação foi executada em produção, KiraGo ou provedores financeiros.

## Correção dos bloqueadores agrupados

Depois de adquirir o lock da conversa e `pix:receivable:<predecessorId>`,
`createConversationManualCharge()` consulta, na mesma transação:

- `PaymentIntent` ligado diretamente por `receivableId`;
- `PaymentIntent` ligado indiretamente por `PaymentGroupItem` e `paymentGroupId`;
- `MessageDispatch` ligado diretamente por `receivableId`;
- `MessageDispatch` ligado indiretamente por `MessageDispatchItem`.

As quatro coleções passam pela mesma política `manualChargeNextAttemptBlockers()`. Assim, PIX
`CREATED`, dispatch pendente/em processamento e resultado remoto incerto continuam bloqueando o
sucessor independentemente da forma individual ou agrupada.

## Matriz de concorrência e locks

| Caminho                             | Ordem dentro da transação curta                             | Persistência observada no consumo                   | Chamada externa                    |
| ----------------------------------- | ----------------------------------------------------------- | --------------------------------------------------- | ---------------------------------- |
| Consumir autorização sucessora      | conversa -> recebível predecessor -> linha do cliente       | tentativa, intents e dispatches diretos/agrupados   | nenhuma                            |
| Criar PIX individual                | recebível -> linha do cliente                               | `PaymentIntent.receivableId`                        | depois do commit                   |
| Criar PIX agrupado                  | todos os recebíveis ordenados -> linhas dos clientes        | `PaymentGroupItem` + `PaymentIntent.paymentGroupId` | depois do commit                   |
| Retry/substituição PIX              | todos os recebíveis ordenados -> linhas dos clientes        | intent anterior e substituto                        | fora da reserva curta              |
| Reconciliação PIX                   | consulta remota antes; depois recebível -> linha do cliente | intent reconciliado                                 | antes da transação de persistência |
| Reserva FIX4 individual             | recebível -> dispatch                                       | `MessageDispatch.receivableId`                      | depois do commit                   |
| Reserva FIX4 agrupada               | todos os itens ordenados -> dispatch                        | `MessageDispatchItem`                               | depois do commit                   |
| Ativação/finalização/resolução FIX4 | dispatch                                                    | atualiza reserva já persistida                      | provider entre transações curtas   |
| Billing/Recovery                    | reutiliza os caminhos Finance acima                         | mesmos intents/dispatches                           | fora das reservas curtas           |

O helper financeiro deixou de alternar lock de recebível e `FOR UPDATE` do cliente. Agora adquire
primeiro todos os advisory locks `pix:receivable` ordenados e somente depois as linhas de cliente.
Isso remove a inversão possível em grupos sobrepostos. Não existe caminho inverso dispatch ->
recebível ou recebível -> conversa.

## Provas PostgreSQL 12.22

- instalação limpa com 66 migrations;
- 23/23 casos aprovados;
- consumo aguardou uma reserva agrupada concorrente e rejeitou o sucessor após o commit do PIX
  `CREATED`;
- dispatch agrupado `PENDING`, ligado apenas por `MessageDispatchItem`, bloqueou o consumo;
- duas instâncias criaram grupos parcialmente sobrepostos: somente uma concluiu e a outra recebeu
  conflito de PIX ativo, sem erro de deadlock;
- concorrência individual e FIX4 dos FIXes anteriores permaneceu aprovada;
- cluster, socket e banco eram descartáveis, sem TCP e sem provider real, e foram removidos.

## Workflow CI

Reproduzido com Node 24.11.0 e pnpm 12.3.4 conforme `.github/workflows/ci.yml`:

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

- `schema.prisma` e migration 66 não foram modificados;
- SHA-256 da migration 66:
  `67e27cc0ddfe124616952ba3bf98eab2a5050be9d7b84845a0f5801a1e5bdab9`;
- contratos HTTP, financeiro legado, agrupamentos, CHAT-PIX FIX1-FIX4, Billing, Recovery,
  recorrência e provedores foram preservados;
- não houve mudança visual; as evidências desktop/mobile do FIX3 continuam representativas;
- não houve push, merge, deploy, migration produtiva ou envio real.
