# PIX_UNCERTAIN_RECOVERY1 — Release runbook

## Invariantes e ativação

- Migrations 1–71 são imutáveis; 69, 70 e 71 são exclusivamente aditivas.
- A primeira implantação exige `PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED=false`.
- O worker nunca cria ou repete cobrança externa. Sua ativação futura exige autorização separada.
- Mercado Pago `PRODUCTION`, FastFlow, FastPay e FastPix permanecem em revisão administrativa PHASE2.
- Nenhum runtime anterior ao schema 71 é rollback válido: ele desconhece reservas incertas, revisões, leases e webhooks órfãos.

## EnvironmentFile — inclusão atômica e verificável

Com API parada, defina `env_file` para o caminho já usado pelo serviço. Não execute estes comandos sem a autorização de cutover.

```bash
test -f "$env_file" && test ! -L "$env_file"
backup="${env_file}.pre-pix-uncertain-$(date -u +%Y%m%dT%H%M%SZ)"
cp --preserve=mode,ownership,timestamps -- "$env_file" "$backup"
tmp="$(mktemp --tmpdir="$(dirname "$env_file")" .pix-env.XXXXXX)"
awk '!/^PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED=/' "$env_file" > "$tmp"
printf '%s\n' 'PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED=false' >> "$tmp"
chown --reference="$env_file" "$tmp"
chmod --reference="$env_file" "$tmp"
test "$(grep -c '^PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED=false$' "$tmp")" -eq 1
diff -u <(grep -v '^PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED=' "$env_file") <(grep -v '^PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED=' "$tmp")
mv -T -- "$tmp" "$env_file"
test "$(stat -c '%u:%g:%a' "$env_file")" = "$(stat -c '%u:%g:%a' "$backup")"
```

O `diff` deve estar vazio. Guarde o backup até o pós-cutover e nunca registre o conteúdo do EnvironmentFile em evidência.

## Preflight e COMMIT incerto

Defina as engines seladas do archive e execute apenas os CLIs locais:

```bash
export PRISMA_QUERY_ENGINE_LIBRARY="$PWD/prisma-engines/libquery_engine-debian-openssl-1.1.x.so.node"
export PRISMA_SCHEMA_ENGINE_BINARY="$PWD/prisma-engines/schema-engine-debian-openssl-1.1.x"
node dist/src/operations/inspect-pix-schema71.js
./node_modules/.bin/prisma migrate status --schema=prisma/schema.prisma
```

O inspetor compara checksum, ordem e estrutura e retorna somente:

- `SCHEMA_68_CONFIRMED`: nenhuma das três migrations foi aplicada;
- `SCHEMA_69_CONFIRMED`: somente 69 está integralmente confirmada;
- `SCHEMA_70_CONFIRMED`: 69 e 70 estão integralmente confirmadas;
- `SCHEMA_71_CONFIRMED`: as três estão integralmente confirmadas;
- `INCOMPATIBLE_OR_PARTIAL` (exit 2): estado parcial, divergente ou incompatível.

Após perda de conexão ou COMMIT incerto, mantenha todos os runtimes parados. Reexecute inspetor e `migrate status`; nunca infira falha e nunca repita migration manualmente. `prisma migrate deploy` pode continuar apenas a partir de um estado confirmado 68, 69 ou 70. Em estado parcial, pare e reconcilie o banco autoritativamente.

## Cutover e verificações

1. Prove backup/restauração e identidade do archive.
2. Pare o runtime anterior e confirme worker `false`.
3. Execute `prisma migrate deploy`, `migrate status` e o inspetor até `SCHEMA_71_CONFIRMED`.
4. Inicie o candidato e confirme health, autenticação revogável, Billing, Recovery, PIX, WhatsApp e Indicações.
5. Confirme que worker/scheduler não iniciou e que nenhuma chamada de criação externa ocorreu.
6. Valide consulta/adoção administrativa somente com fixture autorizada; não altere os quatro casos históricos automaticamente.

## Contingência e rollback financeiro

Não reverta schema 69–71. A contingência empacotada é schema-71-aware, mantém Auth schema 68, PIX fail-closed e Indicações FIX4 em `CONTINGENCY`.

Se o defeito for restrito a Indicações, ative a contingência e drene o fence conforme o runbook FIX4. Se houver suspeita de defeito financeiro compartilhado, **a contingência de Indicações não basta**: pare candidato e contingência, mantenha o worker desligado, bloqueie novas gerações PIX no perímetro operacional, preserve webhooks autenticados/auditoria e faça reconciliação read-only antes de autorizar qualquer retomada. Não iniciar runtime antigo e não liberar nova cobrança quando a existência externa for incerta.

Recuperação administrativa PHASE2 permanece disponível com worker desligado. Recebível `PAGO` aceita apenas vínculo histórico/divergência auditável: nenhuma segunda baixa, benefício, renovação, reativação ou envio automático de PIX.
