# CHAT-PIX-AVULSO1-FIX2 REPORT

## Resultado

O ciclo da cobrança avulsa pela conversa passou a ser persistente e autorizado pelo backend.
O navegador não cria mais a identidade financeira nem armazena dados pessoais/financeiros do
rascunho. A solução adiciona uma única migration aditiva, preserva o fluxo financeiro legado e
mantém geração PIX e envio WhatsApp como operações separadas.

Nenhuma ação foi executada em produção, KiraGo ou provedores financeiros.

## Migration 66

Arquivo:

- `apps/api/prisma/migrations/20261216211500_chat_pix_avulso_attempt_lifecycle/migration.sql`

Tabelas aditivas:

- `manual_charge_conversation_attempts`: identidade persistente, conversa, operador de origem,
  chave idempotente opaca, fingerprint do payload, recebível e encadeamento de tentativas;
- `manual_charge_conversation_attempt_events`: auditoria append-only das criações, recuperações,
  vínculos, autorizações e bloqueios.

Índices e garantias PostgreSQL:

- chave idempotente única;
- predecessor único e recebível único;
- índice parcial único por conversa enquanto o estado estiver em `DRAFT` ou `CHARGE_CREATED`;
- índices de recuperação por conversa/status, operador/data e evento/data;
- trigger que rejeita `UPDATE` e `DELETE` nos eventos de auditoria;
- foreign keys para operador, conversa, predecessor e recebível.

A migration não remove nem altera tabelas, colunas ou dados existentes.

## Ciclo de vida

1. `POST /finance/manual-charge-attempts` recupera a tentativa ativa ou cria `DRAFT` sob advisory
   lock transacional da conversa.
2. `POST /finance/manual-charge-attempts/:id/charge` revalida payload, categoria, pagador, valor e
   vencimento; cria ou recupera o recebível e muda atomicamente para `CHARGE_CREATED`.
3. Geração PIX e envio continuam usando os contratos existentes e permanecem fora dessas
   transações curtas.
4. `POST /finance/manual-charge-attempts/:id/authorize-next` só fecha a tentativa e cria um único
   sucessor após confirmação explícita e auditada.
5. `PaymentIntent` em `CREATED` ou dispatch FIX4 não terminal/resultado remoto incerto bloqueia o
   sucessor. Expiração local, logout, restart ou ausência no navegador não liberam a tentativa.
6. Um payload exatamente equivalente ao predecessor é rejeitado; uma venda com payload distinto
   continua permitida após autorização.

Todas as consultas, locks, criações e eventos relacionados à transição ocorrem na mesma transação
curta. Não há chamada externa dentro dela.

## Privacidade Web

O `localStorage` guarda somente uma referência opaca com `attemptId`, `operatorId` e versão,
isolada por operador e conversa. Nome, telefone, cliente, valor, descrição, categoria, vencimento,
mensagem e dados do recebível não são persistidos no navegador.

As referências são limpas em 401, expiração/rejeição da sessão, login e troca de operador. Após a
limpeza, o backend recupera a tentativa ativa pela conversa, inclusive depois de refresh, logout,
restart ou resposta perdida após commit.

## Compatibilidade preservada

- `createManualCharge()` e o endpoint financeiro legado permanecem disponíveis;
- o serviço compartilhado de criação continua validando categoria, pagador e replay;
- geração/renovação PIX e CHAT-PIX FIX4 não foram substituídos;
- Billing, Recovery, cutoff, canário, schedulers, recorrência, regras de baixa, FastFlow, FastPay,
  FastPix e Mercado Pago não tiveram contratos alterados;
- nenhuma chamada real a provider foi realizada.

## Validação PostgreSQL 12.22

- instalação limpa: 66/66 migrations aplicadas;
- upgrade: 65 -> 66 migrations aplicado sobre banco isolado com registro preexistente preservado;
- 18/18 testes reais aprovados;
- duas instâncias e dois operadores convergiram para uma tentativa e um recebível;
- timeout após commit/restart recupera a cobrança vencedora;
- replay divergente não altera a cobrança existente;
- autorização concorrente cria somente um sucessor;
- trigger append-only rejeita atualização e exclusão de eventos;
- PIX em criação e envio FIX4 incerto mantêm o bloqueio.

## Workflow CI reproduzido

Executado com Node 24.11.0 e pnpm 12.3.4, na ordem do GitHub Actions:

- `pnpm install --frozen-lockfile`: aprovado;
- `pnpm audit --prod --audit-level=high`: aprovado; cinco advisories moderados abaixo do gate;
- Prisma Client 6.19.3 `generate` e `validate`: aprovados;
- `format:check`, ESLint e Typecheck: aprovados;
- API: 2.138 testes aprovados e 124 testes PostgreSQL opcionais corretamente ignorados no gate
  unitário;
- Web: 866 testes aprovados;
- Shared: 9 testes aprovados;
- builds API, Web e Shared: aprovados.

Os cinco avisos preexistentes de `<img>` permanecem fora do diff.

## Evidências visuais

O FIX2 altera persistência, autorização e privacidade, sem mudar o layout aprovado no FIX1. As
evidências visuais locais continuam válidas:

- desktop 1440x1000: `docs/project/evidence/chat-pix-avulso1-fix1-desktop.png`
  - SHA-256: `d9ff0ce96cd504b24fde2c601a7475c672ddc84dfca8ae164d70110698e0d9f7`
- mobile 390x1100: `docs/project/evidence/chat-pix-avulso1-fix1-mobile.png`
  - SHA-256: `63fa23ba99fbcfcbf9472a482498eb34af83297fd8927d320c65617b8fc0f66a`

As imagens foram produzidas com dados simulados em fixture local, sem login, API ou provider real.

## Implantação futura

O FIX2 exige, em autorização futura separada, migration 66 e deploy coordenado de API e Web. A API
deve estar compatível antes da publicação Web. Somente Vercel não implementa o ciclo persistente.

Nenhum push, merge, deploy, migration produtiva ou envio real foi realizado.
