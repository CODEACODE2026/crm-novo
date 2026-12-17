# CHAT-PIX-AVULSO1-FIX6 — Runbook de publicação

Este documento não autoriza produção. Transferência, backup/restore, migration 66, staging,
cutover da API, publicação Web/Vercel e rollback são gates independentes. A transferência deve
ocorrer exclusivamente por PC/WinSCP. Billing e Recovery permanecem ativos em todas as etapas.

## 1. Premissas e identidade

- PostgreSQL 12.22, Node 22.16.0, Prisma 6.19.3 e OpenSSL 1.1.1f;
- serviço `crm-novo-api.service`, usuário `crmnovo` e health em `127.0.0.1:4334`;
- as 65 migrations anteriores devem estar concluídas e byte a byte preservadas;
- uma reversão histórica conhecida pode permanecer registrada, desde que esteja encerrada e
  documentada; não pode existir migration incompleta ou em execução;
- a única migration candidata é
  `20261216211500_chat_pix_avulso_attempt_lifecycle`;
- SHA-256 da migration 66: `2ea988d09706c70187b129a8a0d7229811ee4651640922a1d5eb5258b1a4f118`.

## 2. Recebimento por PC/WinSCP e preflight somente leitura

Transfira como `root`, sem sobrescrever release existente, para um diretório novo em
`/opt/crm-novo/incoming`. No servidor:

```bash
set -euo pipefail
RELEASE_ID=chat-pix-avulso1-fix6-APPROVED_SHA
PKG=/opt/crm-novo/incoming/$RELEASE_ID
SERVICE=crm-novo-api.service
cd "$PKG"
sha256sum -c --strict SHA256SUMS
test "$(systemctl show "$SERVICE" -p ActiveState --value)" = active
test "$(systemctl show "$SERVICE" -p SubState --value)" = running
test "$(systemctl show "$SERVICE" -p User --value)" = crmnovo
systemctl show "$SERVICE" -p MainPID -p NRestarts -p ExecStart -p WorkingDirectory -p EnvironmentFiles
curl --fail --silent --show-error --max-time 3 http://127.0.0.1:4334/health >/dev/null
readlink -f /opt/crm-novo/current
```

Resolva o arquivo de ambiente pelo unit file sem imprimir seu conteúdo. Registre apenas seu hash.
Capture PRE somente leitura com: `_prisma_migrations`, estado dos schedulers Billing/Recovery,
cutoff/canário, contagens das tabelas financeiras, `PaymentIntent`, `MessageDispatch` e tentativas
de cobrança avulsa. Movimentações legítimas de dispatch devem ser reconciliadas por ID e timestamp.

## 3. Backup consistente sem credenciais expostas

Não coloque senha ou URL completa em linha de comando, histórico ou relatório. Use o ambiente já
protegido do serviço ou um `PGPASSFILE` temporário `0600`:

```bash
set -euo pipefail
BACKUP_DIR=/opt/crm-novo/backups/chat-pix-avulso1-fix6-$(date -u +%Y%m%dT%H%M%SZ)
install -d -o root -g root -m 0700 "$BACKUP_DIR"
ENV_FILE="$(systemctl show crm-novo-api.service -p EnvironmentFiles --value | awk '{print $1}')"
test -r "$ENV_FILE"
set -a; . "$ENV_FILE"; set +a
pg_dump --dbname="$DATABASE_URL" --format=custom --compress=9 --no-owner --no-acl \
  --file="$BACKUP_DIR/crm-novo-pre-migration.dump"
sha256sum "$BACKUP_DIR/crm-novo-pre-migration.dump" \
  > "$BACKUP_DIR/crm-novo-pre-migration.dump.sha256"
sha256sum -c "$BACKUP_DIR/crm-novo-pre-migration.dump.sha256"
pg_restore --list "$BACKUP_DIR/crm-novo-pre-migration.dump" > "$BACKUP_DIR/restore.list"
test -s "$BACKUP_DIR/restore.list"
```

Restaure o dump em banco isolado, nunca sobre o banco ativo. Valide as 65 migrations anteriores,
integridade financeira, Billing/Recovery e amostras/contagens. Registre evidências e descarte apenas
o banco isolado. Backup não autoriza migration nem cutover.

## 4. Staging inativo

```bash
set -euo pipefail
RELEASE_ID=chat-pix-avulso1-fix6-APPROVED_SHA
PKG=/opt/crm-novo/incoming/$RELEASE_ID
RELEASE=/opt/crm-novo/releases/$RELEASE_ID
PARTIAL=${RELEASE}.partial
test ! -e "$RELEASE"; test ! -e "$PARTIAL"
install -d -o root -g crmnovo -m 0750 "$PARTIAL"
tar -xzf "$PKG/CHAT-PIX-AVULSO1-FIX6-RUNTIME.tar.gz" -C "$PARTIAL"
find "$PARTIAL" -xdev -type d -exec chown root:crmnovo {} + -exec chmod 0750 {} +
find "$PARTIAL" -xdev -type f -exec chown root:crmnovo {} + -exec chmod 0640 {} +
find -L "$PARTIAL" -xdev -path '*/node_modules/.bin/*' -type f -exec chmod 0750 {} +
chmod 0750 "$PARTIAL/operations/VALIDATE-EXTRACTED-RUNTIME-OFFLINE.sh"

# O unit legado pode resolver apps/api; preserve esse contrato sem duplicar bytes.
test -d "$PARTIAL/runtime/api"
install -d -o root -g crmnovo -m 0750 "$PARTIAL/apps"
ln -s ../runtime/api "$PARTIAL/apps/api"
chown -h root:crmnovo "$PARTIAL/apps/api"

runuser -u crmnovo -- env NODE_BIN=/usr/local/bin/node \
  "$PARTIAL/operations/VALIDATE-EXTRACTED-RUNTIME-OFFLINE.sh" "$PARTIAL"
mv -T "$PARTIAL" "$RELEASE"
```

Não inicie a candidata, não altere `/opt/crm-novo/current` e não execute migration neste gate.

## 5. Migration 66 — autorização exclusiva

Pré-condições: backup e restore isolado aprovados; staging inativo validado; 65 migrations anteriores
concluídas; somente a reversão histórica conhecida encerrada; zero migrations incompletas.

```bash
set -euo pipefail
RELEASE_ID=chat-pix-avulso1-fix6-APPROVED_SHA
RELEASE=/opt/crm-novo/releases/$RELEASE_ID
cd "$RELEASE/runtime/api"
MIG=prisma/migrations/20261216211500_chat_pix_avulso_attempt_lifecycle/migration.sql
test "$(sha256sum "$MIG" | awk '{print $1}')" = \
  2ea988d09706c70187b129a8a0d7229811ee4651640922a1d5eb5258b1a4f118
./node_modules/.bin/prisma migrate status
./node_modules/.bin/prisma migrate deploy
./node_modules/.bin/prisma migrate status
```

A migration contém `BEGIN`/`COMMIT`. Qualquer erro anterior ao `COMMIT` deve deixar zero objetos
parciais. Em falha: não use `migrate resolve --applied`, não edite `_prisma_migrations` e não tente
DDL manual. Capture erro, confirme rollback dos objetos da migration 66 e aguarde diagnóstico. Uma
entrada falha só pode ser marcada como rolled back sob autorização, depois de provar schema limpo.

## 6. Cutover da API

```bash
set -euo pipefail
SERVICE=crm-novo-api.service
RELEASE_ID=chat-pix-avulso1-fix6-APPROVED_SHA
RELEASE=/opt/crm-novo/releases/$RELEASE_ID
ROLLBACK="$(readlink -f /opt/crm-novo/current)"
printf '%s\n' "$ROLLBACK" > "$BACKUP_DIR/ROLLBACK_RELEASE.txt"
ln -s "$RELEASE" /opt/crm-novo/current.next
mv -Tf /opt/crm-novo/current.next /opt/crm-novo/current
systemctl restart "$SERVICE"
for n in $(seq 1 30); do
  curl -fsS --max-time 2 http://127.0.0.1:4334/health >/dev/null && break
  sleep 1
done
curl -fsS --max-time 2 http://127.0.0.1:4334/health >/dev/null
systemctl show "$SERVICE" -p ActiveState -p SubState -p MainPID -p NRestarts
journalctl -u "$SERVICE" --since '-5 minutes' --no-pager | tail -n 200
```

Capture POST com as consultas PRE. Billing e Recovery, inclusive schedulers, permanecem ativos.
Não gere cobrança, PIX ou mensagem durante a auditoria.

## 7. Rollback da aplicação sem desfazer a migration

O schema 66 permanece. A API anterior `b598176` lê o schema e ignora as tabelas novas; as FKs
protegem recebíveis auditados mesmo durante rollback. Não execute down migration e não restaure o
backup sobre dados posteriores à migração.

```bash
set -euo pipefail
SERVICE=crm-novo-api.service
ROLLBACK="$(cat "$BACKUP_DIR/ROLLBACK_RELEASE.txt")"
test -d "$ROLLBACK"
ln -s "$ROLLBACK" /opt/crm-novo/current.rollback
mv -Tf /opt/crm-novo/current.rollback /opt/crm-novo/current
systemctl restart "$SERVICE"
curl -fsS --max-time 3 http://127.0.0.1:4334/health >/dev/null
systemctl show "$SERVICE" -p MainPID -p NRestarts -p ActiveState -p SubState
```

Repita a auditoria como ROLLBACK. Preserve todos os dados criados após o backup; o dump é recurso de
desastre, não mecanismo normal de rollback da aplicação.

## 8. Web/Vercel — autorização independente

Somente após merge autorizado, monitore o deployment automático Production do projeto `crm-novo`.
Não duplique com deploy manual. Confirme commit/tree, domínio `crmnovo.ddns.net`, login e presença do
fluxo PIX avulso sem criar cobrança nem enviar mensagem.
