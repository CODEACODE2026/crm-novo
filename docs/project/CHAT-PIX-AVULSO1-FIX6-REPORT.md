# CHAT-PIX-AVULSO1-FIX6 REPORT

## Resultado

A migration 66 foi revisada antes de qualquer implantação persistente. As 65 migrations anteriores
permanecem byte a byte intactas. A revisão torna as ações referenciais coerentes com a auditoria
append-only e integra tentativas de cobrança avulsa aos fluxos destrutivos já existentes.

Nenhuma ação foi executada em produção, KiraGo, Git remoto ou provedores financeiros.

## Contratos referenciais da migration 66

- `events.actorUserId -> users.id`: `ON DELETE SET NULL`; o trigger permite apenas a atualização
  aninhada que anonimiza esse único campo. Qualquer UPDATE direto ou alteração adicional continua
  rejeitado.
- `attempts.operatorUserId -> users.id`: `ON DELETE SET NULL`, preservando a tentativa auditada.
- `attempts.conversationId -> whatsapp_conversations.id`: `ON DELETE SET NULL`, mas um trigger só
  aceita o detach aninhado de tentativa `CLOSED`, sem recebível e sem fingerprint. Tentativa ativa,
  criada ou incerta bloqueia a exclusão.
- `attempts.receivableId -> receivables.id`: `ON DELETE RESTRICT`; uma `CHARGE_CREATED` nunca fica
  órfã, inclusive sob rollback para a API anterior.
- `events.attemptId -> attempts.id`: `ON DELETE RESTRICT`; tentativa com auditoria não pode ser
  apagada por cascade.
- `predecessorId`: permanece `SET NULL`; o predecessor só pode ser removido se não houver eventos e
  as demais FKs permitirem, sem liberar tentativa ativa.

## Integração com fluxos legados

- cancelamento de sucessora WhatsApp usa o mesmo advisory lock da conversa financeira;
- após o lock, o estado é relido em `READ COMMITTED`, evitando snapshot anterior à criação tardia;
- somente DRAFT pré-criação, sem `receivableId` e sem `payloadFingerprint`, é fechado e auditado;
- mensagens, atendimentos, continuidade ou qualquer início financeiro bloqueiam o cancelamento;
- preview de exclusão de cliente/referência contabiliza tentativas ligadas aos recebíveis;
- exclusão física é bloqueada antes do delete e reforçada pela FK `RESTRICT` no banco;
- ausência de conversa após cancelamento seguro não permite reabrir a tentativa pela API.

## Atomicidade e falha parcial

O SQL da migration 66 está inteiramente entre `BEGIN` e `COMMIT`. Uma cópia de prova com erro
forçado antes do commit deixou zero tabelas e zero tipos parciais e preservou os dados existentes.
O upgrade 65→66 preservou o registro preexistente. A instalação limpa concluiu 66/66 migrations.

## Compatibilidade de rollback

O runtime imutável da API `b598176`, com Prisma Client 6.19.3, leu usuário, conversa e recebível em
schema 66 contendo tentativas/eventos. A tentativa de excluir o recebível auditado retornou `P2003`,
sem órfão. Rollback é somente da aplicação; a migration 66 e dados posteriores ao backup permanecem.

## Evidências PostgreSQL 12.22

- instalação limpa: 66 concluídas, zero falhas;
- upgrade: 65→66 com dado preexistente preservado;
- falha forçada antes do COMMIT: zero objetos parciais;
- cancelamento de sucessora com DRAFT: fecha, audita e destaca de forma segura;
- corrida cancelamento/criação tardia: o cancelamento aguarda o lock e bloqueia;
- exclusão física de usuário: anonimiza ator/operador e preserva evento;
- UPDATE/DELETE direto do evento continua bloqueado;
- exclusão de recebível e tentativa auditados continua bloqueada.

As duas suítes PostgreSQL afetadas foram repetidas sobre os bytes finais: 35/35 casos aprovados.

## Workflow CI

Reproduzido sequencialmente com Node 24.11.0 e pnpm 12.3.4:

- instalação congelada e audit de produção em nível high: aprovados; cinco advisories moderados
  permanecem abaixo do gate;
- Prisma Client 6.19.3 generate/validate: aprovado;
- format, ESLint e typecheck: aprovados;
- API: 2.143 testes aprovados e 132 casos PostgreSQL opt-in ignorados no job unitário;
- Web: 866 testes aprovados;
- Shared: 9 testes aprovados;
- builds API, Web e Shared: aprovados.

Os cinco avisos preexistentes de `<img>` permanecem fora do diff.

## Escopo e preservação

- migration 66 exclusivamente revisada; nenhuma migration anterior foi alterada;
- Billing, Recovery, recorrência, continuidade WhatsApp, CHAT-PIX FIX1–FIX5 e provedores financeiros
  permanecem fora do comportamento modificado;
- o preflight fornecido confirma 65 migrations concluídas, uma reversão histórica encerrada, zero
  incompletas e ausência dos objetos da migration 66 em produção;
- nenhum outro ambiente persistente foi acessado; as provas usaram somente PostgreSQL isolado e
  descartável.

## Identidade

- baseline: `88fb0053d24f6bae427d539dd971440fdfbd546a`;
- SHA-256 da migration 66 revisada:
  `2ea988d09706c70187b129a8a0d7229811ee4651640922a1d5eb5258b1a4f118`;
- commit e tree finais: preenchidos após todos os gates.
