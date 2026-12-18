# Referral Management 1 — rollback seguro do schema 67

## Regra de compatibilidade

O commit legado `61977f9cd6ca6d23b4b08606db2bf20f52480c77` só pode operar sobre o schema 67 enquanto **nenhuma** indicação tiver sido excluída logicamente ou sucedida. Ele não conhece `deletedAt`, pressupõe unicidade global e pode aplicar benefício a uma predecessora arquivada.

Execute antes de qualquer rollback da API:

```bash
pnpm --filter @crm-novo/api referrals:rollback-preflight
```

- exit `0` e `LEGACY_61977F9_ALLOWED`: rollback legado permitido somente na janela entre a migration 67 e o primeiro uso de soft delete;
- exit `2` e `SCHEMA_67_AWARE_REQUIRED`: use o runtime desta release (ou posterior) compatível com soft delete. Não iniciar `61977f9`.

## Janela migration → cutover

1. Desabilitar temporariamente as ações administrativas de Indicações ou manter uma única instância da API antiga durante a migration.
2. Aplicar exclusivamente a migration 67 em transação.
3. Executar o preflight; neste ponto ele deve retornar `LEGACY_61977F9_ALLOWED`, pois a migration não arquiva registros.
4. Fazer o cutover para o runtime schema-67-aware antes de liberar exclusão/recriação.
5. Depois do primeiro soft delete, o rollback da API deve apontar para um runtime schema-67-aware. Web e API podem ser revertidos separadamente.

O rollback não desfaz a migration 67 nem apaga registros posteriores ao backup. Billing, Recovery, recebíveis, PIX e provedores permanecem ativos; o procedimento troca somente o runtime da API.
