# WHATSAPP_GROUPS1 — final gate e homologação fail-closed

Este runbook prepara transferência e validação. Ele não autoriza migration, ativação de flags,
restart, deploy, chamadas KiraGo, produção, push ou merge.

## 1. Invariantes

- Node obrigatório: `v22.16.0`.
- PostgreSQL compatível: `12.22` com `pgcrypto` já disponível.
- O candidato deve declarar schema 74 e carregar os inspetores compilados de Auth 68, PIX 71 e
  Grupos 71–74.
- `PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED=false` permanece obrigatório.
- Todas as flags `WHATSAPP_GROUPS_*_ENABLED` começam em `false`.
- Migrations 1–74 são imutáveis. Divergência de checksum, migration incompleta ou objetos
  parciais produz `STOP`.
- Schema 74 é aditivo. A contingência desabilita o módulo; nunca desfaz migrations 72–74.
- Resultado remoto incerto nunca autoriza repetição automática.

## 2. Artefatos esperados

- `WHATSAPP-GROUPS1-CANDIDATE-<COMMIT>.tar.gz`
- `WHATSAPP-GROUPS1-CONTINGENCY-<COMMIT>.tar.gz`
- `WHATSAPP-GROUPS1-SOURCE-<COMMIT>.tar.gz`
- `WHATSAPP-GROUPS1-<COMMIT>.bundle`
- este runbook e o relatório de validação;
- `SHA256SUMS` e `SHA256SUMS.sha256`.

O runtime `candidate` não habilita grupos sozinho. O runtime `contingency` força todas as flags
de grupos para `false`, preservando o mesmo código de Auth, PIX, FIX4 e o mesmo schema 74.

## 3. Gate de transferência

1. Baixe os artefatos para o PC e valide:

   ```bash
   sha256sum -c SHA256SUMS
   sha256sum -c SHA256SUMS.sha256
   ```

2. Extraia cada runtime em diretório novo. Nunca sobreponha a release ativa.
3. Dentro do runtime extraído, valide `RELEASE-CONTENTS-SHA256SUMS` com `sha256sum -c`.
4. Se a rota aprovada for PC/WinSCP, envie apenas para um diretório vazio e novo, com overwrite e
   comandos pós-transferência desabilitados. No destino, rejeite symlinks inesperados, arquivos
   world-writable, inventário diferente ou qualquer checksum divergente.
5. Transferência verificada não autoriza executar conteúdo, migration ou restart.

## 4. Preflight read-only do schema

Com `DATABASE_URL` apontando para o banco autorizado e uma conta somente leitura:

```bash
./PRECHECK-SCHEMA.sh
```

Resultados obrigatórios:

- Auth: `SCHEMA_68_CONFIRMED`;
- PIX: `SCHEMA_71_CONFIRMED`;
- Grupos antes da migration: `SCHEMA_71_CONFIRMED`, ou depois: `SCHEMA_74_CONFIRMED`.

`SCHEMA_72_CONFIRMED` e `SCHEMA_73_CONFIRMED` são reconhecidos apenas para diagnóstico e devem
parar o cutover. `INCOMPATIBLE_OR_PARTIAL`, checksum divergente, migration falha ou inspector sem
resultado são `STOP`.

O inspetor executa `SET TRANSACTION READ ONLY`; ele não substitui backup, ensaio de restore ou a
autorização separada para `prisma migrate deploy`.

## 5. Gate futuro de migration 71→74

Somente após autorização específica:

1. confirmar backup/restore conforme a política operacional;
2. confirmar `pgcrypto` no PostgreSQL 12.22;
3. manter aplicação antiga parada no corte;
4. executar `./api/node_modules/.bin/prisma migrate deploy --schema=api/prisma/schema.prisma`;
5. repetir `./PRECHECK-SCHEMA.sh` e exigir `SCHEMA_74_CONFIRMED`;
6. não iniciar o runtime se o inspetor falhar.

Não use `migrate dev`, `db push`, SQL manual ou resolução artificial da tabela
`_prisma_migrations`.

## 6. Baseline antes do primeiro start

No ambiente do candidato:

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

Preserve todos os demais valores existentes. Não substitua segredos, Auth, configurações PIX,
Billing, Recovery, Indicações ou FIX4.

## 7. Homologação gradual por conexão e modalidade

As flags são globais. Portanto, homologação “por conexão” exige ambiente/tenant operacionalmente
isolado contendo somente a conexão aprovada. Não habilite flags em um ambiente multi-conexão
esperando uma allowlist inexistente. Registre o UUID da conexão, operador, janela e modalidade.

Cada etapa exige autorização e checkpoint independente; volte todas as flags de grupos para
`false` ao fim da janela:

1. **Descoberta read-only:** `WHATSAPP_GROUPS_ENABLED=true`; demais flags `false`.
2. **Recepção efêmera:** adicionar `WHATSAPP_GROUPS_RECEIVE_ENABLED=true`, mantendo persistence e
   cleanup `false`. Confirmar `REALTIME_ONLY` sem conteúdo no PostgreSQL.
3. **Persistência controlada:** habilitar persistence e cleanup, com retenção definida no grupo;
   provar TTL, quota, lacunas e limpeza em lote.
4. **Texto:** habilitar apenas `SEND_TEXT`; provar dedupe e timeout incerto sem reenvio.
5. **Mídia:** habilitar `SEND_MEDIA`, depois `SEND_STICKER`, e por último download. Confirmar cache
   privado, TTL, quotas, autorização por conexão+grupo+mensagem e ausência de `MediaKey` na saída.
6. **Administração:** habilitar uma flag por vez: create, participants, edit e leave. Remoção,
   rebaixamento e saída exigem confirmação explícita.

Nunca habilite recepção, envio, mídia e administração simultaneamente no primeiro ciclo.

## 8. STOP conditions

- qualquer flag de grupos ativa antes da janela aprovada;
- worker PIX diferente de `false`;
- schema diferente de 71 ou 74, checksum divergente ou objeto parcial;
- conexão, membership, identidade ou papel administrativo não comprovado;
- duplicidade, concorrência ou resultado incerto sem reconciliação;
- SSE que sobreviva à revogação/logout;
- crescimento de memória acima das quotas, cache vencido ainda acessível ou retenção ampliada por
  mensagem temporária;
- Base64/binário no banco, URL arbitrária aceita, `MediaKey` em log/resposta ou download cruzado;
- alteração observada em atendimento individual, Auth, PIX/FIX4, Billing, Recovery ou Indicações.

## 9. Contingência específica do módulo de grupos

Para defeito isolado de grupos:

1. interrompa a homologação e preserve evidências sanitizadas;
2. marque operações `UNCERTAIN` para consulta, nunca para reenvio;
3. desligue todas as flags de grupos;
4. reinicie, se separadamente autorizado, com o runtime `contingency`;
5. execute os três inspetores e smoke tests de Auth, atendimento individual e PIX/FIX4;
6. não remova tabelas, tipos, índices ou migrations 72–74;
7. não apague mensagens, operações administrativas ou cache como forma de “correção”. O cache
   privado expira por TTL e quota.

Se Auth, PIX/FIX4 ou atendimento individual também estiverem afetados, esta contingência não é
suficiente: declare `STOP` e use o runbook específico do domínio afetado.

## 10. Evidência mínima por janela

- commit, tree, hashes do runtime e do manifest;
- schema antes/depois e checksums 72–74;
- conexão e modalidades autorizadas;
- flags antes/durante/depois;
- contagem de mensagens, bytes de cache, expirações, dedupes e operações incertas;
- resultado das suítes/smokes de Auth, atendimento individual e PIX/FIX4;
- confirmação de que não houve push, merge, deploy não autorizado ou chamada real fora da janela.
