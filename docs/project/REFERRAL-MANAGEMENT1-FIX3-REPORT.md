# REFERRAL_MANAGEMENT1_FIX3_PASS_LOCAL

## Escopo

O FIX3 fecha os três bloqueios do gate anterior sem alterar as migrations 1–66:

1. a migration 67 cria `referral_contingency_events`, journal transacional com sequência global e
   chave idempotente;
2. criação, qualificação e cancelamento registram o evento no mesmo `TransactionClient` da operação
   de origem durante a contingência;
3. o replay processa sempre o evento pendente mais antigo sob `FOR UPDATE`, aplica e marca o evento
   na mesma transação, para no primeiro conflito e pode ser retomado depois de restart;
4. a inspeção estrutural diferencia `SCHEMA_66_CONFIRMED`, `SCHEMA_67_CONFIRMED` e
   `INCOMPATIBLE_OR_PARTIAL`; resultado incerto nunca autoriza startup;
5. candidato e contingência usam query/schema engines explícitas e seladas da release.

## PostgreSQL 12.22

- instalação limpa: 67/67 migrations;
- upgrade real: schema 66 confirmado antes e schema 67 confirmado depois;
- 28/28 provas do módulo;
- journal revertido junto com falha forçada da transação de origem;
- criação + qualificação preservadas após restart;
- dois replayers concorrentes processaram eventos distintos sem inverter a sequência;
- duplicata de origem gerou um único evento;
- conflito intermediário permaneceu `PENDING`, incrementou tentativa e foi retomado após restart;
- criação + cancelamento foram reproduzidos em ordem;
- remoção simulada de índice obrigatório produziu `INCOMPATIBLE_OR_PARTIAL`.

## Workflow oficial

- audit de produção: nenhuma vulnerabilidade alta; cinco moderadas preexistentes;
- Prisma generate/validate: PASS;
- format, lint e typecheck: PASS;
- API: 2.158 testes;
- Web: 872 testes;
- Shared: 9 testes;
- builds API/Web/Shared: PASS;
- cinco avisos `<img>` preexistentes permaneceram fora do diff.

## Identidade SQL

- migration 66 SHA-256:
  `2ea988d09706c70187b129a8a0d7229811ee4651640922a1d5eb5258b1a4f118`;
- migration 67 SHA-256:
  `f7094feec0283f515f4fb20d78c9a18faba9d479a882d46d94ee1a2dd26bc3c8`.

## Segurança operacional

- `61977f9` permanece proibido depois da confirmação do schema 67;
- `COMMIT` incerto mantém todos os runtimes parados até inspeção estrutural autoritativa;
- schema parcial ou inspeção indisponível é STOP;
- replay só é permitido no candidato normal e nunca aplica benefício por conta própria;
- Billing, Recovery, PIX, recebíveis, vencimentos e provedores não foram alterados;
- FORM_FIX1 e CHAT_COMPOSER_UX1 permanecem na árvore.

Nenhum push, deploy, acesso à produção ou KiraGo foi executado.
