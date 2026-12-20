# PIX_UNCERTAIN_RECOVERY1 — PHASE1

## Objetivo

Evitar que uma cobrança PIX criada externamente permaneça representada no CRM como uma reserva
`MOCK/CREATED` sem identidade suficiente para recuperação. Esta fase não reconcilia nem altera
reservas históricas.

## Invariantes

- O provider efetivo e a credencial são resolvidos antes da reserva local.
- A chamada externa usa o token capturado na mesma seleção persistida, mesmo se a configuração
  ativa mudar enquanto a requisição estiver em andamento.
- `MOCK` só é persistido quando ele é o fallback efetivamente selecionado.
- A reserva é gravada como `RESERVED` e promovida duravelmente a `DISPATCHING` antes da rede.
- Timeout, falha de transporte, crash ou falha/resultado incerto do commit deixam `DISPATCHING` ou
  `UNCERTAIN`; ambos bloqueiam nova geração automática.
- A resposta externa só confirma uma reserva ainda `CREATED`, sem transaction ID e em
  `DISPATCHING|UNCERTAIN`. Resultado tardio não altera estado terminal.
- Os eventos `RESERVED`, `DISPATCHING`, `UNCERTAIN`, `CONFIRMED` e `LATE_RESULT_IGNORED` formam a
  trilha operacional sem armazenar tokens.

## Capacidades comprovadas

### Mercado Pago

A documentação oficial da Orders API comprova:

- `X-Idempotency-Key` obrigatório e repetição segura com a mesma chave;
- `external_reference` para PIX;
- consulta de orders com filtro por `external_reference`;
- identidade de conta obtida pela credencial e já comprovada pelo fluxo TEST atual.

Referências:

- https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/payment-integration/websites/pix
- https://www.mercadopago.com.br/developers/pt/reference/online-payments/checkout-pro/search-orders/get

O bloqueio existente de Mercado Pago em produção e de PIX agrupado permanece inalterado.

### FastFlow, FastPay e FastPix

Não foi encontrada documentação pública oficial que comprove suporte a chave de idempotência,
`externalReference` ou consulta por referência no contrato atualmente integrado. O cliente local
comprovadamente oferece criação e consulta por transaction ID. Consequências:

- a PHASE1 não inventa ou envia parâmetros adicionais;
- uma tentativa `DISPATCHING/UNCERTAIN` nunca é repetida automaticamente;
- sem transaction ID comprovado pelo operador/provider, não se autoriza nova geração.

A identidade disponível antes da chamada é persistida por provider, ambiente, credential ID,
fingerprint SHA-256 e account hash quando a validação da credencial o fornece.

## Estados e apresentação

- `RESERVED`/`DISPATCHING`: “Confirmação pendente”; o PIX ainda não é utilizável.
- `UNCERTAIN`: “Resultado externo incerto”; nova geração permanece bloqueada.
- `CONFIRMED`: o contrato anterior (`WAITING_PAYMENT` e PIX copia e cola) continua válido.
- Registros anteriores à migration 69 ficam com estado remoto nulo e não são reinterpretados.

## Registros históricos

As quatro reservas identificadas em produção permanecem intocadas. Como os respectivos recebíveis
já estão `PAGO`, nenhuma recuperação futura pode gerar nova baixa, reativação, renovação, benefício
ou alteração do histórico financeiro.

## Contrato proposto para PHASE2

1. Listar reservas legadas/incertas somente por consulta, incluindo estado do recebível e prova da
   identidade reservada.
2. Exigir provider, transaction ID externo e justificativa do operador; nunca aceitar apenas nome,
   valor ou horário como identidade suficiente.
3. Consultar a transação usando a credencial exata da reserva. Se a reserva não tiver credencial,
   exigir seleção administrativa explícita e registrar que se trata de legado.
4. Validar provider, ambiente/conta, valor, referência externa quando suportada, janela temporal e
   ausência de vínculo do transaction ID com outro intent.
5. Para recebível pendente, vincular e confirmar por transação local condicional, sem nova chamada de
   criação. Aplicar pagamento somente pelo fluxo financeiro idempotente já existente.
6. Para recebível já pago, registrar vínculo histórico/orphan externo sem aplicar baixa, ciclo,
   ativação, benefício ou reabrir cobrança.
7. Persistir preview, decisão, ator, justificativa, identidade consultada e resultado; exigir nova
   leitura se qualquer estado mudar entre preview e confirmação.
8. Manter `RESERVATION_PROVIDER_MISMATCH` e `PROVIDER_IDENTITY_NOT_PROVEN`; a PHASE2 deve satisfazer
   essas provas, não contorná-las.
9. Se o provider não puder provar a transação por ID/conta, manter bloqueio e encaminhar para análise
   manual. A ausência de webhook ou o vencimento local não provam ausência externa.

## Riscos remanescentes

- FastDepix não possui capacidade pública comprovada de busca por referência ou retry idempotente.
- Credenciais FastDepix existentes antes da migration 69 não recebem account hash retroativamente;
  continuam identificadas por credential ID, ambiente e fingerprint.
- Um hard crash após `DISPATCHING` pode não produzir evento `UNCERTAIN`; `DISPATCHING` é tratado com a
  mesma política fail-closed.
- A recuperação dos quatro casos históricos pertence exclusivamente à PHASE2.
