# REFERRAL_MANAGEMENT1_FIX1_PASS_LOCAL

## Base e escopo

- Base: `f69636bcf6fc09a09f5a7e79ed499da0a7c6bbd8`
- Migration 67 preservada sem alterações no FIX1.
- Nenhuma migration anterior, regra financeira, Billing, Recovery, PIX, provedor, FORM_FIX1 ou CHAT_COMPOSER_UX1 foi alterado.
- Nenhum push, deploy, acesso à produção ou KiraGo foi realizado.

## Correções

1. Toda mutação operacional de indicação adquire `FOR UPDATE` na linha e relê o estado autoritativo.
2. `update`, `qualify`, cancelamento pré-pagamento, cancelamento administrativo, benefício e exclusão exigem indicação ativa; os `updateMany` decisivos incluem `deletedAt: null`.
3. A transferência da qualificação exige o mesmo `referrerClientId`, `referredClientId` e `referredClientReferenceId`. Evidência pertencente a outro indicador causa conflito e a transação inteira é revertida.
4. A cadeia A→B→C move a mesma `qualificationReceivableId` uma vez por sucessão; as predecessoras arquivadas não podem receber benefício.
5. O preflight `referrals:rollback-preflight` autoriza a API legada `61977f9` somente antes do primeiro soft delete/sucessão. Depois disso exige runtime schema-67-aware e retorna exit code 2.

## Estratégia de rollback

- Na janela migration 67 → cutover, a API legada só é admissível enquanto o preflight retornar `LEGACY_61977F9_ALLOWED`.
- Após qualquer exclusão lógica, rollback da API deve usar este runtime (ou posterior), que filtra `deletedAt` e serializa as transições.
- A migration 67 não é desfeita e dados posteriores ao backup não são apagados.
- Procedimento completo: `docs/project/REFERRAL-MANAGEMENT1-ROLLBACK.md`.

## Evidências

- PostgreSQL 12.22 descartável: 67 migrations e 22/22 casos.
- Cadeia A→B→C: uma evidência financeira e um único benefício.
- Indicador divergente: transferência rejeitada e nenhuma indicação ativa residual.
- Corridas: delete×qualify, delete×reconcile, delete×cancel e delete×apply sem mutação/evento operacional posterior ao arquivamento.
- Preflight real: seguro antes de soft delete; `SCHEMA_67_AWARE_REQUIRED` imediatamente depois.
- API: 2.150 testes.
- Web: 872 testes.
- Shared: 9 testes.
- `pnpm audit --prod --audit-level=high`, Prisma generate/validate, format, lint, typecheck e builds API/Web: PASS.
- Cinco avisos `<img>` preexistentes permanecem fora do diff.

## Hashes preservados

- Migration 66: `2ea988d09706c70187b129a8a0d7229811ee4651640922a1d5eb5258b1a4f118`
- Migration 67: `36c1b81966e0c9ace0ce43de3b8b165930a3c65e0bee8168c725e4b7580e18c8`
