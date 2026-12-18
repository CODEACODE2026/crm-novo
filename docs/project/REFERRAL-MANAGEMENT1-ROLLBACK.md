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

O modo de contingência ativa o singleton durável `referral_runtime_control` antes de aceitar tráfego.
O estado percorre exclusivamente `CONTINGENCY → REPLAYING → NORMAL`. Hooks indiretos de Indicações
chamados por pagamentos, ativação ou cancelamento registram um evento durável na mesma transação da
operação de origem enquanto o estado não for `NORMAL`. Mutações manuais conflitantes retornam
`503 / REFERRAL_RECOVERY_IN_PROGRESS` durante a recuperação.

Produtores mantêm um advisory lock transacional compartilhado; replay e transições mantêm o mesmo
lock em modo exclusivo. Assim, produtores financeiros continuam concorrentes entre si, mas o replay
nunca ultrapassa um insert ainda sem COMMIT, inclusive quando uma sequência posterior confirma
primeiro. A drenagem vazia e a transição para `NORMAL` acontecem atomicamente sob o fence exclusivo.

## Preparação reproduzível

Execute em checkout limpo do commit aprovado, fora da VPS produtiva:

```bash
scripts/release/prepare-referral-management1-runtimes.sh /caminho/novo/REFERRAL-MANAGEMENT1-FIX4
cd /caminho/novo/REFERRAL-MANAGEMENT1-FIX4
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
test -f candidate/dist/src/operations/inspect-referral-schema67.js
test -f candidate/dist/src/operations/replay-referral-contingency-events.js
test -f contingency/dist/src/operations/inspect-referral-schema67.js
test -f contingency/dist/src/operations/replay-referral-contingency-events.js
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
   export PRISMA_QUERY_ENGINE_LIBRARY="$PWD/prisma-engines/libquery_engine-debian-openssl-1.1.x.so.node"
   export PRISMA_SCHEMA_ENGINE_BINARY="$PWD/prisma-engines/schema-engine-debian-openssl-1.1.x"
   node dist/src/operations/inspect-referral-schema67.js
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
   `node dist/src/operations/inspect-referral-schema67.js` usando o runtime candidato. Esse comando
   é JavaScript compilado e não depende de `pnpm`, Corepack, `tsx`, cache ou rede:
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
e cutover. O singleton e o advisory lock existem somente para coordenar Indicações; não alteram dados
de Billing/Recovery e não serializam produtores financeiros entre si.

## Contingência depois da migration 67

Se o candidato falhar depois do `COMMIT` da migration:

1. Parar e drenar `crm-novo-api.service`.
2. Confirmar novamente SHA-256 e `RELEASE-IDENTITY` do runtime `contingency`.
3. Trocar atomicamente `current` para o runtime de contingência, nunca para `61977f9`.
4. Iniciar o serviço usando `START.sh` do runtime de contingência.
5. Validar health, login, clientes, financeiro, Billing, Recovery, PIX, WhatsApp e consultas de
   Indicações.
6. Confirmar que mutações administrativas de Indicações retornam
   `503 / REFERRAL_CONTINGENCY_READ_ONLY` e que o singleton está em `CONTINGENCY`; nenhum evento
   operacional novo de Indicações pode ser aplicado diretamente, e hooks indiretos devem aumentar
   somente a fila `referral_contingency_events`.
7. Manter criação, edição, cancelamento, exclusão, replay e aplicação de benefício suspensas até um
   novo candidato schema-67-aware ser aprovado.

Para retornar ao candidato, pare e drene a contingência, valide o artefato candidato e mantenha a API
parada durante a primeira drenagem. Não execute down migration, não restaure backup sobre dados novos
e não use `61977f9` como contingência.

Execute o replay compilado em lotes. O primeiro lote muda duravelmente `CONTINGENCY → REPLAYING`.
Cada evento aplicado e sua marca `APPLIED` confirmam na mesma transação. O comando para no primeiro
evento incompatível, mantém o estado `REPLAYING`, deixa esse evento `PENDING` e pode ser retomado após
correção ou restart; eventos aplicados não são repetidos:

```bash
cd "$CANDIDATE"
export PRISMA_QUERY_ENGINE_LIBRARY="$PWD/prisma-engines/libquery_engine-debian-openssl-1.1.x.so.node"
export PRISMA_SCHEMA_ENGINE_BINARY="$PWD/prisma-engines/schema-engine-debian-openssl-1.1.x"
node dist/src/operations/replay-referral-contingency-events.js --limit 100
```

Repita até `pending=0` e confirme `referral_runtime_control.state=NORMAL`. A última drenagem e a troca
de estado são atômicas. Só então troque `current` para o candidato, inicie e valide health/login,
Indicações, Billing, Recovery, PIX, provedores e WhatsApp. Não aplique benefício manualmente para
contornar evento pendente.

Se for necessário reiniciar a contingência durante `REPLAYING`, seu bootstrap retorna o singleton a
`CONTINGENCY` antes de abrir a porta e os hooks continuam enfileirando. Na próxima janela, pare a API e
retome o mesmo comando de replay. Nunca altere o estado manualmente por SQL.

## Preflight diagnóstico

```bash
cd "$CANDIDATE"
export PRISMA_QUERY_ENGINE_LIBRARY="$PWD/prisma-engines/libquery_engine-debian-openssl-1.1.x.so.node"
export PRISMA_SCHEMA_ENGINE_BINARY="$PWD/prisma-engines/schema-engine-debian-openssl-1.1.x"
node dist/src/operations/referral-rollback-preflight.js
```

O comando sempre informa `legacyRuntimeSafe=false`,
`operationalDecision=DIAGNOSTIC_ONLY` e
`requiredRollbackRuntime=SCHEMA_67_AWARE_CONTINGENCY_REQUIRED`. As contagens ajudam a auditoria, mas
não alteram a decisão operacional.
