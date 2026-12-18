# REFERRAL_MANAGEMENT1_FIX2 — relatório local

## Resultado

O rollback posterior à migration 67 deixa de depender de contagens mutáveis. A API legada
`61977f9cd6ca6d23b4b08606db2bf20f52480c77` é sempre proibida depois do `COMMIT` da migration. O
único rollback de aplicação previsto é um runtime de contingência schema-67-aware preparado junto do
candidato.

## Runtimes

- candidato: entrypoint `dist/src/main-referral-candidate.js`, força modo `NORMAL`;
- contingência: entrypoint `dist/src/main-referral-contingency.js`, força modo
  `SCHEMA67_CONTINGENCY_READ_ONLY`;
- ambos são gerados do mesmo commit e tree por
  `scripts/release/prepare-referral-management1-runtimes.sh`;
- cada archive contém identidade, entrypoint, manifesto interno e proibição explícita do runtime
  legado;
- o manifesto externo `SHA256SUMS` sela candidato, contingência e source archive.

No runtime de contingência, consultas permanecem disponíveis. Criação, edição, cancelamento,
exclusão e aplicação de benefício retornam `503 / REFERRAL_CONTINGENCY_READ_ONLY`. Hooks indiretos
chamados por pagamentos, ativação e cancelamento de clientes não alteram Indicações e não propagam
falha para os demais módulos.

## Janela migration → cutover

Os dois runtimes devem estar extraídos e validados antes da migration. A API é parada e drenada antes
da migration 67 e permanece parada até o candidato entrar. Falha transacional da migration permite
voltar ao schema/runtime anterior; sucesso da migration proíbe definitivamente `61977f9`. Falha do
candidato depois do `COMMIT` troca somente a aplicação para a contingência schema-aware.

Não há lock global persistente e nenhuma flag de Billing/Recovery é alterada.

## Evidências direcionadas

- contratos unitários: perfis imutáveis, validação de ambiente, bloqueio explícito e no-op dos hooks;
- PostgreSQL 12.22 real: instalação limpa com 67 migrations e 23/23 casos;
- sequência real: qualificação paga → soft delete → recriação → benefício → contingência;
- a predecessora permaneceu arquivada e sem evidência; a sucessora manteve a única
  `qualificationReceivableId` e ficou `REWARDED`;
- consultas funcionaram na contingência; tentativa de criação retornou 503; hooks indiretos não
  alteraram registros ou eventos;
- o preflight retornou sempre `legacyRuntimeSafe=false`, `DIAGNOSTIC_ONLY` e
  `SCHEMA_67_AWARE_CONTINGENCY_REQUIRED`.
- startup real pelo entrypoint de contingência sobre PostgreSQL 12.22/67 migrations: health 200 e
  carregamento integral da API, com schedulers de Billing/Recovery mantidos nas flags fornecidas;
- workflow oficial: audit sem vulnerabilidade alta, Prisma generate/validate, format, lint,
  typecheck, API 2.158, Web 872, Shared 9 e builds aprovados;
- cinco avisos Web preexistentes de `<img>` permaneceram fora do diff.

## Preservação

- migration 67 não foi alterada;
- as 66 migrations anteriores permanecem byte a byte;
- transferência A→B→C, locks e guardas `deletedAt: null` do FIX1 permanecem;
- Billing, Recovery, PIX, recebíveis, vencimentos, provedores, FORM_FIX1 e CHAT_COMPOSER_UX1 não
  tiveram lógica alterada.
