# CHAT-PIX-THIRD-PARTY1-FIX4 — runbook de release

Este documento não autoriza execução. Transferência, preflight, staging, cutover da API,
publicação Web/Vercel e rollback exigem autorizações independentes. A release não contém migration.
Billing, Recovery, cutoff, canário, schedulers, ambiente e releases anteriores devem ser preservados.

## 0. Transferência manual PC/WinSCP — autorização própria

No PC, valide a entrega baixada como usuário `open`:

```bash
cd CHAT-PIX-THIRD-PARTY1-FIX4-<SHORT>
sha256sum -c --strict SHA256SUMS
```

Envie pelo WinSCP, sem overwrite ou comando pós-transferência, exclusivamente para:

`/opt/crm-novo/incoming/chat-pix-third-party1-fix4-<SHORT>`

## 1. Preflight somente leitura — autorização própria

```bash
set -euo pipefail
PKG="/opt/crm-novo/incoming/chat-pix-third-party1-fix4-<SHORT>"
SERVICE="crm-novo-api.service"
CURRENT="$(readlink -f /opt/crm-novo/current)"
test -d "$PKG"
cd "$PKG"
sha256sum -c --strict SHA256SUMS
test "$(systemctl show "$SERVICE" -p ActiveState --value)" = active
test "$(systemctl show "$SERVICE" -p SubState --value)" = running
systemctl show "$SERVICE" -p MainPID -p NRestarts -p User -p Group -p ExecStart -p WorkingDirectory
printf 'CURRENT=%s\n' "$CURRENT"
stat -c '%U:%G|%a|%n' /opt/crm-novo/releases /opt/crm-novo/current
test ! -e "/opt/crm-novo/releases/chat-pix-third-party1-fix4-<SHORT>"
test "$(tar -xOf CHAT-PIX-THIRD-PARTY1-FIX4-<SHORT>-RUNTIME.tar.gz ./runtime/RELEASE-METADATA.txt | awk -F= '$1=="MIGRATION_COUNT"{print $2}')" = 65
ENV_FILE="$(systemctl show "$SERVICE" -p EnvironmentFiles --value | awk '{print $1}')"
test -f "$ENV_FILE"
sha256sum "$ENV_FILE"
```

Gere o checkpoint seguro antes do cutover sem imprimir credenciais:

```bash
set -euo pipefail
AUDIT_DIR="/opt/crm-novo/audits/chat-pix-third-party1-fix4-$(date -u +%Y%m%dT%H%M%SZ)"
install -d -o root -g root -m 0700 "$AUDIT_DIR"
set -a
. "$ENV_FILE"
set +a
export AUDIT_SCHEDULERS="${BILLING_SCHEDULER_ENABLED:-UNSET}|${RECOVERY_SCHEDULER_ENABLED:-UNSET}"
cd "$CURRENT/runtime/api"
/usr/local/bin/node <<'NODE' | tee "$AUDIT_DIR/PRE.json"
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
(async () => {
  const [billing, recovery, dispatches, migrations, chatPixEvents] = await Promise.all([
    prisma.billingAutomationSettings.findUnique({
      where: { scope: 'global' },
      select: { enabled: true, sendTime: true, sendIntervalSeconds: true, timezone: true },
    }),
    prisma.recoveryAutomationSettings.findUnique({
      where: { scope: 'global' },
      select: {
        enabled: true, activationCutoffAt: true, canaryDispatchId: true,
        canaryExpiresAt: true, sendTime: true, sendIntervalSeconds: true, timezone: true,
      },
    }),
    prisma.messageDispatch.groupBy({
      by: ['origin', 'status'],
      _count: { _all: true },
      orderBy: [{ origin: 'asc' }, { status: 'asc' }],
    }),
    prisma.$queryRawUnsafe(`SELECT COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL)::int AS completed,
      COUNT(*) FILTER (WHERE rolled_back_at IS NOT NULL)::int AS rolled_back
      FROM _prisma_migrations`),
    prisma.$queryRawUnsafe(`SELECT COUNT(*)::int AS total FROM client_events
      WHERE metadata->>'action' IN
      ('CHAT_PIX_UNCERTAIN_RESOLUTION','CHAT_PIX_RESEND_AUTHORIZED','CHAT_PIX_RESEND_AUTHORIZATION_CONSUMED')`),
  ]);
  console.log(JSON.stringify({
    capturedAt: new Date().toISOString(),
    schedulers: process.env.AUDIT_SCHEDULERS,
    billing,
    recovery,
    dispatches,
    migrations: migrations[0],
    chatPixEvents: chatPixEvents[0],
  }, null, 2));
})().finally(() => prisma.$disconnect());
NODE
sha256sum "$AUDIT_DIR/PRE.json" > "$AUDIT_DIR/PRE.json.sha256"
```

STOP em hash divergente, serviço instável, destino existente, migration diferente de 65, scheduler
inesperado ou qualquer divergência de Billing/Recovery/cutoff/canário frente ao estado aprovado.

## 2. Staging inativo — autorização própria

```bash
set -euo pipefail
PKG="/opt/crm-novo/incoming/chat-pix-third-party1-fix4-<SHORT>"
RELEASE="/opt/crm-novo/releases/chat-pix-third-party1-fix4-<SHORT>"
PARTIAL="${RELEASE}.partial"
test ! -e "$RELEASE"
test ! -e "$PARTIAL"
install -d -o root -g crmnovo -m 0750 "$PARTIAL"
tar -xzf "$PKG/CHAT-PIX-THIRD-PARTY1-FIX4-<SHORT>-RUNTIME.tar.gz" -C "$PARTIAL"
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

Confirme que `current`, PID, NRestarts, unit, ambiente e release anterior não mudaram. Não inicie a
candidata e não execute `prisma migrate`.

## 3. Cutover atômico da API — autorização própria

```bash
set -euo pipefail
SERVICE="crm-novo-api.service"
RELEASE="/opt/crm-novo/releases/chat-pix-third-party1-fix4-<SHORT>"
AUDIT_DIR="<CAMINHO_EXATO_DO_AUDIT_DIR_CRIADO_NO_PREFLIGHT>"
ROLLBACK="$(readlink -f /opt/crm-novo/current)"
test -f "$AUDIT_DIR/PRE.json"
printf '%s\n' "$ROLLBACK" > "$AUDIT_DIR/ROLLBACK_RELEASE.txt"
test -d "$RELEASE/runtime/api"
test "$(systemctl show "$SERVICE" -p ActiveState --value)" = active
test "$(systemctl show "$SERVICE" -p SubState --value)" = running
ln -s "$RELEASE" /opt/crm-novo/current.next
mv -Tf /opt/crm-novo/current.next /opt/crm-novo/current
systemctl restart "$SERVICE"
```

Não altere unit, drop-ins, ambiente, banco, Billing ou Recovery.

## 4. Health e auditoria pós-cutover — mesma janela, sem envio

```bash
set -euo pipefail
SERVICE="crm-novo-api.service"
AUDIT_DIR="<CAMINHO_EXATO_DO_AUDIT_DIR_CRIADO_NO_PREFLIGHT>"
ENV_FILE="$(systemctl show "$SERVICE" -p EnvironmentFiles --value | awk '{print $1}')"
test -f "$AUDIT_DIR/PRE.json"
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

Capture o mesmo conjunto após o cutover:

```bash
set -a
. "$ENV_FILE"
set +a
export AUDIT_SCHEDULERS="${BILLING_SCHEDULER_ENABLED:-UNSET}|${RECOVERY_SCHEDULER_ENABLED:-UNSET}"
cd /opt/crm-novo/current/runtime/api
/usr/local/bin/node <<'NODE' | tee "$AUDIT_DIR/POST.json"
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
(async () => {
  const [billing, recovery, dispatches, migrations, chatPixEvents] = await Promise.all([
    prisma.billingAutomationSettings.findUnique({
      where: { scope: 'global' },
      select: { enabled: true, sendTime: true, sendIntervalSeconds: true, timezone: true },
    }),
    prisma.recoveryAutomationSettings.findUnique({
      where: { scope: 'global' },
      select: {
        enabled: true, activationCutoffAt: true, canaryDispatchId: true,
        canaryExpiresAt: true, sendTime: true, sendIntervalSeconds: true, timezone: true,
      },
    }),
    prisma.messageDispatch.groupBy({
      by: ['origin', 'status'],
      _count: { _all: true },
      orderBy: [{ origin: 'asc' }, { status: 'asc' }],
    }),
    prisma.$queryRawUnsafe(`SELECT COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL)::int AS completed,
      COUNT(*) FILTER (WHERE rolled_back_at IS NOT NULL)::int AS rolled_back
      FROM _prisma_migrations`),
    prisma.$queryRawUnsafe(`SELECT COUNT(*)::int AS total FROM client_events
      WHERE metadata->>'action' IN
      ('CHAT_PIX_UNCERTAIN_RESOLUTION','CHAT_PIX_RESEND_AUTHORIZED','CHAT_PIX_RESEND_AUTHORIZATION_CONSUMED')`),
  ]);
  console.log(JSON.stringify({
    capturedAt: new Date().toISOString(),
    schedulers: process.env.AUDIT_SCHEDULERS,
    billing,
    recovery,
    dispatches,
    migrations: migrations[0],
    chatPixEvents: chatPixEvents[0],
  }, null, 2));
})().finally(() => prisma.$disconnect());
NODE
sha256sum "$AUDIT_DIR/POST.json" > "$AUDIT_DIR/POST.json.sha256"
/usr/local/bin/node - "$AUDIT_DIR/PRE.json" "$AUDIT_DIR/POST.json" <<'NODE'
const fs = require('node:fs');
const [prePath, postPath] = process.argv.slice(2);
const pre = JSON.parse(fs.readFileSync(prePath, 'utf8'));
const post = JSON.parse(fs.readFileSync(postPath, 'utf8'));
delete pre.capturedAt;
delete post.capturedAt;
if (JSON.stringify(pre) !== JSON.stringify(post)) {
  console.error('STOP_MUTABLE_STATE_CHANGED');
  process.exit(1);
}
console.log('POST_DEPLOY_MUTABLE_STATE_UNCHANGED');
NODE
```

STOP e rollback se Billing, Recovery, cutoff, canário, schedulers, contagens de dispatches,
migrations ou eventos CHAT-PIX mudarem. O health check não autoriza gerar PIX nem enviar WhatsApp.

## 5. Publicação Web/Vercel — autorização separada

No PC, a partir do source archive validado e sem copiar `.env` da VPS:

```bash
set -euo pipefail
tar -xzf CHAT-PIX-THIRD-PARTY1-FIX4-<SHORT>-SOURCE.tar.gz
cd crm-novo-<SHORT>/apps/web
vercel pull --yes --environment=production --scope opendev1
vercel build --prod
vercel deploy --prebuilt --scope opendev1
```

O comando acima cria preview. A promoção produtiva exige autorização separada:

```bash
vercel deploy --prebuilt --prod --scope opendev1
```

Valide login, atendimento e modal PIX sem gerar cobrança, PIX ou mensagem real.

## 6. Rollback da API — autorização de emergência

```bash
set -euo pipefail
SERVICE="crm-novo-api.service"
AUDIT_DIR="<CAMINHO_EXATO_DO_AUDIT_DIR_CRIADO_NO_PREFLIGHT>"
ROLLBACK="$(cat "$AUDIT_DIR/ROLLBACK_RELEASE.txt")"
test -d "$ROLLBACK/runtime/api"
ln -s "$ROLLBACK" /opt/crm-novo/current.rollback
mv -Tf /opt/crm-novo/current.rollback /opt/crm-novo/current
systemctl restart "$SERVICE"
curl --fail --silent --show-error --retry 30 --retry-delay 1 \
  http://127.0.0.1:3001/health >/dev/null
test "$(readlink -f /opt/crm-novo/current)" = "$ROLLBACK"
```

Repita o checkpoint pós-rollback e exija igualdade com `PRE.json`. Não reverta banco: FIX4 não
contém migration. Preserve a release substituída para auditoria. Rollback Web é uma autorização
Vercel independente para promover o deployment anterior aprovado.
