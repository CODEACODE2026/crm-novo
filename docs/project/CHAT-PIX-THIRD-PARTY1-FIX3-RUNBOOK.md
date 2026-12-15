# CHAT-PIX-THIRD-PARTY1-FIX3 — runbook de release

Este documento não autoriza nenhuma etapa. Transferência, preflight, staging, cutover da API,
publicação Web/Vercel, auditoria e rollback exigem autorizações independentes. Não há migration.
Billing, Recovery, cutoff, canário, scheduler, arquivos de ambiente e releases anteriores devem
permanecer byte a byte inalterados.

## 0. Transferência manual PC/WinSCP — autorização própria

No PC, baixe o diretório de entrega como usuário `open` e valide antes do upload:

```bash
cd CHAT-PIX-THIRD-PARTY1-FIX3-<SHORT>
sha256sum -c --strict SHA256SUMS
```

Pelo WinSCP, envie exclusivamente para um diretório novo e vazio:

`/opt/crm-novo/incoming/chat-pix-third-party1-fix3-<SHORT>`

Desabilite overwrite e comandos pós-transferência. Não use download remoto, SCP ou rsync. Pare
após o upload; transferência não autoriza execução.

## 1. Preflight somente leitura — autorização própria

Execute como `root` na VPS, substituindo `<SHORT>` pelo identificador da entrega aprovada:

```bash
set -euo pipefail
PKG="/opt/crm-novo/incoming/chat-pix-third-party1-fix3-<SHORT>"
SERVICE="crm-novo-api.service"
test -d "$PKG"
cd "$PKG"
sha256sum -c --strict SHA256SUMS
test "$(systemctl show "$SERVICE" -p ActiveState --value)" = active
test "$(systemctl show "$SERVICE" -p SubState --value)" = running
systemctl show "$SERVICE" -p MainPID -p NRestarts -p User -p Group -p ExecStart -p WorkingDirectory
readlink -f /opt/crm-novo/current
stat -c '%U:%G|%a|%n' /opt/crm-novo/releases /opt/crm-novo/current
test ! -e "/opt/crm-novo/releases/chat-pix-third-party1-fix3-<SHORT>"
test "$(tar -xOf CHAT-PIX-THIRD-PARTY1-FIX3-<SHORT>-RUNTIME.tar.gz ./runtime/RELEASE-METADATA.txt | awk -F= '$1=="MIGRATION_COUNT"{print $2}')" = 65
```

Registre `readlink`, PID, `NRestarts` e o SHA do ambiente sem imprimir segredos:

```bash
ENV_FILE="$(systemctl show "$SERVICE" -p EnvironmentFiles --value | awk '{print $1}')"
test -f "$ENV_FILE"
sha256sum "$ENV_FILE"
```

STOP em hash divergente, serviço instável, destino preexistente, identidade diferente, migration
distinta de 65 ou alteração de Billing/Recovery/scheduler constatada pelo checkpoint aprovado.

## 2. Staging inativo — autorização própria

```bash
set -euo pipefail
PKG="/opt/crm-novo/incoming/chat-pix-third-party1-fix3-<SHORT>"
RELEASE="/opt/crm-novo/releases/chat-pix-third-party1-fix3-<SHORT>"
PARTIAL="${RELEASE}.partial"
test ! -e "$RELEASE"
test ! -e "$PARTIAL"
install -d -o root -g crmnovo -m 0750 "$PARTIAL"
tar -xzf "$PKG/CHAT-PIX-THIRD-PARTY1-FIX3-<SHORT>-RUNTIME.tar.gz" -C "$PARTIAL"
install -d -o root -g crmnovo -m 0750 "$PARTIAL/apps"
ln -s ../runtime/api "$PARTIAL/apps/api"
chown -h root:crmnovo "$PARTIAL/apps/api"
find "$PARTIAL" -xdev -type d -exec chown root:crmnovo {} + -exec chmod 0750 {} +
find "$PARTIAL" -xdev -type f -exec chown root:crmnovo {} + -exec chmod 0640 {} +
chmod 0750 "$PARTIAL/operations/VALIDATE-EXTRACTED-RUNTIME-OFFLINE.sh"
runuser -u crmnovo -- env NODE_BIN=/usr/local/bin/node \
  "$PARTIAL/operations/VALIDATE-EXTRACTED-RUNTIME-OFFLINE.sh" "$PARTIAL"
test "$(readlink "$PARTIAL/apps/api")" = ../runtime/api
test "$(readlink -f "$PARTIAL/apps/api")" = "$PARTIAL/runtime/api"
mv -T "$PARTIAL" "$RELEASE"
```

Confirme que `current`, PID, `NRestarts`, unit, environment e release anterior não mudaram. Não
inicie a candidata e não execute Prisma migrate.

## 3. Cutover atômico da API — autorização própria

Capture o rollback antes da troca e recalcule os gates mutáveis:

```bash
set -euo pipefail
SERVICE="crm-novo-api.service"
RELEASE="/opt/crm-novo/releases/chat-pix-third-party1-fix3-<SHORT>"
ROLLBACK="$(readlink -f /opt/crm-novo/current)"
test -d "$RELEASE/runtime/api"
test "$(systemctl show "$SERVICE" -p ActiveState --value)" = active
test "$(systemctl show "$SERVICE" -p SubState --value)" = running
ln -s "$RELEASE" /opt/crm-novo/current.next
mv -Tf /opt/crm-novo/current.next /opt/crm-novo/current
systemctl restart "$SERVICE"
```

Não execute migration. Não altere a unit, drop-ins ou ambiente.

## 4. Health e auditoria pós-cutover — mesma janela, sem envio

```bash
set -euo pipefail
SERVICE="crm-novo-api.service"
for attempt in $(seq 1 30); do
  curl --fail --silent --show-error --max-time 2 http://127.0.0.1:3001/health >/dev/null && break
  sleep 1
done
curl --fail --silent --show-error --max-time 2 http://127.0.0.1:3001/health >/dev/null
test "$(systemctl show "$SERVICE" -p ActiveState --value)" = active
test "$(systemctl show "$SERVICE" -p SubState --value)" = running
systemctl show "$SERVICE" -p MainPID -p NRestarts
readlink -f /opt/crm-novo/current
journalctl -u "$SERVICE" --since '-5 minutes' --no-pager | tail -n 200
```

Audite pelos checkpoints aprovados: Billing=true; Recovery, scheduler e canário inalterados; nenhum
envio PIX/WhatsApp; providers financeiros preservados; nenhuma migration pendente. Qualquer
divergência é STOP e aciona rollback da aplicação.

## 5. Publicação Web/Vercel — autorização separada

Execute no PC a partir do source archive verificado, com a identidade Vercel já autenticada. Não
copie `.env` da VPS:

```bash
set -euo pipefail
tar -xzf CHAT-PIX-THIRD-PARTY1-FIX3-<SHORT>-SOURCE.tar.gz
cd crm-novo-<SHORT>/apps/web
vercel pull --yes --environment=production --scope opendev1
vercel build --prod
vercel deploy --prebuilt --scope opendev1
```

O último comando cria o preview para validação. A promoção produtiva exige nova autorização:

```bash
vercel deploy --prebuilt --prod --scope opendev1
```

Registre as URLs e valide login, atendimento e abertura do modal sem gerar PIX nem enviar mensagem.

## 6. Rollback da API — autorização de emergência

Use exatamente o valor `ROLLBACK` capturado antes do cutover:

```bash
set -euo pipefail
SERVICE="crm-novo-api.service"
ROLLBACK="/opt/crm-novo/releases/<RELEASE_ANTERIOR_CAPTURADA>"
test -d "$ROLLBACK/runtime/api"
ln -s "$ROLLBACK" /opt/crm-novo/current.rollback
mv -Tf /opt/crm-novo/current.rollback /opt/crm-novo/current
systemctl restart "$SERVICE"
curl --fail --silent --show-error --retry 30 --retry-delay 1 \
  http://127.0.0.1:3001/health >/dev/null
test "$(readlink -f /opt/crm-novo/current)" = "$ROLLBACK"
```

Não reverta banco: FIX3 não contém migration. Preserve a release falha para auditoria. Rollback Web
é uma autorização Vercel independente para promover o deployment anterior aprovado.
