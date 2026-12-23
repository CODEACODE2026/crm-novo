# WHATSAPP_GROUPS1 CONNECTION_SCOPE1 — final gate fail-closed

Este runbook prepara transferência e validação do schema 75. Ele não autoriza migration,
ativação de flags, alteração de autorização por conexão, restart, deploy, produção, push, merge ou
chamadas KiraGo.

## 1. Invariantes

- Node obrigatório: `v22.16.0`; pnpm `12.10.0`; Prisma Client/CLI `6.19.3`.
- PostgreSQL alvo: `12.22`, com `pgcrypto` disponível.
- O candidato deve declarar schema 75 e incluir os inspetores compilados de Auth 68, PIX 71,
  Grupos 71–74 e Grupos 74–75.
- `PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED=false` permanece obrigatório.
- As 12 flags `WHATSAPP_GROUPS_*_ENABLED` começam em `false` e são limite superior.
- Toda conexão começa com `groupsAuthorized=false`. Nenhuma autorização é herdada por telefone,
  nome, JID, provider user ou conexão substituta.
- Migrations 1–75 são imutáveis. Checksum divergente, migration incompleta, objeto parcial ou
  default diferente de `false` produz `STOP`.
- Schema 75 é aditivo. Desativar uma conexão ou usar a contingência nunca remove histórico,
  auditoria, retenção, expiração ou cleanup.
- Operação remota já iniciada pode terminar ou ficar incerta; nunca deve ser reenviada
  automaticamente. Qualquer operação iniciada depois da revogação deve falhar antes do provedor.

## 2. Artefatos esperados

- `WHATSAPP-GROUPS1-CONNECTION-SCOPE1-CANDIDATE-<COMMIT>.tar.gz`;
- `WHATSAPP-GROUPS1-CONNECTION-SCOPE1-CONTINGENCY-<COMMIT>.tar.gz`;
- `WHATSAPP-GROUPS1-CONNECTION-SCOPE1-SOURCE-<COMMIT>.tar.gz`;
- `WHATSAPP-GROUPS1-CONNECTION-SCOPE1-<COMMIT>.bundle`;
- este runbook, relatório de validação, `SHA256SUMS` e `SHA256SUMS.sha256`.

O candidato não habilita grupos nem autoriza conexão sozinho. A contingência força as 12 flags de
grupos para `false`, preservando Auth, PIX, FIX4, Billing, Recovery e o schema 75.

## 3. Gate de transferência

1. Transfira para diretório novo e vazio, sem overwrite ou comandos pós-transferência.
2. Valide `sha256sum -c SHA256SUMS` e `sha256sum -c SHA256SUMS.sha256`.
3. Extraia sem sobrepor release ativa e valide `RELEASE-CONTENTS-SHA256SUMS`.
4. Rejeite symlink, arquivo world-writable, inventário ou hash divergente.
5. Transferência verificada não autoriza execução, migration ou restart.

## 4. Preflight read-only do schema

Com `DATABASE_URL` autorizado e conta somente leitura:

```bash
./PRECHECK-SCHEMA.sh
```

Resultados obrigatórios: Auth `SCHEMA_68_CONFIRMED`, PIX `SCHEMA_71_CONFIRMED`, inspetor legado de
grupos `SCHEMA_74_CONFIRMED` e inspetor novo `SCHEMA_74_CONFIRMED` antes da migration ou
`SCHEMA_75_CONFIRMED` depois. Qualquer `INCOMPATIBLE_OR_PARTIAL` é `STOP`.

Os inspetores usam `SET TRANSACTION READ ONLY`. Não substituem backup, restore ensaiado ou
autorização separada para migration.

## 5. Gate futuro de migration 74→75

Somente com autorização específica:

1. confirmar backup e restore;
2. confirmar PostgreSQL 12.22 e `pgcrypto`;
3. executar o preflight e exigir schema 74 íntegro;
4. executar `prisma migrate deploy` com o schema selado;
5. repetir o preflight e exigir schema 75 íntegro;
6. confirmar que conexões existentes continuam `groupsAuthorized=false`;
7. não iniciar runtime se qualquer prova falhar.

Não use `migrate dev`, `db push`, SQL manual ou alteração artificial de `_prisma_migrations`.

## 6. Baseline antes do primeiro start

```bash
export PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED=false
export WHATSAPP_GROUPS_ENABLED=false
export WHATSAPP_GROUPS_RECEIVE_ENABLED=false
export WHATSAPP_GROUPS_PERSISTENCE_ENABLED=false
export WHATSAPP_GROUPS_CLEANUP_ENABLED=false
export WHATSAPP_GROUPS_SEND_TEXT_ENABLED=false
export WHATSAPP_GROUPS_SEND_MEDIA_ENABLED=false
export WHATSAPP_GROUPS_SEND_STICKER_ENABLED=false
export WHATSAPP_GROUPS_MEDIA_DOWNLOAD_ENABLED=false
export WHATSAPP_GROUPS_ADMIN_CREATE_ENABLED=false
export WHATSAPP_GROUPS_ADMIN_PARTICIPANTS_ENABLED=false
export WHATSAPP_GROUPS_ADMIN_EDIT_ENABLED=false
export WHATSAPP_GROUPS_ADMIN_LEAVE_ENABLED=false
```

Preserve todos os demais valores e segredos existentes. Não altere Auth, PIX, FIX4, Billing,
Recovery, Indicações ou configurações KiraGo.

## 7. Homologação gradual por conexão

Cada janela exige autorização separada e deve registrar UUID interno, versão de autorização,
request ID, operador e modalidades. Primeiro habilite somente a conexão aprovada; depois habilite
uma modalidade global por vez. Uma conexão substituta exige autorização nova e explícita.

Ao revogar: impedir novos webhooks/processamentos e operações remotas, fechar SSE da conexão,
preservar histórico/TTL/cleanup e não repetir operações pendentes ou incertas.

## 8. Concorrência e SSE

- Revogação concluída vence toda operação iniciada depois dela.
- Operação remota já iniciada antes da revogação não é cancelada nem repetida; reconciliar estado.
- SSE revalida escopo na assinatura, entrega e heartbeat; na instância atual, o evento interno
  fecha assinantes imediatamente.
- Em execução horizontal sem pub/sub distribuído, outra réplica bloqueia novas entregas ao
  consultar o banco, mas o socket físico pode permanecer aberto até o heartbeat seguinte (máximo
  atual de 25 segundos). Exigir barramento distribuído antes de prometer fechamento físico
  simultâneo entre réplicas.

## 9. Contingência schema-75-aware

Para defeito isolado no módulo de grupos:

1. parar homologação e preservar evidências sanitizadas;
2. desligar as 12 flags globais;
3. não alterar autorizações por conexão como forma de apagar evidência;
4. iniciar o runtime de contingência somente com autorização operacional separada;
5. executar todos os inspetores e smokes de Auth, atendimento individual e PIX/FIX4;
6. não remover migration 75, auditorias, mensagens, retenção ou operações incertas.

Se Auth, PIX/FIX4, Billing, Recovery ou atendimento individual também forem afetados, declare
`STOP` e use o runbook específico do domínio.

## 10. STOP conditions

- flag de grupos ou worker PIX ativo antes da janela aprovada;
- schema fora de 74/75, checksum divergente ou objeto parcial;
- autorização herdada, escopo cruzado ou operação nova alcançando o provedor após revogação;
- SSE entregando evento após revogação, logout ou troca de família Auth;
- histórico apagado, retenção ampliada ou cleanup bloqueado pela desativação;
- Base64/binário no banco, `MediaKey` exposta ou download cruzado;
- qualquer regressão em atendimento individual, Auth, PIX/FIX4, Billing, Recovery ou Indicações.
