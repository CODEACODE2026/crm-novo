import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  initialManualChargeIdempotencyKey,
  manualChargeDraftStorageKey,
  newManualChargeIdempotencyKey,
  readManualChargeDraft,
  type StoredManualChargeDraft,
  writeManualChargeDraft,
} from './ConversationPixModal';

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
    expect(componentSource).toContain('idempotencyKey: manualChargeIdempotencyKey');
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
    expect(componentSource).toContain('manualChargeDraftStorageKey(operatorId, conversation.id)');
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

  it('persists one manual charge identity across refresh, reopen and tabs by operator and conversation', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      removeItem: (key: string) => values.delete(key),
      setItem: (key: string, value: string) => values.set(key, value),
    };
    const key = manualChargeDraftStorageKey('operator-a', 'conversation-a');
    const draft: StoredManualChargeDraft = {
      additionalMessage: '',
      amount: '75.50',
      categoryId: 'category-a',
      createdReceivableId: null,
      description: 'Setup premium',
      dueDate: '2026-12-16',
      guestName: 'Contato',
      guestPhone: '5511999999999',
      idempotencyKey: 'chat-manual-charge:stable-id',
      payerType: 'GUEST',
      selectedClient: null,
      submissionAttempted: true,
      version: 1,
    };

    writeManualChargeDraft(storage, key, draft);

    expect(readManualChargeDraft(storage, key)).toEqual(draft);
    expect(readManualChargeDraft(storage, key)?.idempotencyKey).toBe(
      'chat-manual-charge:stable-id',
    );
    expect(manualChargeDraftStorageKey('operator-b', 'conversation-a')).not.toBe(key);
    expect(manualChargeDraftStorageKey('operator-a', 'conversation-b')).not.toBe(key);
    expect(initialManualChargeIdempotencyKey('operator-a', 'conversation-a')).toBe(
      initialManualChargeIdempotencyKey('operator-a', 'conversation-a'),
    );
    expect(newManualChargeIdempotencyKey('operator-a', 'conversation-a')).not.toBe(
      initialManualChargeIdempotencyKey('operator-a', 'conversation-a'),
    );
    expect(componentSource).toContain("window.addEventListener('storage'");
    expect(componentSource).toContain('manualDraftRemoteSyncRef.current = true');
    expect(componentSource).toContain('manualDraftRemoteSyncRef.current = false');
    expect(componentSource).toContain('Iniciar nova cobrança');
    expect(componentSource).toContain('disabled={manualSubmissionAttempted}');
  });
});
