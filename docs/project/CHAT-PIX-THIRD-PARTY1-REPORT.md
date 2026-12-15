# CHAT-PIX-THIRD-PARTY1 — relatório técnico

## Identidade

- Base preservada: `93bb2372dec441a8d04168d6987ffdc18968acc1`.
- Commit de implementação: `d7a4b95437fe28934ed5f32ff2e9823493353e30`.
- Árvore da implementação: `f8592ede2377b741142ad60f4c4093f386610da9`.
- Branch local: `feature/chat-pix-third-party1`.
- Migration nova: nenhuma.
- Push, merge, deploy, restart, cobrança e envio real: não executados.

## Solução

O atendimento ganhou um botão PIX junto às ferramentas da conversa. O modal permite pesquisar
qualquer cliente, selecionar uma cobrança pendente ou vencida, reutilizar o PIX ativo ou acionar os
fluxos financeiros existentes de geração/renovação, revisar titular, destinatário, valor e mensagem,
e confirmar explicitamente o envio para a conversa atualmente selecionada.

A posse financeira permanece no cliente e na cobrança originais. Somente o destino do envio é
substituído pela conversa escolhida. O pagamento continua associado ao mesmo `PaymentIntent` e ao
mesmo `Receivable`, sem modificar telefone, cadastro ou vínculo do titular e sem criar recebível.

## Endpoints

- `GET /payment-intents/:id/whatsapp-preview?conversationId=<uuid>`
  - somente administrador autenticado;
  - revalida conversa, conexão, destinatário, cobrança e PIX atual;
  - retorna prévia sem mutação e sem envio.
- `POST /payment-intents/:id/send-whatsapp`
  - mantém compatibilidade com o envio existente sem corpo;
  - para a conversa explícita, recebe `conversationId`, `requestId` e `additionalMessage` opcional;
  - usa chave idempotente composta por conversa, PaymentIntent e UUID da confirmação.

## Barreiras de segurança

1. A conversa é validada na seleção e novamente imediatamente antes da chamada ao provedor.
2. A conexão deve permanecer conectada, autenticada e ser a mesma nas duas leituras.
3. Conversas substituídas, sucessoras ainda PREPARED, grupos e identidades telefônicas inválidas são
   bloqueados pelos contratos existentes do atendimento.
4. O PIX deve continuar `WAITING_PAYMENT`, não expirado e ser o intent atual da cobrança.
5. A conversa é revalidada uma terceira vez dentro da persistência do histórico.
6. `requestId` evita duplo envio por clique, retry ou concorrência.
7. O `MessageDispatch` e a auditoria continuam vinculados ao titular/recebível originais; a mensagem
   é gravada na conversa de destino.
8. O formato PIX atual e o código copia-e-cola não são gravados em metadados de auditoria.

## Arquivos da implementação

- `apps/api/src/whatsapp/dto/send-payment-intent-whatsapp.dto.ts`
- `apps/api/src/whatsapp/whatsapp.controller.ts`
- `apps/api/src/whatsapp/whatsapp.controller.test.ts`
- `apps/api/src/whatsapp/whatsapp.service.ts`
- `apps/api/src/whatsapp/whatsapp.service.test.ts`
- `apps/web/src/components/whatsapp/ConversationPixModal.tsx`
- `apps/web/src/components/whatsapp/ConversationPixModal.test.ts`
- `apps/web/src/components/whatsapp/WhatsAppInbox.tsx`
- `apps/web/src/lib/crm-api.ts`
- `apps/web/src/lib/crm-api.test.ts`
- `apps/web/src/app/globals.css`
- `docs/project/chat-pix-third-party1-desktop.svg`
- `docs/project/chat-pix-third-party1-mobile.svg`

## Evidências

- API completa: 2.115 testes aprovados; 118 testes PostgreSQL opcionais permaneceram explicitamente
  ignorados pelo runner padrão.
- Web completa: 862 testes aprovados.
- Shared completa: 9 testes aprovados.
- Typecheck API/Web/Shared: PASS.
- Build API/Web/Shared: PASS.
- ESLint API/Shared: PASS.
- ESLint Web: PASS com cinco avisos históricos de `<img>` fora do novo modal e zero erros.
- Manifesto do runtime: 33.121 arquivos.
- Symlinks internos: 722; nenhum escape detectado.
- Reextração limpa do runtime: PASS.
- Prisma Client/CLI 6.19.3: carga offline PASS.
- Engine `debian-openssl-1.1.x`: dependências nativas PASS.
- Evidência visual desktop: `docs/project/chat-pix-third-party1-desktop.svg`.
- Evidência visual mobile: `docs/project/chat-pix-third-party1-mobile.svg`.

As evidências visuais são representações locais com dados simulados e os mesmos estados/classes do
componente. Nenhuma API real, cobrança ou conversa foi acessada.

## Artefatos

Diretório local de entrega:

`/opt/codeacode/deliveries/CHAT-PIX-THIRD-PARTY1-D7A4B95`

Conteúdo esperado:

- runtime Node 22 derivado do runtime imutável aprovado de `93bb237`, com novos builds API/Web;
- source archive do commit de implementação;
- Git bundle da branch local;
- validador offline e roteiro operacional;
- manifesto SHA-256 externo e hash do próprio manifesto.

## Procedimento seguro de deploy

### 1. Transferência — autorização própria

Transferir pelo PC e WinSCP para um diretório novo. Conferir o SHA-256 do arquivo recebido no PC e,
após upload, executar somente `sha256sum -c --strict` no destino. Não sobrescrever diretórios.

### 2. Preflight read-only — autorização própria

Confirmar release ativa, serviço, Billing, Recovery, scheduler, ausência de migrations novas e SHA do
pacote. Executar o validador offline contra uma extração nova. STOP em qualquer divergência.

### 3. Staging — autorização própria

Extrair para uma nova release `root:crmnovo 0750`, sem tocar em `/opt/crm-novo/current`. Executar o
validador offline como o usuário efetivo do serviço. Não iniciar processo candidato.

### 4. Cutover — autorização própria

Com Recovery lógico e scheduler ainda desligados, atualizar `current` atomicamente para a nova
release e reiniciar somente `crm-novo-api.service`. STOP se o preflight mutável divergir.

### 5. Auditoria — autorização própria

Validar API, histórico da conversa, Billing e provedores sem enviar PIX. Confirmar Recovery e
scheduler desligados e nenhuma migration pendente. A ativação e qualquer canário continuam fora
deste deploy.

### 6. Rollback

Se o processo não ficar saudável, restaurar atomicamente `current` para a release `93bb237`,
reiniciar somente a API e auditar. Como não há migration, o rollback é exclusivamente de aplicação.

## Limitações e STOPs

- O artefato não foi transferido nem executado na VPS.
- Nenhum teste real de provedor ou pagamento foi executado.
- O cutover não autoriza Recovery, scheduler, canário ou envio.
- Qualquer alteração de contrato financeiro, schema ou provider exige nova revisão; nenhuma foi
  necessária nesta implementação.

**Veredito:** preparação técnica pronta para revisão e transferência manual separadamente autorizada.
