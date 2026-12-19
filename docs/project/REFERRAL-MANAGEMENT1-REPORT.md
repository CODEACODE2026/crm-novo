# REFERRAL-MANAGEMENT1 — relatório local

## Identidade

- Base: `327d6c33a3d5d6a0695980d9abfbb1464a300cdb`
- Branch local: `feature/referral-management1`
- Escopo: Indicações no Web, API e migration 67.
- Sem push, deploy, acesso à produção, migration produtiva ou comunicação com KiraGo.

## Resultado funcional

- Indicações `PENDING`, `QUALIFIED` e `CANCELED` sem benefício aplicado podem ser excluídas logicamente mediante confirmação, motivo e versão esperada.
- Indicações `REWARDED` ou com qualquer marcador persistente de benefício aplicado são protegidas contra exclusão.
- A exclusão preserva a linha administrativa, o histórico da indicação e eventos dos dois clientes.
- A unicidade passou a considerar somente indicações não excluídas, permitindo novo cadastro legítimo após a exclusão.
- Uma indicação qualificada recriada transfere atomicamente a evidência financeira única da indicação excluída para a sucessora. A predecessora mantém o histórico, mas deixa de possuir o vínculo exclusivo com o recebível.
- A transferência registra `QUALIFICATION_TRANSFERRED` nas duas indicações e vincula a sucessora por `supersedesReferralId`.
- A mesma evidência de pagamento não pode qualificar duas indicações simultaneamente.
- As referências elegíveis para mês grátis agora vêm de endpoint autoritativo do indicador e não dependem da página global de clientes carregada no Web.
- O endpoint e `applyReward` compartilham o mesmo conjunto de status elegíveis.
- O formulário manual ganhou busca independente para indicado e indicador, exclusão recíproca dos resultados e revisão explícita antes da confirmação.
- O menu de ações passou a oferecer exclusão segura e mensagens específicas para ausência de referências elegíveis.

## Migration 67

- Caminho: `apps/api/prisma/migrations/20261218011500_add_referral_soft_delete_management/migration.sql`
- SHA-256: `36c1b81966e0c9ace0ce43de3b8b165930a3c65e0bee8168c725e4b7580e18c8`
- Integralmente transacional (`BEGIN`/`COMMIT`).
- As 66 migrations anteriores não foram alteradas.
- Substitui a unicidade total pela unicidade parcial de indicações não excluídas.
- Mantém `qualificationReceivableId` único e cria vínculo único de sucessão.
- Não apaga nem reescreve registros históricos existentes.

## Provas PostgreSQL 12.22

- Instalação limpa: 67/67 migrations aplicadas.
- Status Prisma após instalação: schema atualizado.
- Suíte de indicações: 16/16 casos aprovados.
- Concorrência exclusão/aplicação: exatamente uma transição vence.
- Recriação qualificada: uma única evidência financeira migra para a sucessora.
- Duplicidade ativa: rejeitada pelo índice parcial.
- Recriação após soft delete: permitida, preservando predecessora e sucessora.
- Upgrade real 66→67: registro cancelado preexistente preservado.
- Falha forçada antes do `COMMIT`: zero colunas, enums ou índices da migration permaneceram após o rollback.
- Cluster descartável encerrado e removido.

## Workflow oficial

- Instalação congelada: aprovada.
- Audit de produção em nível high: sem vulnerabilidade high; cinco moderate preexistentes.
- Prisma 6.19.3 generate/validate: aprovado.
- Format: aprovado.
- Lint: aprovado; cinco avisos `<img>` preexistentes, zero erros.
- Typecheck API/Web/Shared: aprovado.
- Testes unitários e regressões: aprovados.
  - API: 2.148 aprovados; testes PostgreSQL opcionais ficam skip no gate unitário e foram executados separadamente no PostgreSQL 12.22.
  - Shared: 9 aprovados.
  - Web: 872 aprovados.
- Builds API, Shared e Web: aprovados.

## Preservação

- Billing, Recovery, recebíveis, vencimentos, PIX, provedores e regras financeiras não tiveram seus contratos modificados.
- Relatórios, dashboard, clientes e reconciliação ignoram indicações excluídas no fluxo operacional, mas o histórico administrativo permanece no banco.
- Nenhuma das 66 migrations anteriores foi editada.
