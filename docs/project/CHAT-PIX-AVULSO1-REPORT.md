# CHAT-PIX-AVULSO1 REPORT

## Identidade e escopo

- Base: merge `e7b3669c33716849f1789a701f6d700c27673f0c`
- Tree-base: `cea2581f45e7683238a1743a798a8ab388e24559`
- Worktree isolado: `/opt/codeacode/worktrees/chat-pix-avulso1`
- Branch local: `feature/chat-pix-avulso1`
- Sem push, merge, deploy, migration, acesso produtivo, KiraGo ou envio real.

## Solução adotada

O botão PIX permanente do composer agora abre um menu compacto com dois fluxos:

1. Enviar uma cobrança existente, preservando integralmente o CHAT-PIX-THIRD-PARTY1/FIX4.
2. Criar uma cobrança avulsa e, em ações separadas, gerar o PIX, revisar a mensagem e confirmar o envio para a conversa atual.

A implementação compõe contratos existentes, sem criar outro motor financeiro:

- `POST /receivables/manual-charges`: cria e audita o recebível em transação curta.
- `POST /receivables/:id/pix`: gera ou reutiliza o PIX pelas regras financeiras vigentes.
- Preview e envio WhatsApp existentes: revalidam conversa, destinatário, conexão, cobrança e permissões e preservam as proteções FIX4.

Uma chave de idempotência estável por rascunho impede cobranças duplicadas em clique repetido ou timeout. Se a criação concluiu mas uma etapa posterior falha, o recebível permanece selecionado e pode ser reutilizado. Contatos sem cadastro usam `payerType=GUEST`; nenhum cliente é criado ou alterado.

## Comportamentos cobertos

- Cliente vinculado à conversa é pré-selecionado.
- Outro cliente pode ser pesquisado por nome, telefone ou referência.
- Contato sem vínculo inicia como pagador avulso com nome/telefone da conversa, editáveis, sem cadastro automático.
- Somente categorias ativas de entrada são exibidas.
- Vencimento sugere a data corrente de São Paulo e não aceita data anterior na interface.
- O destinatário permanece a conversa atual, independentemente do titular/pagador.
- Criação, geração, revisão e envio são ações visual e tecnicamente separadas.
- Trocar de conversa desmonta o modal; o rascunho principal do atendimento não é alterado.
- Resultado remoto incerto, reenvio intencional e resolução administrativa continuam regidos pelo FIX4.

## Arquivos alterados

- `apps/web/src/components/whatsapp/ConversationPixModal.tsx`
- `apps/web/src/components/whatsapp/ConversationPixModal.test.ts`
- `apps/web/src/components/whatsapp/WhatsAppInbox.tsx`
- `apps/web/src/app/globals.css`
- `docs/project/evidence/chat-pix-avulso1/desktop.png`
- `docs/project/evidence/chat-pix-avulso1/mobile.png`
- `docs/project/CHAT-PIX-AVULSO1-REPORT.md`

Nenhum arquivo da API, Prisma, schema, migration, Billing, Recovery ou provider financeiro foi alterado.

## Validação

- `pnpm install --frozen-lockfile`: PASS durante a preparação do worktree.
- `pnpm audit --prod --audit-level=high`: PASS; zero high/critical, cinco moderadas fora do gate.
- `pnpm format:check`: PASS.
- ESLint: PASS, zero erros; cinco avisos `<img>` preexistentes fora do diff funcional.
- Typecheck API/Web/Shared: PASS.
- Testes API: 2.132 PASS, 121 PostgreSQL opcionais ignorados no ciclo unitário.
- Testes Web: 865 PASS.
- Testes Shared: 9 PASS.
- Total do ciclo CI: 3.006 PASS.
- Builds API/Web/Shared: PASS.
- PostgreSQL 12.22 isolado: 65 migrations aplicadas, schema atualizado, 9/9 testes relevantes PASS; cluster removido.
- Nenhum provider real foi chamado.

## Evidências visuais

As imagens foram renderizadas localmente em Chromium a partir de dados simulados, sem autenticação ou API:

- Desktop 1440x1000: `docs/project/evidence/chat-pix-avulso1/desktop.png`
  - SHA-256: `d080af15b8614f64d80bfdb73487b7896606b1f2c8701a4db7f8b26858d561d0`
- Mobile 390x844: `docs/project/evidence/chat-pix-avulso1/mobile.png`
  - SHA-256: `8dd6bce55d82034a3c3877dfb7ba64b38d227e2f773df755e5f90601861e2b73`

## Limitações e próxima etapa

- As evidências visuais usam dados simulados; nenhum fluxo autenticado de produção foi aberto.
- Não houve cobrança ou envio real, conforme restrição.
- A publicação exige autorização separada, revisão do commit e novo procedimento imutável de release.
