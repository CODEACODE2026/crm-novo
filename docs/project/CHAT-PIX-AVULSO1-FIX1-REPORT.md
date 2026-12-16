# CHAT-PIX-AVULSO1-FIX1 REPORT

## Resultado

Os dois bloqueios do release gate de `dc9ee2ee` foram corrigidos sem migration:

- a criação de cobrança avulsa é serializada por advisory lock transacional no PostgreSQL;
- replays com a mesma chave retornam a cobrança vencedora somente quando o payload é compatível;
- replays divergentes retornam conflito e não criam outra cobrança;
- o Web persiste o rascunho por operador e conversa em `localStorage`;
- refresh, fechamento/reabertura, troca de conversa e uma segunda aba recuperam a mesma identidade;
- após a primeira tentativa, os campos financeiros ficam bloqueados;
- uma nova chave nasce somente pela ação explícita `Iniciar nova cobrança`;
- geração PIX e envio continuam separados e protegidos pelo CHAT-PIX FIX4.

## Implementação

### Backend

- `FinanceService.createManualCharge()` abre apenas uma transação curta.
- A transação adquire `pg_advisory_xact_lock(hashtextextended(...))` pelo escopo da chave.
- Após o lock, o serviço consulta novamente a cobrança existente.
- Descrição, valor, vencimento, categoria e identidade do pagador são comparados no replay.
- Não existe chamada externa dentro da transação.
- O lock do PostgreSQL protege múltiplas instâncias da API.

### Web

- A chave e o estado do rascunho são persistidos sob chave isolada por operador e conversa.
- A primeira identidade é determinística para fechar a corrida entre duas abas abertas ao mesmo tempo.
- Eventos de `storage` sincronizam tentativa, recebível criado e nova cobrança entre abas.
- Se a resposta da criação for perdida, `Recuperar cobrança` repete a mesma chave.
- Quando o ID já foi confirmado, o modal recupera o recebível por `GET /receivables/:id`.
- Dados de uma tentativa iniciada não podem ser alterados silenciosamente.

## Arquivos alterados

- `apps/api/src/finance/finance.service.ts`
- `apps/api/src/finance/finance.service.test.ts`
- `apps/api/src/finance/phone-global-finance-postgres.test.ts`
- `apps/web/src/app/dashboard/page.tsx`
- `apps/web/src/components/whatsapp/ConversationPixModal.tsx`
- `apps/web/src/components/whatsapp/ConversationPixModal.test.ts`
- `apps/web/src/components/whatsapp/WhatsAppInbox.tsx`
- evidências e este relatório

Não houve alteração em schema, migrations, workflows, Billing, Recovery, recorrência ou providers.

## Validação

- PostgreSQL 12.22: 65 migrations e 16/16 testes relevantes.
- Concorrência real: duas instâncias do serviço produziram um único recebível.
- API: 2.134 testes aprovados.
- Web: 866 testes aprovados.
- Shared: 9 testes aprovados.
- Teste focado do rascunho Web: 8/8.
- `pnpm install --frozen-lockfile`: aprovado.
- `pnpm audit --prod --audit-level=high`: aprovado; cinco advisories moderados abaixo do gate.
- Prisma 6.19.3 `generate` e `validate`: aprovados.
- `format:check`, ESLint, Typecheck e builds: aprovados.
- Avisos restantes: cinco usos preexistentes de `<img>`, fora do diff.

## Evidências visuais locais

- Desktop 1440x1000: `docs/project/evidence/chat-pix-avulso1-fix1-desktop.png`
  - SHA-256: `d9ff0ce96cd504b24fde2c601a7475c672ddc84dfca8ae164d70110698e0d9f7`
- Mobile 390x1100: `docs/project/evidence/chat-pix-avulso1-fix1-mobile.png`
  - SHA-256: `63fa23ba99fbcfcbf9472a482498eb34af83297fd8927d320c65617b8fc0f66a`

As imagens usam somente dados simulados em uma fixture local servida em `127.0.0.1`.

## Necessidade de deploy

O FIX1 exige deploy coordenado de **API e Web**. Publicar somente no Vercel não corrige a corrida `findFirst -> create` do backend. A API deve ser atualizada antes ou na mesma janela do Web.

Nenhuma publicação, push, merge, deploy, migration ou envio real foi realizado.
