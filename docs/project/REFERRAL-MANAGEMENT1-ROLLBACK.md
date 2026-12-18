# Referral Management 1 — cutover e contingência do schema 67

Este procedimento não autoriza produção. Migration, cutover e rollback exigem autorizações
independentes. Ele define a única estratégia compatível depois da migration 67.

## Regra irreversível

Depois que a migration 67 concluir, o commit legado
`61977f9cd6ca6d23b4b08606db2bf20f52480c77` fica proibido, mesmo quando ainda não existe indicação
arquivada. O preflight `referrals:rollback-preflight` é somente diagnóstico e nunca autoriza o
runtime legado.

Existem dois artefatos independentes do mesmo commit aprovado:

- `candidate`: inicia `dist/src/main-referral-candidate.js`, força `REFERRAL_RUNTIME_MODE=NORMAL` e
  oferece todas as operações;
- `contingency`: inicia `dist/src/main-referral-contingency.js`, força
  `REFERRAL_RUNTIME_MODE=SCHEMA67_CONTINGENCY_READ_ONLY`, preserva consultas e todos os demais
  módulos, mas bloqueia mutações administrativas de Indicações.

O modo de contingência não usa lock global. Hooks indiretos de Indicações chamados por pagamentos,
ativação ou cancelamento registram um evento durável na mesma transação da operação de origem. Não
alteram a indicação enquanto a contingência está ativa, permitindo que Billing, Recovery, PIX,
recebíveis e provedores continuem operando. O candidato reproduz esses eventos em ordem de sequência,
com idempotência e lock de linha, depois da volta ao modo normal.

## Preparação reproduzível

Execute em checkout limpo do commit aprovado, fora da VPS produtiva:

```bash
scripts/release/prepare-referral-management1-runtimes.sh /caminho/novo/REFERRAL-MANAGEMENT1-FIX2
cd /caminho/novo/REFERRAL-MANAGEMENT1-FIX2
sha256sum --check SHA256SUMS
```

O empacotador produz runtime candidato, runtime de contingência e source archive. Cada runtime
contém `RELEASE-IDENTITY`, `START.sh` e `RELEASE-CONTENTS-SHA256SUMS`. Antes da transferência,
registre commit, tree, nome, tamanho e SHA-256 de cada arquivo.

Na VPS, extraia candidato e contingência em diretórios diferentes, pertencentes a `root` e
legíveis/executáveis pelo usuário do serviço. Valide sem iniciar:

```bash
sha256sum --check SHA256SUMS
grep -Fx 'LEGACY_61977F9_ALLOWED=false' candidate/RELEASE-IDENTITY
grep -Fx 'LEGACY_61977F9_ALLOWED=false' contingency/RELEASE-IDENTITY
grep -Fx 'ENTRYPOINT=dist/src/main-referral-candidate.js' candidate/RELEASE-IDENTITY
grep -Fx 'ENTRYPOINT=dist/src/main-referral-contingency.js' contingency/RELEASE-IDENTITY
(cd candidate && sha256sum --check RELEASE-CONTENTS-SHA256SUMS)
(cd contingency && sha256sum --check RELEASE-CONTENTS-SHA256SUMS)
test -x candidate/prisma-engines/schema-engine-debian-openssl-1.1.x
test -x contingency/prisma-engines/schema-engine-debian-openssl-1.1.x
```

Não prossiga sem os dois runtimes extraídos e validados.

## Janela migration → cutover

1. Registrar release atual, flags e estado de `crm-novo-api.service`, Billing e Recovery.
2. Preparar backup consistente sem imprimir credenciais e validar restauração isolada.
3. Apontar symlinks temporários separados para candidato e contingência, sem alterar `current`.
4. Parar e drenar `crm-novo-api.service`; confirmar que não há processo da API atendendo na porta.
5. Inspecionar o schema antes da migration. O único resultado aceitável é `SCHEMA_66_CONFIRMED`:

   ```bash
   cd "$CANDIDATE"
   pnpm referrals:inspect-schema67
   ```

6. Aplicar exclusivamente a migration 67 com os caminhos selados, sem download ou cache externo:

   ```bash
   cd "$CANDIDATE"
   PRISMA_QUERY_ENGINE_LIBRARY="$PWD/prisma-engines/libquery_engine-debian-openssl-1.1.x.so.node" \
   PRISMA_SCHEMA_ENGINE_BINARY="$PWD/prisma-engines/schema-engine-debian-openssl-1.1.x" \
     ./node_modules/.bin/prisma migrate status --schema=prisma/schema.prisma
   PRISMA_QUERY_ENGINE_LIBRARY="$PWD/prisma-engines/libquery_engine-debian-openssl-1.1.x.so.node" \
   PRISMA_SCHEMA_ENGINE_BINARY="$PWD/prisma-engines/schema-engine-debian-openssl-1.1.x" \
     ./node_modules/.bin/prisma migrate deploy --schema=prisma/schema.prisma
   ```

7. Depois que `migrate deploy` for iniciado, trate falha de conexão, timeout ou resposta ausente como
   **COMMIT incerto**. Não inicie candidato, contingência nem `61977f9`. Execute
   `pnpm referrals:inspect-schema67` usando o runtime candidato:
   - `SCHEMA_67_CONFIRMED`: `61977f9` fica proibido; prossiga somente com candidato/contingência;
   - `SCHEMA_66_CONFIRMED`: a transação foi integralmente revertida e a release anterior pode ser
     reiniciada após autorização;
   - `INCOMPATIBLE_OR_PARTIAL` ou falha de inspeção: mantenha a API parada, preserve banco e logs e
     escale para diagnóstico. Nenhum runtime é compatível até resolver o estado.

8. Antes do cutover, exija novamente `SCHEMA_67_CONFIRMED` e marque
   `LEGACY_61977F9_ALLOWED=false`; o runtime antigo não pode mais iniciar.
9. Trocar atomicamente `current` para o candidato e iniciar o serviço.
10. Validar health, logs, migration 67, Billing e Recovery. Liberar tráfego somente após esses gates.

A API permanece parada entre os passos 4 e 7. Portanto, nenhum writer cria a corrida entre migration
e cutover. Não há fence global persistente nem alteração de comportamento em Billing/Recovery após o
serviço voltar.

## Contingência depois da migration 67

Se o candidato falhar depois do `COMMIT` da migration:

1. Parar e drenar `crm-novo-api.service`.
2. Confirmar novamente SHA-256 e `RELEASE-IDENTITY` do runtime `contingency`.
3. Trocar atomicamente `current` para o runtime de contingência, nunca para `61977f9`.
4. Iniciar o serviço usando `START.sh` do runtime de contingência.
5. Validar health, login, clientes, financeiro, Billing, Recovery, PIX, WhatsApp e consultas de
   Indicações.
6. Confirmar que mutações administrativas de Indicações retornam
   `503 / REFERRAL_CONTINGENCY_READ_ONLY` e que nenhum evento operacional novo de Indicações foi
   aplicado; hooks indiretos devem aumentar somente a fila `referral_contingency_events`.
7. Manter criação, edição, cancelamento, exclusão, replay e aplicação de benefício suspensas até um
   novo candidato schema-67-aware ser aprovado.

Para retornar ao candidato, repita stop/drain, valide o artefato candidato, troque o symlink
atomicamente e só então reinicie. Não execute down migration, não restaure backup sobre dados novos e
não use `61977f9` como contingência.

Depois que o candidato estiver saudável, execute o replay em lotes. O comando para no primeiro evento
incompatível, mantém esse evento pendente e pode ser retomado após correção; eventos aplicados não são
repetidos:

```bash
cd "$CANDIDATE"
pnpm referrals:replay-contingency -- --limit 100
```

Repita até `pending=0`. Só então encerre formalmente a contingência. Não aplique benefício manualmente
para contornar evento pendente.

## Preflight diagnóstico

```bash
pnpm --filter @crm-novo/api referrals:rollback-preflight
```

O comando sempre informa `legacyRuntimeSafe=false`,
`operationalDecision=DIAGNOSTIC_ONLY` e
`requiredRollbackRuntime=SCHEMA_67_AWARE_CONTINGENCY_REQUIRED`. As contagens ajudam a auditoria, mas
não alteram a decisão operacional.
