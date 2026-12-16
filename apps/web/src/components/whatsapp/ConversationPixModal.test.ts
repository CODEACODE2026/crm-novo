import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const componentSource = readFileSync(join(__dirname, 'ConversationPixModal.tsx'), 'utf8');
const inboxSource = readFileSync(join(__dirname, 'WhatsAppInbox.tsx'), 'utf8');
const stylesSource = readFileSync(join(__dirname, '../../app/globals.css'), 'utf8');

describe('ConversationPixModal contract', () => {
  it('keeps generation, review and explicit send as separate actions', () => {
    expect(componentSource).toContain('async function preparePix()');
    expect(componentSource).toContain('async function reviewSend()');
    expect(componentSource).toContain('async function confirmSend()');
    expect(componentSource).toContain('Confirmar e enviar nesta conversa');
    expect(componentSource).toContain('requestIdRef.current ?? crypto.randomUUID()');
    expect(componentSource).toContain("result.errorMessage ?? 'O provedor não confirmou o envio.'");
  });

  it('selects the current conversation independently from the charge holder', () => {
    expect(componentSource).toContain('listClientOptions(term');
    expect(componentSource).toContain('listReceivables({ clientId: client.id');
    expect(componentSource).toContain('conversationId: conversation.id');
    expect(componentSource).toContain('Titular');
    expect(componentSource).toContain('Destinatário');
    expect(componentSource).not.toContain('updateClient(');
  });

  it('creates a manual charge separately from PIX generation and sending', () => {
    expect(componentSource).toContain('Criar cobrança avulsa');
    expect(componentSource).toContain('createConversationManualCharge');
    expect(componentSource).toContain('createManualCharge({');
    expect(componentSource).toContain('manualChargeIdempotencyKeyRef.current');
    expect(componentSource).toContain('createReceivablePix(');
    expect(componentSource).toContain('Cobrança criada e preservada');
    expect(componentSource).toContain("conversation.client ? 'REGISTERED_CLIENT' : 'GUEST'");
    expect(componentSource).toContain('Não cria cliente');
  });

  it('keeps the composer compact and exposes the PIX actions through one permanent button', () => {
    expect(inboxSource).toContain('label="Abrir opções de cobrança PIX"');
    expect(componentSource).toContain('Enviar cobrança existente');
    expect(componentSource).toContain('Criar cobrança avulsa');
    expect(stylesSource).toContain('.conversation-pix-mode-menu');
    expect(stylesSource).toContain('.conversation-pix-form-grid');
  });

  it('preserves drafts and closes the PIX flow when the selected conversation changes', () => {
    expect(inboxSource).toContain('pixModalConversationId === selectedConversation.id');
    expect(inboxSource).toContain('setDrafts((current) => ({');
    expect(componentSource).not.toContain('draft');
  });

  it('blocks legacy imports and paid charges and provides responsive modal styles', () => {
    expect(componentSource).toContain("item.sourceKind !== 'LEGACY_IMPORT'");
    expect(componentSource).toContain("item.displayStatus === 'PENDENTE'");
    expect(componentSource).toContain("item.displayStatus === 'VENCIDO'");
    expect(stylesSource).toContain('@media (max-width: 680px)');
    expect(stylesSource).toContain('.conversation-pix-modal');
  });

  it('resolves uncertain sends and requires an ephemeral authorization for intentional resend', () => {
    expect(componentSource).toContain('async function resolveUncertainSend()');
    expect(componentSource).toContain('Ainda desconhecido');
    expect(componentSource).toContain('Comprovadamente não enviado');
    expect(componentSource).toContain('preview.lastDispatch.canResolveNotSent');
    expect(componentSource).toContain('A ausência no histórico local não comprova ausência');
    expect(componentSource).toContain('perda de conexão mantêm o bloqueio');
    expect(componentSource).toContain('async function authorizeResend()');
    expect(componentSource).toContain('Reenviar PIX');
    expect(componentSource).toContain('resendAuthorization');
    expect(componentSource).toContain('Confirmar reenvio nesta conversa');
    expect(componentSource).toContain('requestIdRef.current = null');
  });
});
