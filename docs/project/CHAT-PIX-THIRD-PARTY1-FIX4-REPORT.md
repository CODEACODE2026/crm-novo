# CHAT-PIX-THIRD-PARTY1-FIX4 — relatório técnico

## Veredito

Implementação local concluída. Não houve acesso a produção/KiraGo, envio real, push, merge,
deploy ou migration. A identidade final do commit, tree e hashes dos artefatos é registrada no
inventário externo da entrega imutável.

## Correção dos STOPs

- A chamada `sendButtons`/`sendPixPayment`/`sendText` do fluxo explícito ocorre fora de qualquer
  `$transaction`; nenhuma conexão ou advisory lock PostgreSQL permanece retido durante HTTP.
- Reserva, ativação da tentativa, finalização, auditoria e marcação de incerteza usam transações
  curtas e serialização apenas enquanto alteram estado local.
- A tentativa recebe `attemptId` persistente. A finalização para `SENT` exige simultaneamente
  `id + PROCESSING + attemptCode`; retorno tardio perde a condição e não sobrescreve resolução.
- P2028, P1017, timeout HTTP, restart e falha pós-provider deixam `PROCESSING` ou
  `CHAT_PIX_REMOTE_OUTCOME_UNKNOWN`, ambos bloqueantes e não retentáveis.
- O marcador `CHAT_PIX_PRE_PROVIDER_RESERVED` distingue uma reserva FIX4 comprovadamente anterior
  ao provider. `CONFIRMED_NOT_SENT` só é permitido nesse estado. `PENDING` legado sem marcador não
  é tratado como prova.
- Após possível chamada remota, operador pode registrar `CONFIRMED_SENT` ou `STILL_UNKNOWN`; não
  pode liberar retry por declaração de não envio. Como o contrato atual do KiraGo não oferece prova
  conclusiva de não entrega e impossibilidade de entrega tardia, o bloqueio conservador permanece.
- Reenvio intencional continua exigindo autorização criptografada, curta, contextual e consumida
  atomicamente. Resultado incerto pendente não pode ser contornado.

## Preservações

- POST legado `send-whatsapp` sem body continua no ramo anterior e fora das novas barreiras.
- Billing, Recovery, cutoff, canário, schedulers e providers financeiros não foram alterados.
- FastFlow, FastPay, FastPix e Mercado Pago não tiveram contratos ou arquivos modificados.
- Prisma schema e as 65 migrations permanecem byte a byte sem nova migration.
- Artefatos FIX1, FIX2 e FIX3 não foram modificados.

## Arquivos alterados

- `apps/api/src/whatsapp/whatsapp.service.ts`
- `apps/api/src/whatsapp/whatsapp.service.test.ts`
- `apps/api/src/whatsapp/whatsapp-international-postgres.test.ts`
- `apps/web/src/components/whatsapp/ConversationPixModal.tsx`
- `apps/web/src/components/whatsapp/ConversationPixModal.test.ts`
- `apps/web/src/lib/crm-api.ts`
- `docs/project/CHAT-PIX-THIRD-PARTY1-FIX4-RUNBOOK.md`
- `docs/project/CHAT-PIX-THIRD-PARTY1-FIX4-REPORT.md`

## Evidências de teste

- WhatsAppService focado: 505/505.
- API completa: 2.132 aprovados; 121 PostgreSQL opcionais ignorados no modo unitário.
- Web completa: 863/863; teste do modal FIX4 reexecutado após o marcador conservador.
- Shared: 9/9.
- PostgreSQL 12.22 isolado: 65 migrations concluídas, 0 revertidas, 9/9 testes; socket privado,
  TCP desativado, cluster e porta removidos após a prova.
- Casos específicos: P2028, P1017, timeout HTTP, provider pendente sem transação, disponibilidade
  concorrente do pool, retorno tardio, restart persistente, replay, concorrência e falha de
  persistência.
- Typecheck API/Web/Shared: PASS.
- ESLint: PASS, com cinco avisos `<img>` preexistentes e fora do diff.
- Build API/Web/Shared: PASS.
- `git diff --check`: PASS.

## Operação

O runbook FIX4 contém comandos separados para transferência PC/WinSCP, preflight read-only,
staging inativo, validação offline, cutover atômico, restart, health, publicação Web/Vercel,
auditoria e rollback. Os checkpoints PRE/POST/rollback comparam Billing, Recovery, cutoff, canário,
schedulers, dispatches, eventos CHAT-PIX e histórico Prisma sem imprimir credenciais.

Nenhuma etapa operacional está autorizada por este relatório.
