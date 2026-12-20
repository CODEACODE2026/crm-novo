# PIX_UNCERTAIN_RECOVERY1 — PHASE2

## Objetivo

Recuperar administrativamente uma cobrança PIX externa já existente sem criar outra cobrança, sem duplicar recebível e sem enfraquecer as proteções de identidade introduzidas pela PHASE1.

## Fluxo seguro

1. O administrador informa o provider e o Transaction ID. Reservas legadas `MOCK` também exigem a escolha explícita da credencial.
2. O preview consulta a transação diretamente no provider, sem executar `createPix`, compara a identidade disponível e persiste uma revisão durável com snapshot, bloqueios, hash da prova e expiração.
3. A confirmação exige justificativa, reconsulta o provider e revalida a prova. O preview nunca autoriza a adoção sozinho.
4. A confirmação adquire os locks financeiros já existentes e um advisory lock específico de `provider + transactionId`, impedindo adoção concorrente, webhook conflitante e vínculo da mesma transação a outro recebível.
5. A atualização é condicional à identidade e à versão esperada da reserva. Mudança de credencial, ambiente, conta, estado ou reserva invalida a revisão.
6. O resultado adotado atualiza somente a `PaymentIntent` existente. Nenhuma nova intenção ou cobrança externa é criada.

## Regras financeiras

- Cobrança pendente com identidade comprovada: recupera PIX/QR e mantém o fluxo operacional existente.
- Cobrança paga com recebível pendente: usa exclusivamente a baixa idempotente existente.
- Recebível já `PAGO`: cria apenas vínculo histórico e auditoria. Não executa nova baixa, benefício, renovação, reativação ou envio automático e não apresenta PIX como utilizável.
- Estado terminal não pagável comprovado: libera a reserva pelas regras existentes.
- Identidade, conta ou estado não comprovados: mantém o bloqueio com motivo explícito.
- `RESERVATION_PROVIDER_MISMATCH` e `PROVIDER_IDENTITY_NOT_PROVEN` permanecem ativos. O caminho legado `MOCK` é separado e exige credencial explícita.

## Concorrência e COMMIT incerto

- Preview e confirmação são etapas distintas e duráveis.
- A confirmação é idempotente pelo registro de revisão e pelo vínculo exclusivo da transação externa.
- Uma revisão já adotada pode concluir novamente apenas o efeito idempotente pendente após resultado incerto do COMMIT.
- Webhook simultâneo e confirmação administrativa convergem no mesmo estado terminal; retornos tardios não regridem estados terminais.
- A transação externa vinculada a outro recebível é sempre bloqueada.

## Capacidades de providers

- A recuperação usa somente consulta por Transaction ID já suportada pelos adapters.
- Mercado Pago preserva a identidade de ambiente/conta disponível no acesso configurado.
- Para FastFlow, FastPay e FastPix não há capacidade pública comprovada de idempotency key, busca por referência externa ou descoberta automática de transação. A PHASE2 não inventa parâmetros nem repete automaticamente chamadas incertas.
- Quando a API não devolve evidência suficiente de identidade, a adoção permanece bloqueada.

## Casos históricos

Os cenários sintéticos Paulo, Malael, Thayssa e MAIQUISON representam reservas `MOCK/CREATED` sem identidade, com recebíveis já pagos. Todos seguem `HISTORICAL_ONLY`. O Transaction ID FastFlow `193023` é usado apenas como dado de teste; nenhum status produtivo é presumido e nenhuma consulta externa real foi realizada.

## Schema

- Migration 70: `20261220004500_add_pix_recovery_reviews`.
- Migration estritamente aditiva: enum e tabela de revisões administrativas com FKs e índices.
- Migrations 1–69 permanecem byte a byte inalteradas.

## Riscos remanescentes

- O operador precisa conhecer o Transaction ID quando o provider não oferece busca segura por referência.
- Uma credencial histórica precisa continuar cadastrada para que sua identidade possa ser revalidada; sua ausência bloqueia a adoção.
- Providers que não retornam conta, pagador ou referência suficientes podem exigir evidência administrativa adicional em uma evolução futura; o sistema permanece fail-closed.
- Indisponibilidade do provider impede preview/confirmação, sem liberar nova geração.
- As quatro reservas produtivas conhecidas não são alteradas automaticamente e exigem operação administrativa individual após autorização específica.

## Evidências locais

- PostgreSQL 12.22, instalação limpa: 70/70 migrations.
- PHASE2 PostgreSQL: 7/7 (históricos pagos, pagamento tardio, webhook simultâneo, adoção concorrente, transação já vinculada, troca de credencial e estado terminal).
- Regressões PostgreSQL: Auth 8/8, Indicações 31/31, Finance 24/24, Billing 6/6 e Recovery 3/3.
- Finance unitária: 346/346.
- API relacionada: 794 aprovados, 3 ignorados condicionais.
- Web/WhatsApp relacionado: 229/229.
