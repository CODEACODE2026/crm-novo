# CHAT-PIX-AVULSO1-FIX3 REPORT

## Identidade e escopo

- Base: `bfda733976f575dd7a8216de6e2c8df3d9b2d52b`.
- Migration preservada: `20261216211500_chat_pix_avulso_attempt_lifecycle` (migration 66).
- Nenhuma migration, schema Prisma, workflow ou dependência foi alterado.
- Commit e tree finais: registrados na entrega técnica após a selagem local.

## Correções

### Descarte seguro de rascunho

- Endpoint: `POST /manual-charge-attempts/:id/discard-draft`.
- Exige confirmação e justificativa autenticadas.
- Aceita somente `DRAFT` com `receivableId = null` e `payloadFingerprint = null`.
- Usa o advisory lock da conversa dentro de transação curta.
- Fecha a tentativa, cria o sucessor e grava os eventos append-only atomicamente.
- A corrida descarte versus criação possui um único vencedor: criação vencedora impede descarte; descarte vencedor impede a tentativa antiga de criar recebível.

### Venda posterior financeiramente idêntica

- Endpoint: `POST /manual-charge-attempts/:id/authorize-identical`.
- A autorização é contextual ao sucessor, predecessor, fingerprint e operador.
- Validade: 10 minutos.
- O evento append-only registra operador, justificativa, predecessor, fingerprint e expiração.
- Uma autorização ativa impede autorização concorrente por outro operador.
- O consumo ocorre quando o sucessor `DRAFT` vira `CHARGE_CREATED`, sob o mesmo lock; depois disso, endpoint e replay não podem reutilizá-la.
- Sem autorização válida, o bloqueio padrão de fingerprint idêntico permanece.
- PIX ou dispatch FIX4 incerto no predecessor bloqueia a autorização.

## Interface

- Exibe a cobrança anterior com descrição, valor e vencimento.
- Permite reutilizar a cobrança anterior em vez de criar outra.
- Exige confirmação explícita para uma venda nova com dados idênticos.
- Oferece `Descartar rascunho` apenas antes da primeira tentativa de criação.
- Mantém somente a referência opaca da tentativa no navegador.

## Validação

- PostgreSQL 12.22 descartável, socket privado e TCP desativado.
- 66 migrations aplicadas; migration 66 permaneceu inalterada.
- PostgreSQL relevante: 19/19 testes.
- API: 2.138 testes.
- Web: 866 testes.
- Shared: 9 testes.
- Node do CI: 24.11.0; pnpm 12.3.4.
- `pnpm install --frozen-lockfile`: PASS.
- `pnpm audit --prod --audit-level=high`: PASS; cinco advisories moderados abaixo do gate.
- Prisma generate/validate: PASS.
- `format:check`, ESLint e typecheck: PASS.
- Builds API/Web/Shared: PASS.
- Avisos: cinco usos preexistentes de `<img>`, fora do diff.

## Evidências visuais simuladas

- `docs/project/evidence/chat-pix-avulso1-fix3/desktop.png` — 1440 x 1000.
- `docs/project/evidence/chat-pix-avulso1-fix3/mobile.png` — 390 x 1100.
- Fixture local em `127.0.0.1`; sem login, API, cobrança, provider ou envio real.

## Preservações

- CHAT-PIX FIX4, criação financeira legada, geração PIX e baixa financeira.
- Billing, Recovery, recorrência, cutoff, canário e schedulers.
- FastFlow, FastPay, FastPix e Mercado Pago.
- Nenhuma ação em produção, KiraGo, Git remoto ou providers.
